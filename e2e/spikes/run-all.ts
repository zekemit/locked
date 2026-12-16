import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runDnrSpikes } from './dnr.ts';
import { runAlarmSpikes, runColdStartSpike } from './alarms.ts';
import { runCloudflareSpikes } from './cloudflare.ts';
import type { SpikeResult } from './types.ts';

const only = process.argv[2];
const out = fileURLToPath(new URL('../results/', import.meta.url));
mkdirSync(out, { recursive: true });
const all: SpikeResult[] = [];
const steps: Array<[string, () => Promise<SpikeResult[]>]> = [['dnr', runDnrSpikes], ['alarms', runAlarmSpikes], ['cold', runColdStartSpike], ['cloudflare', runCloudflareSpikes]];
for (const [name, fn] of steps) {
  if (only && only !== name) continue;
  console.log(`== running ${name} spikes`);
  const res = await fn();
  all.push(...res);
  writeFileSync(`${out}spikes-${name}.json`, JSON.stringify(res, null, 2));
  for (const r of res) console.log(`${r.status.padEnd(4)} ${r.id}  ${r.question}\n     ${r.decision}`);
}
