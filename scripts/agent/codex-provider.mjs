// Codex CLI adapter for the anmerko bridge. Recent Codex TUIs run their
// threads on a shared local app-server daemon; we reach it over WebSocket on
// its Unix control socket and read append-only rollout JSONL transcripts.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_CHAT_TEXT = 20_000;
const MAX_TOOL_INPUT = 32_000;
const CLIENT_INFO = { name: 'anmerko', title: 'Anmerko+', version: '0.6.0' };

export function codexHomeDir() {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

export function codexSocketPath() {
  return process.env.ANMERKO_CODEX_SOCKET || join(codexHomeDir(), 'app-server-control', 'app-server-control.sock');
}

function clipText(value, max) {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function socketError(error, path) {
  const detail = error?.code || error?.message || 'unknown error';
  if (detail === 'ENOENT' || detail === 'ECONNREFUSED') {
    return new Error(`Could not reach the Codex app-server daemon at ${path}. Start Codex CLI (0.163 or later), or run "codex app-server daemon start".`);
  }
  return new Error(`Codex app-server connection failed: ${detail}`);
}

function encodeFrame(opcode, payload, masked) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, (masked ? 0x80 : 0) | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = (masked ? 0x80 : 0) | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = (masked ? 0x80 : 0) | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  if (!masked) return Buffer.concat([header, payload]);
  const mask = randomBytes(4);
  const maskedPayload = Buffer.alloc(length);
  for (let index = 0; index < length; index++) maskedPayload[index] = payload[index] ^ mask[index % 4];
  return Buffer.concat([header, mask, maskedPayload]);
}

class CodexWebSocket {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentsActive = false;
    this.userAgent = '';
    socket.on('data', chunk => this.onData(chunk));
    socket.on('close', () => this.failPending(new Error('Codex app-server closed the connection.')));
    socket.on('error', error => this.failPending(socketError(error, socket.remoteAddress || 'control socket')));
  }

  static connect(path, timeoutMs = 5_000) {
    return new Promise((resolve, reject) => {
      const socket = connect({ path });
      const key = randomBytes(16).toString('base64');
      let head = Buffer.alloc(0);
      let connected = false;
      const timer = setTimeout(() => {
        socket.destroy();
        if (!connected) reject(new Error(`Timed out connecting to Codex app-server at ${path}.`));
      }, timeoutMs);
      timer.unref?.();
      const fail = error => {
        clearTimeout(timer);
        if (!connected) reject(socketError(error, path));
      };
      socket.once('connect', () => {
        socket.write([
          'GET / HTTP/1.1',
          'Host: localhost',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '', '',
        ].join('\r\n'));
      });
      socket.on('error', fail);
      socket.once('close', () => { if (!connected) fail({ code: 'ECONNREFUSED' }); });
      socket.on('data', chunk => {
        if (connected) return;
        head = Buffer.concat([head, chunk]);
        const split = head.indexOf('\r\n\r\n');
        if (split < 0) return;
        const response = head.subarray(0, split).toString('utf8');
        if (!/^HTTP\/1\.1 101\b/.test(response)) {
          socket.destroy();
          clearTimeout(timer);
          reject(new Error('Codex app-server did not accept the WebSocket upgrade.'));
          return;
        }
        const expected = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        const accept = response.split('\r\n').slice(1)
          .map(line => line.split(':')).find(([name]) => name.trim().toLowerCase() === 'sec-websocket-accept')?.[1]?.trim();
        if (accept !== expected) {
          socket.destroy();
          clearTimeout(timer);
          reject(new Error('Codex app-server returned an invalid WebSocket handshake.'));
          return;
        }
        clearTimeout(timer);
        connected = true;
        const client = new CodexWebSocket(socket);
        resolve(client);
        const rest = head.subarray(split + 4);
        if (rest.length) client.onData(rest);
      });
    });
  }

  sendFrame(opcode, payload, masked = true) {
    if (!this.closed) this.socket.write(encodeFrame(opcode, payload, masked));
  }

  sendJson(message) {
    this.sendFrame(0x1, Buffer.from(JSON.stringify(message)), true);
  }

  request(method, params = {}, timeoutMs = 10_000) {
    if (this.closed) return Promise.reject(new Error('Codex app-server connection is closed.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request "${method}" timed out.`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.sendJson({ method, id, params });
    });
  }

  notify(method, params = {}) {
    this.sendJson({ method, params });
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = !!(first & 0x80);
      const opcode = first & 0x0f;
      const masked = !!(second & 0x80);
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (this.buffer.length < offset + length) return;
      let payload = this.buffer.subarray(offset, offset + length);
      if (masked) {
        const mask = this.buffer.subarray(offset - 4, offset);
        payload = Buffer.from(payload);
        for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
      }
      this.buffer = this.buffer.subarray(offset + length);
      this.onFrame(fin, opcode, payload);
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x8) {
      this.sendFrame(0x8, Buffer.alloc(0), true);
      this.close();
      return;
    }
    if (opcode === 0x9) { this.sendFrame(0xA, payload, true); return; }
    if (opcode === 0xA) return;
    if (opcode === 0x1) {
      this.fragmentsActive = true;
      this.fragmentOpcode = 0x1;
      this.fragments = [payload];
    } else if (opcode === 0x0 && this.fragmentsActive) {
      this.fragments.push(payload);
    } else {
      return;
    }
    if (!fin) return;
    const text = Buffer.concat(this.fragments).toString('utf8');
    this.fragments = [];
    this.fragmentsActive = false;
    if (this.fragmentOpcode !== 0x1) return;
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (message && message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        const errorMessage = typeof message.error.message === 'string' ? message.error.message : 'Codex app-server request failed.';
        pending.reject(new Error(message.error.code ? `${errorMessage} (code ${message.error.code})` : errorMessage));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  failPending(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.failPending(new Error('Codex app-server connection closed.'));
    try { this.sendFrame(0x8, Buffer.alloc(0), true); } catch {}
    this.socket.end();
    this.socket.destroy();
  }
}

async function withCodexClient(socketPath, operation) {
  const client = await CodexWebSocket.connect(socketPath);
  try {
    const init = await client.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: { experimentalApi: true },
    });
    client.userAgent = typeof init?.userAgent === 'string' ? init.userAgent : '';
    client.notify('initialized', {});
    return await operation(client);
  } finally {
    client.close();
  }
}

function threadActivity(thread) {
  const status = thread?.status;
  if (!status || typeof status !== 'object') return { status: 'idle', state: 'unknown', waitingFor: undefined };
  if (status.type === 'active') {
    const flags = Array.isArray(status.activeFlags) ? status.activeFlags : [];
    if (flags.includes('waitingOnApproval')) return { status: 'waiting', state: 'needs-input', waitingFor: 'permission prompt' };
    if (flags.includes('waitingOnUserInput')) return { status: 'waiting', state: 'needs-input', waitingFor: 'input needed' };
    return { status: 'busy', state: 'working', waitingFor: undefined };
  }
  if (status.type === 'idle') {
    const active = typeof thread.preview === 'string' && thread.preview.trim().length > 0;
    return { status: 'idle', state: active ? 'finished' : 'idle', waitingFor: undefined };
  }
  if (status.type === 'systemError') return { status: 'idle', state: 'unknown', waitingFor: undefined };
  return { status: 'idle', state: 'unknown', waitingFor: undefined };
}

function threadToSession(thread) {
  const activity = threadActivity(thread);
  const preview = typeof thread.preview === 'string' ? thread.preview.trim() : '';
  const name = typeof thread.name === 'string' && thread.name.trim()
    ? thread.name.trim()
    : preview ? clipText(preview.split('\n')[0], 80) : 'Codex';
  return {
    provider: 'codex',
    sessionId: thread.id,
    cwd: typeof thread.cwd === 'string' ? thread.cwd : '',
    name,
    status: activity.status,
    waitingFor: activity.waitingFor,
    kind: 'interactive',
    peerProtocol: 1,
    updatedAt: thread.updatedAt ?? thread.recencyAt ?? thread.createdAt,
    statusUpdatedAt: thread.updatedAt ?? thread.recencyAt,
    transcriptPath: typeof thread.path === 'string' ? thread.path : '',
    _codex: { state: activity.state, rawStatus: thread.status, ephemeral: thread.ephemeral === true },
  };
}

export async function discoverCodexSessions({ socketPath = codexSocketPath() } = {}) {
  return withCodexClient(socketPath, async client => {
    const result = await client.request('thread/list', { limit: 100 });
    const threads = Array.isArray(result?.data) ? result.data : [];
    return threads
      .filter(thread => thread && typeof thread.id === 'string' && thread.ephemeral !== true
        && thread.status?.type !== 'notLoaded')
      .map(threadToSession)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  });
}

export function codexSessionLabel(session) {
  return `${session.name || 'Codex'} (${session.sessionId}, ${session.cwd || 'unknown directory'})`;
}

export function chooseCodexSession(sessions, wanted, cwd = process.cwd()) {
  if (wanted) {
    const query = wanted.toLowerCase();
    const exact = sessions.find(session => [session.sessionId, session.name, session.cwd]
      .some(value => value?.toLowerCase() === query));
    if (exact) return exact;
    const partial = sessions.filter(session => typeof session.name === 'string' && session.name.toLowerCase().includes(query));
    const matches = partial.filter(session => session.name.toLowerCase().startsWith(query));
    const candidates = matches.length ? matches : partial;
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) throw new Error(`Session "${wanted}" is ambiguous: ${candidates.map(codexSessionLabel).join(', ')}.`);
    throw new Error(`No loaded Codex session matches "${wanted}". ${describeCodexSessions(sessions)}`);
  }
  const local = sessions.find(session => session.cwd === cwd);
  if (local) return local;
  if (sessions.length === 1) return sessions[0];
  if (!sessions.length) throw new Error('No loaded Codex CLI session was found. Start Codex CLI (0.163 or later) in your project and try again.');
  throw new Error(`Multiple Codex sessions are loaded. Restart the bridge with --session <name|id|path> or run it from a session's working directory. ${describeCodexSessions(sessions)}`);
}

function describeCodexSessions(sessions) {
  return `Available sessions: ${sessions.map(codexSessionLabel).join('; ')}.`;
}

export function codexActivityState(session) {
  return session?._codex?.state || 'unknown';
}

export async function injectCodexPrompt(session, prompt, { socketPath = codexSocketPath() } = {}) {
  return withCodexClient(socketPath, async client => {
    const result = await client.request('thread/queue/add', {
      threadId: session.sessionId,
      clientUserMessageId: randomUUID(),
      input: [{ type: 'text', text: prompt, text_elements: [] }],
    }, 15_000);
    return result?.queuedSubmission ?? result;
  });
}

async function findRolloutFile(directory, sessionId) {
  if (!sessionId) return null;
  const stack = [directory];
  const matches = [];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl') && entry.name.includes(sessionId)) matches.push(full);
    }
  }
  for (const candidate of matches) {
    try { if ((await stat(candidate)).isFile()) return candidate; } catch {}
  }
  return null;
}

export async function resolveCodexTranscriptPath(session, codexHome = codexHomeDir()) {
  if (typeof session?.transcriptPath === 'string' && session.transcriptPath) {
    try { if ((await stat(session.transcriptPath)).isFile()) return session.transcriptPath; } catch {}
  }
  return findRolloutFile(join(codexHome, 'sessions'), session?.sessionId);
}

function isInjectedCodexText(text) {
  return /^<(?:environment_context|user_instructions|system-reminder|permissions|skills|multi_agent|environment_details|turn_aborted)\b/i.test(text.trimStart());
}

function codexCommand(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  if (command.length >= 3 && /(?:^|\/)(?:ba|z|da)?sh$/.test(String(command[0])) && /^-[lc]+$/.test(String(command[1]))) {
    return command.slice(2).join(' ');
  }
  return command.map(value => String(value)).join(' ');
}

function codexToolInput(payload) {
  const name = typeof payload.name === 'string' ? payload.name : 'Tool';
  const raw = payload.arguments ?? payload.input ?? '';
  let parsed = null;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch {}
  } else if (raw && typeof raw === 'object') parsed = raw;
  if (name === 'shell' || name === 'local_shell') {
    const command = codexCommand(parsed?.command ?? parsed?.cmd ?? parsed?.script);
    if (command) {
      const description = typeof parsed?.description === 'string' ? parsed.description : '';
      const input = JSON.stringify({ command, ...(description ? { description } : {}) });
      return { toolName: 'Bash', input: clipText(input, MAX_TOOL_INPUT), summary: clipText(description || command.split('\n')[0], 200) };
    }
  }
  if (name === 'apply_patch') {
    const patch = typeof raw === 'string' ? raw : '';
    const match = patch.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m);
    const summary = match ? clipText(match[1].trim(), 200) : 'apply_patch';
    return { toolName: 'apply_patch', input: clipText(patch, MAX_TOOL_INPUT), summary };
  }
  let serialized = typeof raw === 'string' ? raw : '';
  if (raw && typeof raw === 'object') {
    try { serialized = JSON.stringify(raw, null, 2); } catch {}
  }
  let summary = '';
  if (parsed && typeof parsed === 'object') {
    if (typeof parsed.description === 'string' && parsed.description.trim()) summary = parsed.description.trim();
    else for (const key of ['file_path', 'path', 'command', 'cmd', 'pattern', 'query', 'url']) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) { summary = parsed[key].trim().split('\n')[0]; break; }
    }
  }
  return { toolName: name, input: clipText(serialized, MAX_TOOL_INPUT), summary: clipText(summary, 200) };
}

// Codex rollout JSONL is private and versioned; normalize response items only
// so event_msg mirrors cannot duplicate messages.
export function codexTranscriptMessages(entry, index = 0) {
  const messages = [];
  if (!entry || entry.type !== 'response_item' || !entry.payload || typeof entry.payload !== 'object') return messages;
  const payload = entry.payload;
  const baseId = typeof payload.id === 'string' && payload.id ? payload.id : `line-${index}`;
  const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
  if (payload.type === 'message') {
    if (payload.role !== 'user' && payload.role !== 'assistant') return messages;
    const content = Array.isArray(payload.content) ? payload.content : [];
    content.forEach((block, blockIndex) => {
      if (!block || typeof block !== 'object') return;
      if (block.type !== 'input_text' && block.type !== 'output_text' && block.type !== 'text') return;
      if (typeof block.text !== 'string' || !block.text.trim()) return;
      if (payload.role === 'user' && isInjectedCodexText(block.text)) return;
      messages.push({
        id: `${baseId}:${blockIndex + 1}`,
        role: payload.role,
        kind: 'text',
        timestamp,
        text: clipText(block.text.trim(), MAX_CHAT_TEXT),
      });
    });
    return messages;
  }
  if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
    const tool = codexToolInput(payload);
    messages.push({
      id: `${baseId}:0`,
      role: 'assistant',
      kind: 'tool',
      timestamp,
      toolName: tool.toolName,
      summary: tool.summary,
      input: tool.input,
    });
  }
  return messages;
}
