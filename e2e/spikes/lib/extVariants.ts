import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

export type Variant = 'primary' | 'no-war' | 'dynamic-url' | 'dnr-only';

/** Minimal hand-written MV3 extension used only for Slice 0 platform spikes. */
export function buildSpikeExtension(variant: Variant): string {
  const dir = mkdtempSync(join(tmpdir(), `locked-spike-${variant}-`));
  const war = { resources: ['blocked.html'], matches: ['<all_urls>'] } as Record<string, unknown>;
  if (variant === 'dynamic-url') war.use_dynamic_url = true;
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: `locked-spike-${variant}`,
    version: '0.0.1',
    minimum_chrome_version: '128',
    permissions: variant === 'dnr-only' ? ['declarativeNetRequest', 'storage', 'alarms'] : ['declarativeNetRequestWithHostAccess', 'storage', 'alarms', 'webNavigation', 'idle'],
    background: { service_worker: 'sw.js' },
    options_ui: { page: 'options.html', open_in_tab: true },
  };
  if (variant !== 'dnr-only') manifest.host_permissions = ['<all_urls>'];
  if (variant !== 'no-war') manifest.web_accessible_resources = [war];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const src = join(root, 'e2e/spikes/lib/ext-files');
  cpSync(src, dir, { recursive: true });
  mkdirSync(join(dir, 'fonts'), { recursive: true });
  cpSync(join(root, 'apps/extension/public/fonts/Geist-Variable.latin.woff2'), join(dir, 'fonts/Geist-Variable.latin.woff2'));
  return dir;
}
