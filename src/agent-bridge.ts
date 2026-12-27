export const AGENT_BRIDGE_URL_KEY = 'anmerko:agent-bridge-url';
export const AGENT_BRIDGE_TOKEN_KEY = 'anmerko:agent-bridge-token';
export const DEFAULT_AGENT_BRIDGE_URL = 'http://127.0.0.1:4319';

export interface AgentBridgeConfig {
  url: string;
  token: string;
}

export type AgentActivityState = 'working' | 'needs-input' | 'finished' | 'idle' | 'unknown';

export interface AgentSession {
  name?: string;
  sessionId?: string;
  cwd?: string;
  status?: string;
  pid?: number;
  waitingFor?: string;
  statusUpdatedAt?: number;
  state?: AgentActivityState;
  provider?: string;
}

export interface AgentBridgeResult {
  url: string;
  session: AgentSession;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  kind: 'text' | 'tool';
  text?: string;
  timestamp?: string;
  toolName?: string;
  summary?: string;
  input?: string;
}

export interface AgentTranscriptResult {
  url: string;
  session: AgentSession;
  cursor: number;
  reset: boolean;
  messages: AgentChatMessage[];
}

export function normalizeAgentBridgeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Enter a local bridge URL such as http://127.0.0.1:4319.');
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password) {
    throw new Error('The agent bridge must use http on 127.0.0.1 or localhost.');
  }
  return url.origin;
}

export function normalizeAgentBridgeToken(value: string): string {
  const token = value.trim();
  if (token.length < 8 || token.length > 256
    || [...token].some(char => char.charCodeAt(0) < 33 || char.charCodeAt(0) > 126)) {
    throw new Error('Paste the full token printed by the agent bridge.');
  }
  return token;
}

async function requestAgentBridge(
  config: AgentBridgeConfig,
  path: '/health' | '/send',
  prompt?: string,
): Promise<AgentBridgeResult> {
  const url = normalizeAgentBridgeUrl(config.url);
  const token = normalizeAgentBridgeToken(config.token);
  let response: Response;
  try {
    response = await fetch(url + path, {
      method: prompt === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(prompt === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: prompt === undefined ? undefined : JSON.stringify({ prompt }),
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new Error(`Could not reach the agent bridge at ${url}. Start it with npm run agent:bridge.`);
  }
  const payload = await response.json().catch(() => undefined) as
    { ok?: boolean; error?: string; session?: AgentSession } | undefined;
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error
      || (response.status === 401
        ? 'The agent bridge token is incorrect. Copy the current token from the bridge terminal.'
        : `The agent bridge returned ${response.status}.`));
  }
  return { url, session: payload.session ?? {} };
}

export const probeAgentBridge = (config: AgentBridgeConfig) => requestAgentBridge(config, '/health');
export const sendToAgentBridge = (config: AgentBridgeConfig, prompt: string) => requestAgentBridge(config, '/send', prompt);

function clampText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function capitalizeWord(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

// MCP tool names arrive as mcp__<server>__<tool> (for example
// mcp__plugin_figma_figma__create_session). Render them as a readable label
// instead of leaking the raw internal identifier into the chat card.
export function formatToolName(value: string): string {
  if (!value.startsWith('mcp__')) return value;
  const rest = value.slice(5);
  const separator = rest.indexOf('__');
  if (separator <= 0) return value;
  const server = rest.slice(0, separator);
  const tool = rest.slice(separator + 2);
  if (!tool) return value;
  const words = [...new Set(server.replace(/^plugin_/, '').split(/[_-]+/).filter(Boolean))];
  return `${words.length ? words.map(capitalizeWord).join(' ') : 'MCP'} · ${tool}`;
}

function formatSkillSummary(input: string | undefined): string | undefined {
  if (!input) return;
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { return; }
  if (!parsed || typeof parsed !== 'object') return;
  const { skill, args } = parsed as { skill?: unknown; args?: unknown };
  if (typeof skill !== 'string' || !skill.trim()) return;
  const label = skill.trim().replace(':', ' · ');
  const suffix = typeof args === 'string' && args.trim() ? ` · ${args.trim()}` : '';
  return `${label}${suffix}`.slice(0, 260);
}

function sanitizeChatMessage(value: unknown): AgentChatMessage | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > 300) return null;
  if (raw.role !== 'user' && raw.role !== 'assistant') return null;
  if (raw.kind !== 'text' && raw.kind !== 'tool') return null;
  const message: AgentChatMessage = { id: raw.id, role: raw.role, kind: raw.kind };
  if (typeof raw.timestamp === 'string' && raw.timestamp.length <= 64) message.timestamp = raw.timestamp;
  if (raw.kind === 'text') {
    const text = clampText(raw.text, 20_000);
    if (!text) return null;
    message.text = text;
  } else {
    const rawToolName = clampText(raw.toolName, 100) || 'Tool';
    message.toolName = formatToolName(rawToolName);
    message.summary = clampText(raw.summary, 300) || '';
    message.input = clampText(raw.input, 32_000) || '';
    if (rawToolName.toLowerCase() === 'skill') {
      const skillSummary = formatSkillSummary(message.input);
      if (skillSummary) message.summary = skillSummary;
    }
  }
  return message;
}

export async function readAgentTranscript(
  config: AgentBridgeConfig,
  after: number,
  sessionId = '',
): Promise<AgentTranscriptResult> {
  const url = normalizeAgentBridgeUrl(config.url);
  const token = normalizeAgentBridgeToken(config.token);
  const params = new URLSearchParams({ after: String(Number.isSafeInteger(after) && after >= 0 ? after : 0) });
  if (sessionId) params.set('session', sessionId.slice(0, 128));
  let response: Response;
  try {
    response = await fetch(`${url}/transcript?${params}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new Error(`Could not reach the agent bridge at ${url}. Start it with npm run agent:bridge.`);
  }
  const payload = await response.json().catch(() => undefined) as {
    ok?: boolean; error?: string; session?: AgentSession; cursor?: number; reset?: boolean; messages?: unknown[];
  } | undefined;
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error
      || (response.status === 401
        ? 'The agent bridge token is incorrect. Copy the current token from the bridge terminal.'
        : `The agent bridge returned ${response.status}.`));
  }
  return {
    url,
    session: payload.session ?? {},
    cursor: typeof payload.cursor === 'number' && Number.isSafeInteger(payload.cursor) && payload.cursor >= 0 ? payload.cursor : 0,
    reset: payload.reset === true,
    messages: Array.isArray(payload.messages)
      ? payload.messages.map(sanitizeChatMessage).filter((message): message is AgentChatMessage => message !== null)
      : [],
  };
}
