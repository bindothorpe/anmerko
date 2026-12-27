import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  chooseCodexSession,
  codexActivityState,
  codexTranscriptMessages,
  discoverCodexSessions,
  injectCodexPrompt,
} from '../../scripts/agent/codex-provider.mjs';
import { createBridgeServer } from '../../scripts/agent/claude-bridge.mjs';

const platform = process.platform === 'win32' ? 'win32' : 'unix';

function encodeServerText(text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

async function mockCodexServer(directory, state) {
  const socketPath = join(directory, 'codex.sock');
  const requests = [];
  const server = createNetServer(socket => {
    let head = Buffer.alloc(0);
    let upgraded = false;
    let buffer = Buffer.alloc(0);
    let fragments = [];
    const send = value => socket.write(encodeServerText(JSON.stringify(value)));
    const handleMessage = message => {
      const { method, id, params = {} } = message || {};
      if (method === 'initialize') {
        send({ id, result: { userAgent: 'codex-test/0.180.0', codexHome: directory } });
        return;
      }
      if (method === 'initialized') return;
      if (method === 'thread/list') {
        send({ id, result: { data: structuredClone(state.threads), readStates: {}, nextCursor: null } });
        return;
      }
      if (method === 'thread/queue/add') {
        requests.push(params);
        if (state.queueError) {
          send({ id, error: { code: -32000, message: state.queueError } });
          return;
        }
        const thread = state.threads.find(item => item.id === params.threadId);
        if (thread) {
          thread.preview = params.input?.[0]?.text || thread.preview;
          thread.status = { type: 'active', activeFlags: [] };
          thread.updatedAt = (thread.updatedAt || 0) + 1;
        }
        send({ id, result: { queuedSubmission: {
          id: 'queue-1', clientUserMessageId: params.clientUserMessageId, input: params.input, responsesapiClientMetadata: null,
        } } });
        return;
      }
      send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
    };
    const parseFrames = () => {
      while (buffer.length >= 2) {
        const first = buffer[0];
        const second = buffer[1];
        const fin = !!(first & 0x80);
        const opcode = first & 0x0f;
        const masked = !!(second & 0x80);
        let length = second & 0x7f;
        let offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
        if (masked) offset += 4;
        if (buffer.length < offset + length) return;
        let payload = buffer.subarray(offset, offset + length);
        if (masked) {
          const mask = buffer.subarray(offset - 4, offset);
          payload = Buffer.from(payload);
          for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
        }
        buffer = buffer.subarray(offset + length);
        if (opcode === 0x8) { socket.end(); return; }
        if (opcode === 0x9) { socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); continue; }
        if (opcode === 0x1) { fragments = [payload]; }
        else if (opcode === 0x0 && fragments.length) fragments.push(payload);
        else continue;
        if (!fin) continue;
        const text = Buffer.concat(fragments).toString('utf8');
        fragments = [];
        try { handleMessage(JSON.parse(text)); } catch {}
      }
    };
    socket.on('data', chunk => {
      if (!upgraded) {
        head = Buffer.concat([head, chunk]);
        const split = head.indexOf('\r\n\r\n');
        if (split < 0) return;
        const request = head.subarray(0, split).toString('utf8');
        const key = /sec-websocket-key:\s*(.+)/i.exec(request)?.[1]?.trim() || '';
        const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
        upgraded = true;
        const rest = head.subarray(split + 4);
        if (rest.length) { buffer = Buffer.concat([buffer, rest]); parseFrames(); }
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      parseFrames();
    });
  });
  await new Promise(resolve => server.listen(socketPath, resolve));
  return {
    socketPath,
    requests,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }),
  };
}

test('Codex discovery, selection, activity and queue injection use loaded daemon threads', { skip: platform === 'win32' }, async () => {
  const directory = await mkdtemp('/tmp/anmerko-codex-test-');
  const state = {
    threads: [
      {
        id: 'thread-1', cwd: '/repo', name: 'Codex task', preview: 'Fix the bug', ephemeral: false,
        status: { type: 'active', activeFlags: ['waitingOnApproval'] }, updatedAt: 200,
        path: join(directory, 'thread-1.jsonl'),
      },
      {
        id: 'helper', cwd: '/repo', preview: 'Title helper', ephemeral: true,
        status: { type: 'idle' }, updatedAt: 300,
      },
      {
        id: 'old', cwd: '/repo', preview: 'Old task', ephemeral: false,
        status: { type: 'notLoaded' }, updatedAt: 100,
      },
    ],
  };
  const server = await mockCodexServer(directory, state);
  try {
    const sessions = await discoverCodexSessions({ socketPath: server.socketPath });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, 'thread-1');
    assert.equal(sessions[0].name, 'Codex task');
    assert.equal(sessions[0].cwd, '/repo');
    assert.equal(codexActivityState(sessions[0]), 'needs-input');
    assert.equal(sessions[0].waitingFor, 'permission prompt');
    assert.equal(chooseCodexSession(sessions, 'codex task').sessionId, 'thread-1');
    assert.equal(chooseCodexSession(sessions, 'thread-1').sessionId, 'thread-1');
    assert.equal(chooseCodexSession(sessions, undefined, '/repo').sessionId, 'thread-1');
    await injectCodexPrompt(sessions[0], 'Review this page.', { socketPath: server.socketPath });
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].threadId, 'thread-1');
    assert.deepEqual(server.requests[0].input, [{ type: 'text', text: 'Review this page.', text_elements: [] }]);
    assert.ok(server.requests[0].clientUserMessageId);
    state.threads[0].status = { type: 'active', activeFlags: [] };
    assert.equal(codexActivityState((await discoverCodexSessions({ socketPath: server.socketPath }))[0]), 'working');
    state.threads[0].status = { type: 'idle', activeFlags: [] };
    assert.equal(codexActivityState((await discoverCodexSessions({ socketPath: server.socketPath }))[0]), 'finished');
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex rollout normalization reads response items and skips mirrors, injected context and tool outputs', () => {
  const messages = [
    codexTranscriptMessages({ type: 'session_meta', payload: { id: 'thread-1' } }, 0),
    codexTranscriptMessages({ type: 'response_item', timestamp: '2026-12-26T10:00:00.000Z', payload: {
      type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: 'Fix the page.' }],
    } }, 1),
  ].flat();
  assert.deepEqual(messages, [{ id: 'u1:1', role: 'user', kind: 'text', timestamp: '2026-12-26T10:00:00.000Z', text: 'Fix the page.' }]);
  assert.deepEqual(codexTranscriptMessages({ type: 'response_item', payload: {
    type: 'message', id: 'injected', role: 'user', content: [{ type: 'input_text', text: '<environment_context>secret</environment_context>' }],
  } }), []);
  assert.deepEqual(codexTranscriptMessages({ type: 'response_item', payload: {
    type: 'message', id: 'dev', role: 'developer', content: [{ type: 'input_text', text: 'Developer prompt' }],
  } }), []);
  assert.deepEqual(codexTranscriptMessages({ type: 'event_msg', payload: { type: 'user_message', message: 'Fix the page.' } }), []);
  assert.deepEqual(codexTranscriptMessages({ type: 'response_item', payload: {
    type: 'function_call_output', call_id: 'call-1', output: 'raw output',
  } }), []);
  const tool = codexTranscriptMessages({ type: 'response_item', payload: {
    type: 'function_call', id: 'call-1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'pnpm exec tsc --noEmit'], description: 'Type-check' }),
  } });
  assert.deepEqual(tool, [{
    id: 'call-1:0', role: 'assistant', kind: 'tool', timestamp: undefined, toolName: 'Bash',
    summary: 'Type-check', input: JSON.stringify({ command: 'pnpm exec tsc --noEmit', description: 'Type-check' }),
  }]);
});

test('bridge serves Codex health, transcript chunks and queue send', { skip: platform === 'win32' }, async () => {
  const directory = await mkdtemp('/tmp/anmerko-codex-bridge-test-');
  const transcript = join(directory, 'thread-1.jsonl');
  await writeFile(transcript, [
    JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1', cwd: directory } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-26T10:00:00.000Z', payload: { type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: 'Inspect the layout.' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', id: 'a1', role: 'assistant', content: [{ type: 'output_text', text: 'Updated **layout**.' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', id: 'c1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'], description: 'List files' }) } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Inspect the layout.' } }),
  ].join('\n') + '\n');
  const state = {
    threads: [{
      id: 'thread-1', cwd: directory, name: 'Layout task', preview: 'Inspect the layout.', ephemeral: false,
      status: { type: 'idle', activeFlags: [] }, updatedAt: 100, path: transcript,
    }],
  };
  const codex = await mockCodexServer(directory, state);
  const bridge = createBridgeServer({ token: 'bridge-token-1234', provider: 'codex', codexSocket: codex.socketPath });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const { port } = bridge.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: 'Bearer bridge-token-1234' } });
    const healthPayload = await health.json();
    assert.equal(health.status, 200);
    assert.equal(healthPayload.session.name, 'Layout task');
    assert.equal(healthPayload.session.provider, 'codex');
    assert.equal(healthPayload.session.state, 'finished');
    const firstResponse = await fetch(`http://127.0.0.1:${port}/transcript?after=0`, { headers: { authorization: 'Bearer bridge-token-1234' } });
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    assert.equal(first.session.provider, 'codex');
    assert.deepEqual(first.messages.map(message => [message.role, message.kind, message.text || message.toolName]), [
      ['user', 'text', 'Inspect the layout.'],
      ['assistant', 'text', 'Updated **layout**.'],
      ['assistant', 'tool', 'Bash'],
    ]);
    await writeFile(transcript, `${JSON.stringify({ type: 'response_item', payload: { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'Now check mobile.' }] } })}\n`, { flag: 'a' });
    const second = await (await fetch(`http://127.0.0.1:${port}/transcript?after=${first.cursor}&session=thread-1`, {
      headers: { authorization: 'Bearer bridge-token-1234' },
    })).json();
    assert.deepEqual(second.messages.map(message => message.text), ['Now check mobile.']);
    const sendResponse = await fetch(`http://127.0.0.1:${port}/send`, {
      method: 'POST',
      headers: { authorization: 'Bearer bridge-token-1234', 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Review this page.' }),
    });
    assert.equal(sendResponse.status, 200);
    assert.equal(codex.requests.at(-1).input[0].text, 'Review this page.');
    state.threads[0].status = { type: 'active', activeFlags: ['waitingOnUserInput'] };
    const waiting = await (await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: 'Bearer bridge-token-1234' } })).json();
    assert.equal(waiting.session.state, 'needs-input');
  } finally {
    await new Promise(resolve => { bridge.close(resolve); bridge.closeAllConnections?.(); });
    await codex.close();
    await rm(directory, { recursive: true, force: true });
  }
});
