// Weekly "research" for the quality score (docs/SCORING.md), from open data that is published for reuse:
//  - Blender Open Data: median benchmark scores from thousands of real PCs (CPU and GPU).
//    GPU scores measure 3D rendering, which favours NVIDIA, so they are only compared within one maker
//    (a card against its own predecessor). Cross-maker GPU comparisons use the catalogue's gaming `perf`.
//  - NewMaxx SSD spreadsheet (public Google Sheet, downloads allowed): category, NAND type, DRAM cache.
// Which parts to compare against comes from `refs` in data/catalog.json (written once by hand).
import type { AnyPart, PartResearch, ResearchFile } from '../src/types';
import type { PoliteClient } from './http';
import { errMsg } from './util';

export const BLENDER = 'https://opendata.blender.org';
const BLENDER_Q = (type: 'cpu' | 'gpu') => `${BLENDER}/benchmarks/query/?${type === 'cpu' ? 'compute_type=CPU'
  : 'compute_type=OPTIX&compute_type=CUDA&compute_type=HIP&compute_type=METAL&compute_type=ONEAPI'}&group_by=device_name&response_type=datatables`;
export const SSD_SHEET = 'https://docs.google.com/spreadsheets/d/1B27_j9NDPU3cNlj2HKcrfpJKHkOf-Oi1DbuuQva2gT4';
const SSD_CSV = `${SSD_SHEET}/gviz/tq?tqx=out:csv`;
/** Ignore Blender devices with fewer runs than this (too noisy). */
export const MIN_RUNS = 20;

/** Blender datatables JSON → device name → median score. */
export function parseBlender(json: string): Map<string, number> {
  const j = JSON.parse(json) as { columns: { display_name: string }[]; rows: [string, number, number][] };
  const ni = j.columns.findIndex(c => /device/i.test(c.display_name));
  const si = j.columns.findIndex(c => /median/i.test(c.display_name));
  const ci = j.columns.findIndex(c => /number/i.test(c.display_name));
  if (ni < 0 || si < 0) throw new Error('Blender data: unexpected columns');
  const m = new Map<string, number>();
  for (const r of j.rows) if (Number(r[ci]) >= MIN_RUNS && Number(r[si]) > 0) m.set(String(r[ni]).trim(), Number(r[si]));
  return m;
}

/** Minimal CSV parser (quoted fields, doubled quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

export interface SsdRow { category: string; nand: string; dram: boolean; controller: string }
/** SSD sheet → "brand|model" (lower case) → row. Finds the header row by its column names. */
export function parseSsdSheet(csv: string): Map<string, SsdRow> {
  const rows = parseCsv(csv);
  const h = rows.findIndex(r => r.includes('Brand') && r.includes('Model'));
  if (h < 0) throw new Error('SSD sheet: header not found');
  const col = (n: string) => rows[h]!.indexOf(n);
  const [b, m, cat, nand, dram, ctl] = ['Brand', 'Model', 'Categories', 'NAND Type', 'DRAM', 'Controller'].map(col);
  const out = new Map<string, SsdRow>();
  for (const r of rows.slice(h + 1)) {
    if (!r[b!] || !r[m!]) continue;
    out.set(`${r[b!]}|${r[m!]}`.toLowerCase().trim(), { category: r[cat!] ?? '', nand: r[nand!] ?? '', dram: /^yes/i.test(r[dram!] ?? ''), controller: r[ctl!] ?? '' });
  }
  return out;
}

const clamp = (v: number) => Math.min(10, Math.max(0, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const pct = (a: number, b: number) => Math.round((a / b - 1) * 100);
/** +30% → 10, level → 5, −30% → 0 */
const gainScore = (ratio: number) => clamp(5 + (ratio - 1) * 100 / 6);
const vs = (p: number, who: string) => (Math.abs(p) < 3 ? `about level with ${who}` : `${Math.abs(p)}% ${p > 0 ? 'faster' : 'slower'} than ${who}`);
const short = (n: string) => n.replace(/^(13th Gen |12th Gen )/, '').replace(/ \d+-Core Processor$/, '').replace(/ Graphics$/, '').replace(/^(AMD|NVIDIA|Intel) /, '');

const SSD_CAT: [RegExp, number][] = [[/high-end/i, 9], [/mid-range/i, 7.5], [/entry/i, 5.5]];

/** Pure: turn fetched tables into per-part research. Missing tables just leave those parts out. */
export function buildResearch(catalog: AnyPart[], t: { cpu?: Map<string, number>; gpu?: Map<string, number>; ssd?: Map<string, SsdRow> }): Record<string, PartResearch> {
  const out: Record<string, PartResearch> = {};
  const perfOf = new Map(catalog.map(p => [p.id, p.perf]));
  for (const p of catalog) {
    const refs = p.refs; if (!refs) continue;
    const r: PartResearch = { sources: [] };
    const table = p.slot === 'cpu' ? t.cpu : p.slot === 'gpu' ? t.gpu : undefined;
    if (table && refs.blender) {
      const self = table.get(refs.blender);
      const notes: string[] = []; const scores: number[] = [];
      if (self && refs.prev && table.get(refs.prev)) {
        const ratio = self / table.get(refs.prev)!;
        scores.push(gainScore(ratio)); notes.push(`${vs(pct(self, table.get(refs.prev)!), `the ${short(refs.prev)} it replaces`)}${p.slot === 'gpu' ? ' (Blender)' : ''}`);
      }
      // Rival: CPUs compare in Blender; GPUs use the catalogue's gaming perf (Blender favours one maker).
      const rp = refs.rival ? (p.slot === 'gpu' ? perfOf.get(refs.rival) : table.get(refs.rival)) : undefined;
      const mine = p.slot === 'gpu' ? p.perf : self;
      if (rp && mine) {
        const rp2 = catalog.find(x => x.id === refs.rival);
        const rname = short(p.slot === 'gpu' ? rp2?.refs?.blender ?? rp2?.name ?? '' : refs.rival!);
        scores.push(gainScore(mine / rp)); notes.push(vs(pct(mine, rp), `its rival, the ${rname}`));
      }
      if (refs.succeeded) { scores.push(2); notes.push('a newer replacement is already on sale'); }
      if (scores.length) {
        r.generation = r1(scores.reduce((a, b) => a + b, 0) / scores.length);
        r.generationNote = notes.join('; ').replace(/^./, c => c.toUpperCase());
        r.sources.push({ name: 'Blender Open Data', url: BLENDER });
      }
    }
    if (p.slot === 'ssd' && refs.ssdSheet && t.ssd) {
      const row = t.ssd.get(refs.ssdSheet.toLowerCase());
      if (row) {
        const base = SSD_CAT.find(([re]) => re.test(row.category))?.[1] ?? (row.nand === 'QLC' ? 5 : row.dram ? 8 : 7);
        r.classPerf = r1(clamp(base - (row.nand === 'QLC' ? 1 : 0) + (row.dram ? 0.5 : 0)));
        r.classDetail = [row.category || 'Not yet categorised', row.nand, row.dram ? 'DRAM cache' : 'no DRAM cache'].filter(Boolean).join(' · ');
        r.sources.push({ name: 'NewMaxx SSD spreadsheet', url: SSD_SHEET });
      }
    }
    if (r.sources.length) out[p.id] = r;
  }
  return out;
}

/** Fetch every source politely; a failing source is reported and skipped, never fatal. */
export async function fetchResearch(client: PoliteClient, catalog: AnyPart[], now = new Date(), log: (s: string) => void = () => {}): Promise<ResearchFile> {
  const errors: string[] = []; const t: Parameters<typeof buildResearch>[1] = {};
  const job = async (name: string, fn: () => Promise<void>) => { try { await fn(); log(`research ${name}: ok`); } catch (e) { errors.push(`${name}: ${errMsg(e)}`); log(`research ${name}: FAILED ${errMsg(e)}`); } };
  await Promise.all([
    job('blender-cpu', async () => { t.cpu = parseBlender(await client.get(BLENDER_Q('cpu'), 'application/json')); }),
    job('blender-gpu', async () => { t.gpu = parseBlender(await client.get(BLENDER_Q('gpu'), 'application/json')); }),
    job('ssd-sheet', async () => { t.ssd = parseSsdSheet(await client.get(SSD_CSV, 'text/csv')); }),
  ]);
  return { at: now.toISOString(), parts: buildResearch(catalog, t), ...(errors.length ? { errors } : {}) };
}
