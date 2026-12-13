// Weekly research for the quality score (docs/SCORING.md). Pure: Blender Open Data table + catalog in, research.json out.
// Blender Open Data (opendata.blender.org) publishes median benchmark scores from thousands of real PCs for reuse.
// CPU scores are fair across makers. GPU scores measure 3D rendering, which favours NVIDIA, so GPUs are only
// compared with the same maker's chips here; the rival comparison uses our 1440p gaming figures (perf) instead.
import type { AnyPart, ResearchEntry, ResearchFile } from './types';

export const BLENDER_URL = 'https://opendata.blender.org/benchmarks/query/?blender_version=4.4.0&group_by=device_name&response_type=datatables';
export const BLENDER_PAGE = 'https://opendata.blender.org/benchmarks/query/?blender_version=4.4.0&group_by=device_name';
/** Fewer runs than this are too noisy to use. */
export const MIN_RUNS = 10;

export interface Bench { score: number; runs: number }
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Blender's datatables JSON → name → median score. Rows that differ only by spacing are merged, weighted by run count. */
export function parseBlender(json: unknown): Map<string, Bench> {
  const rows = (json as { rows?: unknown[] })?.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error('Blender data: no rows');
  const out = new Map<string, Bench>();
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const [name, score, runs] = r as [unknown, unknown, unknown];
    if (typeof name !== 'string' || typeof score !== 'number' || typeof runs !== 'number' || !(score > 0)) continue;
    const k = norm(name), prev = out.get(k);
    out.set(k, prev ? { score: (prev.score * prev.runs + score * runs) / (prev.runs + runs), runs: prev.runs + runs } : { score, runs });
  }
  if (out.size < 50) throw new Error(`Blender data: only ${out.size} devices`);
  return out;
}

/** "13th Gen Intel Core i5-13400F" → "Core i5-13400F"; "AMD Radeon RX 7600 XT" → "RX 7600 XT". */
export const shortChip = (s: string) => s.replace(/^\d+th Gen /, '').replace(/^(AMD|NVIDIA|Intel)\s+/, '').replace(/^(Radeon|GeForce) /, '')
  .replace(/ \d+-Core Processor$/, '').replace(/ Graphics$/, '').trim();

const DESKTOP_CPU = /\b(core|ryzen)\b/i;
const NOT_DESKTOP = /laptop|mobile|threadripper|xeon|epyc|\d{4,5}(h|hs|hx|u|p)\b|ultra \d \d{3}(h|v|u)\b/i;
const pctTxt = (r: number) => { const p = Math.round((r - 1) * 100); return p === 0 ? 'the same as' : `${Math.abs(p)}% ${p > 0 ? 'faster than' : 'slower than'}`; };
/** ratio of speeds → 0–10, 5 = equal; +10 % ≈ 6.4, +26 % ≈ 8.3, −10 % ≈ 3.5. */
export const ratioScore = (r: number) => Math.min(10, Math.max(0, 5 + 10 * Math.log2(r)));

export function researchPart(part: AnyPart, bench: Map<string, Bench>, catalog: AnyPart[]): ResearchEntry | null {
  const c = part.chip;
  if (!c) return null;
  const get = (name?: string) => { const b = name ? bench.get(norm(name)) : undefined; return b && b.runs >= MIN_RUNS ? b : undefined; };
  const me = get(c.blender);
  if (!me) return null;
  const out: ResearchEntry = {};

  if (part.slot === 'cpu') {
    const peers = [...bench].filter(([n, b]) => DESKTOP_CPU.test(n) && !NOT_DESKTOP.test(n) && b.runs >= MIN_RUNS);
    if (peers.length >= 20) {
      const below = peers.filter(([, b]) => b.score < me.score).length;
      const pct = Math.round(below / peers.length * 100);
      out.classPerf = pct / 10;
      out.classNote = `Faster than ${pct}% of ${peers.length} desktop CPUs in Blender's benchmark`;
    }
  }

  const scores: number[] = [], notes: string[] = [];
  const prev = get(c.prev);
  if (prev) { const r = me.score / prev.score; scores.push(ratioScore(r)); notes.push(`${pctTxt(r)} the ${shortChip(c.prev!)} it replaced${part.slot === 'gpu' ? ' (3D rendering)' : ''}`); }
  if (c.rival) {
    if (part.slot === 'cpu') {
      const rv = get(c.rival);
      if (rv) { const r = me.score / rv.score; scores.push(ratioScore(r)); notes.push(`${pctTxt(r)} its rival, the ${shortChip(c.rival)}`); }
    } else {
      const rv = catalog.find(p => p.chip?.blender === c.rival && p.perf);
      if (rv && part.perf) { const r = part.perf / rv.perf!; scores.push(ratioScore(r)); notes.push(`${pctTxt(r)} its rival, the ${shortChip(c.rival)} (1440p games)`); }
    }
  }
  const next = get(c.next);
  if (scores.length) {
    let g = scores.reduce((s, v) => s + v, 0) / scores.length;
    if (next && next.score > me.score) { g -= Math.min(2, 10 * Math.log2(next.score / me.score) / 2); notes.push(`a faster successor (${shortChip(c.next!)}) is out`); }
    out.generation = Math.round(Math.min(10, Math.max(0, g)) * 10) / 10;
    const s = notes.join('; ');
    out.generationNote = s[0]!.toUpperCase() + s.slice(1);
  }
  return Object.keys(out).length ? out : null;
}

export function buildResearch(catalog: AnyPart[], bench: Map<string, Bench>, now: Date): ResearchFile {
  const parts: ResearchFile['parts'] = {};
  for (const p of catalog) { const r = researchPart(p, bench, catalog); if (r) parts[p.id] = r; }
  return {
    updatedAt: now.toISOString(),
    sources: { blender: { name: 'Blender Open Data', url: BLENDER_PAGE, ok: true, at: now.toISOString(), count: bench.size } },
    parts,
  };
}
