import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chooseSession, createBridgeServer, discoverSessions, injectPrompt } from '../../scripts/agent/claude-bridge.mjs';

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
