import { AGENT_BRIDGE_TOKEN_KEY, AGENT_BRIDGE_URL_KEY, DEFAULT_AGENT_BRIDGE_URL, normalizeAgentBridgeToken, normalizeAgentBridgeUrl, type AgentActivityState, type AgentChatMessage, type AgentSession } from './agent-bridge';
import { COMPONENT_CONTEXT_DEFAULT, COMPONENT_CONTEXT_KEY, normalizeComponentContext } from './component-context';
import { componentContextCapture } from './component-context-capture';
import { createSupportIcon } from './support-icon';
import { renderChatMarkdown } from './chat-markdown';
import { createToolCommand, createToolDiff } from './chat-diff';
import { icon, renderIcons } from './icons';
import { createCommentCard } from './comment-card';
import { privateImage, selectScreenshot } from './screenshot';
import { downloadFile, feedbackArchive } from './export';
import type { ComponentContextUpdate, Controller, DeviceOrientation, DevicePreset, DraftTargetIdentity, PresentationMode, Runtime, ViewState } from './runtime';
import { statusMessage } from './status';
import { createUuid } from './uuid';
import { buildPrompt, captureElement, DEFAULT_PROMPT_PREAMBLE, elementHierarchy, pageUrl, readNotes, removeNote, resolveElement, samePage, saveNote, shorten, STORAGE_PREFIX, type Note } from './core';
import { normalizeThemePreference, onSystemThemeChange, resolveTheme, THEME_KEY, type ThemePreference } from './theme';

// Side-by-side comments and chat start once the panel is at least this wide.
const WIDE_LAYOUT_MIN_WIDTH = 500;
// Stamped on the overlay host so a fresh content script can purge leftover
// overlays from older builds or invalidated extension contexts.
export const OVERLAY_BUILD = 'ui3-2026-12-27';
const PREAMBLE_KEY = 'anmerko:prompt-preamble';
const CONFIRM_DELETE_KEY = 'anmerko:confirm-comment-deletion';
const DEVICE_PREVIEW_KEY = 'anmerko:device-preview';
const DEVICE_SIZES: Record<Exclude<DevicePreset, 'desktop'>, Record<DeviceOrientation, [number, number]>> = {
  tablet: { portrait: [768, 1024], landscape: [1024, 768] },
  mobile: { portrait: [390, 844], landscape: [844, 390] },
};
function storedDeviceState(): { device: DevicePreset; orientation: DeviceOrientation } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DEVICE_PREVIEW_KEY) || 'null') as { device?: unknown; orientation?: unknown } | null;
    return {
      device: saved?.device === 'tablet' || saved?.device === 'mobile' ? saved.device : 'desktop',
      orientation: saved?.orientation === 'landscape' ? 'landscape' : 'portrait',
    };
  } catch { return { device: 'desktop', orientation: 'portrait' }; }
}
type PendingDeletion = { kind: 'all'; notes: Note[] } | { kind: 'single'; note: Note };
export function mount(runtime: Runtime): Controller {
  const { store, presentation: integration } = runtime;
  const native = integration?.native ?? false;
  // Width alone is not a device test: a desktop sidebar is itself narrow.
  const mobile = !native && (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    || (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches));
  let presentation: PresentationMode = native ? 'native' : 'overlay';
  let canDock = false;
  let applyingState = false;
  const host = document.createElement('anmerko-overlay');
  host.dataset.anmerkoBuild = OVERLAY_BUILD;
  // Inline !important prevents ordinary page CSS from moving the extension host.
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:0!important;height:0!important;z-index:2147483647!important;';
  const shadow = host.attachShadow({ mode: 'open' });
  const app = document.createElement('div');
  app.className = native ? 'app native' : 'app';
  app.innerHTML = `
    <aside class="panel" aria-label="anmerko feedback panel">
      <nav class="tabs" role="tablist" aria-label="anmerko views">
        <button class="tab comments-tab" role="tab" id="comments-tab" aria-selected="true" aria-controls="comments-view" tabindex="0">Comments</button>
        <button class="tab chat-tab" role="tab" id="chat-tab" aria-selected="false" aria-controls="chat-view" tabindex="-1" hidden>Chat<span class="chat-activity" data-state="unknown" aria-hidden="true"></span></button>
        <div class="panel-controls"><button class="icon-button dock" hidden aria-label="Dock sidebar" title="Dock sidebar"><span data-icon="pin"></span></button><button class="icon-button minimize" aria-label="Minimize comments" title="Minimize comments"><span data-icon="minus"></span></button></div>
        <button class="icon-button device-button" aria-label="Preview device" title="Preview device" aria-haspopup="menu" aria-expanded="false" aria-controls="device-menu"><span data-icon="device"></span></button>
        <button class="icon-button settings-button" aria-label="Extension settings" title="Settings" aria-expanded="false" aria-controls="settings"><span data-icon="settings"></span></button>
        <button class="icon-button close" aria-label="Close anmerko" title="Close anmerko"><span data-icon="close"></span></button>
      </nav>
      <div class="device-menu" id="device-menu" role="menu" aria-label="Device preview" hidden>
        <button class="device-option" role="menuitemradio" aria-checked="true" data-device="desktop"><span class="device-option-name">Desktop</span><span class="device-option-size">Full size</span></button>
        <button class="device-option" role="menuitemradio" aria-checked="false" data-device="tablet"><span class="device-option-name">Tablet</span><span class="device-option-size">768 × 1024</span></button>
        <button class="device-option" role="menuitemradio" aria-checked="false" data-device="mobile"><span class="device-option-name">Mobile</span><span class="device-option-size">390 × 844</span></button>
        <div class="device-divider" role="separator"></div>
        <button class="device-orientation" role="menuitemcheckbox" aria-checked="false" aria-label="Landscape orientation"><span class="device-option-name">Orientation</span><span class="device-orientation-value">Portrait</span></button>
      </div>
      <div class="views">
      <div class="comments-view" id="comments-view" role="tabpanel" aria-labelledby="comments-tab">
        <div class="scope-row"><select aria-label="Comment scope"><option value="all" selected>All pages</option><option value="page">This page</option></select><span class="count">0 comments</span></div>
        <div class="content"><div class="editor-slot"></div><div class="notes"></div></div>
      <p class="status" role="status" aria-live="polite"></p>
      <button class="danger-button clear-copied" hidden><span data-icon="trash"></span>Delete All Comments</button>
      <footer><div class="footer-buttons" role="group" aria-label="Comment Actions"><button class="primary comment-action select" aria-label="Select Element" title="Select Element"><span data-icon="select"></span></button><button class="primary comment-action capture" aria-label="Take Screenshot" title="Take Screenshot" hidden><span data-icon="camera"></span></button><button class="primary copy" disabled><span data-icon="copy"></span>Copy Prompt</button><button class="primary send-agent" disabled>Send to Agent</button></div><button class="text-button download" hidden><span data-icon="download"></span>Download Markdown + Images</button></footer>
      </div>
      <section class="chat" id="chat-view" role="tabpanel" aria-labelledby="chat-tab" aria-label="Agent chat" hidden>
        <div class="chat-head"><span class="chat-session">Agent</span></div>
        <div class="chat-messages" role="log" aria-live="polite" aria-relevant="additions" tabindex="0" aria-label="Chat messages"></div>
        <div class="chat-empty" hidden><p class="chat-empty-text"></p><button class="secondary open-agent-settings" type="button"><span data-icon="settings"></span>Open Settings</button></div>
        <p class="chat-status" role="status" aria-live="polite"></p>
        <form class="chat-composer">
          <textarea class="chat-input" rows="1" aria-label="Message your agent" placeholder="Message your agent…" title="Enter to send, Shift+Enter for new line" spellcheck="true"></textarea>
          <button class="primary chat-send" type="submit" aria-label="Send message" title="Send message"><span data-icon="send"></span></button>
        </form>
      </section>
      </div>
      <section class="settings" id="settings" aria-label="Extension settings" hidden><div class="settings-heading"><button class="settings-back"><span data-icon="back"></span>Back</button><h1>Settings</h1></div><h2 id="theme-label">Appearance</h2><div class="theme-options" role="group" aria-labelledby="theme-label"><button class="theme-option" data-theme="light" aria-pressed="false"><span data-icon="sun"></span>Light</button><button class="theme-option" data-theme="dark" aria-pressed="false"><span data-icon="moon"></span>Dark</button><button class="theme-option" data-theme="system" aria-pressed="true"><span data-icon="system"></span>System</button></div><p class="settings-status" role="status" aria-live="polite"></p><section class="preferences" aria-labelledby="preferences-title"><h2 id="preferences-title">Preferences</h2><div class="preference-row"><span id="confirm-delete-label">Show individual comment deletion confirmation</span><button class="confirm-delete-toggle" role="switch" aria-checked="true" aria-labelledby="confirm-delete-label" disabled><span class="switch-track" aria-hidden="true"></span><span class="switch-value" aria-hidden="true">On</span></button></div><p class="preferences-status" role="status" aria-live="polite"></p><div class="preference-row component-context-preference"><span id="component-context-label">Capture component context</span><button class="component-context-toggle" role="switch" aria-checked="false" aria-labelledby="component-context-label" aria-describedby="component-context-help" disabled><span class="switch-track" aria-hidden="true"></span><span class="switch-value" aria-hidden="true">Off</span></button></div><p class="preference-help" id="component-context-help">Add React, Vue, Angular or Preact component names to new element comments when framework metadata is available, including deployments that retain Vue or Angular debug tools. Names can reveal application structure; Vue names may match source filename basenames. Source paths and files are not read. Review names before sharing. Turning this off leaves saved hints unchanged.</p><p class="component-context-status" role="status" aria-live="polite"></p></section><section class="agent-settings" aria-labelledby="agent-title"><h2 id="agent-title">Agent Bridge</h2><p class="preference-help" id="agent-help">Run <code>npm run agent:bridge</code> in your project (add <code>-- --provider codex</code> for Codex), then paste the URL and token it prints. Send to Agent copies the prompt, sends it to your running Claude Code or Codex session, and deletes the sent comments. The Chat tab follows that session and can send messages from its composer.</p><label for="agent-url">Bridge URL</label><input id="agent-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1:4319" aria-describedby="agent-help" disabled><label for="agent-token">Bridge token</label><input id="agent-token" type="password" autocomplete="off" spellcheck="false" aria-describedby="agent-help" disabled><div class="agent-actions"><button class="primary save-agent" disabled><span data-icon="save"></span>Save Bridge</button></div><p class="agent-status" role="status" aria-live="polite"></p></section><div class="preamble-settings"><label for="preamble">Prompt Preamble</label><p id="preamble-help">Text before the comments. Markdown supported.</p><textarea id="preamble" rows="7" aria-describedby="preamble-help" spellcheck="false" disabled></textarea><div class="preamble-actions"><button class="primary save-preamble" disabled><span data-icon="save"></span>Save Preamble</button><button class="secondary reset-preamble" disabled><span data-icon="restore"></span>Restore Default</button></div><p class="preamble-status" role="status" aria-live="polite"></p></div></section>
      <a class="support-link" href="https://buymeacoffee.com/htxryan" target="_blank" rel="noopener noreferrer" aria-label="Buy me a coffee (opens in new tab)" hidden>Buy me a coffee</a>
      <div class="connection-shade" aria-hidden="true" hidden></div>
      <div class="connection-prompt" role="status" tabindex="-1" hidden><span data-icon="connect"></span><p class="connection-instruction">Click anmerko in the browser toolbar to connect this page.</p><p>Browser settings and protected pages cannot be annotated.</p></div>
      <dialog class="delete-dialog" aria-labelledby="delete-title" aria-describedby="delete-description"><form method="dialog"><h2 id="delete-title">Delete All Comments?</h2><p id="delete-description"></p><div class="dialog-actions"><button class="secondary" value="cancel" autofocus><span data-icon="close"></span>Cancel</button><button class="danger-button" value="delete"><span data-icon="trash"></span><span class="button-label">Delete All Comments</span></button></div></form></dialog>
    </aside>
    <div class="picker-bar" hidden><strong>⌖ Tap or click an element</strong><button><span data-icon="close"></span>Cancel</button></div>
    <div class="editor-shade" aria-hidden="true" hidden><div class="editor-cutout" hidden></div></div>
    <div class="outline" hidden></div><div class="hover-label" hidden></div><div class="pins"></div>`;
  renderIcons(app);
  app.querySelector('.support-link')!.prepend(createSupportIcon());
  app.querySelector('.settings-button')!.setAttribute('aria-label', runtime.settingsLabel);
  app.querySelector('.settings')!.setAttribute('aria-label', runtime.settingsLabel);
  if (!runtime.capture) {
    const capture = app.querySelector<HTMLButtonElement>('.capture')!;
    capture.disabled = true;
    capture.title = runtime.captureUnavailable || 'Screenshots unavailable';
  }
  shadow.append(app);
  document.documentElement.append(host);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => shadow.querySelector<T>(selector)!;
  const abort = new AbortController();
  const layoutObserver = new ResizeObserver(() => syncLayout());
  layoutObserver.observe($('.panel'));
  // Outside this shadow root, event.target is the host rather than the input.
  // Page shortcuts (e.g. GitHub's assignee picker) can otherwise steal focus.
  // Bubble after our controls handle the event; preserve native typing,
  // clipboard commands, tab navigation, and anmerko's own save shortcut.
  for (const name of ['keydown', 'keypress', 'keyup']) {
    shadow.addEventListener(name, event => event.stopPropagation(), { signal: abort.signal });
  }
  const panelStatus = statusMessage($('.status'), abort.signal);
  const preambleStatus = statusMessage($('.preamble-status'), abort.signal);
  const settingsStatus = statusMessage($('.settings-status'), abort.signal);
  const preferencesStatus = statusMessage($('.preferences-status'), abort.signal);
  const componentContextStatus = statusMessage($('.component-context-status'), abort.signal);
  const agentStatus = statusMessage($('.agent-status'), abort.signal);
  let notes: Note[] = [];
  let noteViews: Array<() => void> = [];
  let disposeEditor: (() => void) | undefined;
  let editorView: ReturnType<typeof createCommentCard> | undefined;
  const componentCapture = componentContextCapture();
  let url = native ? '' : pageUrl();
  let title = native ? '' : document.title;
  let draft: Note | null = null;
  let viewToken = native ? '' : createUuid();
  let draftToken = '';
  let targetToken = '';
  let revision = 0;
  let composeOnPage = false;
  let picking = false;
  let settings = false;
  let themeVersion = 0;
  let themePreference: ThemePreference = 'system';
  let themeSaving = false;
  let preamble = DEFAULT_PROMPT_PREAMBLE;
  let preambleDraft: string | null = null;
  let preambleReady = false;
  let preambleLoading = true;
  let preambleSaving = false;
  let preambleCustom = false;
  let preambleVersion = 0;
  let saving = false;
  let copyFailed = false;
  let copiedComments: Note[] | null = null;
  let pendingDeletion: PendingDeletion | null = null;
  let confirmIndividualDeletion = true;
  let deletionPreferenceVersion = 0;
  let deletionPreferenceSaving = false;
  let componentContextEnabled: boolean = COMPONENT_CONTEXT_DEFAULT;
  let componentContextReady = false;
  let componentContextLoading = true;
  let componentContextSaving = false;
  let componentContextVersion = 0;
  let agentUrl = DEFAULT_AGENT_BRIDGE_URL;
  let agentToken = '';
  let agentLoading = true;
  let agentSaving = false;
  let agentVersion = 0;
  type ChatTab = 'comments' | 'chat';
  let activeTab: ChatTab = 'comments';
  let wide = false;
  const initialDevice = native ? { device: 'desktop' as DevicePreset, orientation: 'portrait' as DeviceOrientation } : storedDeviceState();
  let device: DevicePreset = initialDevice.device;
  let deviceOrientation: DeviceOrientation = initialDevice.orientation;
  let appliedDevicePreview: { htmlStyle: string | null; bodyStyle: string | null; backgroundColor: string } | null = null;
  let chatMessages: AgentChatMessage[] = [];
  let chatCursor = 0;
  let chatSession: AgentSession | undefined;
  let chatSessionId = '';
  let chatGeneration = 0;
  let chatTimer: number | undefined;
  let chatLoading = false;
  let chatSetup = false;
  let chatError = '';
  let chatConfigReady = false;
  let chatSending = false;
  const chatIds = new Set<string>();
  const ACTIVITY_LABELS: Record<AgentActivityState, string> = {
    working: 'In progress', 'needs-input': 'Needs input', finished: 'Finished', idle: 'Idle', unknown: 'Status unavailable',
  };
  let rawActivityState: AgentActivityState = 'unknown';
  let activityState: AgentActivityState = 'unknown';
  let chatViewedSinceActivity = false;
  let activityTimer: number | undefined;
  let activityLoading = false;
  let activityGeneration = 0;
  let sending = false;
  let deleting = false;
  let connectionWarning = false;
  let captureBusy = false;
  let captureAbort: AbortController | null = null;
  let highlighted: Element | null = null;
  let locatedId: string | null = null;
  let readVersion = 0;
  let alive = true;
  let frame = 0;
  let pinsSignature = '';
  let touch: { id: number; x: number; y: number; started: number; moved: boolean; element?: Element } | null = null;
  const touchPointers = new Set<number>();
  let suppressMouseUntil = 0;
  const scope = $('select') as HTMLSelectElement;

  function viewState(componentContextUpdate?: ComponentContextUpdate): ViewState {
    return { url, pageTitle: native ? title : document.title, draft, scope: scope.value, picking, settings, preambleDraft,
      capturing: captureBusy, composeOnPage, viewToken, draftToken, targetToken, revision, device, deviceOrientation, componentContextUpdate };
  }
  function beginDraftIdentity() {
    draftToken = createUuid();
    targetToken = draft?.element ? createUuid() : '';
    ++revision;
  }
  function changeDraft(targetChanged = false) {
    if (targetChanged) targetToken = draft?.element ? createUuid() : '';
    ++revision;
  }
  function clearDraftIdentity() {
    draftToken = '';
    targetToken = '';
    ++revision;
  }
  function renderPreamble() {
    const field = $<HTMLTextAreaElement>('#preamble');
    const value = preambleDraft ?? preamble;
    if (field.value !== value) field.value = value;
    field.disabled = preambleLoading || preambleSaving;
    $<HTMLButtonElement>('.save-preamble').disabled = field.disabled || preambleDraft === null;
    $<HTMLButtonElement>('.reset-preamble').disabled = field.disabled || (preambleReady && !preambleCustom && preambleDraft === null);
  }
  function renderPrompt() {
    const filtered = visibleNotes();
    if (copiedComments && commentSignature(copiedComments) !== commentSignature(filtered)) copiedComments = null;
    const showClear = !!copiedComments && !settings && !draft;
    $('.clear-copied').hidden = !showClear;
    $<HTMLButtonElement>('.clear-copied').disabled = deleting;
    const hasAgent = !!runtime.agent;
    const copy = $<HTMLButtonElement>('.copy');
    copy.hidden = settings || hasAgent;
    copy.disabled = !filtered.length || !preambleReady || deleting;
    $('.download').hidden = settings || (!copyFailed && !filtered.some(note => note.screenshot));
    $<HTMLButtonElement>('.download').disabled = !preambleReady;
    const send = $<HTMLButtonElement>('.send-agent');
    send.hidden = settings || !hasAgent;
    send.disabled = !filtered.length || !preambleReady || deleting || sending;
    scope.disabled = captureBusy || (native && !url) || sending;
  }
  function commentSignature(list: Note[]) {
    return JSON.stringify(list.map(note => [note.id, note.updatedAt, note.comment]));
  }
  function applyPreamble(value: unknown) {
    if (!preambleReady && !preambleLoading) status();
    preambleCustom = typeof value === 'string';
    preamble = typeof value === 'string' ? value : DEFAULT_PROMPT_PREAMBLE;
    preambleReady = true;
    preambleLoading = false;
    if (preambleDraft === preamble) preambleDraft = null;
    renderPreamble();
    renderPrompt();
  }
  async function loadPreamble() {
    const version = preambleVersion;
    try {
      const stored = await store.read(PREAMBLE_KEY);
      if (alive && version === preambleVersion) applyPreamble(stored);
    } catch {
      if (alive && version === preambleVersion) {
        preambleLoading = false;
        renderPreamble();
        preambleStatus('Could not load your preamble. Save or restore to continue.', { error: true });
        status('Could not load prompt settings. Open Settings to save or restore the preamble.', true);
      }
    }
  }
  async function savePreamble(reset = false) {
    if (preambleLoading || preambleSaving) return;
    const value = reset ? undefined : preambleDraft ?? preamble;
    const version = ++preambleVersion;
    preambleSaving = true;
    renderPreamble();
    preambleStatus();
    try {
      if (reset) await store.remove(PREAMBLE_KEY);
      else await store.write(PREAMBLE_KEY, value);
      if (alive) {
        if (version === preambleVersion) applyPreamble(value);
        preambleDraft = null;
        preambleStatus(reset ? 'Default restored.' : 'Preamble saved.');
        syncState();
      }
    } catch { preambleStatus('Could not save your preamble. Your changes are still here. Try again.', { error: true }); }
    finally { preambleSaving = false; renderPreamble(); }
  }
  function renderAgent() {
    if (!runtime.agent) return;
    const url = $<HTMLInputElement>('#agent-url');
    const token = $<HTMLInputElement>('#agent-token');
    if (url.value !== agentUrl) url.value = agentUrl;
    if (token.value !== agentToken) token.value = agentToken;
    const disabled = agentLoading || agentSaving;
    url.disabled = disabled;
    token.disabled = disabled;
    $<HTMLButtonElement>('.save-agent').disabled = disabled;
    renderChatComposer();
  }
  async function loadAgent() {
    if (!runtime.agent) {
      agentLoading = false;
      $('.agent-settings').hidden = true;
      return;
    }
    const version = agentVersion;
    try {
      const config = await runtime.agent.read();
      if (alive && version === agentVersion) {
        agentUrl = config.url || DEFAULT_AGENT_BRIDGE_URL;
        agentToken = config.token;
      }
    } catch {
      if (alive && version === agentVersion) agentStatus('Could not load agent bridge settings.', { error: true });
    } finally {
      if (alive && version === agentVersion) {
        agentLoading = false;
        renderAgent();
      }
    }
  }
  async function saveAgent() {
    if (!runtime.agent || agentLoading || agentSaving) return;
    let url: string;
    let token: string;
    const rawToken = $<HTMLInputElement>('#agent-token').value.trim();
    try {
      url = normalizeAgentBridgeUrl($<HTMLInputElement>('#agent-url').value);
      token = rawToken ? normalizeAgentBridgeToken(rawToken) : '';
    } catch (error) {
      agentStatus(error instanceof Error ? error.message : 'Check the bridge URL and token.', { error: true });
      return;
    }
    if (!token) {
      const version = ++agentVersion;
      agentSaving = true;
      renderAgent();
      try {
        await runtime.agent.save({ url, token });
        if (!alive || version !== agentVersion) return;
        agentUrl = url;
        agentToken = '';
        agentStatus('Bridge token cleared. Send to Agent is unavailable until you add one.');
      } catch {
        if (alive && version === agentVersion) agentStatus('Could not clear agent bridge settings.', { error: true });
      } finally {
        agentSaving = false;
        if (alive && version === agentVersion) renderAgent();
      }
      return;
    }
    const version = ++agentVersion;
    agentSaving = true;
    renderAgent();
    agentStatus('Saving…', { persistent: true });
    try {
      await runtime.agent.save({ url, token });
      if (!alive || version !== agentVersion) return;
      agentUrl = url;
      agentToken = token;
      agentStatus('Saved. Checking the bridge…', { persistent: true });
      try {
        const { session } = await runtime.agent.probe();
        if (!alive || version !== agentVersion) return;
        agentStatus(`Connected to ${agentDisplayName(session)}${session.cwd ? ` in ${session.cwd}` : ''}.`);
      } catch (error) {
        if (!alive || version !== agentVersion) return;
        agentStatus(`Saved, but ${error instanceof Error ? error.message : 'the bridge is not reachable.'}`, { error: true });
      }
    } catch {
      if (alive && version === agentVersion) agentStatus('Could not save agent bridge settings.', { error: true });
    } finally {
      agentSaving = false;
      if (alive && version === agentVersion) renderAgent();
    }
  }
  function chatPaneVisible() {
    return !!runtime.agent && !settings && (activeTab === 'chat' || wide);
  }
  function chatShouldPoll() {
    return alive && chatPaneVisible();
  }
  function stopChatTimer() {
    if (chatTimer !== undefined) { clearTimeout(chatTimer); chatTimer = undefined; }
  }
  function scheduleChat(delay = 0) {
    if (!chatShouldPoll() || chatTimer !== undefined || chatLoading) return;
    chatTimer = window.setTimeout(() => { chatTimer = undefined; void pollChat(); }, delay);
  }
  function resetChat() {
    ++chatGeneration;
    stopChatTimer();
    chatLoading = false;
    chatMessages = [];
    chatCursor = 0;
    chatSession = undefined;
    chatSessionId = '';
    chatSetup = false;
    chatError = '';
    chatConfigReady = false;
    chatIds.clear();
    $('.chat-messages').replaceChildren();
    renderChat();
    resetActivity();
    scheduleChat(0);
  }
  function formatChatTime(value?: string) {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function resizeChatInput() {
    const input = $<HTMLTextAreaElement>('.chat-input');
    input.style.height = 'auto';
    const contentHeight = input.scrollHeight + 2;
    input.style.height = `${Math.max(40, Math.min(contentHeight, 160))}px`;
    input.style.overflowY = contentHeight > 160 ? 'auto' : 'hidden';
  }
  function renderChatComposer() {
    if (!runtime.agent) return;
    const composer = $<HTMLFormElement>('.chat-composer');
    const input = $<HTMLTextAreaElement>('.chat-input');
    const send = $<HTMLButtonElement>('.chat-send');
    const linked = chatConfigReady || (!chatSetup && !!agentToken);
    composer.hidden = !linked;
    const disabled = !chatConfigReady || chatSending;
    input.disabled = disabled;
    send.disabled = disabled || !input.value.trim();
  }
  function agentDisplayName(session?: AgentSession) {
    if (session?.name) return session.name;
    if (session?.provider === 'codex') return 'Codex';
    return session ? 'Claude Code' : 'Agent';
  }
  function renderActivity() {
    const dot = $('.chat-activity');
    dot.dataset.state = activityState;
    $('.chat-tab').title = `Chat · ${ACTIVITY_LABELS[activityState]}`;
  }
  function refreshActivityDisplay() {
    const next: AgentActivityState = rawActivityState === 'finished' || rawActivityState === 'idle'
      ? (chatViewedSinceActivity ? 'idle' : 'finished')
      : rawActivityState;
    if (next === activityState) return;
    activityState = next;
    renderActivity();
  }
  function applySessionActivity(session?: AgentSession) {
    let next: AgentActivityState = 'unknown';
    if (session) {
      if (session.state && Object.hasOwn(ACTIVITY_LABELS, session.state)) next = session.state;
      else if (session.status === 'busy') next = 'working';
      else if (session.status === 'waiting') next = 'needs-input';
      else if (session.status === 'idle') next = 'idle';
    }
    const previous = rawActivityState;
    rawActivityState = next;
    if (next === 'working' && previous !== 'working') chatViewedSinceActivity = false;
    else if ((next === 'finished' || next === 'idle') && chatPaneVisible()) chatViewedSinceActivity = true;
    refreshActivityDisplay();
  }
  function stopActivityTimer() {
    if (activityTimer !== undefined) { clearTimeout(activityTimer); activityTimer = undefined; }
  }
  function activityShouldPoll() {
    return alive && !!runtime.agent && !(!native && presentation === 'remote') && !chatPaneVisible();
  }
  function scheduleActivity(delay = 0) {
    if (!activityShouldPoll() || activityTimer !== undefined || activityLoading) return;
    activityTimer = window.setTimeout(() => { activityTimer = undefined; void pollActivity(); }, delay);
  }
  function resetActivity() {
    ++activityGeneration;
    stopActivityTimer();
    activityLoading = false;
    chatViewedSinceActivity = false;
    applySessionActivity(undefined);
    scheduleActivity(0);
  }
  async function pollActivity() {
    if (!activityShouldPoll() || activityLoading || !runtime.agent) return;
    const generation = activityGeneration;
    activityLoading = true;
    try {
      const result = await runtime.agent.probe();
      if (!alive || generation !== activityGeneration) return;
      applySessionActivity(result.session);
    } catch {
      if (!alive || generation !== activityGeneration) return;
      applySessionActivity(undefined);
    } finally {
      if (generation === activityGeneration) {
        activityLoading = false;
        if (alive) scheduleActivity(2500);
      }
    }
  }
  function appendChatMessage(message: AgentChatMessage) {
    const list = $('.chat-messages');
    const item = document.createElement('article');
    item.className = `chat-message chat-${message.role}${message.kind === 'tool' ? ' chat-tool' : ''}`;
    item.dataset.messageId = message.id;
    if (message.kind === 'tool') {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      const name = document.createElement('span');
      name.className = 'chat-tool-name';
      name.textContent = message.toolName || 'Tool';
      summary.append(name);
      const command = createToolCommand(message.toolName || 'Tool', message.input || '');
      const diff = command ? null : createToolDiff(message.toolName || 'Tool', message.input || '');
      if (command) {
        item.classList.add('chat-command-card');
        const text = document.createElement('span');
        text.className = 'chat-tool-summary';
        text.textContent = message.summary || command.summary;
        summary.append(text);
        details.append(summary, command.body);
      } else if (diff) {
        item.classList.add('chat-diff');
        const text = document.createElement('span');
        text.className = 'chat-tool-summary';
        text.textContent = diff.summary;
        const stats = document.createElement('span');
        stats.className = 'chat-diff-stats';
        if (diff.added) {
          const added = document.createElement('span');
          added.className = 'chat-diff-stat-added';
          added.textContent = `+${diff.added}`;
          stats.append(added);
        }
        if (diff.removed) {
          const removed = document.createElement('span');
          removed.className = 'chat-diff-stat-removed';
          removed.textContent = `-${diff.removed}`;
          stats.append(removed);
        }
        summary.append(text);
        if (stats.childElementCount) summary.append(stats);
        details.append(summary, diff.body);
      } else {
        if (message.summary) {
          const text = document.createElement('span');
          text.className = 'chat-tool-summary';
          text.textContent = message.summary;
          summary.append(text);
        }
        details.append(summary);
        if (message.input) {
          const input = document.createElement('pre');
          input.className = 'chat-tool-input';
          input.textContent = message.input;
          details.append(input);
        }
      }
      item.append(details);
      list.append(item);
      return;
    }
    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    const author = document.createElement('span');
    author.className = 'chat-author';
    author.textContent = message.role === 'user' ? 'You' : agentDisplayName(chatSession);
    meta.append(author);
    const time = formatChatTime(message.timestamp);
    if (time) {
      const stamp = document.createElement('time');
      stamp.className = 'chat-time';
      stamp.dateTime = message.timestamp!;
      stamp.textContent = time;
      meta.append(stamp);
    }
    const body = document.createElement('div');
    body.className = 'chat-text';
    body.replaceChildren(renderChatMarkdown(message.text || ''));
    item.append(meta, body);
    list.append(item);
  }
  function renderChatEmpty() {
    const empty = $('.chat-empty');
    if (!runtime.agent) { empty.hidden = true; return; }
    const text = $('.chat-empty-text');
    const setupButton = $<HTMLButtonElement>('.open-agent-settings');
    const noMessages = chatMessages.length === 0;
    let message = '';
    let showSettings = false;
    if (chatSetup) {
      message = 'Set up the Agent Bridge in Settings to view your agent chat here.';
      showSettings = true;
    } else if (chatError && noMessages) {
      message = chatError;
      showSettings = true;
    } else if (noMessages && chatSession) {
      message = 'No chat messages yet.';
    } else if (noMessages) {
      message = 'Connecting to the agent bridge…';
    }
    empty.hidden = !message;
    text.textContent = message;
    setupButton.hidden = !showSettings;
  }
  function renderChat() {
    if (!runtime.agent) return;
    const session = $('.chat-session');
    if (chatSession) {
      session.textContent = `${agentDisplayName(chatSession)}${chatSession.cwd ? ` · ${chatSession.cwd}` : ''}`;
      session.title = session.textContent;
    } else {
      session.textContent = 'Agent';
      session.removeAttribute('title');
    }
    const status = $('.chat-status');
    const showStatusError = !!chatError && chatMessages.length > 0;
    status.textContent = showStatusError ? chatError : '';
    status.classList.toggle('error', showStatusError);
    renderChatEmpty();
    renderChatComposer();
  }
  function appendChatMessages(messages: AgentChatMessage[]) {
    if (!messages.length) return;
    const list = $('.chat-messages');
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    for (const message of messages) {
      if (chatIds.has(message.id)) continue;
      chatIds.add(message.id);
      chatMessages.push(message);
      appendChatMessage(message);
    }
    if (nearBottom) list.scrollTop = list.scrollHeight;
  }
  async function pollChat() {
    if (!chatShouldPoll() || chatLoading || !runtime.agent) return;
    const generation = chatGeneration;
    chatLoading = true;
    let nextDelay: number | undefined = 1200;
    try {
      const config = await runtime.agent.read();
      if (!alive || generation !== chatGeneration) return;
      if (!config.token) {
        chatConfigReady = false;
        chatSetup = true;
        chatError = '';
        chatSession = undefined;
        nextDelay = undefined;
        return;
      }
      chatConfigReady = true;
      const result = await runtime.agent.transcript(chatCursor, chatSessionId);
      if (!alive || generation !== chatGeneration) return;
      chatSetup = false;
      chatError = '';
      if (result.reset || (chatSessionId && result.session.sessionId && result.session.sessionId !== chatSessionId)) {
        chatMessages = [];
        chatIds.clear();
        $('.chat-messages').replaceChildren();
      }
      chatSession = result.session;
      chatSessionId = result.session.sessionId || '';
      chatCursor = result.cursor;
      applySessionActivity(result.session);
      appendChatMessages(result.messages);
    } catch (error) {
      if (!alive || generation !== chatGeneration) return;
      chatError = error instanceof Error ? error.message : 'Could not load the chat.';
      chatSetup = false;
      applySessionActivity(undefined);
      nextDelay = 3000;
    } finally {
      if (generation === chatGeneration) {
        chatLoading = false;
        renderChat();
        if (nextDelay !== undefined && alive) scheduleChat(nextDelay);
      }
    }
  }
  async function sendChatMessage() {
    if (!runtime.agent || chatSending) return;
    const input = $<HTMLTextAreaElement>('.chat-input');
    const prompt = input.value.trim();
    if (!prompt) return;
    const config = await runtime.agent.read().catch(() => null);
    if (!config?.token) {
      chatConfigReady = false;
      chatSetup = true;
      chatError = '';
      renderChat();
      openAgentSettings();
      return;
    }
    const hadFocus = shadow.activeElement === input;
    chatSending = true;
    chatError = '';
    renderChat();
    try {
      await runtime.agent.send(prompt);
      if (!alive) return;
      input.value = '';
      resizeChatInput();
      stopChatTimer();
      scheduleChat(0);
    } catch (error) {
      if (!alive) return;
      chatError = error instanceof Error ? error.message : 'Could not send the message.';
    } finally {
      chatSending = false;
      if (alive) {
        renderChat();
        resizeChatInput();
        if (hadFocus) input.focus({ preventScroll: true });
      }
    }
  }
  function setActiveTab(tab: ChatTab) {
    if (tab === 'chat' && !runtime.agent) return;
    const wasSettings = settings;
    if (tab === activeTab && !wasSettings) return;
    if (wasSettings) settings = false;
    activeTab = tab;
    renderView();
    if (wasSettings) syncState();
    const button = tab === 'chat' ? $('.chat-tab') : $('.comments-tab');
    button.focus({ preventScroll: true });
  }
  function openAgentSettings() {
    setSettings(true);
    requestAnimationFrame(() => {
      if (!alive) return;
      const target = $<HTMLInputElement>('#agent-url');
      (target.disabled ? $('.settings-back') : target).focus({ preventScroll: true });
    });
  }
  function focusSettingsTrigger() {
    if (activeTab === 'chat') $('.chat-tab').focus({ preventScroll: true });
    else $('.settings-button').focus({ preventScroll: true });
  }
  function applyTheme(value: unknown) {
    const preference = normalizeThemePreference(value);
    themePreference = preference;
    app.dataset.theme = resolveTheme(preference);
    app.dataset.themePreference = preference;
    for (const button of shadow.querySelectorAll<HTMLButtonElement>('.theme-option')) {
      button.setAttribute('aria-pressed', String(button.dataset.theme === preference));
    }
    if (appliedDevicePreview) applyDevicePreview();
  }
  async function loadTheme() {
    const version = themeVersion;
    try {
      const stored = await store.read(THEME_KEY);
      if (alive && version === themeVersion) applyTheme(stored);
    } catch { if (alive && version === themeVersion) settingsStatus('Could not load your theme preference. Choose a theme to try again.', { error: true }); }
  }
  async function saveTheme(theme: ThemePreference) {
    if (themeSaving) return;
    themeSaving = true;
    const version = ++themeVersion;
    const buttons = [...shadow.querySelectorAll<HTMLButtonElement>('.theme-option')];
    buttons.forEach(button => { button.disabled = true; });
    settingsStatus();
    try {
      await store.write(THEME_KEY, theme);
      if (alive) {
        if (version === themeVersion) applyTheme(theme);
        settingsStatus('Theme saved.');
      }
    } catch { settingsStatus('Could not save your theme. Please try again.', { error: true }); }
    finally { themeSaving = false; buttons.forEach(button => { button.disabled = false; }); }
  }
  function applyDeletionPreference(value: unknown) {
    confirmIndividualDeletion = value !== false;
    $('.confirm-delete-toggle').setAttribute('aria-checked', String(confirmIndividualDeletion));
    $('.confirm-delete-toggle .switch-value').textContent = confirmIndividualDeletion ? 'On' : 'Off';
  }
  async function loadDeletionPreference() {
    const version = deletionPreferenceVersion;
    try {
      const value = await store.read(CONFIRM_DELETE_KEY);
      if (alive && version === deletionPreferenceVersion) applyDeletionPreference(value);
    } catch {
      if (alive && version === deletionPreferenceVersion) preferencesStatus('Could not load this preference. Deletion confirmation remains on.', { error: true });
    } finally { if (alive) $<HTMLButtonElement>('.confirm-delete-toggle').disabled = deletionPreferenceSaving; }
  }
  $('.confirm-delete-toggle').addEventListener('click', async () => {
    if (deletionPreferenceSaving) return;
    deletionPreferenceSaving = true;
    const version = ++deletionPreferenceVersion;
    const value = !confirmIndividualDeletion;
    $<HTMLButtonElement>('.confirm-delete-toggle').disabled = true;
    preferencesStatus();
    try {
      await store.write(CONFIRM_DELETE_KEY, value);
      if (alive) {
        if (version === deletionPreferenceVersion) applyDeletionPreference(value);
        preferencesStatus('Preference saved.');
      }
    } catch { if (alive) preferencesStatus('Could not save this preference. Please try again.', { error: true }); }
    finally {
      deletionPreferenceSaving = false;
      if (alive) $<HTMLButtonElement>('.confirm-delete-toggle').disabled = false;
    }
  });
  function renderComponentPreference() {
    const toggle = $<HTMLButtonElement>('.component-context-toggle');
    toggle.setAttribute('aria-checked', String(componentContextReady && componentContextEnabled));
    toggle.disabled = !runtime.captureComponentContext || componentContextLoading || componentContextSaving;
    $('.component-context-toggle .switch-value').textContent = componentContextReady && componentContextEnabled ? 'On' : 'Off';
  }
  function applyComponentPreference(value: unknown) {
    const wasEnabled = componentContextEnabled;
    componentContextEnabled = !!runtime.captureComponentContext && value === true;
    componentContextReady = true;
    componentContextLoading = false;
    if (!componentContextEnabled) {
      componentCapture.cancel();
      if (wasEnabled && draft?.element) changeDraft(true);
    }
    renderComponentPreference();
    componentContextStatus();
  }
  async function loadComponentPreference() {
    if (!runtime.captureComponentContext) {
      componentContextLoading = false;
      renderComponentPreference();
      componentContextStatus('Requires the extension.', { persistent: true });
      return;
    }
    const version = componentContextVersion;
    try {
      const value = await store.read(COMPONENT_CONTEXT_KEY);
      if (alive && version === componentContextVersion) applyComponentPreference(value);
    } catch {
      if (alive && version === componentContextVersion) {
        componentContextLoading = false;
        renderComponentPreference();
        componentContextStatus('Could not load component capture. It remains off until you save a preference.', { error: true, persistent: true });
      }
    }
  }
  $('.component-context-toggle').addEventListener('click', async () => {
    if (!runtime.captureComponentContext || componentContextLoading || componentContextSaving) return;
    const value = !(componentContextReady && componentContextEnabled);
    if (!value) componentCapture.cancel();
    const version = ++componentContextVersion;
    componentContextSaving = true;
    renderComponentPreference();
    componentContextStatus();
    try {
      await store.write(COMPONENT_CONTEXT_KEY, value);
      if (alive) {
        if (version === componentContextVersion) applyComponentPreference(value);
        componentContextStatus('Preference saved.');
      }
    } catch {
      if (alive) componentContextStatus('Could not save component capture. Your previous setting is unchanged.', { error: true });
    } finally {
      componentContextSaving = false;
      if (alive) renderComponentPreference();
    }
  });
  function renderView() {
    const chatAvailable = !!runtime.agent;
    if (activeTab === 'chat' && !chatAvailable) activeTab = 'comments';
    const split = wide && chatAvailable && !settings;
    const showingChat = activeTab === 'chat' && chatAvailable;
    app.dataset.layout = !wide ? 'narrow' : split ? 'split' : 'wide';
    $('.chat-tab').hidden = !chatAvailable;
    $('.comments-tab').setAttribute('aria-selected', String(activeTab === 'comments'));
    $('.chat-tab').setAttribute('aria-selected', String(showingChat));
    $('.comments-tab').tabIndex = activeTab === 'comments' ? 0 : -1;
    $('.chat-tab').tabIndex = showingChat ? 0 : -1;
    $('.views').hidden = settings;
    $('.comments-view').hidden = settings || !(activeTab === 'comments' || split);
    $('.chat').hidden = settings || !(showingChat || split);
    $('.settings').hidden = !settings;
    const showConnection = connectionWarning && (activeTab === 'comments' || split) && !settings;
    $('.connection-prompt').hidden = !showConnection;
    $('.connection-shade').hidden = !showConnection;
    $('.settings-button').setAttribute('aria-expanded', String(settings));
    $('.scope-row').hidden = settings;
    $('.content').hidden = settings;
    $('.footer-buttons').hidden = settings;
    $('.support-link').hidden = !settings;
    renderPrompt();
    if (chatPaneVisible()) {
      if ((rawActivityState === 'finished' || rawActivityState === 'idle') && !chatViewedSinceActivity) {
        chatViewedSinceActivity = true;
        refreshActivityDisplay();
      }
      scheduleChat(0);
      requestAnimationFrame(() => { if (alive) resizeChatInput(); });
    } else stopChatTimer();
    if (activityShouldPoll()) scheduleActivity(0); else stopActivityTimer();
    scheduleDraw();
  }
  function deviceDimensions(): [number, number] | null {
    return device === 'desktop' ? null : DEVICE_SIZES[device][deviceOrientation];
  }
  function saveDeviceState() {
    if (native) return;
    try { sessionStorage.setItem(DEVICE_PREVIEW_KEY, JSON.stringify({ device, orientation: deviceOrientation })); } catch {}
  }
  function renderDevice() {
    const menu = $('#device-menu');
    if (!menu) return;
    $('.device-button').setAttribute('aria-expanded', String(!menu.hidden));
    for (const option of shadow.querySelectorAll<HTMLButtonElement>('.device-option')) {
      const preset = option.dataset.device as DevicePreset;
      option.setAttribute('aria-checked', String(preset === device));
      const dims = preset === 'desktop' ? null : DEVICE_SIZES[preset][deviceOrientation];
      option.querySelector('.device-option-size')!.textContent = dims ? `${dims[0]} × ${dims[1]}` : 'Full size';
    }
    const orientation = $<HTMLButtonElement>('.device-orientation');
    orientation.disabled = device === 'desktop';
    orientation.setAttribute('aria-checked', String(device !== 'desktop' && deviceOrientation === 'landscape'));
    orientation.querySelector('.device-orientation-value')!.textContent = deviceOrientation === 'landscape' ? 'Landscape' : 'Portrait';
    app.dataset.device = device;
    saveDeviceState();
    applyDevicePreview();
  }
  function setDeviceMenu(open: boolean, restoreFocus = false) {
    const menu = $('#device-menu');
    if (!menu) return;
    if (open) {
      menu.hidden = false;
      $('.device-button').setAttribute('aria-expanded', 'true');
      menu.querySelector<HTMLButtonElement>('.device-option[aria-checked="true"]')?.focus({ preventScroll: true });
    } else {
      if (menu.hidden) return;
      menu.hidden = true;
      $('.device-button').setAttribute('aria-expanded', 'false');
      if (restoreFocus) $('.device-button').focus({ preventScroll: true });
    }
  }
  function setDevice(value: DevicePreset) {
    device = value;
    renderDevice();
    setDeviceMenu(false, true);
    syncState();
  }
  function toggleDeviceOrientation() {
    if (device === 'desktop') return;
    deviceOrientation = deviceOrientation === 'portrait' ? 'landscape' : 'portrait';
    renderDevice();
    syncState();
  }
  function setImportantStyles(element: HTMLElement, styles: Record<string, string>) {
    for (const [property, value] of Object.entries(styles)) element.style.setProperty(property, value, 'important');
  }
  function restoreStyleAttribute(element: HTMLElement, value: string | null) {
    if (value === null) element.removeAttribute('style');
    else element.setAttribute('style', value);
  }
  function restoreDevicePreview() {
    if (!appliedDevicePreview) return;
    const html = document.documentElement;
    const body = document.body;
    if (body) restoreStyleAttribute(body, appliedDevicePreview.bodyStyle);
    restoreStyleAttribute(html, appliedDevicePreview.htmlStyle);
    appliedDevicePreview = null;
  }
  function applyDevicePreview() {
    if (native) return;
    const dims = deviceDimensions();
    if (!dims || !document.body) { restoreDevicePreview(); return; }
    const html = document.documentElement;
    const body = document.body;
    if (!appliedDevicePreview) {
      const bodyBackground = getComputedStyle(body).backgroundColor;
      const htmlBackground = getComputedStyle(html).backgroundColor;
      const transparent = (value: string) => !value || value === 'transparent' || value === 'rgba(0, 0, 0, 0)';
      const backgroundColor = transparent(bodyBackground) ? (transparent(htmlBackground) ? '#ffffff' : htmlBackground) : bodyBackground;
      appliedDevicePreview = { htmlStyle: html.getAttribute('style'), bodyStyle: body.getAttribute('style'), backgroundColor };
    }
    let areaWidth = innerWidth;
    const areaHeight = innerHeight;
    const panel = $('.panel');
    if (!panel.hidden) {
      const rect = panel.getBoundingClientRect();
      if (rect.width && innerWidth - rect.width - 36 > 180) areaWidth = innerWidth - rect.width - 36;
    }
    const [deviceWidth, deviceHeight] = dims;
    const scale = Math.min(1, Math.max(.1, (areaWidth - 24) / deviceWidth), Math.max(.1, (areaHeight - 24) / deviceHeight));
    setImportantStyles(html, {
      overflow: 'hidden',
      'background-color': app.dataset.theme === 'dark' ? '#1E1E1E' : '#E4E4E4',
    });
    setImportantStyles(body, {
      'box-sizing': 'border-box',
      width: `${deviceWidth}px`,
      height: `${deviceHeight}px`,
      'min-width': '0',
      'min-height': '0',
      'max-width': 'none',
      'max-height': 'none',
      margin: '0',
      position: 'absolute',
      top: `${areaHeight / 2}px`,
      left: `${areaWidth / 2}px`,
      right: 'auto',
      bottom: 'auto',
      transform: `translate(-50%, -50%) scale(${scale})`,
      'transform-origin': 'center center',
      overflow: 'auto',
      'overscroll-behavior': 'contain',
      'background-color': appliedDevicePreview.backgroundColor,
      'border-radius': '12px',
      'box-shadow': '0 20px 80px rgba(0, 0, 0, .45), 0 0 0 1px rgba(255, 255, 255, .16)',
    });
  }

  function setSettings(value: boolean) {
    if (value && composeOnPage) { composeOnPage = false; renderEditor(); }
    if (value) setDeviceMenu(false);
    settings = value;
    if (value && picking) setPicking(false);
    renderView();
    syncState();
  }
  function syncState(componentContextUpdate?: ComponentContextUpdate) {
    if (applyingState || !alive || !integration) return;
    void integration.sync(viewState(componentContextUpdate), presentation === 'remote').catch(connectionError);
  }
  function applyState(state: ViewState) {
    if (!alive) return;
    const update = state.componentContextUpdate;
    if (update) {
      const value = normalizeComponentContext(update.value);
      if (!value || update.viewToken !== viewToken || (state.viewToken && state.viewToken !== viewToken) || !draft?.element
        || draft.id !== update.draftId || draftToken !== update.draftToken
        || targetToken !== update.targetToken) return;
      draft.element.componentContext = value;
      editorView?.setComponentContext(value);
      return;
    }
    const incomingView = typeof state.viewToken === 'string' ? state.viewToken : '';
    const incomingRevision = Number.isSafeInteger(state.revision) && state.revision! >= 0 ? state.revision! : 0;
    if ((!incomingView || incomingView === viewToken) && incomingRevision < revision) return;
    const sameTarget = !!draft && !!state.draft && incomingView === viewToken
      && draft.id === state.draft.id && state.draftToken === draftToken && state.targetToken === targetToken;
    if (!sameTarget) componentCapture.cancel();
    applyingState = true;
    url = state.url;
    if (native) title = state.pageTitle ?? '';
    if (incomingView) viewToken = incomingView;
    const previousDraft = draft;
    if (sameTarget && previousDraft && state.draft) {
      previousDraft.comment = state.draft.comment;
      previousDraft.pageUrl = state.draft.pageUrl;
      previousDraft.pageTitle = state.draft.pageTitle;
      previousDraft.updatedAt = state.draft.updatedAt;
      if (previousDraft.element && state.draft.element) {
        const context = previousDraft.element.componentContext;
        Object.assign(previousDraft.element, state.draft.element);
        if (context && !state.draft.element.componentContext) previousDraft.element.componentContext = context;
      }
      draft = previousDraft;
    } else draft = state.draft;
    draftToken = typeof state.draftToken === 'string' && state.draftToken ? state.draftToken
      : previousDraft?.id === draft?.id && draftToken ? draftToken : draft ? createUuid() : '';
    targetToken = typeof state.targetToken === 'string' ? state.targetToken
      : previousDraft?.id === draft?.id && targetToken ? targetToken : draft?.element ? createUuid() : '';
    revision = incomingRevision;
    composeOnPage = !!draft && !!state.composeOnPage && (native || presentation === 'remote');
    captureBusy = !!state.capturing;
    preambleDraft = typeof state.preambleDraft === 'string' ? state.preambleDraft : null;
    if (state.device === 'desktop' || state.device === 'tablet' || state.device === 'mobile') device = state.device;
    if (state.deviceOrientation === 'portrait' || state.deviceOrientation === 'landscape') deviceOrientation = state.deviceOrientation;
    renderDevice();
    renderPreamble();
    scope.value = state.scope;
    setPicking(state.picking);
    renderEditor();
    setSettings(!!state.settings);
    applyingState = false;
    // Both sidebar startup and toolbar reconnection deliver page state here.
    if (state.url && connectionWarning) setConnectionWarning(false);
  }
  function setConnectionWarning(value: boolean) {
    const prompt = $('.connection-prompt');
    const changed = connectionWarning !== value;
    const restoreFocus = shadow.activeElement === prompt;
    connectionWarning = value;
    prompt.hidden = !value || settings;
    $('.connection-shade').hidden = prompt.hidden;
    if (value && changed && !settings) prompt.focus({ preventScroll: true });
    else if (!value && restoreFocus) $('.select').focus({ preventScroll: true });
  }
  function connectionError(error?: unknown) {
    setConnectionWarning(true);
    if (error) console.debug('anmerko connection:', error);
  }
  async function changeLayout(mode: string) {
    if (captureBusy) { status('Finish or cancel the screenshot first.'); return; }
    if (saving || preambleSaving || themeSaving || deletionPreferenceSaving || componentContextSaving || sending) { status('Finishing your save…'); return; }
    if (integration?.dockViaToolbar && !native && mode === 'dock') {
      setMinimized(false);
      status('Click anmerko in Firefox’s toolbar or Extensions menu to dock this panel.');
      return;
    }
    try {
      componentCapture.cancel();
      await integration?.changeLayout(mode, viewState(), mobile);
    } catch (error) {
      console.error('anmerko layout:', error);
      status('Could not change layout. Click anmerko in the browser toolbar to open the sidebar.', true);
    }
  }
  function updateDockButton() {
    $('.dock').hidden = !native && (!canDock || mobile);
    $('.dock').replaceChildren(icon(native ? 'unpin' : 'pin'));
    $('.dock').setAttribute('aria-label', native ? 'Float panel' : 'Dock sidebar');
    $('.dock').title = native ? 'Float panel over the page' : integration?.dockViaToolbar ? 'Dock using anmerko’s toolbar icon' : 'Dock sidebar beside the page';
  }

  function syncLayout() {
    if (!alive) return;
    const compact = mobile || matchMedia('(pointer: coarse)').matches;
    const next = !compact && $('.panel').clientWidth >= WIDE_LAYOUT_MIN_WIDTH;
    if (next === wide) return;
    wide = next;
    renderView();
  }

  function updateViewport() {
    const viewport = window.visualViewport;
    app.style.setProperty('--viewport-height', `${viewport?.height ?? innerHeight}px`);
    app.style.setProperty('--viewport-bottom', `${Math.max(0, innerHeight - ((viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)))}px`);
    resizeChatInput();
    applyDevicePreview();
    scheduleDraw();
  }
  function setMinimized(value: boolean) {
    $('.panel').hidden = !native && ((presentation === 'remote' && !composeOnPage) || value || picking);
    if (value && shadow.activeElement instanceof HTMLElement) shadow.activeElement.blur();
    updateViewport();
  }
  let minimizing = false;
  let minimizeAnimation: Animation | undefined;
  async function minimize() {
    if (minimizing || captureBusy) return;
    if (saving || preambleSaving || themeSaving || deletionPreferenceSaving || componentContextSaving || sending) { status('Finishing your save…'); return; }
    // Firefox must close its sidebar within the original user gesture.
    if (native && integration?.dockViaToolbar) { await changeLayout('minimized'); return; }
    const panel = $('.panel');
    let animation: Animation | undefined;
    minimizing = true;
    panel.inert = true;
    try {
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        animation = panel.animate([
          { transform: 'none', opacity: 1, transformOrigin: 'bottom right' },
          { transform: 'translate(-14px, -14px) scale(.35, .06)', opacity: 0, transformOrigin: 'bottom right' },
        ], { duration: 240, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
        minimizeAnimation = animation;
        try { await animation.finished; } catch { return; }
      }
      if (!alive) return;
      if (native) await changeLayout('minimized');
      else setMinimized(true);
    } finally {
      animation?.cancel();
      minimizeAnimation = undefined;
      panel.inert = false;
      minimizing = false;
    }
  }

  function visibleNotes() { return scope.value === 'all' ? notes : notes.filter(note => samePage(note.pageUrl, url)); }
  function status(text = '', error = false) {
    panelStatus(text, { error });
  }
  function showError(error: unknown) {
    console.error('anmerko:', error);
    if (alive) status(runtime.storageError, true);
  }
  async function refresh() {
    const version = ++readVersion;
    try {
      const loaded = await readNotes(store);
      if (!alive || version !== readVersion) return;
      notes = loaded;
      renderNotes();
    } catch (error) { showError(error); }
  }
  function setPicking(value: boolean) {
    picking = value;
    if (value) locatedId = null;
    setMinimized(false);
    $('.picker-bar').hidden = !value || native;
    const selectLabel = value ? 'Cancel Selection' : 'Select Element';
    $<HTMLButtonElement>('.select').setAttribute('aria-label', selectLabel);
    $<HTMLButtonElement>('.select').title = selectLabel;
    touch = null;
    touchPointers.clear();
    highlighted = null;
    $('.outline').hidden = true;
    $('.hover-label').hidden = true;
    drawPins();
    syncState();
  }
  function rectFor(element: Element) {
    const rect = element.getBoundingClientRect();
    return rect.width && rect.height && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth ? rect : null;
  }
  function drawHighlight() {
    if (native) return;
    const rect = !draft && highlighted?.isConnected ? rectFor(highlighted) : null;
    const outline = $('.outline');
    const label = $('.hover-label');
    outline.hidden = !rect;
    label.hidden = !rect || !picking;
    if (!rect) return;
    Object.assign(outline.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    label.textContent = highlighted!.localName + (highlighted!.id ? `#${shorten(highlighted!.id, 35)}` : '');
    Object.assign(label.style, { top: `${Math.max(4, rect.top - 28)}px`, left: `${Math.max(4, Math.min(rect.left, innerWidth - 180))}px` });
  }
  function noteRect(note: Note) {
    if (note.kind === 'page' || !samePage(note.pageUrl, pageUrl())) return null;
    if (note.screenshot) {
      const { region, scroll } = note.screenshot;
      return new DOMRect(region.x + scroll.x - scrollX, region.y + scroll.y - scrollY, region.width, region.height);
    }
    const element = resolveElement(note.element);
    return element ? rectFor(element) : null;
  }
  function drawEditorShade() {
    const shade = $('.editor-shade');
    shade.hidden = native || !draft || !samePage(draft.pageUrl, pageUrl()) || picking || settings || (activeTab !== 'comments' && !wide)
      || (presentation !== 'remote' && $('.panel').hidden);
    if (shade.hidden || !draft) return;
    const rect = noteRect(draft);
    const cutout = $('.editor-cutout');
    const visible = !!rect && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
    cutout.hidden = !visible;
    shade.classList.toggle('has-target', visible);
    if (rect && visible) {
      Object.assign(cutout.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    }
  }
  function drawPins() {
    if (native) return;
    const pins = $('.pins');
    const positions = visibleNotes().flatMap((note, index) => {
      if (!samePage(note.pageUrl, url)) return [];
      const rect = noteRect(note);
      if (!rect || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return [];
      return [{ note, index, rect, top: Math.max(2, rect.top - 12), left: Math.max(2, Math.min(rect.left - 12, innerWidth - 26)) }];
    });
    const signature = JSON.stringify([locatedId, picking, positions.map(({ note, index, rect, top, left }) => [note.id, note.updatedAt, index, rect.x, rect.y, rect.width, rect.height, top, left])]);
    if (signature === pinsSignature) return;
    pinsSignature = signature;
    pins.replaceChildren();
    positions.forEach(({ note, index, rect, top, left }) => {
      const outline = document.createElement('div');
      outline.className = 'saved-outline';
      outline.classList.toggle('active', note.id === locatedId);
      outline.dataset.noteId = note.id;
      outline.setAttribute('aria-hidden', 'true');
      Object.assign(outline.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      const pin = document.createElement('button');
      pin.className = 'pin';
      pin.classList.toggle('active', note.id === locatedId);
      pin.dataset.noteId = note.id;
      pin.disabled = picking;
      pin.textContent = String(index + 1);
      pin.setAttribute('aria-label', `Edit comment ${index + 1}`);
      pin.title = shorten(note.comment, 90);
      pin.style.top = `${top}px`;
      pin.style.left = `${left}px`;
      pin.addEventListener('click', () => editNote(note));
      pins.append(outline, pin);
    });
  }
  function draw() { frame = 0; drawEditorShade(); drawHighlight(); drawPins(); }
  function scheduleDraw() { if (alive && !frame) frame = requestAnimationFrame(draw); }
  function liveHierarchy(note: Note) {
    if (!note.element || !samePage(note.pageUrl, pageUrl())) return null;
    const element = resolveElement(note.element);
    return element ? elementHierarchy(element) : null;
  }
  function commentView(note: Note, number: number, editing = false) {
    // Recover ancestry for older comments when their page is available.
    const missingHierarchy = note.element && !note.element.hierarchy?.length;
    const hierarchy = !native && missingHierarchy ? liveHierarchy(note) : null;
    const displayNote: Note = hierarchy && note.element
      ? { ...note, element: { ...note.element, hierarchy } } : note;
    const view = createCommentCard(displayNote, number, editing, editing ? () => {
      componentCapture.cancel();
      if (draft?.element && draft.id === note.id) {
        delete draft.element.componentContext;
        changeDraft(true);
        view.setComponentContext();
        syncState();
        $<HTMLTextAreaElement>('#comment')?.focus({ preventScroll: true });
      }
    } : undefined);
    if (native && missingHierarchy && samePage(note.pageUrl, url)) {
      // The sidebar has its own DOM. Ask the connected page for display-only
      // ancestry; do not scroll, highlight, or rewrite the saved comment.
      void integration!.hierarchy(note).then(parts => {
        if (alive && view.card.isConnected && samePage(note.pageUrl, url) && parts?.length) view.setHierarchy(parts);
      }).catch(() => { /* Keep the saved locator if the page is unavailable. */ });
    }
    if (note.screenshot) {
      const photo = privateImage(note.screenshot.dataUrl, editing ? 'Screenshot to comment on' : 'Comment screenshot');
      photo.className = 'screenshot-preview';
      view.card.querySelector('.note-metadata')!.append(photo);
    }
    const locate = view.card.querySelector<HTMLButtonElement>('.locate')!;
    locate.disabled = !samePage(note.pageUrl, url);
    locate.addEventListener('click', async () => {
      try {
        const found = native ? await integration!.locate(note, false) : locateNote(note, false);
        status(found ? `${note.screenshot ? 'Screenshot region' : 'Element'} highlighted on the page.` : 'This element has changed or is no longer on the page. Your comment is still saved.', !found);
      } catch (error) { connectionError(error); }
    });
    return view;
  }
  function renderNotes() {
    if (locatedId && !notes.some(note => note.id === locatedId)) locatedId = null;
    const filtered = visibleNotes();
    $('.count').textContent = `${filtered.length} comment${filtered.length === 1 ? '' : 's'}`;
    renderPrompt();
    const list = $('.notes');
    noteViews.forEach(dispose => dispose());
    noteViews = [];
    list.replaceChildren();
    if (!filtered.length && !draft) {
      list.innerHTML = '<div class="empty">No comments yet.</div>';
    }
    filtered.forEach((note, index) => {
      const { card, dispose } = commentView(note, index + 1);
      noteViews.push(dispose);
      card.querySelector('.edit')!.addEventListener('click', () => editNote(note));
      card.querySelector('.delete')!.addEventListener('click', () => {
        if (deleting) return;
        if (confirmIndividualDeletion) showDeleteConfirmation({ kind: 'single', note });
        else void deleteComment(note);
      });
      if (scope.value === 'all') {
        const label = card.querySelector<HTMLElement>('.page-label')!;
        label.hidden = false;
        label.textContent = note.pageUrl;
        label.title = note.pageUrl;
      }
      list.append(card);
    });
    drawPins();
  }
  function editNote(note: Note) {
    if (draft) { status('Save or cancel your current draft before editing another comment.', true); return; }
    setMinimized(false);
    componentCapture.cancel();
    draft = structuredClone(note);
    beginDraftIdentity();
    composeOnPage = presentation === 'remote';
    setSettings(false);
    renderEditor();
  }
  function locateNote(note: Note, parent: boolean, identity?: DraftTargetIdentity) {
    if (note.kind === 'page' || !samePage(note.pageUrl, pageUrl())) return null;
    if (note.screenshot) {
      if (parent) return null;
      const { region, scroll, fullPage } = note.screenshot;
      if (fullPage) window.scrollTo({ left: scroll.x, top: 0, behavior: 'instant' });
      else window.scrollTo({ left: Math.max(0, scroll.x + region.x + region.width / 2 - innerWidth / 2), top: Math.max(0, scroll.y + region.y + region.height / 2 - innerHeight / 2), behavior: 'instant' });
      highlighted = null;
    } else {
      const element = resolveElement(note.element);
      const target = parent
        ? element?.parentElement || (element?.getRootNode() instanceof ShadowRoot ? (element.getRootNode() as ShadowRoot).host : null) : element;
      if (!target || target === document.documentElement) return null;
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      highlighted = parent ? target : null;
      if (parent) {
        drawHighlight();
        const captured = captureElement(target);
        if (identity && identity.viewToken === viewToken && draft?.element && draft.id === identity.draftId
          && (draftToken === identity.draftToken || revision <= identity.revision)) {
          draftToken = identity.draftToken;
          targetToken = identity.targetToken;
          revision = Math.max(revision, identity.revision);
          draft.element = captured;
          enrichDraft(target);
        }
        return captured;
      }
    }
    locatedId = note.id;
    drawHighlight();
    drawPins();
    return true;
  }
  function renderEditor() {
    scheduleDraw();
    if (!draft) composeOnPage = false;
    app.classList.toggle('composing', composeOnPage && !native);
    if (presentation === 'remote') setMinimized(false);
    app.classList.toggle('editing', !!draft);
    const slot = $('.editor-slot');
    disposeEditor?.();
    disposeEditor = undefined;
    editorView = undefined;
    slot.replaceChildren();
    $<HTMLButtonElement>('.select').disabled = !!draft || captureBusy || (native && !url);
    $<HTMLButtonElement>('.capture').disabled = !runtime.capture || !!draft || captureBusy || (native && !url);
    for (const selector of ['.dock', '.minimize', '.settings-button', '.close']) $<HTMLButtonElement>(selector).disabled = captureBusy;
    scope.disabled = captureBusy || (native && !url);
    if (!draft) {
      renderNotes(); syncState();
      return;
    }
    if (native && composeOnPage) {
      slot.innerHTML = '<div class="draft-on-page"><p>Write your comment in the editor on the page.</p><button class="secondary edit-in-sidebar" type="button"><span data-icon="edit"></span>Edit in Sidebar</button></div>';
      renderIcons(slot);
      slot.querySelector('.edit-in-sidebar')!.addEventListener('click', () => { composeOnPage = false; changeDraft(); renderEditor(); });
      renderNotes();
      syncState();
      return;
    }
    const filtered = visibleNotes();
    const index = filtered.findIndex(note => note.id === draft!.id);
    const view = commentView(draft, index < 0 ? filtered.length + 1 : index + 1, true);
    editorView = view;
    disposeEditor = view.dispose;
    slot.append(view.card);
    const textarea = slot.querySelector('textarea')!;
    textarea.value = draft.comment;
    const parentButton = slot.querySelector<HTMLButtonElement>('.parent')!;
    parentButton.hidden = !draft.element;
    const element = samePage(draft.pageUrl, url) && draft.element ? resolveElement(draft.element) : null;
    const parent = element?.parentElement || (element?.getRootNode() instanceof ShadowRoot ? (element.getRootNode() as ShadowRoot).host : null);
    parentButton.disabled = saving || !samePage(draft.pageUrl, url) || (!native && (!parent || parent === document.documentElement));
    parentButton.addEventListener('click', async () => {
      if (native && draft?.element && !saving) {
        const owner = draft;
        componentCapture.cancel();
        delete owner.element.componentContext;
        changeDraft(true);
        editorView?.setComponentContext();
        const identity: DraftTargetIdentity = { viewToken, draftId: owner.id, draftToken, targetToken, revision };
        const requestedUrl = url;
        parentButton.disabled = true;
        syncState();
        try {
          const element = await integration!.locate(owner, true, identity);
          if (draft === owner && targetToken === identity.targetToken && url === requestedUrl) {
            if (element && typeof element !== 'boolean' && draft.element) {
              draft.element = element;
              changeDraft();
              // The page controller already owns this target and its pending
              // enrichment. Avoid echoing the generic parent snapshot back and
              // cancelling that lookup; later typing still syncs normally.
              applyingState = true;
              try { renderEditor(); } finally { applyingState = false; }
            } else { parentButton.disabled = true; status('No parent element is available on this page.'); }
          }
        } catch (error) {
          if (draft === owner && targetToken === identity.targetToken && url === requestedUrl) connectionError(error);
        }
      } else if (draft?.element && parent && !saving && samePage(draft.pageUrl, pageUrl())) {
        componentCapture.cancel();
        draft.element = captureElement(parent); changeDraft(true); highlighted = parent; drawHighlight(); renderEditor();
        enrichDraft(parent);
      }
    });
    textarea.disabled = saving;
    slot.querySelector<HTMLButtonElement>('.save')!.disabled = saving;
    slot.querySelector<HTMLButtonElement>('.cancel')!.disabled = saving;
    textarea.addEventListener('input', () => { if (draft) { draft.comment = textarea.value; changeDraft(); syncState(); } });
    textarea.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void commitDraft(); }
    });
    slot.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); void commitDraft(); });
    slot.querySelector('.cancel')!.addEventListener('click', () => { if (!saving) { componentCapture.cancel(); draft = null; clearDraftIdentity(); highlighted = null; renderEditor(); drawHighlight(); status(); } });
    renderNotes();
    slot.scrollIntoView({ block: 'nearest' });
    if (native) {
      // The selecting click belongs to the page document. Focusing an input
      // inside the sidebar does not move browser focus there on its own, so
      // ask the sidebar window to take focus before focusing the field again
      // after the remote state has settled.
      try { window.focus(); } catch {}
      requestAnimationFrame(() => {
        if (!alive || !draft || composeOnPage || settings) return;
        $<HTMLTextAreaElement>('#comment')?.focus({ preventScroll: true });
      });
    } else textarea.focus();
    syncState();
  }
  async function commitDraft() {
    if (!draft || saving) return;
    if (!draft.comment.trim()) { status('Write a comment before saving.', true); return; }
    componentCapture.cancel();
    saving = true;
    const save = $<HTMLButtonElement>('.save');
    save.disabled = true;
    $<HTMLButtonElement>('.cancel').disabled = true;
    const field = $<HTMLTextAreaElement>('#comment');
    field.disabled = true;
    const saved = { ...draft, comment: draft.comment.trim(), updatedAt: new Date().toISOString() };
    try {
      await saveNote(store, saved);
      if (!alive) return;
      if (draft?.id === saved.id) { draft = null; clearDraftIdentity(); }
      highlighted = null;
      renderEditor();
      await refresh();
      drawHighlight();
      status('Comment saved.');
    } catch (error) {
      if (!alive) return;
      showError(error);
      save.disabled = false;
      $<HTMLButtonElement>('.cancel').disabled = false;
      field.disabled = false;
    } finally { saving = false; }
  }
  function ownEvent(event: Event) { return event.composedPath().includes(host); }
  async function startCapture() {
    if (!alive || !runtime.capture || draft || captureBusy) return;
    if (native) {
      try { await integration!.startCapture(); }
      catch (error) { connectionError(error); }
      return;
    }
    setPicking(false); setSettings(false); status();
    captureBusy = true;
    captureAbort = new AbortController();
    renderEditor();
    const source = { pageUrl: pageUrl(), pageTitle: document.title };
    try {
      const screenshot = await selectScreenshot(app, mobile, runtime.capture, captureAbort.signal);
      if (screenshot && alive) {
        const time = new Date().toISOString();
        draft = { id: createUuid(), ...source, comment: '', screenshot, createdAt: time, updatedAt: time };
        beginDraftIdentity();
        composeOnPage = presentation === 'remote';
      }
    } catch (error) {
      const message = `${error instanceof Error ? error.message : 'Could not capture this page.'} Open anmerko from the toolbar and try again.`;
      status(message, true);
      if (presentation === 'remote') integration?.captureError(message);
    } finally {
      captureBusy = false; captureAbort = null;
      if (alive) { renderEditor(); if (!draft) $('.select').focus(); }
    }
  }
  function eventElement(event: Event): Element | undefined {
    return event.composedPath().find(node => node instanceof Element) as Element | undefined;
  }
  function selectElement(element?: Element) {
    if (!element || !element.isConnected || element === document.documentElement) return;
    componentCapture.cancel();
    const time = new Date().toISOString();
    draft = { id: createUuid(), pageUrl: pageUrl(), pageTitle: document.title,
      comment: '', element: captureElement(element), createdAt: time, updatedAt: time };
    beginDraftIdentity();
    // When the sidebar is open, keep the editor there instead of opening a
    // second editor over the page.
    composeOnPage = false;
    setPicking(false);
    highlighted = element;
    drawHighlight();
    renderEditor();
    enrichDraft(element);
  }
  function enrichDraft(element: Element) {
    const owner = draft;
    const target = owner?.element;
    if (!owner || !target || !componentContextReady || !componentContextEnabled || componentContextSaving || native) return;
    const capturedUrl = pageUrl();
    const identity: DraftTargetIdentity = { viewToken, draftId: owner.id, draftToken, targetToken, revision };
    componentCapture.start(runtime, element, target.selectorPath,
      () => alive && !saving && draft === owner && draft.element === target && pageUrl() === capturedUrl
        && componentContextReady && componentContextEnabled && !componentContextSaving,
      value => {
        target.componentContext = value;
        editorView?.setComponentContext(value);
        syncState({ ...identity, value });
      });
  }
  document.addEventListener('pointermove', event => {
    if (!picking) return;
    if (event.pointerType === 'touch') {
      if (touch?.id === event.pointerId && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 12) touch.moved = true;
      // Leave browser panning and pinch zoom enabled; don't highlight while scrolling.
      event.stopImmediatePropagation();
      return;
    }
    highlighted = ownEvent(event) ? null : eventElement(event) || null;
    drawHighlight();
  }, { capture: true, signal: abort.signal });
  document.addEventListener('pointerdown', event => {
    // A new gesture on the panel is intentional; compatibility mouse events
    // from the selecting tap have no new pointerdown and remain suppressed.
    if (ownEvent(event)) { suppressMouseUntil = 0; return; }
    if (!picking) return;
    event.stopImmediatePropagation();
    if (event.pointerType !== 'touch') { event.preventDefault(); return; }
    touchPointers.add(event.pointerId);
    if (touchPointers.size > 1) { if (touch) touch.moved = true; return; }
    touch = { id: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), moved: false, element: eventElement(event) };
  }, { capture: true, signal: abort.signal });
  document.addEventListener('pointerup', event => {
    if (!picking || ownEvent(event)) return;
    event.stopImmediatePropagation();
    if (event.pointerType !== 'touch') { event.preventDefault(); return; }
    touchPointers.delete(event.pointerId);
    const candidate = touch;
    touch = null;
    suppressMouseUntil = performance.now() + 800;
    if (candidate?.id === event.pointerId && !candidate.moved && !touchPointers.size
      && performance.now() - candidate.started < 700
      && Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) <= 12) {
      event.preventDefault();
      selectElement(candidate.element);
    }
  }, { capture: true, signal: abort.signal });
  document.addEventListener('pointercancel', event => {
    touchPointers.delete(event.pointerId);
    if (touch?.id === event.pointerId) touch = null;
    if (picking) suppressMouseUntil = performance.now() + 800;
  }, { capture: true, signal: abort.signal });
  // Stop site touch handlers while selecting, without cancelling native scrolling.
  for (const name of ['touchstart', 'touchmove', 'touchend']) {
    document.addEventListener(name, event => {
      if ((picking || performance.now() < suppressMouseUntil) && !ownEvent(event)) event.stopImmediatePropagation();
    }, { capture: true, passive: true, signal: abort.signal });
  }
  for (const name of ['mousedown', 'mouseup', 'dblclick', 'auxclick', 'contextmenu']) {
    document.addEventListener(name, event => {
      if (performance.now() >= suppressMouseUntil && (!picking || ownEvent(event))) return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, { capture: true, signal: abort.signal });
  }
  document.addEventListener('click', event => {
    // A touch tap can emit a compatibility click after opening the editor.
    // Firefox 142 may retarget it into the newly rendered editor. A fresh panel
    // pointerdown clears this guard so the next deliberate tap still works.
    const touchClick = event instanceof PointerEvent && event.pointerType === 'touch';
    if (performance.now() < suppressMouseUntil && (!ownEvent(event) || touchClick)) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (!picking || ownEvent(event)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    selectElement(eventElement(event));
  }, { capture: true, signal: abort.signal });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && picking) { event.preventDefault(); event.stopImmediatePropagation(); cancelSelection(); }
  }, { capture: true, signal: abort.signal });
  document.addEventListener('scroll', scheduleDraw, { capture: true, passive: true, signal: abort.signal });
  window.addEventListener('resize', updateViewport, { signal: abort.signal });
  window.visualViewport?.addEventListener('resize', updateViewport, { signal: abort.signal });
  window.visualViewport?.addEventListener('scroll', updateViewport, { signal: abort.signal });
  $('.select').addEventListener('click', () => { if (!draft) { status(); setPicking(!picking); if (!native) $('.picker-bar button').focus(); } });
  $('.capture').addEventListener('click', event => { if (event.isTrusted) { void startCapture(); } });
  function cancelSelection() {
    setPicking(false);
    $('.select').focus();
  }
  $('.picker-bar button').addEventListener('click', cancelSelection);
  $('.minimize').addEventListener('click', () => { void minimize(); });
  $('.dock').addEventListener('click', () => { if (!mobile) void changeLayout(native ? 'overlay' : 'dock'); });
  $('.comments-tab').addEventListener('click', () => setActiveTab('comments'));
  $('.chat-tab').addEventListener('click', () => setActiveTab('chat'));
  $('.tabs').addEventListener('keydown', event => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('tab')) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    if (!runtime.agent) return;
    event.preventDefault();
    const next: ChatTab = event.key === 'ArrowLeft' || event.key === 'Home' ? 'comments' : 'chat';
    setActiveTab(next);
  });
  $('.device-button').addEventListener('click', () => setDeviceMenu(!!$('#device-menu').hidden));
  for (const option of shadow.querySelectorAll<HTMLButtonElement>('.device-option')) {
    option.addEventListener('click', () => setDevice(option.dataset.device as DevicePreset));
  }
  $('.device-orientation').addEventListener('click', toggleDeviceOrientation);
  $('#device-menu').addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    const items = [...$('#device-menu').querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].filter(item => !item.disabled);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDeviceMenu(false, true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const current = items.indexOf(target as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  });
  const dismissDeviceMenu = (event: Event) => {
    const menu = $('#device-menu');
    if (menu.hidden) return;
    const path = event.composedPath();
    if (!path.includes(menu) && !path.includes($('.device-button'))) setDeviceMenu(false);
  };
  document.addEventListener('pointerdown', dismissDeviceMenu, { capture: true, signal: abort.signal });
  document.addEventListener('focusin', dismissDeviceMenu, { capture: true, signal: abort.signal });
  $('.open-agent-settings').addEventListener('click', openAgentSettings);
  const chatInput = $<HTMLTextAreaElement>('.chat-input');
  chatInput.addEventListener('input', () => { resizeChatInput(); renderChatComposer(); });
  chatInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void sendChatMessage();
    }
  });
  $('.chat-composer').addEventListener('submit', event => {
    event.preventDefault();
    void sendChatMessage();
  });
  $('.settings-button').addEventListener('click', () => {
    setSettings(!settings);
    (settings ? $('.settings-back') : $('.settings-button')).focus({ preventScroll: true });
  });
  $('.settings-back').addEventListener('click', () => { setSettings(false); focusSettingsTrigger(); });
  for (const button of shadow.querySelectorAll<HTMLButtonElement>('.theme-option')) {
    button.addEventListener('click', () => void saveTheme(button.dataset.theme as ThemePreference));
  }
  $('#preamble').addEventListener('input', () => {
    const value = $<HTMLTextAreaElement>('#preamble').value;
    preambleDraft = value === preamble ? null : value;
    preambleStatus(preambleDraft === null ? '' : 'Unsaved changes.', { persistent: true });
    renderPreamble();
    syncState();
  });
  $('.save-preamble').addEventListener('click', () => void savePreamble());
  $('.reset-preamble').addEventListener('click', () => void savePreamble(true));
  $('.save-agent').addEventListener('click', () => void saveAgent());
  scope.addEventListener('change', () => { if (sending) return; status(); renderNotes(); syncState(); });
  async function copyToClipboard() {
    const copied = visibleNotes();
    if (!copied.length || !preambleReady || deleting) return;
    const prompt = buildPrompt(copied, preamble);
    try {
      await navigator.clipboard.writeText(prompt);
      if (!alive) return;
      copyFailed = false;
      copiedComments = copied;
      renderPrompt();
      status(`Copied ${copied.length} comment${copied.length === 1 ? '' : 's'}.${copied.some(note => note.screenshot) ? ' Download the images to attach them with the prompt.' : ''}`);
    } catch {
      if (!alive) return;
      copyFailed = true;
      copiedComments = null;
      renderPrompt();
      status('Could not copy. Use Download Markdown + Images to export your comments.', true);
    }
  }
  $('.copy').addEventListener('click', copyToClipboard);
  $('.send-agent').addEventListener('click', async () => {
    const target = visibleNotes();
    if (!target.length || !preambleReady || deleting || sending || !runtime.agent) return;
    if (!agentToken) {
      try {
        const config = await runtime.agent.read();
        agentUrl = config.url || DEFAULT_AGENT_BRIDGE_URL;
        agentToken = config.token;
        renderAgent();
      } catch {}
    }
    if (!agentToken) {
      setSettings(true);
      agentStatus('Set up the agent bridge before sending.', { error: true });
      $<HTMLInputElement>('#agent-url').focus();
      return;
    }
    const prompt = buildPrompt(target, preamble);
    sending = true;
    renderPrompt();
    status(`Sending ${target.length} comment${target.length === 1 ? '' : 's'} to the agent…`, false);
    try {
      try {
        await navigator.clipboard.writeText(prompt);
      } catch {
        throw new Error('Could not copy the prompt. Your comments were not sent or deleted.');
      }
      if (!alive) return;
      const { session } = await runtime.agent.send(prompt);
      if (!alive) return;
      copiedComments = target;
      await deleteComments(target,
        `Sent to ${agentDisplayName(session)}.${target.some(note => note.screenshot) ? ' Screenshot images were not sent.' : ''} Comments deleted.`,
        'Prompt sent, but comments changed. Review them and try again.');
    } catch (error) {
      if (!alive) return;
      status(error instanceof Error ? error.message : 'Could not send to the agent.', true);
    } finally {
      sending = false;
      if (alive) renderPrompt();
    }
  });
  const deleteDialog = $<HTMLDialogElement>('.delete-dialog');
  function confirmDelete() {
    renderPrompt();
    const current = visibleNotes();
    if (!current.length || deleting) return;
    if (saving) { status('Finishing your save…'); return; }
    showDeleteConfirmation({ kind: 'all', notes: current });
  }
  function showDeleteConfirmation(request: PendingDeletion) {
    if (deleting || deleteDialog.open) return;
    pendingDeletion = request;
    const all = request.kind === 'all';
    $('#delete-title').textContent = all ? 'Delete All Comments?' : 'Delete Comment?';
    $('.delete-dialog .button-label').textContent = all ? 'Delete All Comments' : 'Delete Comment';
    const description = request.kind === 'single' ? 'this comment'
      : request.notes.length === 1 ? 'this comment' : `all ${request.notes.length} comments`;
    $('#delete-description').textContent = `This will delete ${description}. This cannot be undone.`;
    deleteDialog.returnValue = '';
    deleteDialog.showModal();
  }
  $('.clear-copied').addEventListener('click', confirmDelete);
  deleteDialog.addEventListener('close', () => {
    const request = pendingDeletion;
    pendingDeletion = null;
    if (deleteDialog.returnValue !== 'delete' || !request) return;
    if (request.kind === 'all') void deleteComments(request.notes);
    else void deleteComment(request.note);
  });
  async function deleteComment(note: Note) {
    if (deleting || !alive) return;
    deleting = true;
    renderPrompt();
    try {
      await removeNote(store, note.id);
      if (!alive) return;
      if (draft?.id === note.id) { draft = null; clearDraftIdentity(); renderEditor(); }
      await refresh();
      status('Comment deleted.');
    } catch (error) { if (alive) showError(error); }
    finally { deleting = false; if (alive) renderPrompt(); }
  }
  async function deleteComments(confirmed: Note[], successMessage = 'Comments deleted.', changedMessage = 'Comments changed. Review them and try again.') {
    if (deleting || !alive) return;
    deleting = true;
    renderPrompt();
    try {
      // Recheck storage after confirmation so a stale panel cannot clear
      // comments added or edited while the confirmation was open.
      const stored = await readNotes(store);
      const current = scope.value === 'all' ? stored : stored.filter(note => samePage(note.pageUrl, url));
      if (!alive) return;
      if (commentSignature(confirmed) !== commentSignature(current)) {
        copiedComments = null;
        await refresh();
        status(changedMessage);
        return;
      }
      const results = await Promise.allSettled(confirmed.map(note => removeNote(store, note.id)));
      if (!alive) return;
      copiedComments = null;
      if (draft && confirmed.some((note, index) => note.id === draft?.id && results[index].status === 'fulfilled')) {
        draft = null;
        clearDraftIdentity();
        highlighted = null;
        renderEditor();
      }
      await refresh();
      const failed = results.filter(result => result.status === 'rejected').length;
      status(failed ? 'Some comments could not be deleted. Try deleting the remaining comments again.' : successMessage, !!failed);
    } catch (error) { if (alive) showError(error); }
    finally { deleting = false; if (alive) renderPrompt(); }
  }
  $('.download').addEventListener('click', event => {
    if (!event.isTrusted || !preambleReady || !visibleNotes().length) return;
    try {
      downloadFile(new Blob([feedbackArchive(visibleNotes(), preamble)], { type: 'application/zip' }), 'anmerko-comments.zip');
      status('Download started. Extract the ZIP and attach its images with the prompt.');
    } catch { status('Could not download the files. Your comments are still saved.', true); }
  });
  const unsubscribe = store.subscribe(changes => {
    if (changes[COMPONENT_CONTEXT_KEY]) { ++componentContextVersion; applyComponentPreference(changes[COMPONENT_CONTEXT_KEY].newValue); }
    if (changes[CONFIRM_DELETE_KEY]) { ++deletionPreferenceVersion; applyDeletionPreference(changes[CONFIRM_DELETE_KEY].newValue); }
    if (changes[THEME_KEY]) { ++themeVersion; applyTheme(changes[THEME_KEY].newValue); }
    if (changes[PREAMBLE_KEY]) { ++preambleVersion; applyPreamble(changes[PREAMBLE_KEY].newValue); }
    if (changes[AGENT_BRIDGE_URL_KEY] || changes[AGENT_BRIDGE_TOKEN_KEY]) {
      if (!agentSaving) { ++agentVersion; void loadAgent(); }
      resetChat();
    }
    if (Object.keys(changes).some(key => key.startsWith(STORAGE_PREFIX))) void refresh();
  });
  // Handles SPA route changes without injecting into the page's JavaScript world.
  const navigation = window.setInterval(() => {
    if (native) return;
    if (title !== document.title) { title = document.title; syncState(); }
    const current = pageUrl();
    if (current !== url) {
      componentCapture.cancel();
      captureAbort?.abort();
      url = current;
      viewToken = createUuid();
      if (draft?.element) changeDraft(true);
      locatedId = null;
      setPicking(false);
      if (draft) renderEditor();
      renderNotes();
      status(draft ? 'Page changed. Your draft will be saved to the page where you started the comment.' : 'Showing comments for this page.');
      syncState();
    }
    scheduleDraw();
  }, 650);
  function close(): boolean {
    if (!alive) return true;
    if (saving || preambleSaving || themeSaving || deletionPreferenceSaving || componentContextSaving || sending) { setMinimized(false); status('Finishing your save…'); return false; }
    if (draft?.comment.trim()) { setMinimized(false); status('Save or cancel your draft before closing.', true); setSettings(false); return false; }
    if (preambleDraft !== null) { setMinimized(false); setSettings(true); status('Save or restore your preamble before closing.', true); return false; }
    if (native) { void changeLayout('closed'); return false; }
    dispose();
    return true;
  }
  function dispose() {
    if (!alive) return;
    alive = false;
    componentCapture.cancel();
    minimizeAnimation?.cancel();
    captureAbort?.abort();
    stopChatTimer();
    ++chatGeneration;
    stopActivityTimer();
    ++activityGeneration;
    abort.abort();
    layoutObserver.disconnect();
    restoreDevicePreview();
    unsubscribe();
    clearInterval(navigation);
    cancelAnimationFrame(frame);
    noteViews.forEach(dispose => dispose());
    disposeEditor?.();
    host.remove();
    runtime.onDispose?.();
  }
  function reveal() {
    if (!alive) return;
    minimizeAnimation?.cancel();
    setPicking(false);
    setMinimized(false);
    (settings ? $('#preamble') : draft ? $('#comment') ?? $('.edit-in-sidebar') : activeTab === 'chat' ? $('.chat-tab') : $('.select')).focus();
  }
  function present(mode: PresentationMode, dock: boolean, state?: ViewState, notifySidebar = true) {
    if (!alive) return;
    // Toolbar activation can arrive while the minimize animation is still
    // running; cancel it so the panel is not hidden afterwards.
    if (mode !== 'minimized' && mode !== 'closed') minimizeAnimation?.cancel();
    if (mode !== presentation) {
      componentCapture.cancel();
      if (!state && draft?.element) changeDraft(true);
    }
    if (mode !== 'remote') captureAbort?.abort();
    canDock = dock && !mobile;
    presentation = mobile && mode === 'remote' ? 'overlay' : mode;
    if (state) applyState(state);
    else if (presentation !== 'remote' && composeOnPage) { composeOnPage = false; renderEditor(); }
    if (presentation === 'closed') close();
    else {
      setMinimized(presentation === 'minimized');
      updateDockButton();
      if (notifySidebar) syncState();
    }
  }
  const controller: Controller = {
    ready: Promise.resolve(), close, dispose, reveal, viewState, applyState, present, startCapture, status,
    sidebarClosed() {
      if (!alive || presentation !== 'remote') return;
      componentCapture.cancel();
      if (draft?.element) changeDraft(true);
      captureAbort?.abort();
      presentation = 'minimized'; composeOnPage = false; renderEditor(); setPicking(false); setMinimized(true);
    },
    locate: locateNote,
    hierarchy: liveHierarchy,
    connectionFailed(error) {
      viewToken = createUuid();
      revision = 0;
      applyState({ url: '', draft: null, scope: 'all', picking: false, settings: false });
      $<HTMLButtonElement>('.select').disabled = true;
      $<HTMLButtonElement>('.capture').disabled = true;
      connectionError(error);
    },
  };
  $('.close').addEventListener('click', close);
  try {
    const styles = runtime.attachStyles(shadow, abort.signal);
    if (styles) {
      host.style.setProperty('visibility', 'hidden', 'important');
      controller.ready = styles.then(() => {
        if (alive) host.style.removeProperty('visibility');
      }).catch(error => { dispose(); throw error; });
    }
    if (native) {
      // The native panel has no page identity until its startup snapshot arrives.
      $<HTMLButtonElement>('.select').disabled = true;
      $<HTMLButtonElement>('.capture').disabled = true;
      scope.disabled = true;
      setConnectionWarning(true);
    }
    integration?.connect(controller, abort.signal);
  } catch (error) { dispose(); throw error; }
  updateDockButton();
  updateViewport();
  applyTheme('system');
  onSystemThemeChange(() => { if (alive && themePreference === 'system') applyTheme('system'); }, abort.signal);
  void loadTheme();
  void loadDeletionPreference();
  void loadComponentPreference();
  renderPreamble();
  void loadPreamble();
  renderAgent();
  void loadAgent();
  renderDevice();
  syncLayout();
  renderView();
  renderChat();
  renderActivity();
  scheduleActivity(0);
  void refresh();
  return controller;
}
