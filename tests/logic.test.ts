import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkBuild, worst, type Selection } from '../src/compat';
import { rankOffers, bestOffer } from '../src/pricing';
import { candidatesFor, betterDeals, selectionFrom, byQuality, swapDelta, estimateFps, perfLabel, valueFrontier, meaningfulAlternatives, type Alternative, type Candidate } from '../src/recommend';
import { qualityOf, shopStars, specClassPerf, withResearch } from '../src/score';
import { buildResearch, parseBlender, researchPart, shortChip } from '../src/research';
import type { AnyPart, BuildState, PricesFile, Retailer } from '../src/types';

const catalog: AnyPart[] = JSON.parse(readFileSync('data/catalog.json', 'utf8'));
const retailers: Retailer[] = JSON.parse(readFileSync('data/retailers.json', 'utf8'));
const build: BuildState = JSON.parse(readFileSync('data/build.json', 'utf8'));
const get = (id: string) => structuredClone(catalog.find(p => p.id === id)!) as any;
const verified = (id: string) => ({ ...get(id), verified: true });
const rule = (sel: Selection, r: string) => checkBuild(sel).filter(c => c.rule === r);

const good: Selection = {
  cpu: verified('intel-i5-14400f'), ram: verified('kingston-fury-beast-rgb-ddr5-6000-2x8'),
  motherboard: verified('msi-b760m-gaming-plus-wifi'), gpu: verified('sapphire-pulse-rx9060xt-16g'),
  psu: verified('corsair-rm750e'), case: verified('lian-li-lancool-207-white'),
  cooler: verified('thermalright-pa120-se-argb-white'), ssd: verified('samsung-990-evo-plus-1tb'),
};

describe('catalog integrity', () => {
  it('has unique ids and valid slots', () => {
    expect(new Set(catalog.map(p => p.id)).size).toBe(catalog.length);
    for (const p of catalog) expect(['cpu','ram','motherboard','gpu','psu','case','cooler','ssd','os']).toContain(p.slot);
  });
  it('all DDR5 boards exclude DDR4 variants when matching listings', () => {
    for (const p of catalog.filter(p => p.slot === 'motherboard'))
      expect(p.mustNotMatch?.some(w => /d(dr)?4/i.test(w))).toBe(true);
  });
  it('build.json only references catalog parts', () => {
    for (const s of Object.values(build.slots)) if (s.partId) expect(catalog.some(p => p.id === s.partId)).toBe(true);
  });
});

describe('compatibility', () => {
  it('a good build has no warnings or failures', () => {
    expect(['ok', 'info']).toContain(worst(checkBuild(good)));
  });
  it('unverified specs never show as ok', () => {
    const sel = { ...good, motherboard: get('msi-b760m-gaming-plus-wifi') };
    expect(rule(sel, 'socket')[0].level).toBe('unverified');
  });
  it('fails a DDR4 board with DDR5 RAM', () => {
    const mb = { ...good.motherboard!, specs: { ...good.motherboard!.specs, memType: 'DDR4' } };
    expect(rule({ ...good, motherboard: mb } as Selection, 'memtype')[0].level).toBe('fail');
  });
  it('fails wrong socket (AM5 board)', () => {
    const mb = { ...good.motherboard!, specs: { ...good.motherboard!.specs, socket: 'AM5' } };
    expect(rule({ ...good, motherboard: mb } as Selection, 'socket')[0].level).toBe('fail');
  });
  it('fails a GPU too long for the case, warns when tight', () => {
    const tooLong = { ...good.gpu!, specs: { ...good.gpu!.specs, lengthMm: 400 } };
    expect(rule({ ...good, gpu: tooLong } as Selection, 'gpufit')[0].level).toBe('fail');
    const tight = { ...good.gpu!, specs: { ...good.gpu!.specs, lengthMm: good.case!.specs.maxGpuMm - 5 } };
    expect(rule({ ...good, gpu: tight } as Selection, 'gpufit')[0].level).toBe('warn');
  });
  it('fails a cooler too tall for the case', () => {
    const tall = { ...good.cooler!, specs: { ...good.cooler!.specs, heightMm: 190 } };
    expect(rule({ ...good, cooler: tall } as Selection, 'coolerfit')[0].level).toBe('fail');
  });
  it('fails a weak PSU, warns a tight PSU', () => {
    const weak = { ...good.psu!, specs: { ...good.psu!.specs, watts: 350 } };
    expect(rule({ ...good, psu: weak } as Selection, 'psuwatts')[0].level).toBe('fail');
    const tight = { ...good.psu!, specs: { ...good.psu!.specs, watts: 450 } };
    expect(rule({ ...good, psu: tight } as Selection, 'psuwatts')[0].level).toBe('warn');
  });
  it('fails a PSU without enough 8-pin cables', () => {
    const psu = { ...good.psu!, specs: { ...good.psu!.specs, pcie8pinCount: 1 } };
    const g = verified('sapphire-pulse-rx9060xt-16g'); const gpu = { ...g, specs: { ...g.specs, connectors: { type: '8pin', count: 2 } } };
    expect(rule({ ...good, psu, gpu } as Selection, 'gpupower')[0].level).toBe('fail');
  });
  it('fails an ATX board in an ITX-only case', () => {
    const cs = { ...good.case!, specs: { ...good.case!.specs, boards: ['ITX'] } };
    expect(rule({ ...good, case: cs } as Selection, 'boardfit')[0].level).toBe('fail');
  });
  it('fails a 600-series board without flashback for 14th gen; warns with flashback', () => {
    const mb = { ...good.motherboard!, specs: { ...good.motherboard!.specs, chipset: 'B660', biosFlashback: false } };
    expect(rule({ ...good, motherboard: mb } as Selection, 'bios')[0].level).toBe('fail');
    mb.specs.biosFlashback = true;
    expect(rule({ ...good, motherboard: mb } as Selection, 'bios')[0].level).toBe('warn');
  });
  it('warns that an F-series CPU needs a graphics card', () => {
    const { gpu, ...rest } = good;
    expect(rule(rest, 'needsgpu')[0].level).toBe('warn');
  });
  it('fails a cooler without the right socket', () => {
    const c = { ...good.cooler!, specs: { ...good.cooler!.specs, sockets: ['AM5'] } };
    expect(rule({ ...good, cooler: c } as Selection, 'coolersocket')[0].level).toBe('fail');
  });
});

const now = new Date('2026-12-13T00:00:00Z');
const fresh = '2026-12-12T20:00:00Z', old = '2026-12-10T00:00:00Z';
const offer = (retailer: string, priceAUD: number, extra: object = {}) =>
  ({ retailer, url: 'https://x', priceAUD, shippingAUD: null, inStock: true, source: 'staticice' as const, seenAt: fresh, ...extra });

describe('pricing', () => {
  it('drops non-whitelisted sellers, out-of-stock, and puts stale prices last', () => {
    const r = rankOffers([offer('ebay-randomseller', 1), offer('scorptec', 10, { inStock: false }),
      offer('umart', 300, { seenAt: old }), offer('mwave', 320)], retailers, now);
    expect(r.map(o => o.retailer)).toEqual(['mwave', 'umart']);
    expect(r[1].stale).toBe(true);
  });
  it('counts Brisbane pickup as free shipping and estimates unknown shipping', () => {
    const b = bestOffer([offer('umart', 310), offer('pccasegear', 300)], retailers, now)!;
    expect(b.retailer).toBe('umart');
    expect(b.totalAUD).toBe(310);
  });
});

describe('recommendations', () => {
  const prices: PricesFile = { updatedAt: fresh, sources: {}, fx: null, deals: [], parts: {
    'sapphire-pulse-rx9060xt-16g': { korea: null, offers: [offer('umart', 600)] },
    'gigabyte-rtx5060ti-16g-aero': { korea: null, offers: [offer('umart', 590)] },
    'gigabyte-rtx5060ti-16g-windforce': { korea: null, offers: [offer('umart', 700)] },
  } };
  it('ranks GPUs by price per performance', () => {
    const c = candidatesFor('gpu', selectionFrom(build, catalog), catalog, prices, retailers, now);
    expect(c[0].part.id).toBe('gigabyte-rtx5060ti-16g-aero');
  });
  it('suggests a faster, cheaper compatible part than the planned one', () => {
    const b = structuredClone(build);
    b.slots.gpu = { status: 'planned', partId: 'gigabyte-rtx5060ti-16g-windforce' };
    const s = betterDeals(b, catalog, prices, retailers, now);
    expect(s).toHaveLength(1);
    expect(s[0].betterId).toBe('gigabyte-rtx5060ti-16g-aero');
    expect(s[0].message).toMatch(/faster.*\$110 cheaper/);
  });
});

describe('best value, tiers, swaps and presets', () => {
  const sel = selectionFrom(build, catalog);
  const P = (pairs: Record<string, number>): PricesFile => ({ updatedAt: fresh, sources: {}, fx: null, deals: [],
    parts: Object.fromEntries(Object.entries(pairs).map(([id, v]) => [id, { korea: null, offers: [offer('umart', v)] }])) });

  it('prefers a board with BIOS Flashback for a 14th-gen CPU when prices are close', () => {
    const pr = P({ 'msi-pro-b760m-a-wifi': 179, 'msi-b760m-gaming-plus-wifi': 189 });
    const c = candidatesFor('motherboard', sel, catalog, pr, retailers, now);
    expect(c[0]!.part.id).toBe('msi-b760m-gaming-plus-wifi');
    expect(c.find(x => x.part.id === 'msi-pro-b760m-a-wifi')!.why).toContain('No BIOS Flashback');
    // …but not without a 13th/14th-gen CPU in the build
    const noCpu = { ...sel }; delete noCpu.cpu;
    expect(candidatesFor('motherboard', noCpu, catalog, pr, retailers, now)[0]!.part.id).toBe('msi-pro-b760m-a-wifi');
  });
  // Fixture parts with explicit perf/quality/verified so these tests don't depend on live catalog values.
  const gpuFx = (id: string, from: string, over: object) => ({ ...get(from), id, ...over });
  it('breaks near-ties in favour of verified specs', () => {
    const a = gpuFx('fx-a', 'sapphire-pulse-rx9060xt-16g', { perf: 100, quality: 4, verified: true });
    const b = gpuFx('fx-b', 'gigabyte-rtx5060ti-16g-windforce', { perf: 100, quality: 4, verified: false });
    const c = candidatesFor('gpu', sel, [a, b], P({ 'fx-a': 600, 'fx-b': 594 }), retailers, now);
    expect(c[1].score! - c[0].score!).toBeLessThan(0.02 * c[0].score! + 1e-9);
    expect(c.map(x => x.part.id)).toEqual(['fx-a', 'fx-b']);
    // a clear price gap still wins over verification
    expect(candidatesFor('gpu', sel, [a, b], P({ 'fx-a': 600, 'fx-b': 500 }), retailers, now)[0].part.id).toBe('fx-b');
  });
  it('swapDelta reports price, performance, fit and power headroom changes', () => {
    const base: Selection = { ...good, gpu: { ...verified('sapphire-pulse-rx9060xt-16g'), perf: 100 } };
    const price = (id: string) => ({ 'sapphire-pulse-rx9060xt-16g': 700, 'gigabyte-rtx5060ti-16g-aero': 1340 } as Record<string, number>)[id] ?? null;
    const aero = { ...verified('gigabyte-rtx5060ti-16g-aero'), perf: 103 };
    const d = swapDelta(base, aero, price);
    expect(d.priceAUD).toBe(640);
    expect(d.perfPct).toBe(3);
    expect(d.fit.from).toBe('ok');
    expect(d.headroomW.delta).toBe(base.gpu!.specs.boardPowerW - aero.specs.boardPowerW);
    expect(Object.keys(d)).not.toContain('looks');
    const r = swapDelta({ ...base, gpu: aero }, base.gpu!, price);
    expect(r.priceAUD).toBe(-640);
  });
  it('swapDelta flags a fit that gets worse and unknown prices', () => {
    const tiny = { ...good.case!, id: 'tiny-case', specs: { ...good.case!.specs, maxGpuMm: 200 } };
    const d = swapDelta(good, tiny as any, () => null);
    expect(d.priceAUD).toBeNull();
    expect(d.fit.to).toBe('fail');
    expect(d.fit.change).toBe('worse');
  });
  it('swapDelta into an empty slot prices the whole part', () => {
    const noSsd = { ...good }; delete noSsd.ssd;
    const d = swapDelta(noSsd, good.ssd!, () => 349);
    expect(d.fromId).toBeNull();
    expect(d.priceAUD).toBe(349);
  });
  it('estimates Overwatch-class fps from GPU performance', () => {
    expect(estimateFps({ gpu: { ...get('sapphire-pulse-rx9060xt-16g'), perf: 100 } })).toBe(200);
    expect(estimateFps({ gpu: { ...get('sapphire-pulse-rx9060xt-16g'), perf: 93 } })).toBe(185);
    expect(perfLabel(200)).toMatch(/165 Hz/);
    expect(perfLabel(null)).toMatch(/graphics card/);
  });
  it('finds the price/performance value frontier', () => {
    const pts = [{ id: 'a', price: 700, perf: 100 }, { id: 'b', price: 790, perf: 101 }, { id: 'c', price: 1300, perf: 102 },
      { id: 'd', price: 1340, perf: 103 }, { id: 'e', price: 900, perf: 99 }, { id: 'f', price: 700, perf: 95 }];
    expect(valueFrontier(pts).map(p => p.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(valueFrontier([])).toEqual([]);
  });
});

describe('meaningful alternatives', () => {
  // Fixture parts only: the rules must hold whatever the live catalogue and prices say.
  const fx = (id: string, o: { price: number | null; perf?: number; quality?: number; colour?: string; rgb?: boolean; glass?: boolean; level?: string; score?: number }) => ({
    part: { id, slot: 'gpu', name: id, brand: 'X', colour: o.colour ?? 'black', rgb: !!o.rgb, glass: !!o.glass, perf: o.perf, quality: o.quality ?? 4,
      specs: {}, verified: true, query: id, mustMatch: [] },
    checks: [], level: o.level ?? 'ok', why: [],
    best: o.price === null ? null : { totalAUD: o.price, retailerName: 'Shop', pickup: false, stale: false },
    score: o.score ?? (o.price === null ? null : Math.round(o.price * 100 / (o.perf ?? 100))),
    q: { score: (o.quality ?? 4) * 2, confidence: 'low', factors: [], sources: [] },
  }) as any as Candidate;
  const base = fx('base', { price: 500, perf: 100 });
  const ids = (a: Alternative[]) => a.map(x => x.candidate.part.id);

  it('offers nothing when no option wins meaningfully', () => {
    const cands = [base, fx('same', { price: 495, perf: 101 }), fx('tiny', { price: 505, perf: 102 })];
    expect(meaningfulAlternatives(base, cands)).toEqual([]);
  });
  it('keeps a $10+ saving and a 3%+ speed-up, drops smaller wins', () => {
    const cands = [base, fx('save9', { price: 491, perf: 100 }), fx('save10', { price: 490, perf: 100 }), fx('fast2', { price: 520, perf: 102 }), fx('fast10', { price: 600, perf: 110 })];
    const a = meaningfulAlternatives(base, cands);
    expect(ids(a)).toEqual(['save10', 'fast10']);
    expect(a[0]!.kind).toBe('better-for-less');
    expect(a[0]!.headline).toBe('Save $10');
    expect(a[1]!.kind).toBe('upgrade');
    expect(a[1]!.headline).toBe('10% faster for $100 more');
  });
  it('never offers a dominated part (pricier and slower, or pricier and lower-rated)', () => {
    const cands = [base, fx('worse', { price: 550, perf: 95, quality: 5 }), fx('cheap-q', { price: 600, perf: 104, quality: 3 })];
    expect(meaningfulAlternatives(base, cands)).toEqual([]);
  });
  it('labels a cheaper but slower part as a trade-off', () => {
    const a = meaningfulAlternatives(base, [base, fx('slow', { price: 400, perf: 90 })]);
    expect(a[0]!.kind).toBe('save');
    expect(a[0]!.headline).toBe('Save $100, 10% slower');
    const q = meaningfulAlternatives(base, [base, fx('q3', { price: 470, perf: 100, quality: 3 })]);
    expect(q[0]!.headline).toBe('Save $30, lower score');
  });
  it('never counts looks; counts a higher quality score as an upgrade', () => {
    const cands = [base, fx('white', { price: 510, perf: 100, colour: 'white', rgb: true })];
    expect(meaningfulAlternatives(base, cands)).toEqual([]);
    const q = meaningfulAlternatives(base, [base, fx('q5', { price: 530, perf: 100, quality: 5 })]);
    expect(q[0]!.wins).toEqual(['quality']);
    expect(q[0]!.headline).toBe('Scores 2.0 higher for $30 more');
  });
  it('skips parts that will not fit or have no price, and returns at most two', () => {
    const cands = [base, fx('fail', { price: 300, perf: 120, level: 'fail' }), fx('noprice', { price: null, perf: 130 }),
      fx('warn', { price: 300, perf: 120, level: 'warn' }),
      fx('a', { price: 450, perf: 100 }), fx('b', { price: 440, perf: 100 }), fx('c', { price: 700, perf: 130 }), fx('d', { price: 650, perf: 120 })];
    const a = meaningfulAlternatives(base, cands);
    expect(a.length).toBe(2);
    expect(ids(a)).not.toContain('fail');
    expect(ids(a)).not.toContain('noprice');
    expect(ids(a)).not.toContain('warn');
  });
  it('prefers "better for less" over a plain saving', () => {
    const cands = [base, fx('cheapslow', { price: 300, perf: 80, score: 375 }), fx('bfl', { price: 480, perf: 106, score: 453 })];
    const a = meaningfulAlternatives(base, cands);
    expect(a[0]!.candidate.part.id).toBe('bfl');
    expect(a[0]!.headline).toBe('6% faster and $20 cheaper');
  });
  it('a cheaper part with a worse value score is a trade-off, not "better for less"', () => {
    const b = { ...fx('b', { price: 500, perf: 100, score: 500 }), why: [] };
    const nf = { ...fx('nf', { price: 490, perf: 100, score: 529 }), why: ['No BIOS Flashback'] } as Candidate;
    const a = meaningfulAlternatives(b as Candidate, [b as Candidate, nf]);
    expect(a[0]!.kind).toBe('save');
    expect(a[0]!.headline).toBe('Save $10, harder BIOS update');
  });
  it('returns nothing without a priced base part', () => {
    expect(meaningfulAlternatives(null, [base])).toEqual([]);
    expect(meaningfulAlternatives(fx('nop', { price: null }), [base])).toEqual([]);
  });
});

describe('quality score', () => {
  const gpu = (id: string, over: object) => ({ ...get('sapphire-pulse-rx9060xt-16g'), id, ...over }) as AnyPart;
  const review = (o: object) => ({ researchedAt: '2026-12-13', experts: [], ...o });
  it('shrinks a few 5-star shop ratings toward the average', () => {
    expect(shopStars([{ stars: 5, count: 4 }])!.value).toBeLessThan(shopStars([{ stars: 4.8, count: 400 }])!.value);
    expect(shopStars([])).toBeNull();
  });
  it('combines factors with the documented weights and ignores missing ones', () => {
    const p = gpu('a', { review: review({ experts: [{ name: 'A', url: 'https://a', score: 8 }, { name: 'B', url: 'https://b', score: 9 }], classPerf: 7, generation: 6, reliability: 8 }) });
    const q = qualityOf(p, null, [], []);
    expect(q.factors.map(f => f.key)).toEqual(['reviews', 'classPerf', 'generation', 'reliability']);
    expect(q.factors.reduce((s, f) => s + f.weight, 0)).toBeCloseTo(1);
    // (8.5*.35 + 7*.25 + 6*.15 + 8*.10) / .85
    expect(q.score).toBeCloseTo((8.5 * 0.35 + 7 * 0.25 + 6 * 0.15 + 8 * 0.1) / 0.85, 1);
    expect(q.sources.map(s => s.name)).toEqual(['A', 'B']);
  });
  it('never looks at colour, RGB or glass', () => {
    const r = review({ experts: [{ name: 'A', url: 'https://a', score: 8 }], classPerf: 7 });
    const a = qualityOf(gpu('a', { colour: 'white', rgb: true, glass: true, review: r }), 500, [], []);
    const b = qualityOf(gpu('b', { colour: 'black', rgb: false, glass: false, review: r }), 500, [], []);
    expect(a.score).toBe(b.score);
  });
  it('rewards more performance per dollar than similar parts', () => {
    const peers = [100, 110, 120, 90].map((perf, i) => ({ part: gpu('p' + i, { perf }), price: 600 }));
    const cheap = qualityOf(gpu('c', { perf: 100 }), 400, peers, []);
    const dear = qualityOf(gpu('d', { perf: 100 }), 900, peers, []);
    expect(cheap.factors.find(f => f.key === 'price')!.value).toBeGreaterThan(dear.factors.find(f => f.key === 'price')!.value);
  });
  it('falls back to the curated rating with low confidence when unresearched', () => {
    const q = qualityOf(gpu('x', { quality: 5, review: undefined }), null, [], []);
    expect(q.score).toBe(10);
    expect(q.confidence).toBe('low');
  });
  it('byQuality sorts parts that fit first, then by score', () => {
    const mk = (id: string, score: number, level = 'ok') => ({ part: { id }, level, best: null, q: { score } }) as any as Candidate;
    expect([mk('a', 6), mk('b', 9, 'fail'), mk('c', 8)].sort(byQuality).map(c => c.part.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('weekly research (Blender Open Data)', () => {
  // 60 filler desktop CPUs (scores 100..159) so the table passes the size check, plus the chips we tag.
  const rows: [string, number, number][] = [
    ...Array.from({ length: 60 }, (_, i) => [`AMD Ryzen 5 ${1000 + i} 6-Core Processor`, 100 + i, 20] as [string, number, number]),
    ['Intel Core i5-14400F', 180, 25], ['13th Gen Intel Core i5-13400F', 190, 18], ['AMD Ryzen 5 7600 6-Core Processor', 200, 66],
    ['AMD Radeon RX 9060 XT', 1260, 51], ['AMD Radeon RX 7600 XT', 1000, 20], ['AMD  Radeon RX 7600 XT', 1000, 20],
    ['NVIDIA GeForce RTX 5060 Ti', 4300, 289], ['Intel Arc A580 Graphics', 1800, 2], ['Intel Core i9-14900HX', 400, 50],
  ];
  const bench = parseBlender({ columns: [], rows });
  it('parses rows, merges spacing variants and rejects broken data', () => {
    expect(bench.get('amd radeon rx 7600 xt')).toEqual({ score: 1000, runs: 40 });
    expect(() => parseBlender({ rows: [] })).toThrow();
    expect(() => parseBlender('<html>')).toThrow();
  });
  it('shortens chip names', () => {
    expect(shortChip('13th Gen Intel Core i5-13400F')).toBe('Core i5-13400F');
    expect(shortChip('AMD Ryzen 5 7600 6-Core Processor')).toBe('Ryzen 5 7600');
    expect(shortChip('NVIDIA GeForce RTX 5060 Ti')).toBe('RTX 5060 Ti');
  });
  it('scores a CPU against desktop CPUs, its predecessor and its rival (laptop chips excluded)', () => {
    const r = researchPart(get('intel-i5-14400f'), bench, catalog)!;
    expect(r.classNote).toMatch(/^Faster than 95% of 63 desktop CPUs/);  // 60 fillers + itself, 13400F, 7600; not the HX laptop chip
    expect(r.classPerf).toBe(9.5);
    expect(r.generation).toBeLessThan(5);                        // slower than both
    expect(r.generationNote).toMatch(/^5% slower than the Core i5-13400F it replaced; 10% slower than its rival, the Ryzen 5 7600$/);
  });
  it('compares GPUs with their own maker in Blender and with the rival on gaming speed', () => {
    const r = researchPart(get('sapphire-pulse-rx9060xt-16g'), bench, catalog)!;
    expect(r.generationNote).toMatch(/26% faster than the RX 7600 XT it replaced \(3D rendering\)/);
    expect(r.generationNote).toMatch(/its rival, the RTX 5060 Ti \(1440p games\)/);
    expect(r.classPerf).toBeUndefined();
  });
  it('skips chips with too few benchmark runs and parts without chip tags', () => {
    expect(researchPart({ ...get('asrock-arc-b580-challenger-12g-oc'), chip: { blender: 'Intel Arc A580 Graphics' } }, bench, catalog)).toBeNull();
    expect(researchPart(get('corsair-rm750e'), bench, catalog)).toBeNull();
  });
  it('penalises a part once a faster successor is out', () => {
    const base = { ...get('intel-i5-14400f'), chip: { blender: 'Intel Core i5-14400F', prev: '13th Gen Intel Core i5-13400F' } };
    const a = researchPart(base, bench, catalog)!, b = researchPart({ ...base, chip: { ...base.chip, next: 'AMD Ryzen 5 7600 6-Core Processor' } }, bench, catalog)!;
    expect(b.generation!).toBeLessThan(a.generation!);
    expect(b.generationNote).toMatch(/faster successor \(Ryzen 5 7600\) is out/);
  });
  it('feeds the score, with hand-researched values winning and Blender listed as a source', () => {
    const res = buildResearch(catalog, bench, new Date('2026-12-13T00:00:00Z'));
    const merged = withResearch(catalog, res);
    const cpu = merged.find(p => p.id === 'intel-i5-14400f')!;
    const q = qualityOf(cpu, null, [], []);
    expect(q.factors.map(f => f.key)).toEqual(['reviews', 'classPerf', 'generation']);
    expect(q.sources.map(s => s.name)).toEqual(['Blender Open Data']);
    const hand = withResearch([{ ...get('intel-i5-14400f'), review: { researchedAt: '2026-01-01', experts: [], generation: 9 } }], res)[0]!;
    expect(hand.review!.generation).toBe(9);
    expect(withResearch(catalog, null)).toBe(catalog);
  });
});

describe('spec-based class scores', () => {
  it('ranks parts in their class from checked specs alone', () => {
    const v = (id: string) => specClassPerf(get(id))!.value;
    expect(v('kingston-fury-beast-rgb-ddr5-6000-2x16-white')).toBeGreaterThan(v('kingston-fury-beast-rgb-ddr5-6000-2x8'));
    expect(v('kingston-kc3000-1tb')).toBeGreaterThan(v('crucial-p3-plus-1tb'));
    expect(v('corsair-rm750e')).toBeGreaterThan(v('msi-mag-a750gl-pcie5'));
    expect(v('msi-b760m-gaming-plus-wifi')).toBeGreaterThan(v('msi-pro-b760m-a-wifi'));   // BIOS Flashback
    expect(v('thermalright-aqua-elite-360-v3-white')).toBeGreaterThan(v('arctic-liquid-freezer-iii-pro-240-white'));
    expect(specClassPerf(get('lian-li-o11-vision-m-white'))!.detail).toMatch(/1 fan included/);
    for (const p of catalog) { const s = specClassPerf(p); if (s) { expect(s.value).toBeGreaterThanOrEqual(0); expect(s.value).toBeLessThanOrEqual(10); } }
    expect(specClassPerf(get('windows-11-home'))).toBeNull();
  });
});
