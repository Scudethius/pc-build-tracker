import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkBuild, worst, type Selection } from '../src/compat';
import { rankOffers, bestOffer } from '../src/pricing';
import { candidatesFor, betterDeals, selectionFrom } from '../src/recommend';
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
