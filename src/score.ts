// OptiRig quality score, 0–10. Spec: docs/SCORING.md. Pure and deterministic: catalog + live prices in, score out.
// Looks never count. Missing factors are left out and their weight spread over the rest (never scored as zero).
import type { AnyPart, PartResearch, PricesFile, ShopRating } from './types';

export type FactorKey = 'reviews' | 'classPerf' | 'generation' | 'price' | 'reliability';
export const WEIGHTS: Record<FactorKey, number> = { reviews: 0.35, classPerf: 0.25, generation: 0.15, price: 0.15, reliability: 0.10 };
export const FACTOR_LABEL: Record<FactorKey, string> = {
  reviews: 'Reviews', classPerf: 'Performance in its class', generation: 'Against older, newer and rival parts',
  price: 'Price against similar parts', reliability: 'Reliability and warranty',
};

/** Shop star ratings are pulled toward this average until there are enough reviews to trust them. */
export const PRIOR_STARS = 4.2;
export const PRIOR_WEIGHT = 10;

export interface Factor { key: FactorKey; label: string; value: number; weight: number; detail: string }
export interface Quality {
  score: number;                       // 0–10, one decimal
  confidence: 'high' | 'medium' | 'low';
  factors: Factor[];                   // only factors with data; weight = share actually used
  sources: { name: string; url: string }[];
  researchedAt?: string;
}

const clamp = (v: number, lo = 0, hi = 10) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Stars (1–5) from many small shop samples → one 0–10 figure, shrunk toward the average by review count. */
export function shopStars(ratings: ShopRating[]): { value: number; count: number } | null {
  const n = ratings.reduce((s, r) => s + r.count, 0);
  if (!n) return null;
  const mean = ratings.reduce((s, r) => s + r.stars * r.count, 0) / n;
  const adj = (PRIOR_WEIGHT * PRIOR_STARS + n * mean) / (PRIOR_WEIGHT + n);
  return { value: clamp((adj - 1) / 4 * 10), count: n };
}

/** 0–10: how this part's price compares with similar parts' performance-per-dollar (5 = typical). */
export function priceFactor(part: AnyPart, price: number, peers: { part: AnyPart; price: number }[]): { value: number; detail: string } | null {
  const merit = (p: AnyPart) => p.perf ?? p.review?.classPerf;
  const m = merit(part);
  const pts = peers.filter(x => x.price > 0 && merit(x.part));
  if (!m || pts.length < 3 || !(price > 0)) return null;
  const vals = pts.map(x => merit(x.part)! / x.price).sort((a, b) => a - b);
  const median = vals[Math.floor(vals.length / 2)]!;
  const ratio = (m / price) / median;                   // 1 = typical value for money
  const value = clamp(5 + Math.log2(ratio) * 5);        // twice the value → 10, half → 0
  const pct = Math.round((ratio - 1) * 100);
  return { value, detail: pct === 0 ? 'Typical for what you get' : `${Math.abs(pct)}% ${pct > 0 ? 'more' : 'less'} for your money than a typical ${part.slot === 'gpu' ? 'card' : 'part'} here` };
}

/** 0–10 from plain specs, for slots without a performance figure. Objective features only; never looks. */
export function specScore(part: AnyPart): { value: number; detail: string } | null {
  switch (part.slot) {
    case 'psu': {
      const s = part.specs;
      const tier = s.tier ? ({ A: 9, B: 7, C: 5, D: 3 } as Record<string, number>)[s.tier[0]!.toUpperCase()] : undefined;
      const eff = /titanium/i.test(s.efficiency) ? 8.5 : /platinum/i.test(s.efficiency) ? 8 : /gold/i.test(s.efficiency) ? 7 : /bronze/i.test(s.efficiency) ? 5 : 4;
      const v = (tier ?? eff) + (s.atx3 && s.has12v2x6 ? 0.5 : 0);
      return { value: v, detail: [s.tier ? `Quality tier ${s.tier}` : '', s.efficiency, s.atx3 ? 'ATX 3' : '', s.has12v2x6 ? 'native 12V-2x6 cable' : ''].filter(Boolean).join(' · ') };
    }
    case 'motherboard': {
      const s = part.specs;
      const v = 5 + (s.wifi ? 1 : 0) + (s.biosFlashback ? 1.5 : 0) + Math.max(0, s.m2Slots - 1) * 0.75 + (/^Z/.test(s.chipset) ? 1 : 0) + (s.memSlots >= 4 ? 0.5 : 0);
      return { value: v, detail: [s.chipset, `${s.m2Slots} M.2`, s.wifi ? 'Wi-Fi' : 'no Wi-Fi', s.biosFlashback ? 'BIOS Flashback' : '', `${s.memSlots} RAM slots`].filter(Boolean).join(' · ') };
    }
    case 'cooler': {
      const s = part.specs;
      const v = s.ratedW ? s.ratedW / 28 : s.fans ? 4.5 + s.fans * 1.5 : null;
      return v === null ? null : { value: v, detail: [s.ratedW ? `Rated for ${s.ratedW} W` : '', s.fans ? `${s.fans} fan${s.fans > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ') };
    }
    case 'case': {
      const n = part.specs.includedFans;
      return { value: 5 + Math.min(n, 4), detail: `${n} fan${n === 1 ? '' : 's'} included` };
    }
    case 'ram': {
      const s = part.specs;
      const v = 5 + (s.speedMT - 4800) / 600 + (s.capacityGB >= 32 ? 1 : 0) + (s.cl ? (36 - s.cl) * 0.25 : 0);
      return { value: v, detail: [`DDR5-${s.speedMT}`, s.cl ? `CL${s.cl}` : '', `${s.capacityGB} GB`].filter(Boolean).join(' · ') };
    }
    default: return null;
  }
}

export function qualityOf(part: AnyPart, price: number | null, peers: { part: AnyPart; price: number }[], ratings: ShopRating[] = [], auto?: PartResearch): Quality {
  const rv = part.review;
  const raw: Omit<Factor, 'weight' | 'label'>[] = [];

  const experts = (rv?.experts ?? []).filter(e => typeof e.score === 'number');
  const shop = shopStars(ratings);
  if (experts.length || shop) {
    // Experts and buyers each count; buyers' share grows with review count (max half).
    const ex = experts.length ? experts.reduce((s, e) => s + e.score!, 0) / experts.length : null;
    const shopW = shop ? Math.min(0.5, shop.count / (shop.count + 20)) : 0;
    const value = ex === null ? shop!.value : shop ? ex * (1 - shopW) + shop.value * shopW : ex;
    const bits = [experts.length ? `${experts.length} expert review${experts.length > 1 ? 's' : ''} (avg ${r1(ex!)}/10)` : '',
      shop ? `${shop.count} buyer rating${shop.count > 1 ? 's' : ''} at AU shops` : ''].filter(Boolean);
    raw.push({ key: 'reviews', value, detail: bits.join(' + ') });
  }
  const topPerf = Math.max(0, ...peers.map(x => x.part.perf ?? 0), part.perf ?? 0);
  const spec = specScore(part);
  if (typeof rv?.classPerf === 'number') raw.push({ key: 'classPerf', value: rv.classPerf, detail: part.perf ? `${Math.round(part.perf)}% of an RTX 5060 Ti` : 'From review test results' });
  else if (typeof auto?.classPerf === 'number') raw.push({ key: 'classPerf', value: auto.classPerf, detail: auto.classDetail ?? '' });
  else if (part.perf && topPerf) raw.push({ key: 'classPerf', value: part.perf / topPerf * 10, detail: `Speed ${Math.round(part.perf)} (fastest here: ${Math.round(topPerf)})` });
  else if (spec) raw.push({ key: 'classPerf', ...spec, detail: `From specs: ${spec.detail}` });
  if (typeof rv?.generation === 'number') raw.push({ key: 'generation', value: rv.generation, detail: rv.generationNote ?? '' });
  else if (typeof auto?.generation === 'number') raw.push({ key: 'generation', value: auto.generation, detail: auto.generationNote ?? '' });
  const pf = price !== null ? priceFactor(part, price, peers) : null;
  if (pf) raw.push({ key: 'price', ...pf });
  if (typeof rv?.reliability === 'number') raw.push({ key: 'reliability', value: rv.reliability, detail: rv.warrantyYears ? `${rv.warrantyYears}-year warranty` : '' });

  // No reviews researched yet: use the old 1–5 curated rating as a stand-in, marked as an estimate.
  if (!raw.some(f => f.key === 'reviews')) raw.unshift({ key: 'reviews', value: clamp((part.quality - 1) / 4 * 10), detail: 'Early estimate: no reviews or buyer ratings collected yet' });

  const wsum = raw.reduce((s, f) => s + WEIGHTS[f.key], 0);
  const factors = raw.map(f => ({ ...f, value: r1(clamp(f.value)), label: FACTOR_LABEL[f.key], weight: WEIGHTS[f.key] / wsum }));
  const score = r1(factors.reduce((s, f) => s + f.value * f.weight, 0));
  const nSrc = experts.length + (shop ? 1 : 0) + (auto?.sources.length ?? 0);
  const confidence = !nSrc ? 'low' : raw.length >= 4 && nSrc >= 3 ? 'high' : raw.length >= 3 ? 'medium' : 'low';
  const sources = [...(rv?.experts ?? []).map(e => ({ name: e.name, url: e.url })), ...(auto?.sources ?? [])]
    .filter((x, i, a) => a.findIndex(y => y.url === x.url) === i);
  return { score, confidence, factors, sources, ...(rv ? { researchedAt: rv.researchedAt } : {}) };
}

/** Shop ratings for a part from the prices file. */
/** Identical star+count pairs are one shared review pool (Umart and MSY are sister shops), counted once. */
export const ratingsOf = (prices: PricesFile | null, id: string): ShopRating[] =>
  [...new Map(Object.values(prices?.parts[id]?.ratings ?? {}).map(r => [`${r.stars}|${r.count}`, { stars: r.stars, count: r.count }])).values()];
