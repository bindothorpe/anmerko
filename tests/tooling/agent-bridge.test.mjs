import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chooseSession, createBridgeServer, discoverSessions, injectPrompt, sessionActivityState, transcriptMessages } from '../../scripts/agent/claude-bridge.mjs';

const platform = process.platform === 'win32' ? 'win32' : 'unix';

async function fixture() {
  const directory = await mkdtemp('/tmp/anmerko-bridge-test-');
  const socketPath = join(directory, 'session.sock');
  const frames = [];
  const server = createServer(socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        frames.push(JSON.parse(buffer.slice(0, newline)));
        buffer = buffer.slice(newline + 1);
      }
    });
  });
  await new Promise(resolve => server.listen(socketPath, resolve));
  const session = {
    pid: process.pid,
    sessionId: '11111111-2222-3333-4444-555555555555',
    cwd: directory,
    kind: 'interactive',
    peerProtocol: 1,
    messagingSocketPath: socketPath,
    name: 'bridge-test',
  };
  await writeFile(join(directory, `${process.pid}.json`), JSON.stringify(session));
  const hash = createHash('sha256').update(socketPath).digest('hex');
  await writeFile(join(directory, `${process.pid}.${hash}.key`), JSON.stringify({ peerToken: 'a'.repeat(64) }));
  return {
    directory,
    session,
    frames,
    close: () => new Promise(resolve => server.close(resolve)),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

test('discovers only the live, compatible session and injects the documented frames', { skip: platform === 'win32' }, async () => {
  const f = await fixture();
  try {
    const sessions = await discoverSessions(f.directory);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, f.session.sessionId);
    const target = chooseSession(sessions, 'bridge-test');
    await injectPrompt(target, 'Review the homepage.', { directory: f.directory });
    assert.deepEqual(f.frames[0], { type: 'auth', token: 'a'.repeat(64) });
    assert.deepEqual(f.frames[1], {
      type: 'user',
      message: { role: 'user', content: 'Review the homepage.' },
    });
  } finally {
    await f.close();
    await f.cleanup();
  }
});

test('rejects an ambiguous session selection', async () => {
  const sessions = [
    { pid: 1, name: 'first', cwd: '/a' },
    { pid: 2, name: 'second', cwd: '/b' },
  ];
  assert.throws(() => chooseSession(sessions), /Multiple Claude Code sessions/);
  assert.throws(() => chooseSession(sessions, 'missing'), /No Claude Code session matches/);
});

test('bridge HTTP endpoint requires the token and forwards one prompt', { skip: platform === 'win32' }, async () => {
  const f = await fixture();
  const bridge = createBridgeServer({ token: 'bridge-token-1234', directory: f.directory });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const { port } = bridge.address();
  try {
    const unauthorized = await fetch(`http://127.0.0.1:${port}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Nope' }),
    });
    assert.equal(unauthorized.status, 401);
    const accepted = await fetch(`http://127.0.0.1:${port}/send`, {
      method: 'POST',
      headers: { authorization: 'Bearer bridge-token-1234', 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Review the pricing page.' }),
    });
    assert.equal(accepted.status, 200);
    const payload = await accepted.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.session.name, 'bridge-test');
    assert.equal(f.frames[1].message.content, 'Review the pricing page.');
  } finally {
    await new Promise(resolve => {
      bridge.close(resolve);
      bridge.closeAllConnections?.();
    });
    await f.close();
    await f.cleanup();
  }
});

test('normalizes transcript text and tool calls while skipping sidechains, synthetic and tool-result records', () => {
  const messages = transcriptMessages({
    type: 'assistant',
    uuid: 'assistant-1',
    timestamp: '2026-12-24T12:00:00.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Private reasoning' },
        { type: 'text', text: 'I will inspect the page.' },
        { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls -la', description: 'List files' } },
      ],
    },
  });
  assert.deepEqual(messages, [
    { id: 'assistant-1:2', role: 'assistant', kind: 'text', timestamp: '2026-12-24T12:00:00.000Z', text: 'I will inspect the page.' },
    {
      id: 'assistant-1:3', role: 'assistant', kind: 'tool', timestamp: '2026-12-24T12:00:00.000Z',
      toolName: 'Bash', summary: 'List files', input: JSON.stringify({ command: 'ls -la', description: 'List files' }, null, 2),
    },
  ]);
  assert.deepEqual(transcriptMessages({
    type: 'user', uuid: 'sidechain', isSidechain: true,
    message: { role: 'user', content: 'Subagent message' },
  }), []);
  assert.deepEqual(transcriptMessages({
    type: 'user', uuid: 'meta', isMeta: true,
    message: { role: 'user', content: [{ type: 'text', text: 'Synthetic skill prompt' }] },
  }), []);
  assert.deepEqual(transcriptMessages({
    type: 'user', uuid: 'result', toolUseResult: true,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'output' }] },
  }), []);
});

test('bridge streams transcript chunks for the selected session with cursor and reset handling', { skip: platform === 'win32' }, async () => {
  const f = await fixture();
  const projectsDir = join(f.directory, 'projects');
  const transcriptDir = join(projectsDir, f.session.cwd.replace(/[\\/]/g, '-'));
  const transcriptFile = join(transcriptDir, `${f.session.sessionId}.jsonl`);
  await mkdir(transcriptDir, { recursive: true });
  await writeFile(transcriptFile, [
    JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-24T12:00:00.000Z', message: { role: 'user', content: 'Review the page.' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } }),
  ].join('\n') + '\n');
  const bridge = createBridgeServer({ token: 'bridge-token-1234', directory: f.directory, projectsDir });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const { port } = bridge.address();
  try {
    const unauthorized = await fetch(`http://127.0.0.1:${port}/transcript`);
    assert.equal(unauthorized.status, 401);
    const firstResponse = await fetch(`http://127.0.0.1:${port}/transcript?after=0`, {
      headers: { authorization: 'Bearer bridge-token-1234' },
    });
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    assert.equal(first.ok, true);
    assert.equal(first.session.name, 'bridge-test');
    assert.equal(first.reset, false);
    assert.deepEqual(first.messages.map(message => [message.role, message.text]), [['user', 'Review the page.'], ['assistant', 'On it.']]);
    assert.ok(first.cursor > 0);

    const appended = `${JSON.stringify({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'Now check mobile.' } })}\n`;
    await writeFile(transcriptFile, appended, { flag: 'a' });
    const secondResponse = await fetch(`http://127.0.0.1:${port}/transcript?after=${first.cursor}&session=${f.session.sessionId}`, {
      headers: { authorization: 'Bearer bridge-token-1234' },
    });
    const second = await secondResponse.json();
    assert.equal(second.reset, false);
    assert.deepEqual(second.messages.map(message => message.text), ['Now check mobile.']);
    assert.ok(second.cursor > first.cursor);

    const otherSession = await fetch(`http://127.0.0.1:${port}/transcript?after=${second.cursor}&session=another-session`, {
      headers: { authorization: 'Bearer bridge-token-1234' },
    });
    const switched = await otherSession.json();
    assert.equal(switched.reset, true);
    assert.deepEqual(switched.messages.map(message => message.text), ['Review the page.', 'On it.', 'Now check mobile.']);
  } finally {
    await new Promise(resolve => {
      bridge.close(resolve);
      bridge.closeAllConnections?.();
    });
    await f.close();
    await f.cleanup();
  }
});

test('classifies working, needs-input, finished and idle session states', { skip: platform === 'win32' }, async () => {
  const f = await fixture();
  const projectsDir = join(f.directory, 'projects');
  const transcriptDir = join(projectsDir, f.session.cwd.replace(/[\\/]/g, '-'));
  const transcriptFile = join(transcriptDir, `${f.session.sessionId}.jsonl`);
  await mkdir(transcriptDir, { recursive: true });
  const session = { ...f.session, status: 'idle' };
  try {
    assert.equal(await sessionActivityState({ ...session, status: 'busy' }, { projectsDir }), 'working');
    assert.equal(await sessionActivityState({ ...session, status: 'waiting', waitingFor: 'permission prompt' }, { projectsDir }), 'needs-input');
    assert.equal(await sessionActivityState(session, { projectsDir }), 'idle');
    await writeFile(transcriptFile, [
      JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Do the task.' } }),
      JSON.stringify({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } }),
      JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1000 }),
      JSON.stringify({ type: 'cost-state' }),
    ].join('\n') + '\n');
    assert.equal(await sessionActivityState(session, { projectsDir }), 'finished');
    await writeFile(transcriptFile, `${JSON.stringify({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'Next task.' } })}\n`, { flag: 'a' });
    assert.equal(await sessionActivityState(session, { projectsDir }), 'idle');
  } finally {
    await f.close();
    await f.cleanup();
  }
});
