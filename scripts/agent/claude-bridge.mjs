#!/usr/bin/env node
// Localhost relay between the anmerko extension and a running Claude Code CLI
// session. Claude Code publishes a per-session Unix socket and peer key under
// ~/.claude/sessions; this process reads the key and injects one user message.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_PORT = 4319;
const MAX_PROMPT_BYTES = 2_000_000;
const EXTENSION_ORIGIN = /^(?:chrome|moz|safari-web)-extension:\/\/[a-z0-9-]+$/i;

export function sessionsDirectory() {
  return process.env.ANMERKO_BRIDGE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions');
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function lastSeen(session) {
  return Number(session.statusUpdatedAt ?? session.updatedAt ?? session.startedAt) || 0;
}

export async function discoverSessions(directory = sessionsDirectory()) {
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const sessions = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    let data;
    try {
      data = JSON.parse(await readFile(join(directory, name), 'utf8'));
    } catch {
      continue;
    }
    if (!Number.isInteger(data?.pid) || typeof data.messagingSocketPath !== 'string'
      || !['interactive', 'bg'].includes(data.kind) || data.peerProtocol !== 1
      || !alive(data.pid)) continue;
    sessions.push(data);
  }
  return sessions.sort((a, b) => lastSeen(b) - lastSeen(a));
}

export function chooseSession(sessions, wanted) {
  if (wanted) {
    const query = wanted.toLowerCase();
    const exact = sessions.find(session => [String(session.pid), session.sessionId, session.name, session.cwd]
      .some(value => value?.toLowerCase() === query));
    if (exact) return exact;
    const partial = sessions.filter(session => typeof session.name === 'string' && session.name.toLowerCase().includes(query));
    const matches = partial.filter(session => session.name.toLowerCase().startsWith(query));
    const candidates = matches.length ? matches : partial;
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) throw new Error(`Session "${wanted}" is ambiguous: ${candidates.map(label).join(', ')}.`);
    throw new Error(`No Claude Code session matches "${wanted}". ${describeSessions(sessions)}`);
  }
  const cwd = process.cwd();
  const local = sessions.find(session => session.cwd === cwd);
  if (local) return local;
  if (sessions.length === 1) return sessions[0];
  if (!sessions.length) throw new Error('No running Claude Code CLI session was found. Start one and try again.');
  throw new Error(`Multiple Claude Code sessions are running. Restart the bridge with --session <name|id|pid> or run it from a session's working directory. ${describeSessions(sessions)}`);
}

function label(session) {
  return `${session.name || 'unnamed'} (pid ${session.pid}, ${session.cwd || 'unknown directory'})`;
}

function describeSessions(sessions) {
  return `Available sessions: ${sessions.map(label).join('; ')}.`;
}

export function publicSession(session) {
  return {
    name: session.name,
    sessionId: session.sessionId,
    cwd: session.cwd,
    status: session.status,
    pid: session.pid,
  };
}

async function sessionToken(session, directory) {
  const candidates = [];
  if (typeof session.messagingSocketPath === 'string') {
    const hash = createHash('sha256').update(session.messagingSocketPath).digest('hex');
    candidates.push(join(directory, `${session.pid}.${hash}.key`));
  }
  try {
    for (const name of await readdir(directory)) {
      if (name.startsWith(`${session.pid}.`) && name.endsWith('.key')) candidates.push(join(directory, name));
    }
  } catch {}
  for (const file of new Set(candidates)) {
    try {
      const key = JSON.parse(await readFile(file, 'utf8'));
      if (typeof key?.peerToken === 'string' && key.peerToken.length >= 16) return key.peerToken;
    } catch {}
  }
  throw new Error(`Could not read the messaging key for session ${label(session)}. Restart the Claude Code session and try again.`);
}

// The session socket accepts newline-delimited JSON: one auth frame, then the
// user frame. A bad token closes the connection immediately.
export async function injectPrompt(session, prompt, { directory = sessionsDirectory(), graceMs = 150 } = {}) {
  const token = await sessionToken(session, directory);
  return new Promise((resolve, reject) => {
    const socket = connect(session.messagingSocketPath);
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    const fallback = setTimeout(() => finish(new Error('Claude Code did not accept the prompt in time. Try again.')), 1_000);
    fallback.unref?.();
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ type: 'auth', token })}\n`);
      socket.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } })}\n`, error => {
        if (error) return finish(new Error(`Could not write the prompt: ${error.message}`));
        const timer = setTimeout(() => {
          clearTimeout(fallback);
          finish();
        }, graceMs);
        timer.unref?.();
      });
    });
    socket.once('error', error => finish(new Error(`Could not reach the Claude Code session: ${error.code || error.message}`)));
    socket.once('close', () => {
      if (!settled) finish(new Error('Claude Code closed the messaging socket before accepting the prompt. Is the session still running?'));
    });
  });
}

function sendJson(response, status, payload, origin) {
  const headers = {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  };
  if (origin && EXTENSION_ORIGIN.test(origin)) {
    headers['access-control-allow-origin'] = origin;
    headers.vary = 'origin';
  }
  response.writeHead(status, headers);
  response.end(JSON.stringify(payload));
}

function authorized(request, token) {
  const match = /^Bearer (.+)$/.exec(request.headers.authorization || '');
  if (!match) return false;
  const supplied = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_PROMPT_BYTES) throw new Error('The prompt is too large for the agent bridge.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Expected a JSON request body.');
  }
}

async function resolveTarget(wanted, directory) {
  const sessions = await discoverSessions(directory);
  return chooseSession(sessions, wanted);
}

export function createBridgeServer({ token, session, directory = sessionsDirectory() }) {
  return createServer(async (request, response) => {
    const origin = request.headers.origin;
    const localPort = request.socket.localPort;
    const host = request.headers.host;
    if (localPort !== undefined && host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) {
      sendJson(response, 403, { ok: false, error: 'Use the bridge URL exactly as printed.' }, origin);
      return;
    }
    if (origin && !EXTENSION_ORIGIN.test(origin)) {
      sendJson(response, 403, { ok: false, error: 'Only the anmerko extension may use this bridge.' }, origin);
      return;
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-origin': origin || '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '600',
        vary: 'origin',
      });
      response.end();
      return;
    }
    if (!authorized(request, token)) {
      sendJson(response, 401, { ok: false, error: 'The agent bridge token is incorrect.' }, origin);
      return;
    }
    const path = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    try {
      if (request.method === 'GET' && path === '/health') {
        sendJson(response, 200, { ok: true, session: publicSession(await resolveTarget(session, directory)) }, origin);
        return;
      }
      if (request.method === 'POST' && path === '/send') {
        if (!/^application\/json\b/i.test(request.headers['content-type'] || '')) {
          sendJson(response, 415, { ok: false, error: 'Send JSON with a content-type of application/json.' }, origin);
          return;
        }
        const body = await readJson(request);
        if (typeof body?.prompt !== 'string' || !body.prompt.trim()) {
          sendJson(response, 400, { ok: false, error: 'There is no prompt to send.' }, origin);
          return;
        }
        if (Buffer.byteLength(body.prompt) > MAX_PROMPT_BYTES) {
          sendJson(response, 413, { ok: false, error: 'The prompt is too large for the agent bridge.' }, origin);
          return;
        }
        const target = await resolveTarget(session, directory);
        await injectPrompt(target, body.prompt, { directory });
        sendJson(response, 200, { ok: true, session: publicSession(target) }, origin);
        return;
      }
      sendJson(response, 404, { ok: false, error: 'Unknown bridge endpoint.' }, origin);
    } catch (error) {
      sendJson(response, 502, { ok: false, error: error instanceof Error ? error.message : String(error) }, origin);
    }
  });
}

function validToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(value.trim());
}

async function loadToken(file) {
  if (validToken(process.env.ANMERKO_BRIDGE_TOKEN)) return process.env.ANMERKO_BRIDGE_TOKEN.trim();
  try {
    const stored = (await readFile(file, 'utf8')).trim();
    if (validToken(stored)) {
      await chmod(file, 0o600).catch(() => {});
      return stored;
    }
  } catch {}
  const token = randomBytes(24).toString('hex');
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  return token;
}

function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      session: { type: 'string' },
      'sessions-dir': { type: 'string' },
      'token-file': { type: 'string' },
    },
  });
  const port = Number(values.port ?? process.env.ANMERKO_BRIDGE_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Use a TCP port between 1 and 65535.');
  const directory = values['sessions-dir'] || sessionsDirectory();
  const tokenFile = values['token-file'] || process.env.ANMERKO_BRIDGE_TOKEN_FILE
    || join(homedir(), '.anmerko', 'bridge-token');
  const wanted = values.session ?? process.env.ANMERKO_BRIDGE_SESSION;
  return loadToken(tokenFile).then(token => {
    const server = createBridgeServer({ token, session: wanted, directory });
    server.listen(port, '127.0.0.1', async () => {
      console.log('anmerko agent bridge');
      console.log(`URL:   http://127.0.0.1:${port}`);
      console.log(`Token: ${token}`);
      console.log('Paste the URL and token into anmerko Settings → Agent Bridge.');
      try {
        const sessions = await discoverSessions(directory);
        console.log(`Session: ${label(chooseSession(sessions, wanted))}`);
      } catch (error) {
        console.log(`Waiting: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const stop = () => server.close(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
