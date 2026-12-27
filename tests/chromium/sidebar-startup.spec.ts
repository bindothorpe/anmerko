import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';

const bundle = buildSync({ entryPoints: ['tests/chromium/fixtures/sidebar-runtime-harness.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'text' } }).outputFiles[0].text;
const run = (page: import('@playwright/test').Page, expression: string) => page.evaluate(expression);
const withoutActivityProbe = (messages: unknown) => (messages as Array<{ type?: string }>).filter(message => message.type !== 'ANMERKO_AGENT_PROBE');

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 700 });
  await page.goto('http://127.0.0.1:4173');
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction('!!globalThis.sidebarHarness');
});

test('port-owned sidebar startup sends one state handoff even when its snapshot is delayed', async ({ page }) => {
  for (const version of [1, 2]) {
    await run(page, `sidebarHarness.start(${version})`);
    await expect.poll(() => run(page, 'sidebarHarness.snapshotPending()')).toBe(true);
    // No early broadcast may mount the editor before the port snapshot arrives.
    expect(withoutActivityProbe(await run(page, 'sidebarHarness.broadcasts'))).toEqual([]);
    expect(await run(page, 'sidebarHarness.replies.length')).toBe(version - 1);
    await run(page, 'sidebarHarness.releaseSnapshot()');
    await expect.poll(() => run(page, 'sidebarHarness.replies.length')).toBe(version);
    expect(await run(page, 'sidebarHarness.replies.at(-1)')).toEqual({
      version, ok: true, value: await run(page, 'sidebarHarness.state()'),
    });
    // There is no second runtime-message delivery to reorder after the snapshot.
    expect(withoutActivityProbe(await run(page, 'sidebarHarness.broadcasts'))).toEqual([]);
  }
});

test('toolbar activation still broadcasts state to reconnect an already open sidebar', async ({ page }) => {
  await run(page, 'sidebarHarness.toolbar()');
  expect(withoutActivityProbe(await run(page, 'sidebarHarness.broadcasts'))).toEqual([{
    type: 'ANMERKO_VIEW_CHANGED', state: await run(page, 'sidebarHarness.state()'),
  }]);
});

test('native controls wait for a page snapshot and disconnected settings cannot overwrite page state', async ({ page }) => {
  const nativeBundle = buildSync({ entryPoints: ['tests/chromium/fixtures/native-sidebar-harness.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'text' } }).outputFiles[0].text;
  await page.goto('http://127.0.0.1:4173/sidebar.html');
  await page.addScriptTag({ content: nativeBundle });
  await expect.poll(() => run(page, 'nativeHarness.requests.length')).toBe(1);
  const panel = page.getByRole('complementary', { name: 'anmerko feedback panel' });
  const prompt = panel.locator('.connection-prompt');
  const select = panel.getByRole('button', { name: 'Select Element', exact: true });
  await expect(prompt).toBeVisible();
  await expect(select).toBeDisabled();
  await expect(panel.locator('.capture')).toBeHidden();
  await expect(panel.locator('.global-comment')).toHaveCount(0);
  await expect(panel.getByLabel('Comment scope')).toBeDisabled();
  await panel.getByRole('button', { name: 'Extension settings', exact: true }).click();
  await expect(panel.getByLabel('Prompt Preamble')).toBeVisible();
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  expect(await run(page, 'nativeHarness.pageMessages')).toEqual([]);
  await expect(panel.locator('.panel-controls')).toBeHidden();
  await panel.locator('.dock').evaluate(element => (element as HTMLButtonElement).click());
  expect(withoutActivityProbe(await run(page, 'nativeHarness.layoutMessages'))).toEqual([expect.objectContaining({ type: 'ANMERKO_LAYOUT', mode: 'overlay', state: undefined })]);
  await run(page, 'nativeHarness.fail()');
  await expect(prompt).toBeVisible();
  await expect(select).toBeDisabled();
  await run(page, 'nativeHarness.reconnect()');
  await expect.poll(() => run(page, 'nativeHarness.requests.length')).toBe(2);
  await run(page, 'nativeHarness.reply()');
  await expect(prompt).toBeHidden();
  await expect(select).toBeEnabled();
  await run(page, 'nativeHarness.disconnect()');
  await expect(prompt).toBeHidden();
  await expect(select).toBeEnabled();
  // Idle shutdown must not immediately wake the background with another port.
  expect(await run(page, 'nativeHarness.connections')).toBe(1);
  await run(page, 'nativeHarness.reconnect()');
  await expect.poll(() => run(page, 'nativeHarness.connections')).toBe(2);
  await run(page, 'nativeHarness.reply()');
  await expect(prompt).toBeHidden();
  await expect(select).toBeEnabled();
  await run(page, 'nativeHarness.staleReply()');
  await expect(prompt).toBeHidden();
  await expect(select).toBeEnabled();
  await select.click();
  expect(await run(page, 'nativeHarness.pageMessages')).toEqual([{
    type: 'ANMERKO_SET_VIEW', state: expect.objectContaining({ url: 'http://127.0.0.1:4173/page', picking: true }),
  }]);
});

test('wide native sidebar shows comments next to chat instead of tabs', async ({ page }) => {
  const nativeBundle = buildSync({ entryPoints: ['tests/chromium/fixtures/native-sidebar-harness.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'text' } }).outputFiles[0].text;
  await page.setViewportSize({ width: 500, height: 700 });
  await page.goto('http://127.0.0.1:4173/sidebar.html');
  await page.addScriptTag({ content: nativeBundle });
  await expect.poll(() => run(page, 'nativeHarness.requests.length')).toBe(1);
  const panel = page.getByRole('complementary', { name: 'anmerko feedback panel' });
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await expect(panel.locator('.device-button')).toBeVisible();
  await expect(panel.locator('.settings-button')).toBeVisible();
  const controls = await panel.evaluate(element => {
    const root = element.getRootNode() as ShadowRoot;
    const settings = root.querySelector('.settings-button')!.getBoundingClientRect();
    const device = root.querySelector('.device-button')!.getBoundingClientRect();
    return { panelRight: element.getBoundingClientRect().right, settingsRight: settings.right, settingsTop: settings.top, deviceRight: device.right };
  });
  expect(controls.settingsRight).toBeGreaterThan(controls.panelRight - 40);
  expect(controls.settingsTop).toBeLessThan(12);
  expect(controls.deviceRight).toBeLessThanOrEqual(controls.settingsRight);
  await expect(panel.locator('.comments-view')).toBeVisible();
  await expect(panel.locator('.chat')).toBeVisible();
  const bounds = await panel.evaluate(element => {
    const root = element.getRootNode() as ShadowRoot;
    const comments = root.querySelector('.comments-view')!.getBoundingClientRect();
    const chat = root.querySelector('.chat')!.getBoundingClientRect();
    return { commentsLeft: comments.left, commentsRight: comments.right, chatLeft: chat.left, chatRight: chat.right };
  });
  expect(bounds.commentsLeft).toBe(0);
  expect(bounds.chatRight).toBe(500);
  expect(Math.abs(bounds.commentsRight - 250)).toBeLessThanOrEqual(2);
  expect(Math.abs(bounds.chatLeft - 250)).toBeLessThanOrEqual(2);
  expect(bounds.chatLeft).toBeGreaterThanOrEqual(bounds.commentsRight - 1);

  await page.setViewportSize({ width: 499, height: 700 });
  await expect(panel.locator('.tab').first()).toBeVisible();
  await expect(panel.locator('.comments-view')).toBeVisible();
  await expect(panel.locator('.chat')).toBeHidden();
  await panel.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(panel.locator('.chat')).toBeVisible();
  await expect(panel.locator('.comments-view')).toBeHidden();

  await page.setViewportSize({ width: 500, height: 700 });
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await expect(panel.locator('.comments-view')).toBeVisible();
  await expect(panel.locator('.chat')).toBeVisible();
});

test('native sidebar device selection syncs to the page without constraining the sidebar', async ({ page }) => {
  const nativeBundle = buildSync({ entryPoints: ['tests/chromium/fixtures/native-sidebar-harness.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'text' } }).outputFiles[0].text;
  await page.goto('http://127.0.0.1:4173/sidebar.html');
  await page.addScriptTag({ content: nativeBundle });
  await expect.poll(() => run(page, 'nativeHarness.requests.length')).toBe(1);
  await run(page, 'nativeHarness.reply()');
  const panel = page.getByRole('complementary', { name: 'anmerko feedback panel' });
  await panel.getByRole('button', { name: 'Preview device' }).click();
  await panel.getByRole('menuitemradio', { name: /Tablet/ }).click();
  expect(await run(page, 'nativeHarness.pageMessages')).toEqual([{
    type: 'ANMERKO_SET_VIEW',
    state: expect.objectContaining({ device: 'tablet', deviceOrientation: 'portrait' }),
  }]);
  await panel.getByRole('button', { name: 'Preview device' }).click();
  await panel.getByRole('menuitemcheckbox', { name: 'Landscape orientation' }).click();
  expect(await run(page, 'nativeHarness.snapshot()')).toMatchObject({ device: 'tablet', deviceOrientation: 'landscape' });
  expect(await page.evaluate(() => document.body.style.width)).toBe('');
});

test('idle port shutdown preserves the current page, draft and unsaved settings without a keepalive', async ({ page }) => {
  const nativeBundle = buildSync({ entryPoints: ['tests/chromium/fixtures/native-sidebar-harness.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'text' } }).outputFiles[0].text;
  await page.goto('http://127.0.0.1:4173/sidebar.html');
  await page.addScriptTag({ content: nativeBundle });
  await expect.poll(() => run(page, 'nativeHarness.requests.length')).toBe(1);
  await run(page, `nativeHarness.reply({
    draft: { id: 'unsaved', kind: 'page', pageUrl: location.origin + '/page', pageTitle: 'Review page', comment: 'Keep my unfinished comment', createdAt: '2026-09-15T00:00:00Z', updatedAt: '2026-09-15T00:00:00Z' },
    settings: true, preambleDraft: 'Keep my unfinished preamble'
  })`);
  const panel = page.getByRole('complementary', { name: 'anmerko feedback panel' });
  await expect(panel.getByLabel('Prompt Preamble')).toHaveValue('Keep my unfinished preamble');
  const before = await run(page, 'nativeHarness.snapshot()');
  await run(page, 'nativeHarness.disconnect()');
  expect(await run(page, 'nativeHarness.snapshot()')).toEqual(before);
  expect(await run(page, 'nativeHarness.connections')).toBe(1);
  await expect(panel.getByLabel('Prompt Preamble')).toHaveValue('Keep my unfinished preamble');
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(panel.locator('#comment')).toHaveValue('Keep my unfinished comment');
  await expect(panel.locator('.connection-prompt')).toBeHidden();
});
