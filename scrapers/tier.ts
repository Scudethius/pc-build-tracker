// Tier selection. Tiers trade freshness for request volume:
//   deals   OzBargain RSS only (conditional GET) + fx at most every 6 h
//   needed  StaticICE for parts whose slot is not bought/skip + deals
//   full    everything: all parts, direct shop pages, deals, fx
//   part:ID StaticICE (+ already-known shop pages) for one part only
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';
import type { BuildState, Part } from '../src/types';
import { readJson } from './util';

export type Tier = { kind: 'deals' | 'needed' | 'full' } | { kind: 'part'; partId: string };
export const tierName = (t: Tier) => (t.kind === 'part' ? `part:${t.partId}` : t.kind);

export interface Meta {
  ozbargain?: { etag?: string; lastModified?: string };
  fxCheckedAt?: string;
  /** Last weekly quality-score research run */
  researchAt?: string;
  robots?: Record<string, { at: string; text: string }>;
  /** last completed full run / last run that covered the needed parts (needed or full) */
  lastFullAt?: string;
  lastNeededAt?: string;
}

const ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parseTier(raw: string | undefined | null): Tier {
  const s = (raw ?? '').trim();
  if (s === '') return { kind: 'full' };
  if (s === 'deals' || s === 'needed' || s === 'full') return { kind: s };
  const m = /^part:(.+)$/.exec(s);
  if (m && ID_RE.test(m[1])) return { kind: 'part', partId: m[1] };
  throw new Error(`invalid tier "${s}" (deals | needed | full | part:<id>)`);
}

const HOUR = 3600e3;
/**
 * Scheduled-run tier from the clock: full when UTC hour % 3 == 0 and minute < 10; needed when minute % 30 < 10;
 * else deals. GitHub often starts scheduled runs late, so if the last full/needed run (from meta) is overdue
 * (3 h 45 m / 45 m) the run is promoted, which keeps the cadence when a slot was missed.
 */
export function tierForTime(now: Date, meta: Pick<Meta, 'lastFullAt' | 'lastNeededAt'> = {}): Tier {
  const h = now.getUTCHours(), m = now.getUTCMinutes();
  if (h % 3 === 0 && m < 10) return { kind: 'full' };
  const age = (iso?: string) => (iso ? now.getTime() - new Date(iso).getTime() : Infinity);
  if (age(meta.lastFullAt) > 3.75 * HOUR) return { kind: 'full' };
  if (m % 30 < 10) return { kind: 'needed' };
  if (age(meta.lastNeededAt) > 0.75 * HOUR) return { kind: 'needed' };
  return { kind: 'deals' };
}

/** Manual overrides win: part → part:<id>; explicit tier (not "auto"/empty) next; else the clock. */
export function chooseTier(now: Date, meta: Meta, inputs: { part?: string; tier?: string } = {}): Tier {
  const part = inputs.part?.trim();
  if (part) return parseTier(`part:${part}`);
  const t = inputs.tier?.trim();
  if (t && t !== 'auto') return parseTier(t);
  return tierForTime(now, meta);
}

/** Catalog parts a tier fetches from StaticICE. A part is "needed" unless its slot is bought or skipped. */
export function partsForTier(tier: Tier, parts: Part[], build: Pick<BuildState, 'slots'> | null): Part[] {
  switch (tier.kind) {
    case 'deals': return [];
    case 'full': return parts;
    case 'needed': return parts.filter(p => { const s = build?.slots?.[p.slot]?.status; return s !== 'bought' && s !== 'skip'; });
    case 'part': {
      const p = parts.find(x => x.id === tier.partId);
      if (!p) throw new Error(`unknown part id "${tier.partId}"`);
      return [p];
    }
  }
}

async function cli() {
  const dir = process.env.DATA_DIR || 'data';
  const meta = await readJson<Meta>(`${dir}/prices/meta.json`, {});
  const tier = chooseTier(new Date(), meta, { part: process.env.INPUT_PART, tier: process.env.INPUT_TIER });
  const name = tierName(tier);
  console.log(`tier=${name}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tier=${name}\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cli().catch(e => { console.error(e); process.exit(1); });
