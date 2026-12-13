import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkBuild, worst, type Selection } from '../src/compat';
import { rankOffers, bestOffer } from '../src/pricing';
import { candidatesFor, betterDeals, selectionFrom, pickDefault, tiersFor, swapDelta, buildPresets, lookScore, estimateFps, perfLabel, valueFrontier, meaningfulAlternatives, type Alternative, type Candidate } from '../src/recommend';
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
    const c = candidatesFor('gpu', selectionFrom(build, catalog), catalog, prices, retailers, {}, now);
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

  it('does not default to a low-quality SSD unless it is at least 25% cheaper', () => {
    const near = P({ 'crucial-p3-plus-1tb': 299, 'samsung-990-evo-plus-1tb': 349 });
    expect(pickDefault(candidatesFor('ssd', sel, catalog, near, retailers, {}, now))!.part.id).toBe('samsung-990-evo-plus-1tb');
    const far = P({ 'crucial-p3-plus-1tb': 250, 'samsung-990-evo-plus-1tb': 349 });
    expect(pickDefault(candidatesFor('ssd', sel, catalog, far, retailers, {}, now))!.part.id).toBe('crucial-p3-plus-1tb');
  });
  it('prefers a board with BIOS Flashback for a 14th-gen CPU when prices are close', () => {
    const pr = P({ 'msi-pro-b760m-a-wifi': 179, 'msi-b760m-gaming-plus-wifi': 189 });
    const c = candidatesFor('motherboard', sel, catalog, pr, retailers, {}, now);
    expect(pickDefault(c)!.part.id).toBe('msi-b760m-gaming-plus-wifi');
    expect(c.find(x => x.part.id === 'msi-pro-b760m-a-wifi')!.why).toContain('No BIOS Flashback');
    // …but not without a 13th/14th-gen CPU in the build
    const noCpu = { ...sel }; delete noCpu.cpu;
    expect(pickDefault(candidatesFor('motherboard', noCpu, catalog, pr, retailers, {}, now))!.part.id).toBe('msi-pro-b760m-a-wifi');
  });
  // Fixture parts with explicit perf/quality/verified so these tests don't depend on live catalog values.
  const gpuFx = (id: string, from: string, over: object) => ({ ...get(from), id, ...over });
  it('breaks near-ties in favour of verified specs', () => {
    const a = gpuFx('fx-a', 'sapphire-pulse-rx9060xt-16g', { perf: 100, quality: 4, verified: true });
    const b = gpuFx('fx-b', 'gigabyte-rtx5060ti-16g-windforce', { perf: 100, quality: 4, verified: false });
    const c = candidatesFor('gpu', sel, [a, b], P({ 'fx-a': 600, 'fx-b': 594 }), retailers, {}, now);
    expect(c[1].score! - c[0].score!).toBeLessThan(0.02 * c[0].score! + 1e-9);
    expect(c.map(x => x.part.id)).toEqual(['fx-a', 'fx-b']);
    // a clear price gap still wins over verification
    expect(candidatesFor('gpu', sel, [a, b], P({ 'fx-a': 600, 'fx-b': 500 }), retailers, {}, now)[0].part.id).toBe('fx-b');
  });
  it('labels budget, best value, premium and prettiest picks with reasons', () => {
    const fx = [
      gpuFx('fx-cheap', 'sapphire-pulse-rx9060xt-16g', { perf: 90, quality: 4, colour: 'black', rgb: false }),
      gpuFx('fx-value', 'sapphire-pulse-rx9060xt-16g', { perf: 100, quality: 4, colour: 'black', rgb: false }),
      gpuFx('fx-white', 'sapphire-pure-rx9060xt-16g', { perf: 101, quality: 4, colour: 'white', rgb: true }),
      gpuFx('fx-fast', 'gigabyte-rtx5060ti-16g-windforce', { perf: 130, quality: 4, colour: 'black', rgb: false }),
    ];
    const pr = P({ 'fx-cheap': 600, 'fx-value': 620, 'fx-white': 790, 'fx-fast': 1100 });
    const t = tiersFor(candidatesFor('gpu', sel, fx as AnyPart[], pr, retailers, {}, now));
    const by = Object.fromEntries(t.map(x => [x.key, x.candidate.part.id]));
    expect(by).toEqual({ budget: 'fx-cheap', value: 'fx-value', premium: 'fx-fast', pretty: 'fx-white' });
    expect(t.find(x => x.key === 'premium')!.reason).toMatch(/30% quicker/);
    for (const x of t) expect(x.reason.length).toBeGreaterThan(10);
  });
  it('omits a prettiest label when nothing in the slot has looks', () => {
    const t = tiersFor(candidatesFor('os', sel, catalog, P({ 'windows-11-home': 189 }), retailers, {}, now));
    expect(t.map(x => x.key)).not.toContain('pretty');
  });
  it('lookScore rewards white, RGB and glass', () => {
    expect(lookScore(get('lian-li-lancool-207-white'))).toBe(4);
    expect(lookScore(get('sapphire-pulse-rx9060xt-16g'))).toBe(0);
  });
  it('swapDelta reports price, performance, fit, power headroom and looks changes', () => {
    const base: Selection = { ...good, gpu: { ...verified('sapphire-pulse-rx9060xt-16g'), perf: 100 } };
    const price = (id: string) => ({ 'sapphire-pulse-rx9060xt-16g': 700, 'gigabyte-rtx5060ti-16g-aero': 1340 } as Record<string, number>)[id] ?? null;
    const aero = { ...verified('gigabyte-rtx5060ti-16g-aero'), perf: 103 };
    const d = swapDelta(base, aero, price);
    expect(d.priceAUD).toBe(640);
    expect(d.perfPct).toBe(3);
    expect(d.fit.from).toBe('ok');
    expect(d.headroomW.delta).toBe(base.gpu!.specs.boardPowerW - aero.specs.boardPowerW);
    expect(d.looks.change).toBe('better');
    expect(d.looks.notes).toEqual(['Matches the white theme', 'Adds RGB']);
    // the reverse swap is worse-looking and cheaper
    const r = swapDelta({ ...base, gpu: aero }, base.gpu!, price);
    expect(r.priceAUD).toBe(-640);
    expect(r.looks.change).toBe('worse');
    expect(r.looks.notes[0]).toMatch(/breaks the white theme/);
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
  it('builds four presets that keep bought parts and pass compatibility', () => {
    const pr = P({
      'msi-b760m-gaming-plus-wifi': 189, 'msi-pro-b760m-a-wifi': 179, 'asrock-b760m-steel-legend-wifi': 249,
      'sapphire-pulse-rx9060xt-16g': 700, 'sapphire-pure-rx9060xt-16g': 790, 'gigabyte-rtx5060ti-16g-aero': 1340,
      'corsair-rm750e': 139, 'msi-mag-a750gl-pcie5': 119, 'lian-li-lancool-207-white': 129, 'montech-xr-white': 79,
      'thermalright-pa120-se-argb-white': 59, 'deepcool-ak400-g2-white': 49, 'samsung-990-evo-plus-1tb': 349, 'crucial-p3-plus-1tb': 299,
      'windows-11-home': 189,
    });
    const ps = buildPresets(build, catalog, pr, retailers, now);
    expect(ps.map(p => p.key)).toEqual(['budget', 'balanced', 'pretty', 'performance']);
    for (const p of ps) {
      expect(p.level).not.toBe('fail');
      expect(p.sel.cpu?.id).toBe('intel-i5-14400f');
      expect(p.picks.cpu).toBeUndefined();
      expect(p.paidAUD).toBe(599);
      expect(p.totalAUD).toBeCloseTo(p.paidAUD + p.toBuyAUD);
      expect(p.missing).toEqual([]);
      expect(p.fps).toBeGreaterThan(0);
    }
    const [budget, balanced, pretty, perf] = ps;
    expect(budget.toBuyAUD).toBeLessThanOrEqual(Math.min(balanced.toBuyAUD, pretty.toBuyAUD, perf.toBuyAUD));
    expect(pretty.looks.white).toBeGreaterThanOrEqual(balanced.looks.white);
    expect(pretty.picks.case?.glass).toBe(true);
    expect(perf.fps!).toBeGreaterThanOrEqual(balanced.fps!);
    expect(budget.picks.ssd?.id).toBe('crucial-p3-plus-1tb');
    expect(balanced.picks.ssd?.id).toBe('samsung-990-evo-plus-1tb');
  });
  it('presets report slots that have no priced part', () => {
    const ps = buildPresets(build, catalog, P({}), retailers, now);
    expect(ps[0].missing).toContain('gpu');
    expect(ps[0].fps).toBeNull();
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
    expect(q[0]!.headline).toBe('Save $30, lower rated');
  });
  it('counts better looks and better build quality as upgrades', () => {
    const cands = [base, fx('white', { price: 510, perf: 100, colour: 'white', rgb: true })];
    expect(meaningfulAlternatives(base, cands)[0]!.headline).toBe('Prettier for $10 more');
    const q = meaningfulAlternatives(base, [base, fx('q5', { price: 530, perf: 100, quality: 5 })]);
    expect(q[0]!.wins).toEqual(['quality']);
    expect(q[0]!.headline).toBe('Better built for $30 more');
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
