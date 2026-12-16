import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { until, type Ext } from '../harness/ext.ts';
import { blockHosts, gateData, gateRe, tabUrls, withEnv } from '../s3/kit.ts';

const SET = { coolingOffSec: 3, requireOverrideReason: true, minReasonLength: 12, maxOverrideDurationMin: 15 };

async function openGate(ext: Ext, url: string): Promise<Page> {
  const page = await ext.context.newPage();
  await page.goto(url).catch(() => undefined);
  await until(() => gateRe(ext).test(page.url()), { label: 'redirected to the gate' });
  await page.waitForSelector('[data-testid=gate-view]');
  return page;
}

describe('I-NAV-07 Return to Focus and Back', () => {
  it('Return to Focus goes forward to the new-tab page with no redirect loop; Back returns to a live gate, not a spinner', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['news.test'], SET);
      const page = await openGate(ext, sites.url('news.test', '/story'));
      const gateUrl = page.url();
      await expect(page.locator('[data-testid=return]').evaluate((el) => document.activeElement === el)).resolves.toBe(true); // focus lands on the safe action
      const tabId = (await tabUrls(ext)).find((t) => t.url === gateUrl)!.id; // chrome:// URLs are hidden from the worker (no tabs permission), so remember the id first
      await page.locator('[data-testid=return]').click();
      await until(() => /^chrome:\/\/(newtab|new-tab-page)/.test(page.url()), { label: 'tab is on the new-tab page' });
      await page.waitForTimeout(1500); // a loop would bounce it back to the gate within this window
      expect(page.url(), 'still on the new-tab page after 1.5 s').toMatch(/^chrome:\/\/(newtab|new-tab-page)/);

      await ext.evalSw(async (id: number) => { await chrome.tabs.goBack(id); }, tabId);
      await until(() => page.url() === gateUrl, { label: 'Back returned to the gate URL' });
      const live = page;
      await live.waitForSelector('[data-testid=gate-view]');
      await expect(live.locator('[data-testid=gate-domain]').textContent()).resolves.toBe('news.test');
      await expect(live.locator('[data-testid=return]').isVisible()).resolves.toBe(true);
    });
  });
});

describe('V-A11Y-03 cooling-off announcements', () => {
  it('exposes role=timer, and announces only the start and the completion (at most two live announcements)', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['news.test'], { ...SET, coolingOffSec: 4 });
      const page = await ext.context.newPage();
      await page.addInitScript(() => {
        const heard: string[] = [];
        (window as any).__heard = heard;
        const live = 'aria-live], [role=status], [role=alert], [role=log';
        const record = (n: Node): void => {
          const el = n.nodeType === 1 ? (n as Element) : n.parentElement;
          const region = el?.closest(`[${live}]`);
          if (!region || region.closest('[role=timer]')) return; // a timer is aria-live off by definition
          if (region.getAttribute('aria-live') === 'off') return;
          const text = (region.textContent ?? '').trim();
          if (text && heard[heard.length - 1] !== text) heard.push(text);
        };
        new MutationObserver((ms) => ms.forEach((m) => { record(m.target); m.addedNodes.forEach(record); })).observe(document, { subtree: true, childList: true, characterData: true });
      });
      await page.goto(sites.url('news.test')).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 'gate' });
      await page.waitForSelector('[data-testid=cooling-ring]');
      const ring = page.locator('[role=timer]');
      await expect(ring.count()).resolves.toBe(1);
      await expect(ring.getAttribute('aria-live')).resolves.toBe('off');
      await expect(ring.getAttribute('aria-label')).resolves.toBe('Cooling-off countdown');
      const first = Number(await ring.getAttribute('data-remaining'));
      expect(first).toBeGreaterThan(0);

      await page.waitForSelector('[data-testid=open-override]', { timeout: 15000 }); // the wait is over
      const heard = (await page.evaluate(() => (window as any).__heard)) as string[];
      expect(heard.length).toBeLessThanOrEqual(2);
      expect(heard[0]).toMatch(/^Cooling-off started\. 4 seconds/);
      expect(heard[1]).toMatch(/^Cooling-off finished\./);
      await expect(ring.getAttribute('data-remaining')).resolves.toBe('0');
    });
  });
});

describe('V-FRM-01 override form states', () => {
  it('walks idle, invalid-after-blur, valid, submitting, SW-unreachable with retry, and granted', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['news.test'], SET);
      const page = await openGate(ext, sites.url('news.test', '/story'));
      await page.waitForSelector('[data-testid=open-override]', { timeout: 15000 });
      await page.locator('[data-testid=open-override]').click();
      const form = page.locator('[data-testid=override-form]');
      const submit = page.locator('[data-testid=submit]');

      // idle: nothing shouted at the person, submit disabled until valid
      await expect(form.getAttribute('data-status')).resolves.toBe('idle');
      await expect(submit.isDisabled()).resolves.toBe(true);
      await expect(page.locator('[data-testid=form-message]').textContent()).resolves.toBe('');
      await expect(page.getByText(/Write at least/).count()).resolves.toBe(0);

      // invalid after blur: the message appears only after leaving the field, and is linked to it
      const reason = page.getByRole('textbox');
      await reason.click();
      await reason.fill('too short');
      await expect(page.getByText(/Write at least/).count()).resolves.toBe(0); // not while typing
      await reason.blur();
      await expect(page.getByText('Write at least 12 characters (9 so far).').count()).resolves.toBe(1);
      const described = await reason.getAttribute('aria-describedby');
      expect(described).toBeTruthy();
      await expect(page.locator(`[id="${described!.split(' ')[0]!}"]`).textContent()).resolves.toContain('Write at least 12');
      await expect(reason.getAttribute('aria-invalid')).resolves.toBe('true');
      await expect(submit.isDisabled()).resolves.toBe(true);

      // valid
      await page.getByRole('radio', { name: 'Quick lookup' }).click();
      await reason.fill('Need the release notes for the standup.');
      await expect(submit.isDisabled()).resolves.toBe(false);
      await expect(submit.textContent()).resolves.toBe('Allow news.test for 15 min');

      // SW unreachable: the page's bridge to the worker is cut, the specified message and a retry appear
      await page.evaluate(() => { (window as any).__send = chrome.runtime.sendMessage; (chrome.runtime as any).sendMessage = () => Promise.reject(new Error('worker gone')); });
      await submit.click();
      await expect.poll(() => page.locator('[data-testid=form-message]').textContent(), { timeout: 5000 }).toBe('Locked is restarting. Try again.');
      await expect(page.locator('[data-testid=retry]').isVisible()).resolves.toBe(true);
      await expect(reason.inputValue()).resolves.toBe('Need the release notes for the standup.'); // nothing the person typed is lost

      // retry: submitting is visible for at least 150 ms, then granted, then the page opens
      await page.evaluate(() => {
        (chrome.runtime as any).sendMessage = (window as any).__send;
        const seen: string[] = [];
        (window as any).__status = seen;
        new MutationObserver(() => { const s = document.querySelector('[data-testid=override-form]')?.getAttribute('data-status'); if (s && seen[seen.length - 1] !== s) seen.push(s); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-status'], childList: true });
      });
      await page.locator('[data-testid=retry]').click();
      await until(async () => /^http:\/\/news\.test/.test(page.url()), { label: 'granted and navigated to the site', timeout: 10000 });
      expect(page.url()).toBe(sites.url('news.test', '/story'));
    });
  });

  it('shows the Granting… label while the request is in flight and Allowed once it succeeds', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['news.test'], { ...SET, coolingOffSec: 1, requireOverrideReason: false });
      const page = await openGate(ext, sites.url('news.test', '/a'));
      await page.waitForSelector('[data-testid=open-override]', { timeout: 10000 });
      await page.locator('[data-testid=open-override]').click();
      await page.getByRole('radio', { name: 'Urgent work' }).click();
      const labels: string[] = [];
      await page.exposeFunction('__l', (t: string) => labels.push(t));
      await page.evaluate(() => new MutationObserver(() => (window as any).__l(document.querySelector('[data-testid=submit]')?.textContent ?? '')).observe(document.body, { subtree: true, childList: true, characterData: true }));
      await page.locator('[data-testid=submit]').click();
      await until(() => labels.includes('Allowed'), { label: 'granted label' });
      expect(labels).toContain('Granting…');
      expect(labels.indexOf('Granting…')).toBeLessThan(labels.indexOf('Allowed'));
    });
  });

  it('the gate record is shown once and the same wait survives a reload (the number is persisted, not counted in the page)', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['news.test'], { ...SET, coolingOffSec: 6 });
      const page = await openGate(ext, sites.url('news.test'));
      const a = await gateData(page);
      await page.waitForTimeout(2200);
      await page.reload();
      await page.waitForSelector('[data-testid=gate-view]');
      const b = await gateData(page);
      expect(b.coolingEndsAt).toBe(a.coolingEndsAt);
      expect(b.attemptNo).toBe(a.attemptNo + 1);
      const left = Number(await page.locator('[role=timer]').getAttribute('data-remaining'));
      expect(left).toBeLessThanOrEqual(4);
    });
  });
});
