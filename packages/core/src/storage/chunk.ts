import { fail, ok, type Result } from '../errors.ts';
import { BlockSetSchema, PrefsSchema } from '../schemas.ts';
import type { BlockRule, BlockSet, Prefs, RuleMatchType } from '../types.ts';
import { K } from './keys.ts';

/** chrome.storage.sync quotas [V]: 8,192 B/item, 102,400 B total, 512 items. Locked stays well inside them. */
export const SYNC_MAX_ITEM_BYTES = 6144;
export const SYNC_MAX_TOTAL_BYTES = 90 * 1024;
export const SYNC_MAX_ITEMS = 511;

const TYPE_CODE: Record<RuleMatchType, string> = { domain: 'd', exact_host: 'e', path_prefix: 'p', wildcard: 'w' };
const CODE_TYPE: Record<string, RuleMatchType> = { d: 'domain', e: 'exact_host', p: 'path_prefix', w: 'wildcard' };

/** `d|reddit.com|s|<id>|<createdAt base36>`; flags: `s` includes subdomains, `o` rule is off. */
export function encodeRule(r: BlockRule): string {
  const flags = `${r.includeSubdomains ? 's' : ''}${r.enabled ? '' : 'o'}`;
  return `${TYPE_CODE[r.matchType]}|${r.pattern}|${flags}|${r.id}|${r.createdAt.toString(36)}`;
}

export function decodeRule(text: string, setId: string): BlockRule | null {
  const parts = text.split('|');
  if (parts.length !== 5) return null;
  const [t, pattern, flags, id, created] = parts as [string, string, string, string, string];
  const matchType = CODE_TYPE[t];
  const createdAt = parseInt(created, 36);
  if (!matchType || pattern === '' || !/^[so]*$/.test(flags) || !/^[A-Za-z0-9_-]{12}$/.test(id) || !Number.isFinite(createdAt)) return null;
  return { id, setId, pattern, matchType, includeSubdomains: flags.includes('s'), enabled: !flags.includes('o'), createdAt };
}

export interface SyncSnapshot {
  readonly version: number;
  readonly rev: number;
  readonly updatedAt: number;
  readonly sets: readonly BlockSet[];
  readonly rulesBySet: Readonly<Record<string, readonly BlockRule[]>>;
  readonly prefs: Prefs;
}

interface Meta {
  v: number;
  rev: number;
  updatedAt: number;
  setIds: string[];
  chunks: Record<string, number>;
}

const itemBytes = (key: string, value: unknown): number => key.length + JSON.stringify(value).length;

export function chunkSync(s: SyncSnapshot): Result<{ items: Record<string, unknown>; bytes: number }> {
  const items: Record<string, unknown> = {};
  const setIds = s.sets.map((x) => x.id).sort();
  const chunks: Record<string, number> = {};

  for (const set of [...s.sets].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    items[K.syncSet(set.id)] = set;
    const rules = [...(s.rulesBySet[set.id] ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1));
    let current: string[] = [];
    let n = 0;
    const flush = () => {
      if (current.length === 0) return;
      items[K.syncRules(set.id, n)] = current;
      n += 1;
      current = [];
    };
    for (const rule of rules) {
      const encoded = encodeRule(rule);
      const probe = [...current, encoded];
      if (current.length > 0 && itemBytes(K.syncRules(set.id, n), probe) > SYNC_MAX_ITEM_BYTES) flush();
      current.push(encoded);
    }
    flush();
    chunks[set.id] = n;
  }
  const meta: Meta = { v: s.version, rev: s.rev, updatedAt: s.updatedAt, setIds, chunks };
  items[K.syncMeta] = meta;
  items[K.syncPrefs] = s.prefs;

  let bytes = 0;
  for (const [key, value] of Object.entries(items)) {
    const b = itemBytes(key, value);
    if (b > SYNC_MAX_ITEM_BYTES) return fail('QUOTA_EXCEEDED', `Sync item ${key} is ${b} bytes; the limit is ${SYNC_MAX_ITEM_BYTES}.`);
    bytes += b;
  }
  if (Object.keys(items).length > SYNC_MAX_ITEMS) return fail('QUOTA_EXCEEDED', 'Too many sync items. Remove some sites or turn sync off.');
  if (bytes > SYNC_MAX_TOTAL_BYTES) return fail('QUOTA_EXCEEDED', `Sync data is ${bytes} bytes; the limit is ${SYNC_MAX_TOTAL_BYTES}. Remove some rules or turn sync off.`);
  return ok({ items, bytes });
}

export interface UnchunkedSync {
  readonly meta: { readonly v: number; readonly rev: number; readonly updatedAt: number };
  readonly sets: BlockSet[];
  readonly rulesBySet: Record<string, BlockRule[]>;
  readonly prefs: Prefs;
}

const corrupt = (why: string) => fail('INVALID_INPUT', `Sync data is incomplete or corrupt: ${why}`);

export function unchunkSync(items: Readonly<Record<string, unknown>>): Result<UnchunkedSync> {
  const meta = items[K.syncMeta] as Meta | undefined;
  if (!meta || typeof meta.v !== 'number' || typeof meta.rev !== 'number' || !Array.isArray(meta.setIds) || typeof meta.chunks !== 'object' || meta.chunks === null) return corrupt('missing metadata');
  const prefs = PrefsSchema.safeParse(items[K.syncPrefs]);
  if (!prefs.success) return corrupt('preferences');
  const sets: BlockSet[] = [];
  const rulesBySet: Record<string, BlockRule[]> = {};
  for (const setId of meta.setIds) {
    const set = BlockSetSchema.safeParse(items[K.syncSet(setId)]);
    if (!set.success) return corrupt(`set ${setId}`);
    sets.push(set.data);
    const count = meta.chunks[setId];
    if (typeof count !== 'number') return corrupt(`chunk count for ${setId}`);
    const rules: BlockRule[] = [];
    for (let i = 0; i < count; i++) {
      const chunk = items[K.syncRules(setId, i)];
      if (!Array.isArray(chunk)) return corrupt(`missing rule chunk ${i} of ${setId}`);
      for (const text of chunk) {
        const rule = typeof text === 'string' ? decodeRule(text, setId) : null;
        if (!rule) return corrupt(`bad rule in chunk ${i} of ${setId}`);
        rules.push(rule);
      }
    }
    rulesBySet[setId] = rules;
  }
  return ok({ meta: { v: meta.v, rev: meta.rev, updatedAt: meta.updatedAt }, sets, rulesBySet, prefs: prefs.data });
}
