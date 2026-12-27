#!/usr/bin/env node
// Localhost relay between the Anmerko+ extension and a running Claude Code or
// Codex CLI session. Claude Code uses its per-session Unix socket and peer key
// under ~/.claude/sessions; Codex uses its local app-server daemon control
// socket and rollout JSONL transcripts under $CODEX_HOME.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  chooseCodexSession,
  codexActivityState,
  codexSessionLabel,
  codexSocketPath,
  codexTranscriptMessages,
  discoverCodexSessions,
  injectCodexPrompt,
  resolveCodexTranscriptPath,
} from './codex-provider.mjs';

const DEFAULT_PORT = 4319;
const MAX_PROMPT_BYTES = 2_000_000;
const MAX_CHAT_TEXT = 20_000;
const MAX_TOOL_INPUT = 32_000;
const MAX_TRANSCRIPT_CHUNK = 4_000_000;
const EXTENSION_ORIGIN = /^(?:chrome|moz|safari-web)-extension:\/\/[a-z0-9-]+$/i;

export function sessionsDirectory() {
  return process.env.ANMERKO_BRIDGE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions');
}

export function projectsDirectory() {
  return process.env.ANMERKO_BRIDGE_PROJECTS_DIR || join(homedir(), '.claude', 'projects');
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

export function publicSession(session, state) {
  const result = {
    name: session.name,
    sessionId: session.sessionId,
    cwd: session.cwd,
    status: session.status,
    pid: session.pid,
  };
  if (typeof session.waitingFor === 'string' && session.waitingFor) result.waitingFor = clipText(session.waitingFor, 120);
  if (Number.isFinite(session.statusUpdatedAt)) result.statusUpdatedAt = session.statusUpdatedAt;
  if (typeof session.provider === 'string' && session.provider) result.provider = session.provider;
  if (state) result.state = state;
  return result;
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

function clipText(value, max) {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function toolSummary(input) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.description === 'string' && input.description.trim()) return clipText(input.description.trim(), 200);
  for (const key of ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'query', 'url']) {
    if (typeof input[key] === 'string' && input[key].trim()) return clipText(input[key].trim().split('\n')[0], 200);
  }
  return clipText(Object.keys(input).join(', '), 120);
}

// Claude Code's transcript format is private and can change between releases.
// Keep this adapter deliberately small: render conversation text and tool calls,
// skip sidechain, synthetic and raw tool-result records, and tolerate new fields.
export function transcriptMessages(entry, index = 0) {
  const messages = [];
  if (!entry || entry.isSidechain) return messages;
  if (entry.type !== 'user' && entry.type !== 'assistant') return messages;
  const message = entry.message;
  if (!message || typeof message !== 'object') return messages;
  const baseId = typeof entry.uuid === 'string' && entry.uuid ? entry.uuid : `line-${index}`;
  const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
  const push = (blockIndex, fields) => messages.push({
    id: `${baseId}:${blockIndex}`,
    role: entry.type,
    kind: 'text',
    timestamp,
    ...fields,
  });
  const content = message.content;
  if (typeof content === 'string') {
    const text = clipText(content.trim(), MAX_CHAT_TEXT);
    if (text) push(0, { text });
    return messages;
  }
  if (!Array.isArray(content)) return messages;
  if (entry.type === 'user' && (entry.isMeta || entry.toolUseResult)) return messages;
  content.forEach((block, blockIndex) => {
    if (!block || typeof block !== 'object') return;
    if (entry.type === 'user') {
      if (block.type !== 'text' || typeof block.text !== 'string') return;
      const text = clipText(block.text.trim(), MAX_CHAT_TEXT);
      if (text) push(blockIndex + 1, { text });
      return;
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      const text = clipText(block.text.trim(), MAX_CHAT_TEXT);
      if (text) push(blockIndex + 1, { text });
      return;
    }
    if (block.type === 'tool_use') {
      const input = block.input && typeof block.input === 'object' ? block.input : {};
      let serialized = '';
      try { serialized = JSON.stringify(input, null, 2) || ''; } catch { serialized = ''; }
      messages.push({
        id: `${baseId}:${blockIndex + 1}`,
        role: 'assistant',
        kind: 'tool',
        timestamp,
        toolName: typeof block.name === 'string' && block.name ? block.name : 'Tool',
        summary: toolSummary(input),
        input: clipText(serialized, MAX_TOOL_INPUT),
      });
    }
  });
  return messages;
}

export async function resolveTranscriptPath(session, projectsDir = projectsDirectory()) {
  if (typeof session?.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(session.sessionId)) return null;
  const filename = `${session.sessionId}.jsonl`;
  const candidates = [];
  if (typeof session.cwd === 'string' && session.cwd) {
    candidates.push(join(projectsDir, session.cwd.replace(/[\\/]/g, '-'), filename));
  }
  try {
    for (const entry of await readdir(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(projectsDir, entry.name, filename);
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  } catch {
    return null;
  }
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {}
  }
  return null;
}

export async function readTranscriptChunk(file, after = 0, normalize = transcriptMessages) {
  const info = await stat(file);
  let offset = Number.isSafeInteger(after) && after >= 0 ? after : 0;
  let reset = false;
  if (offset > info.size) { offset = 0; reset = true; }
  if (offset === info.size) return { messages: [], cursor: offset, reset };

  const handle = await open(file, 'r');
  try {
    let length = Math.min(info.size - offset, MAX_TRANSCRIPT_CHUNK);
    let buffer;
    let end = -1;
    for (;;) {
      buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      end = buffer.lastIndexOf(10, bytesRead - 1);
      if (end >= 0 || offset + length >= info.size || length >= 64_000_000) break;
      length = Math.min(info.size - offset, length * 2);
    }
    if (end < 0) return { messages: [], cursor: offset, reset };
    const messages = [];
    const lines = buffer.subarray(0, end).toString('utf8').split('\n');
    lines.forEach((line, index) => {
      if (!line.trim()) return;
      try {
        messages.push(...normalize(JSON.parse(line), index));
      } catch {}
    });
    return { messages, cursor: offset + end + 1, reset };
  } finally {
    await handle.close();
  }
}

async function lastTurnCompleted(file) {
  const info = await stat(file);
  if (!info.size) return null;
  const start = Math.max(0, info.size - 131_072);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline >= 0 ? text.slice(newline + 1) : '';
    }
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!entry || entry.isSidechain) continue;
      if (entry.type === 'user') {
        if (entry.isMeta || entry.toolUseResult) continue;
        const content = entry.message?.content;
        const hasText = typeof content === 'string'
          ? !!content.trim()
          : Array.isArray(content) && content.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim());
        if (hasText) return false;
        continue;
      }
      if (entry.type === 'assistant') {
        const stop = entry.message?.stop_reason;
        return stop === 'end_turn' || stop === 'stop_sequence';
      }
      if (entry.type === 'system' && entry.subtype === 'turn_duration') return true;
    }
    return null;
  } finally {
    await handle.close();
  }
}

// Session activity comes from Claude Code's private live-session registry and
// transcript turn markers; tolerate missing fields and new status values.
export async function sessionActivityState(session, { projectsDir = projectsDirectory() } = {}) {
  const status = typeof session?.status === 'string' ? session.status : '';
  if (status === 'busy') return 'working';
  if (status === 'waiting') return 'needs-input';
  if (status !== 'idle' && status !== 'shell') return 'unknown';
  const file = await resolveTranscriptPath(session, projectsDir);
  if (!file) return 'idle';
  try {
    const completed = await lastTurnCompleted(file);
    return completed === true ? 'finished' : 'idle';
  } catch {
    return 'idle';
  }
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

async function resolveTarget(wanted, directory, provider = 'claude', codexSocket) {
  if (provider === 'codex') {
    const sessions = await discoverCodexSessions({ socketPath: codexSocket || codexSocketPath() });
    return chooseCodexSession(sessions, wanted);
  }
  const sessions = await discoverSessions(directory);
  return chooseSession(sessions, wanted);
}

export function createBridgeServer({
  token,
  session,
  directory = sessionsDirectory(),
  projectsDir = projectsDirectory(),
  provider = 'claude',
  codexSocket,
}) {
  if (provider !== 'claude' && provider !== 'codex') throw new Error('Unsupported agent bridge provider.');
  const isCodex = provider === 'codex';
  const targetFor = wanted => resolveTarget(wanted, directory, provider, codexSocket);
  const stateFor = target => (isCodex ? codexActivityState(target) : sessionActivityState(target, { projectsDir }));
  const transcriptFor = target => (isCodex ? resolveCodexTranscriptPath(target) : resolveTranscriptPath(target, projectsDir));
  const sendPrompt = (target, prompt) => (isCodex
    ? injectCodexPrompt(target, prompt, { socketPath: codexSocket || codexSocketPath() })
    : injectPrompt(target, prompt, { directory }));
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
        const target = await targetFor(session);
        const state = await stateFor(target);
        sendJson(response, 200, { ok: true, session: publicSession(target, state) }, origin);
        return;
      }
      if (request.method === 'GET' && path === '/transcript') {
        const target = await targetFor(session);
        const state = await stateFor(target);
        const requestedAfter = Number(new URL(request.url || '/', 'http://127.0.0.1').searchParams.get('after') ?? '0');
        const requestedSession = new URL(request.url || '/', 'http://127.0.0.1').searchParams.get('session') || '';
        const switched = !!requestedSession && requestedSession !== target.sessionId;
        const after = switched || !Number.isSafeInteger(requestedAfter) || requestedAfter < 0 ? 0 : requestedAfter;
        const file = await transcriptFor(target);
        if (!file) {
          sendJson(response, 404, { ok: false, error: `No chat transcript was found for this ${isCodex ? 'Codex' : 'Claude Code'} session yet. Send a prompt in the terminal first.` }, origin);
          return;
        }
        const chunk = await readTranscriptChunk(file, after, isCodex ? codexTranscriptMessages : transcriptMessages);
        sendJson(response, 200, {
          ok: true,
          session: publicSession(target, state),
          cursor: chunk.cursor,
          reset: chunk.reset || switched,
          messages: chunk.messages,
        }, origin);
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
        const target = await targetFor(session);
        await sendPrompt(target, body.prompt);
        sendJson(response, 200, { ok: true, session: publicSession(target, isCodex ? codexActivityState(target) : undefined) }, origin);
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
      provider: { type: 'string' },
      session: { type: 'string' },
      'sessions-dir': { type: 'string' },
      'token-file': { type: 'string' },
    },
  });
  const provider = values.provider ?? process.env.ANMERKO_BRIDGE_PROVIDER ?? 'claude';
  if (provider !== 'claude' && provider !== 'codex') throw new Error('Use --provider claude or --provider codex.');
  const port = Number(values.port ?? process.env.ANMERKO_BRIDGE_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Use a TCP port between 1 and 65535.');
  const directory = values['sessions-dir'] || sessionsDirectory();
  const tokenFile = values['token-file'] || process.env.ANMERKO_BRIDGE_TOKEN_FILE
    || join(homedir(), '.anmerko', 'bridge-token');
  const wanted = values.session ?? process.env.ANMERKO_BRIDGE_SESSION;
  return loadToken(tokenFile).then(token => {
    const server = createBridgeServer({ token, session: wanted, directory, provider });
    server.listen(port, '127.0.0.1', async () => {
      console.log('anmerko agent bridge');
      console.log(`URL:   http://127.0.0.1:${port}`);
      console.log(`Token: ${token}`);
      console.log(`Provider: ${provider === 'codex' ? 'Codex' : 'Claude Code'}`);
      console.log('Paste the URL and token into anmerko Settings → Agent Bridge.');
      try {
        if (provider === 'codex') {
          const sessions = await discoverCodexSessions();
          console.log(`Session: ${codexSessionLabel(chooseCodexSession(sessions, wanted))}`);
        } else {
          const sessions = await discoverSessions(directory);
          console.log(`Session: ${label(chooseSession(sessions, wanted))}`);
        }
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
