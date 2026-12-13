import { checkBuild, checkCandidate, estimateDrawW, worst, type Check, type Level, type Selection } from './compat';
import { bestOffer, type RankedOffer } from './pricing';
import { qualityOf, ratingsOf, type Quality } from './score';
import type { AnyPart, BuildState, PricesFile, Retailer, Slot } from './types';

export interface Candidate {
  part: AnyPart;
  checks: Check[];
  level: ReturnType<typeof worst>;
  best: RankedOffer | null;
  /** Lower is better. Effective price adjusted for performance and quality (never looks). */
  score: number | null;
  why: string[];
  /** 0–10 quality score with breakdown (docs/SCORING.md). */
  q: Quality;
}

export interface Suggestion { slot: Slot; currentId: string; betterId: string; message: string }

export function selectionFrom(build: BuildState, catalog: AnyPart[]): Selection {
  const byId = new Map(catalog.map(p => [p.id, p]));
  const sel: Record<string, AnyPart> = {};
  for (const [slot, st] of Object.entries(build.slots)) {
    if ((st.status === 'bought' || st.status === 'planned') && st.partId && byId.has(st.partId)) sel[slot] = byId.get(st.partId)!;
  }
  return sel as Selection;
}

const GPU_REF_PERF = 100;

export function scoreCandidate(part: AnyPart, price: number): { score: number; why: string[] } {
  const why: string[] = [];
  let score = price;
  if (part.perf) {
    score = price * (GPU_REF_PERF / part.perf);
    why.push(`${Math.round(part.perf)}% of an RTX 5060 Ti's speed → $${Math.round(score)} per "5060 Ti of performance"`);
  }
  const q = (4 - part.quality) * 0.08;               // quality 5 → 8% bonus, 2 → 16% penalty
  score *= 1 + q;
  if (q < 0) why.push('Top-rated build quality');
  if (q > 0) why.push('Lower-rated build quality');
  return { score: Math.round(score), why };
}

/** A 13th/14th-gen Intel CPU on LGA1700: boards with BIOS Flashback can be updated without a working CPU. */
const wantsFlashback = (sel: Selection) => !!sel.cpu && sel.cpu.specs.socket === 'LGA1700' && sel.cpu.specs.generation >= 13;
/** Score multiplier for boards without BIOS Flashback when the CPU is 13th/14th gen. */
export const NO_FLASHBACK_PENALTY = 1.08;
/** Scores within this fraction of each other count as a tie (then verified specs win). */
export const TIE_FRACTION = 0.02;

/** Value order: never-fits last, then lowest score; near-ties go to parts with verified specs. */
export function byValue(a: Candidate, b: Candidate): number {
  const f = Number(a.level === 'fail') - Number(b.level === 'fail');
  if (f) return f;
  if (a.score === null || b.score === null) return (a.score ?? Infinity) - (b.score ?? Infinity) || 0;
  if (Math.abs(a.score - b.score) <= TIE_FRACTION * Math.min(a.score, b.score)) {
    const v = Number(b.part.verified) - Number(a.part.verified);
    if (v) return v;
  }
  return a.score - b.score;
}

export function candidatesFor(slot: Slot, sel: Selection, catalog: AnyPart[], prices: PricesFile | null,
  retailers: Retailer[], now = new Date()): Candidate[] {
  const others = { ...sel }; delete (others as Record<string, unknown>)[slot];
  const flash = slot === 'motherboard' && wantsFlashback(sel);
  const parts = catalog.filter(p => p.slot === slot);
  const bestOf = (p: AnyPart) => (prices?.parts[p.id] ? bestOffer(prices.parts[p.id].offers, retailers, now) : null);
  const peers = parts.map(p => ({ part: p, price: bestOf(p)?.totalAUD ?? 0 }));
  return parts.map(part => {
    const checks = checkCandidate(others, part);
    const level = worst(checks);
    const best = bestOf(part);
    let { score, why } = best ? scoreCandidate(part, best.totalAUD) : { score: null as number | null, why: [] as string[] };
    if (flash && part.slot === 'motherboard') {
      if (part.specs.biosFlashback) why = [...why, 'BIOS Flashback: easy BIOS update for the 14th-gen CPU'];
      else if (score !== null) { score = Math.round(score * NO_FLASHBACK_PENALTY); why = [...why, 'No BIOS Flashback'] }
    }
    const q = qualityOf(part, best?.totalAUD ?? null, peers, ratingsOf(prices, part.id), prices?.research?.parts[part.id]);
    return { part, checks, level, best, score, why, q };
  }).sort(byValue);
}

/** "Better part for less": a compatible alternative that is at least as good AND cheaper than the planned part. */
export function betterDeals(build: BuildState, catalog: AnyPart[], prices: PricesFile | null,
  retailers: Retailer[], now = new Date()): Suggestion[] {
  const sel = selectionFrom(build, catalog);
  const out: Suggestion[] = [];
  for (const [slot, st] of Object.entries(build.slots) as [Slot, BuildState['slots'][Slot]][]) {
    if (st.status !== 'planned' || !st.partId) continue;
    const cands = candidatesFor(slot, sel, catalog, prices, retailers, now);
    const cur = cands.find(c => c.part.id === st.partId);
    if (!cur?.best) continue;
    const curPerf = cur.part.perf ?? 0;
    for (const c of cands) {
      if (c.part.id === cur.part.id || !c.best || c.level === 'fail') continue;
      const saves = cur.best.totalAUD - c.best.totalAUD;
      const asGood = (c.part.perf ?? 0) >= curPerf && c.part.quality >= cur.part.quality;
      if (asGood && saves >= 10) {
        const faster = curPerf && c.part.perf ? Math.round((c.part.perf / curPerf - 1) * 100) : 0;
        out.push({ slot, currentId: cur.part.id, betterId: c.part.id,
          message: `${c.part.name} is ${faster > 0 ? `${faster}% faster and ` : 'as good and '}$${Math.round(saves)} cheaper than ${cur.part.name} (at ${c.best.retailerName}).` });
        break;
      }
    }
  }
  return out;
}

// ================= sorting by quality score =================
const usable = (c: Candidate) => c.level !== 'fail' && !!c.best && c.score !== null;
/** Compatible, priced candidates; parts that only "warn" are used only when nothing fits cleanly. */
export function pool(cands: Candidate[]): Candidate[] {
  const ok = cands.filter(usable);
  const clean = ok.filter(c => c.level !== 'warn');
  return (clean.length ? clean : ok).slice().sort(byValue);
}

/** List order: parts that fit first, then highest quality score, then cheapest. */
export function byQuality(a: Candidate, b: Candidate): number {
  return Number(a.level === 'fail') - Number(b.level === 'fail') || b.q.score - a.q.score
    || (a.best?.totalAUD ?? Infinity) - (b.best?.totalAUD ?? Infinity) || 0;
}

const $ = (n: number) => `$${Math.round(n).toLocaleString('en-AU')}`;

// ================= swap delta =================
const LEVEL_RANK: Record<Level, number> = { ok: 0, info: 1, unverified: 2, warn: 3, fail: 4 };
export type Change = 'better' | 'worse' | 'same';
const cmp = (from: number, to: number, higherIsBetter = true): Change =>
  from === to ? 'same' : (to > from) === higherIsBetter ? 'better' : 'worse';

export interface SwapDelta {
  slot: Slot; fromId: string | null; toId: string;
  /** candidate − current, AUD; null if either price is unknown. With nothing current, the candidate's price. */
  priceAUD: number | null;
  /** % performance change, only when both parts have a perf rating. */
  perfPct: number | null;
  /** Worst compatibility level of checks involving the slot's part, before and after. */
  fit: { from: Level | null; to: Level | null; change: Change };
  /** PSU watts minus estimated peak draw, before and after. */
  headroomW: { from: number | null; to: number | null; delta: number | null };
}

const fitLevel = (checks: Check[]): Level | null => (checks.length ? worst(checks) : null);
const headroom = (sel: Selection): number | null => {
  const d = estimateDrawW(sel);
  return d !== null && sel.psu ? sel.psu.specs.watts - d : null;
};

/** What changes if `candidate` replaces whatever is in its slot in `sel`. Pure. */
export function swapDelta(sel: Selection, candidate: AnyPart, priceOf: (id: string) => number | null): SwapDelta {
  const slot = candidate.slot;
  const from = sel[slot] as AnyPart | undefined;
  const next = { ...sel, [slot]: candidate } as Selection;
  const pTo = priceOf(candidate.id);
  const pFrom = from ? priceOf(from.id) : 0;
  const priceAUD = pTo === null || pFrom === null ? null : Math.round((pTo - pFrom) * 100) / 100;
  const perfPct = from?.perf && candidate.perf ? Math.round((candidate.perf / from.perf - 1) * 1000) / 10 : null;

  const fFrom = from ? fitLevel(checkBuild(sel).filter(c => c.partIds.includes(from.id))) : null;
  const fTo = fitLevel(checkCandidate(sel, candidate));
  const fit = { from: fFrom, to: fTo, change: cmp(LEVEL_RANK[fFrom ?? 'ok'], LEVEL_RANK[fTo ?? 'ok'], false) };

  const hFrom = headroom(sel), hTo = headroom(next);
  const headroomW = { from: hFrom, to: hTo, delta: hFrom !== null && hTo !== null ? hTo - hFrom : null };

  return { slot, fromId: from?.id ?? null, toId: candidate.id, priceAUD, perfPct, fit, headroomW };
}

// ================= rough frame rate =================
/** Overwatch 2, 1440p High, on a 14th-gen i5 with an RTX 5060 Ti-class card (perf 100). A rough planning figure. */
export const OW_FPS_AT_REF = 200;
export function estimateFps(sel: Selection): number | null {
  return sel.gpu?.perf ? Math.round((sel.gpu.perf / 100) * OW_FPS_AT_REF / 5) * 5 : null;
}
export function perfLabel(fps: number | null): string {
  if (fps === null) return 'Choose a graphics card';
  if (fps >= 240) return 'Smooth on a 240 Hz screen';
  if (fps >= 165) return 'Smooth on a 165 Hz screen';
  if (fps >= 144) return 'Smooth on a 144 Hz screen';
  if (fps >= 100) return 'Smooth on a 100 Hz screen';
  if (fps >= 60) return 'Playable at 60 fps';
  return 'Below 60 fps';
}

/**
 * Price-vs-performance frontier: the points nothing else beats on both price and speed.
 * Sorted by price; a point is on the frontier if it is faster than every cheaper (or equal-price) point.
 */
export function valueFrontier<T extends { price: number; perf: number }>(pts: T[]): T[] {
  const sorted = pts.slice().sort((a, b) => a.price - b.price || b.perf - a.perf);
  const out: T[] = [];
  let best = -Infinity;
  for (const p of sorted) if (p.perf > best) { out.push(p); best = p.perf; }
  return out;
}

// ================= meaningful alternatives =================
/** Thresholds for an alternative to be worth showing at all. */
export const ALT_MIN_SAVING_AUD = 10;
export const ALT_MIN_PERF_PCT = 3;
export const ALT_MAX = 2;
/** Quality-score gap (out of 10) that counts as a real difference. */
export const ALT_MIN_SCORE = 0.5;

export type AltWin = 'cheaper' | 'faster' | 'quality';
export interface Alternative {
  candidate: Candidate;
  /** 'better-for-less': cheaper AND at least as good; 'save': cheaper with a trade-off; 'upgrade': costs more (or the same) but wins elsewhere. */
  kind: 'better-for-less' | 'save' | 'upgrade';
  wins: AltWin[];
  /** alternative − base, AUD (negative = cheaper). */
  priceDelta: number;
  /** % speed change, only when both parts have a perf rating. */
  perfPct: number | null;
  /** One short, plain hint, e.g. "Save $105" or "10% faster for $550 more". */
  headline: string;
}

/**
 * Alternatives worth a look for one slot, compared with `base` (the chosen or suggested part).
 * An alternative is kept only if it wins meaningfully on at least one axis (≥ $10 cheaper, ≥ 3% faster,
 * or ≥ 0.5 higher quality score) and is not dominated (pricier while slower or lower-rated).
 * Parts that won't fit are never offered, and a "check this" part only when the base needs checking too.
 * Returns 0–2: the best "for less" option and the best upgrade, in that order. Pure.
 */
export function meaningfulAlternatives(base: Candidate | null | undefined, cands: Candidate[], max = ALT_MAX): Alternative[] {
  if (!base?.best) return [];
  const bp = base.best.totalAUD;
  const out: Alternative[] = [];
  for (const c of cands) {
    if (c.part.id === base.part.id || !c.best || c.level === 'fail') continue;
    if (c.level === 'warn' && base.level !== 'warn' && base.level !== 'fail') continue;
    const priceDelta = Math.round((c.best.totalAUD - bp) * 100) / 100;
    const perfPct = c.part.perf && base.part.perf ? (c.part.perf / base.part.perf - 1) * 100 : null;
    const dq = c.q.score - base.q.score;
    const wins: AltWin[] = [];
    if (-priceDelta >= ALT_MIN_SAVING_AUD) wins.push('cheaper');
    if (perfPct !== null && perfPct >= ALT_MIN_PERF_PCT) wins.push('faster');
    if (dq >= ALT_MIN_SCORE) wins.push('quality');
    if (!wins.length) continue;
    const slower = perfPct !== null && perfPct <= -ALT_MIN_PERF_PCT;
    const worse = slower || dq <= -ALT_MIN_SCORE;
    const pricier = priceDelta > 0;
    if (pricier && worse) continue;                  // dominated
    if (pricier && !wins.some(w => w !== 'cheaper')) continue;
    // "As good" also needs the overall value score not to be worse (it carries e.g. the BIOS Flashback penalty).
    const scoreOk = c.score === null || base.score === null || c.score <= base.score * (1 + TIE_FRACTION);
    const asGood = !slower && dq > -ALT_MIN_SCORE && scoreOk;
    const kind = wins.includes('cheaper') ? (asGood ? 'better-for-less' : 'save') : 'upgrade';
    out.push({ candidate: c, kind, wins, priceDelta, perfPct: perfPct === null ? null : Math.round(perfPct * 10) / 10, headline: altHeadline(kind, wins, priceDelta, perfPct, dq, c.why.includes('No BIOS Flashback') && !base.why.includes('No BIOS Flashback')) });
  }
  const rank: Record<Alternative['kind'], number> = { 'better-for-less': 0, save: 1, upgrade: 2 };
  const forLess = out.filter(a => a.kind !== 'upgrade')
    .sort((a, b) => rank[a.kind] - rank[b.kind] || byValue(a.candidate, b.candidate) || a.priceDelta - b.priceDelta)[0];
  const upgrade = out.filter(a => a.kind === 'upgrade').sort((a, b) => byValue(a.candidate, b.candidate) || a.priceDelta - b.priceDelta)[0];
  return [forLess, upgrade].filter((a): a is Alternative => !!a).slice(0, max);
}

function altHeadline(kind: Alternative['kind'], wins: AltWin[], priceDelta: number, perfPct: number | null, dq = 0, noFlashback = false): string {
  const $d = $(Math.abs(priceDelta));
  const fast = perfPct !== null && perfPct >= ALT_MIN_PERF_PCT ? `${Math.round(perfPct)}% faster` : '';
  if (kind === 'better-for-less') return fast ? `${fast} and ${$d} cheaper` : `Save ${$d}`;
  if (kind === 'save') {
    const cost = perfPct !== null && perfPct <= -ALT_MIN_PERF_PCT ? `${Math.round(-perfPct)}% slower` : dq <= -ALT_MIN_SCORE ? 'lower score' : noFlashback ? 'harder BIOS update' : '';
    return cost ? `Save ${$d}, ${cost}` : `Save ${$d}`;
  }
  const gain = fast || `Scores ${dq.toFixed(1)} higher`;
  return Math.abs(priceDelta) < 1 ? `${gain}, same price` : `${gain} for ${$d} more`;
}
