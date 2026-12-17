import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildHub, devExtensionId, startHubServer } from './harness/hub.ts';

const ext = resolve(import.meta.dirname, '../apps/extension');

/** One production build and one test build (hooks on) before any test runs, then the hub built for the dev extension id and served by wrangler dev. */
export default async function setup(): Promise<() => Promise<void>> {
  const run = (cmd: string) => execSync(cmd, { cwd: ext, stdio: 'pipe', env: { ...process.env, CI: '1' } });
  run('npx wxt build --mode test');
  run('npx wxt build');
  // The "next version" for the update test (I-UPD-01): manifest 1.1.0, stored-data schema 2 with a migration from 1.
  execSync('npx wxt build --mode test', { cwd: ext, stdio: 'pipe', env: { ...process.env, CI: '1', LOCKED_V11: '1' } });
  const key = /DEV_PUBLIC_KEY = '([^']+)'/.exec(readFileSync(resolve(ext, 'wxt.config.ts'), 'utf8'))?.[1];
  if (!key) throw new Error('DEV_PUBLIC_KEY not found in wxt.config.ts');
  buildHub(devExtensionId(key));
  return startHubServer();
}
