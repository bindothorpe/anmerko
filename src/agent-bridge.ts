export const AGENT_BRIDGE_URL_KEY = 'anmerko:agent-bridge-url';
export const AGENT_BRIDGE_TOKEN_KEY = 'anmerko:agent-bridge-token';
export const DEFAULT_AGENT_BRIDGE_URL = 'http://127.0.0.1:4319';

export interface AgentBridgeConfig {
  url: string;
  token: string;
}

export interface AgentSession {
  name?: string;
  sessionId?: string;
  cwd?: string;
  status?: string;
  pid?: number;
}

export interface AgentBridgeResult {
  url: string;
  session: AgentSession;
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
