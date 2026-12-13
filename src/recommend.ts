import { checkCandidate, worst, type Check, type Selection } from './compat';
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

export function candidatesFor(slot: Slot, sel: Selection, catalog: AnyPart[], prices: PricesFile | null,
  retailers: Retailer[], prefs: Prefs = {}, now = new Date()): Candidate[] {
  const others = { ...sel }; delete (others as Record<string, unknown>)[slot];
  return catalog.filter(p => p.slot === slot).map(part => {
    const checks = checkCandidate(others, part);
    const level = worst(checks);
    const best = prices?.parts[part.id] ? bestOffer(prices.parts[part.id].offers, retailers, now) : null;
    const { score, why } = best ? scoreCandidate(part, best.totalAUD, prefs) : { score: null, why: [] as string[] };
    return { part, checks, level, best, score, why };
  }).sort((a, b) =>
    Number(a.level === 'fail') - Number(b.level === 'fail') ||
    (a.score ?? Infinity) - (b.score ?? Infinity));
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
