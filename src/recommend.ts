import { checkBuild, checkCandidate, estimateDrawW, worst, type Check, type Level, type Selection } from './compat';
import { bestOffer, type RankedOffer } from './pricing';
import type { AnyPart, BuildState, PricesFile, Retailer, Slot } from './types';

export interface Prefs { colour?: 'white' | 'black' | null; rgb?: boolean }

export interface Candidate {
  part: AnyPart;
  checks: Check[];
  level: ReturnType<typeof worst>;
  best: RankedOffer | null;
  /** Lower is better. Effective price adjusted for performance/quality/looks. */
  score: number | null;
  why: string[];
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

export function scoreCandidate(part: AnyPart, price: number, prefs: Prefs): { score: number; why: string[] } {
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
  if (prefs.colour && part.colour === prefs.colour) { score *= 0.93; why.push(`Matches the ${prefs.colour} theme`); }
  if (prefs.rgb && part.rgb) { score *= 0.97; why.push('Has RGB'); }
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
  retailers: Retailer[], prefs: Prefs = {}, now = new Date()): Candidate[] {
  const others = { ...sel }; delete (others as Record<string, unknown>)[slot];
  const flash = slot === 'motherboard' && wantsFlashback(sel);
  return catalog.filter(p => p.slot === slot).map(part => {
    const checks = checkCandidate(others, part);
    const level = worst(checks);
    const best = prices?.parts[part.id] ? bestOffer(prices.parts[part.id].offers, retailers, now) : null;
    let { score, why } = best ? scoreCandidate(part, best.totalAUD, prefs) : { score: null as number | null, why: [] as string[] };
    if (flash && part.slot === 'motherboard') {
      if (part.specs.biosFlashback) why = [...why, 'BIOS Flashback: easy BIOS update for the 14th-gen CPU'];
      else if (score !== null) { score = Math.round(score * NO_FLASHBACK_PENALTY); why = [...why, 'No BIOS Flashback'] }
    }
    return { part, checks, level, best, score, why };
  }).sort(byValue);
}

/** "Better part for less": a compatible alternative that is at least as good AND cheaper than the planned part. */
export function betterDeals(build: BuildState, catalog: AnyPart[], prices: PricesFile | null,
  retailers: Retailer[], now = new Date()): Suggestion[] {
  const sel = selectionFrom(build, catalog);
  const out: Suggestion[] = [];
  for (const [slot, st] of Object.entries(build.slots) as [Slot, BuildState['slots'][Slot]][]) {
    if (st.status !== 'planned' || !st.partId) continue;
    const cands = candidatesFor(slot, sel, catalog, prices, retailers, {}, now);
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

// ================= best value, tiers, looks =================

/** Parts rated at or below this are only the default pick when clearly cheaper. */
export const LOW_QUALITY = 2;
/** …"clearly cheaper" = at least this fraction below the best-value alternative. */
export const LOW_QUALITY_DISCOUNT = 0.25;

const usable = (c: Candidate) => c.level !== 'fail' && !!c.best && c.score !== null;
/** Compatible, priced candidates; parts that only "warn" are used only when nothing fits cleanly. */
export function pool(cands: Candidate[]): Candidate[] {
  const ok = cands.filter(usable);
  const clean = ok.filter(c => c.level !== 'warn');
  return (clean.length ? clean : ok).slice().sort(byValue);
}

/** The default suggestion: best value (score), with a quality floor. */
export function pickDefault(cands: Candidate[]): Candidate | null {
  const p = pool(cands);
  const top = p[0];
  if (!top) return null;
  if (top.part.quality <= LOW_QUALITY) {
    const alt = p.find(c => c.part.quality > LOW_QUALITY);
    if (alt && top.best!.totalAUD > alt.best!.totalAUD * (1 - LOW_QUALITY_DISCOUNT)) return alt;
  }
  return top;
}

/** What "pretty" means for this build: white parts, RGB lighting, glass panels. */
export interface Theme { colour: 'white' | 'black' | null; rgb: boolean; glass: boolean }
export const PRETTY_THEME: Theme = { colour: 'white', rgb: true, glass: true };

/** 0 = looks don't matter / no match; white +2, RGB +1, glass +1. */
export function lookScore(p: AnyPart, theme: Theme = PRETTY_THEME): number {
  let s = 0;
  if (theme.colour && p.colour === theme.colour) s += 2;
  if (theme.rgb && p.rgb) s += 1;
  if (theme.glass && p.glass) s += 1;
  return s;
}

/** "How good is it", ignoring price: performance where it exists, scaled by quality. */
export function goodness(p: AnyPart): number {
  return (p.perf ?? 100) * (1 + 0.08 * (p.quality - 4));
}

export type TierKey = 'budget' | 'value' | 'premium' | 'pretty';
export const TIER_LABEL: Record<TierKey, string> = { budget: 'Budget pick', value: 'Best value', premium: 'Premium pick', pretty: 'Prettiest' };
export interface Tier { key: TierKey; label: string; reason: string; candidate: Candidate }

const $ = (n: number) => `$${Math.round(n).toLocaleString('en-AU')}`;
const lookWords = (p: AnyPart) => {
  const w = [p.colour === 'white' ? 'White' : '', p.rgb ? 'RGB' : '', p.glass ? 'glass panel' : ''].filter(Boolean);
  return w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : w[0] ?? '';
};

/** Up to four labelled picks for a slot. The same part can hold several labels. */
export function tiersFor(cands: Candidate[], theme: Theme = PRETTY_THEME): Tier[] {
  const p = pool(cands);
  const value = pickDefault(cands);
  if (!value) return [];
  const price = (c: Candidate) => c.best!.totalAUD;
  const out: Tier[] = [];

  const budget = p.slice().sort((a, b) => price(a) - price(b) || b.part.quality - a.part.quality)[0]!;
  const saves = price(value) - price(budget);
  out.push({ key: 'budget', label: TIER_LABEL.budget, candidate: budget,
    reason: budget === value ? `Also the cheapest part that fits (${$(price(budget))}).`
      : `Cheapest that fits: ${$(saves)} less than best value${budget.part.quality <= LOW_QUALITY ? ', but lower-rated quality' : ''}.` });

  const flash = value.why.some(w => w.startsWith('BIOS Flashback'));
  out.push({ key: 'value', label: TIER_LABEL.value, candidate: value,
    reason: value.part.perf ? `Most speed per dollar: ${$(value.score!)} per RTX 5060 Ti of performance.`
      : flash ? `Rated ${value.part.quality}/5 with BIOS Flashback, at a fair ${$(price(value))}.`
        : `Best balance of price and quality (rated ${value.part.quality}/5).` });

  const premium = p.slice().sort((a, b) => goodness(b.part) - goodness(a.part) || price(a) - price(b))[0]!;
  if (goodness(premium.part) > goodness(value.part)) {
    const extra = price(premium) - price(value);
    const more = extra > 0 ? ` for ${$(extra)} more` : extra < 0 ? ` and ${$(-extra)} cheaper` : '';
    out.push({ key: 'premium', label: TIER_LABEL.premium, candidate: premium,
      reason: premium.part.perf && value.part.perf && premium.part.perf > value.part.perf
        ? `Fastest here: ${Math.round((premium.part.perf / value.part.perf - 1) * 100)}% quicker than best value${more}.`
        : `Highest rated (${premium.part.quality}/5)${more}.` });
  } else out.push({ key: 'premium', label: TIER_LABEL.premium, candidate: value, reason: 'Nothing here is better built or faster than the best-value pick.' });

  const pretty = p.slice().sort((a, b) => lookScore(b.part, theme) - lookScore(a.part, theme) || byValue(a, b))[0]!;
  if (lookScore(pretty.part, theme) > 0)
    out.push({ key: 'pretty', label: TIER_LABEL.pretty, candidate: pretty, reason: `${lookWords(pretty.part)}: suits a white, glowing build.` });
  return out;
}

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
  looks: { from: number; to: number; change: Change; notes: string[] };
}

const fitLevel = (checks: Check[]): Level | null => (checks.length ? worst(checks) : null);
const headroom = (sel: Selection): number | null => {
  const d = estimateDrawW(sel);
  return d !== null && sel.psu ? sel.psu.specs.watts - d : null;
};

/** What changes if `candidate` replaces whatever is in its slot in `sel`. Pure. */
export function swapDelta(sel: Selection, candidate: AnyPart, priceOf: (id: string) => number | null,
  theme: Theme = PRETTY_THEME): SwapDelta {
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

  const lFrom = from ? lookScore(from, theme) : 0, lTo = lookScore(candidate, theme);
  const notes: string[] = [];
  if (theme.colour && from && from.colour !== candidate.colour && (from.colour === theme.colour || candidate.colour === theme.colour))
    notes.push(candidate.colour === theme.colour ? `Matches the ${theme.colour} theme` : `${cap(candidate.colour)}: breaks the ${theme.colour} theme`);
  else if (theme.colour && !from && candidate.colour === theme.colour) notes.push(`Matches the ${theme.colour} theme`);
  if (theme.rgb && (from?.rgb ?? false) !== candidate.rgb) notes.push(candidate.rgb ? 'Adds RGB' : 'No RGB');
  if (theme.glass && (from?.glass ?? false) !== !!candidate.glass) notes.push(candidate.glass ? 'Adds a glass panel' : 'No glass panel');
  return { slot, fromId: from?.id ?? null, toId: candidate.id, priceAUD, perfPct, fit, headroomW,
    looks: { from: lFrom, to: lTo, change: cmp(lFrom, lTo), notes } };
}
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

// ================= presets =================
export type PresetKey = 'budget' | 'balanced' | 'pretty' | 'performance';
export interface Preset {
  key: PresetKey; label: string; blurb: string;
  /** Part chosen for each slot that is not bought or skipped. */
  picks: Partial<Record<Slot, AnyPart>>;
  sel: Selection;
  paidAUD: number; toBuyAUD: number; totalAUD: number;
  /** Slots with no priced part that fits. */
  missing: Slot[];
  level: Level;
  fps: number | null; perfLabel: string;
  /** Visible parts that are white, and how many have RGB, out of `of` parts whose looks matter. */
  looks: { white: number; rgb: number; of: number };
}

const PRESET_META: Record<PresetKey, { label: string; blurb: string }> = {
  budget: { label: 'Budget', blurb: 'Cheapest parts that fit together.' },
  balanced: { label: 'Balanced', blurb: 'Best value in every slot.' },
  pretty: { label: 'Pretty', blurb: 'White, RGB and glass first, then value.' },
  performance: { label: 'Performance', blurb: 'Fastest, best-built parts that fit.' },
};
/** Fill slots in this order so later picks are checked against earlier ones (GPU before case and PSU, etc.). */
const PRESET_ORDER: Slot[] = ['cpu', 'motherboard', 'ram', 'gpu', 'cooler', 'case', 'psu', 'ssd', 'os'];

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

function choose(key: PresetKey, cands: Candidate[]): Candidate | null {
  const p = pool(cands);
  if (!p.length) return null;
  const price = (c: Candidate) => c.best!.totalAUD;
  switch (key) {
    case 'budget': return p.slice().sort((a, b) => price(a) - price(b) || b.part.quality - a.part.quality)[0]!;
    case 'balanced': return pickDefault(cands);
    case 'pretty': return p.slice().sort((a, b) => lookScore(b.part) - lookScore(a.part) || byValue(a, b))[0]!;
    case 'performance': return p.slice().sort((a, b) => goodness(b.part) - goodness(a.part) || price(a) - price(b))[0]!;
  }
}

/** Whole-build presets. Bought parts are fixed, skipped slots stay skipped; every other slot gets a pick. */
export function buildPresets(build: BuildState, catalog: AnyPart[], prices: PricesFile | null,
  retailers: Retailer[], now = new Date()): Preset[] {
  const byId = new Map(catalog.map(p => [p.id, p]));
  const fixed: Selection = {};
  let paidAUD = 0;
  for (const slot of PRESET_ORDER) {
    const st = build.slots[slot];
    if (st?.status === 'bought') {
      paidAUD += st.paidAUD ?? 0;
      const p = st.partId ? byId.get(st.partId) : undefined;
      if (p) (fixed as Record<string, AnyPart>)[slot] = p;
    }
  }
  return (Object.keys(PRESET_META) as PresetKey[]).map(key => {
    const sel: Selection = { ...fixed };
    const picks: Partial<Record<Slot, AnyPart>> = {};
    const missing: Slot[] = [];
    let toBuyAUD = 0;
    const prefs: Prefs = key === 'pretty' ? { colour: 'white', rgb: true } : {};
    for (const slot of PRESET_ORDER) {
      const st = build.slots[slot];
      if (!st || st.status === 'bought' || st.status === 'skip') continue;
      const c = choose(key, candidatesFor(slot, sel, catalog, prices, retailers, prefs, now));
      if (!c) { missing.push(slot); continue; }
      picks[slot] = c.part;
      (sel as Record<string, AnyPart>)[slot] = c.part;
      toBuyAUD += c.best!.totalAUD;
    }
    const visible = Object.values(sel).filter(p => p && p.colour !== 'other') as AnyPart[];
    const fps = estimateFps(sel);
    return { key, ...PRESET_META[key], picks, sel, paidAUD, toBuyAUD: Math.round(toBuyAUD * 100) / 100,
      totalAUD: Math.round((paidAUD + toBuyAUD) * 100) / 100, missing, level: worst(checkBuild(sel)), fps, perfLabel: perfLabel(fps),
      looks: { white: visible.filter(p => p.colour === 'white').length, rgb: visible.filter(p => p.rgb).length, of: visible.length } };
  });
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

export type AltWin = 'cheaper' | 'faster' | 'quality' | 'looks';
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
 * +1 quality, or better looks for the theme) and is not dominated (pricier while slower or lower-rated).
 * Parts that won't fit are never offered, and a "check this" part only when the base needs checking too.
 * Returns 0–2: the best "for less" option and the best upgrade, in that order. Pure.
 */
export function meaningfulAlternatives(base: Candidate | null | undefined, cands: Candidate[],
  theme: Theme = PRETTY_THEME, max = ALT_MAX): Alternative[] {
  if (!base?.best) return [];
  const bp = base.best.totalAUD;
  const bLook = lookScore(base.part, theme);
  const out: Alternative[] = [];
  for (const c of cands) {
    if (c.part.id === base.part.id || !c.best || c.level === 'fail') continue;
    if (c.level === 'warn' && base.level !== 'warn' && base.level !== 'fail') continue;
    const priceDelta = Math.round((c.best.totalAUD - bp) * 100) / 100;
    const perfPct = c.part.perf && base.part.perf ? (c.part.perf / base.part.perf - 1) * 100 : null;
    const dq = c.part.quality - base.part.quality;
    const dl = lookScore(c.part, theme) - bLook;
    const wins: AltWin[] = [];
    if (-priceDelta >= ALT_MIN_SAVING_AUD) wins.push('cheaper');
    if (perfPct !== null && perfPct >= ALT_MIN_PERF_PCT) wins.push('faster');
    if (dq >= 1) wins.push('quality');
    if (dl > 0 && theme.colour !== null) wins.push('looks');
    if (!wins.length) continue;
    const slower = perfPct !== null && perfPct <= -ALT_MIN_PERF_PCT;
    const worse = slower || dq < 0;
    const pricier = priceDelta > 0;
    if (pricier && worse) continue;                  // dominated
    if (pricier && !wins.some(w => w !== 'cheaper')) continue;
    // "As good" also needs the overall value score not to be worse (it carries e.g. the BIOS Flashback penalty).
    const scoreOk = c.score === null || base.score === null || c.score <= base.score * (1 + TIE_FRACTION);
    const asGood = !slower && dq >= 0 && dl >= 0 && scoreOk;
    const kind = wins.includes('cheaper') ? (asGood ? 'better-for-less' : 'save') : 'upgrade';
    out.push({ candidate: c, kind, wins, priceDelta, perfPct: perfPct === null ? null : Math.round(perfPct * 10) / 10, headline: altHeadline(kind, wins, priceDelta, perfPct, dq, dl, c.why.includes('No BIOS Flashback') && !base.why.includes('No BIOS Flashback')) });
  }
  const rank: Record<Alternative['kind'], number> = { 'better-for-less': 0, save: 1, upgrade: 2 };
  const forLess = out.filter(a => a.kind !== 'upgrade')
    .sort((a, b) => rank[a.kind] - rank[b.kind] || byValue(a.candidate, b.candidate) || a.priceDelta - b.priceDelta)[0];
  const upgrade = out.filter(a => a.kind === 'upgrade').sort((a, b) => byValue(a.candidate, b.candidate) || a.priceDelta - b.priceDelta)[0];
  return [forLess, upgrade].filter((a): a is Alternative => !!a).slice(0, max);
}

function altHeadline(kind: Alternative['kind'], wins: AltWin[], priceDelta: number, perfPct: number | null, dq = 0, dl = 0, noFlashback = false): string {
  const $d = $(Math.abs(priceDelta));
  const fast = perfPct !== null && perfPct >= ALT_MIN_PERF_PCT ? `${Math.round(perfPct)}% faster` : '';
  if (kind === 'better-for-less') return fast ? `${fast} and ${$d} cheaper` : `Save ${$d}`;
  if (kind === 'save') {
    const cost = perfPct !== null && perfPct <= -ALT_MIN_PERF_PCT ? `${Math.round(-perfPct)}% slower` : dq < 0 ? 'lower rated' : noFlashback ? 'harder BIOS update' : dl < 0 ? 'plainer looks' : '';
    return cost ? `Save ${$d}, ${cost}` : `Save ${$d}`;
  }
  const gain = fast || (wins.includes('looks') ? 'Prettier' : 'Better built');
  return Math.abs(priceDelta) < 1 ? `${gain}, same price` : `${gain} for ${$d} more`;
}
