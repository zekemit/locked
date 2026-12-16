import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const ext = resolve(import.meta.dirname, '../apps/extension');

/** One production build and one test build (hooks on) before any test runs. */
export default function setup(): void {
  const run = (cmd: string) => execSync(cmd, { cwd: ext, stdio: 'pipe', env: { ...process.env, CI: '1' } });
  run('npx wxt build --mode test');
  run('npx wxt build');
}
