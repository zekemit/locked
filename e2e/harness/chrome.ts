import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const chromePath = () => process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

export interface Launched { context: BrowserContext; extensionId: string; sw: Worker; version: string; close(): Promise<void> }

export async function launch(extDir: string): Promise<Launched> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'locked-profile-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath(),
    headless: false,
    chromiumSandbox: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--host-resolver-rules=MAP *.test 127.0.0.1',
      '--no-proxy-server',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  await context.addInitScript('globalThis.__name = (f) => f;'); // tsx keepNames helper used inside page.evaluate callbacks
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  await sw.evaluate('globalThis.__name = (f) => f;');
  const extensionId = new URL(sw.url()).host;
  const version = context.browser()?.version() ?? 'unknown';
  return { context, extensionId, sw, version, close: () => context.close() };
}

export async function navigate(page: Page, url: string): Promise<{ finalUrl: string; title: string; error?: string }> {
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 8000 });
  } catch (e) {
    return { finalUrl: page.url(), title: await page.title().catch(() => ''), error: String((e as Error).message).split('\n')[0] as string };
  }
  return { finalUrl: page.url(), title: await page.title(), };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
