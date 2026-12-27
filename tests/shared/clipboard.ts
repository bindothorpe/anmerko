import { expect, type Page } from '@playwright/test';
import { buildPrompt, DEFAULT_PROMPT_PREAMBLE, pageUrl, STORAGE_PREFIX, type Note } from '../../src/core';

const panelFor = (page: Page) => page.getByRole('complementary', { name: 'anmerko feedback panel' });

export async function clickCopyPrompt(page: Page) {
  const panel = panelFor(page);
  const direct = panel.getByRole('button', { name: 'Copy Prompt', exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  // Extension agent mode no longer exposes Copy Prompt in the footer; tests
  // that check the prompt still read the saved comments through storage.
  throw new Error('Copy Prompt is hidden while the agent bridge is available.');
}

async function savedPrompt(page: Page): Promise<string> {
  const worker = page.context().serviceWorkers()[0];
  if (!worker) throw new Error('Extension service worker is unavailable.');
  const values = await worker.evaluate(() => chrome.storage.local.get(null)) as Record<string, unknown>;
  const notes = Object.entries(values)
    .filter(([key]) => key.startsWith(STORAGE_PREFIX))
    .map(([, value]) => value as Note)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const panel = panelFor(page);
  const scope = await panel.getByLabel('Comment scope').inputValue().catch(() => 'all');
  const current = pageUrl(page.url());
  const visible = scope === 'page' ? notes.filter(note => pageUrl(note.pageUrl) === current) : notes;
  const storedPreamble = values['anmerko:prompt-preamble'];
  const preamble = typeof storedPreamble === 'string' ? storedPreamble : DEFAULT_PROMPT_PREAMBLE;
  return buildPrompt(visible, preamble);
}

export async function copyPrompt(page: Page): Promise<string> {
  await page.bringToFront();
  const panel = panelFor(page);
  if (!(await panel.getByRole('button', { name: 'Copy Prompt', exact: true }).isVisible())) {
    return savedPrompt(page);
  }
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  // Require a fresh write even when the previous Copied status is still visible.
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await clickCopyPrompt(page);
  await expect(panel.locator('.status')).toContainText('Copied');
  // Windows exposes CRLF through the system clipboard; exports use canonical LF.
  let prompt = '';
  await expect.poll(async () => prompt = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')).not.toBe('');
  return prompt;
}
