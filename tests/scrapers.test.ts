import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Deal, Offer, Part, PricesFile, Retailer } from '../src/types';
import { bestOffer } from '../src/pricing';
import { assemble, type Results } from '../scrapers/assemble';
import { computeAlerts } from '../scrapers/alerts';
import { parseFx } from '../scrapers/fx';
import { updateHistory } from '../scrapers/history';
import { PoliteClient, parseRobots, robotsAllows } from '../scrapers/http';
import { matchesPart } from '../scrapers/match';
import { dealsFromFeed, mergeDeals, parseFeed } from '../scrapers/ozbargain';
import { parseProductJsonLd, pickImage, pickRating } from '../scrapers/shops/jsonld';
import { listingsToOffers, parseStaticIce } from '../scrapers/staticice';
import { chooseTier, parseTier, partsForTier, tierForTime } from '../scrapers/tier';
import { fetchOzbargain } from '../scrapers/ozbargain';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const retailers: Retailer[] = JSON.parse(readFileSync(new URL('../data/retailers.json', import.meta.url), 'utf8'));
const catalog: Part[] = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-13T02:00:00Z');
const rm750e = { mustMatch: ['rm750e'] };

describe('matcher', () => {
  it('matches with spaces removed and hyphens/underscores', () => {
    const p = { mustMatch: ['9060 xt', '16g', 'pulse'], mustNotMatch: ['8gb', '8g '] };
    expect(matchesPart('Sapphire PULSE Radeon RX 9060XT 16GB GDDR6', p)).toBe(true);
    expect(matchesPart('Sapphire Pulse RX-9060-XT 16G', p)).toBe(true);
    expect(matchesPart('Sapphire Pulse RX 9060 XT 8GB', p)).toBe(false);
    expect(matchesPart('Sapphire Pulse RX 9060 XT 8G GDDR6 16G', p)).toBe(false);
  });
  it('short forbidden tokens need word boundaries', () => {
    const p = { mustMatch: ['9070', 'pulse'], mustNotMatch: ['9070 xt', 'xt', 'gre'] };
    expect(matchesPart('Sapphire Pulse RX 9070 16GB (next gen)', p)).toBe(true);
    expect(matchesPart('Sapphire Pulse RX 9070XT 16GB', p)).toBe(false);
    expect(matchesPart('Sapphire Pulse RX 9070 GRE', p)).toBe(false);
  });
  it('catalog parts match their own query text sensibly', () => {
    const p = catalog.find(c => c.id === 'windows-11-home')!;
    expect(matchesPart('Microsoft Windows 11 Home USB Retail', p)).toBe(true);
    expect(matchesPart('Windows 11 Home OEM key', p)).toBe(false);
  });
});

describe('staticice parsing (real fixture)', () => {
  const listings = parseStaticIce(fx('staticice-rm750e.html'));
  it('parses store, price, title and the shop url', () => {
    expect(listings.length).toBe(20);
    const u = listings.find(l => l.store === 'UMart')!;
    expect(u.priceAUD).toBe(139);
    expect(u.inStock).toBe(true);
    expect(u.url).toMatch(/^https:\/\/www\.umart\.com\.au\/product\/corsair-750w-rme-series-rm750e/);
    expect(u.title).toMatch(/RM750e/);
    const jw = listings.find(l => l.store === 'JW Computers')!;
    expect(jw.url).toMatch(/^https:\/\/www\.jw\.com\.au\/product\//); // affiliate wrapper removed
  });
  it('keeps only whitelisted stores, cheapest per retailer, with matching titles', () => {
    const offers = listingsToOffers(listings, { ...rm750e, mustNotMatch: ['white'] }, retailers, NOW);
    const ids = offers.map(o => o.retailer);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('umart'); expect(ids).toContain('msy'); expect(ids).toContain('scorptec');
    for (const o of offers) { expect(retailers.some(r => r.id === o.retailer)).toBe(true); expect(o.source).toBe('staticice'); expect(o.shippingAUD).toBeNull(); }
    expect(offers.find(o => o.retailer === 'umart')!.priceAUD).toBe(139);
    // non-whitelisted shops (MegaBuy, PLE, Computer & Parts Land) never appear
    expect(listings.some(l => l.store === 'MegaBuy')).toBe(true);
    expect(ids.length).toBeLessThan(new Set(listings.map(l => l.store)).size);
  });
  it('mustNotMatch removes variants', () => {
    const all = listingsToOffers(listings, rm750e, retailers, NOW);
    const noWhite = listingsToOffers(listings, { ...rm750e, mustNotMatch: ['white'] }, retailers, NOW);
    expect(noWhite.every(o => !/white/i.test(o.title!))).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(noWhite.length);
  });
  it('drops Amazon unless sold by Amazon itself, and rejects wrong domains', () => {
    const base = { priceAUD: 100, title: 'Corsair RM750e', inStock: null as boolean | null };
    const mk = (store: string, url: string, text: string) => ({ ...base, store, url, text });
    const out = listingsToOffers([
      mk('Amazon AU', 'https://www.amazon.com.au/dp/B0', 'Corsair RM750e marketplace seller'),
      mk('Amazon AU', 'https://www.amazon.com.au/dp/B1', 'Corsair RM750e Sold by Amazon AU'),
      mk('Umart', 'https://evil.example.com/rm750e', 'x'),
    ], rm750e, retailers, NOW);
    expect(out.map(o => o.url)).toEqual(['https://www.amazon.com.au/dp/B1']);
  });
});

describe('shop JSON-LD', () => {
  it('reads price and availability', () => {
    const html = `<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","priceCurrency":"AUD","price":"139.00","availability":"https://schema.org/InStock"}}</script>`;
    expect(parseProductJsonLd(html)).toEqual({ priceAUD: 139, inStock: true });
    expect(parseProductJsonLd(html.replace('InStock', 'OutOfStock'))!.inStock).toBe(false);
    expect(parseProductJsonLd('<html></html>')).toBeNull();
  });
  it('picks only https product images', () => {
    expect(pickImage('https://assets.umart.com.au/a.jpg')).toBe('https://assets.umart.com.au/a.jpg');
    expect(pickImage(['https://x.com/1.jpg', 'https://x.com/2.jpg'])).toBe('https://x.com/1.jpg');
    expect(pickImage({ url: 'https://x.com/o.png' })).toBe('https://x.com/o.png');
    expect(pickImage('http://x.com/a.jpg')).toBeUndefined();
    expect(pickImage('javascript:alert(1)')).toBeUndefined();
    expect(pickImage('https://x.com/a.jpg" onerror="x')).toBeUndefined();
  });
  it('reads the shop star rating (as Umart/MSY publish it)', () => {
    expect(pickRating({ '@type': 'AggregateRating', ratingValue: '5.0', reviewCount: '4', bestRating: '5', worstRating: '1' })).toEqual({ stars: 5, count: 4 });
    expect(pickRating({ ratingValue: '8', bestRating: '10', ratingCount: 12 })).toEqual({ stars: 4, count: 12 });
    expect(pickRating({ ratingValue: '4.5', reviewCount: '0' })).toBeUndefined();
    expect(pickRating(undefined)).toBeUndefined();
    const html = `<script type="application/ld+json">{"@type":"Product","aggregateRating":{"ratingValue":"4.6","reviewCount":"31"},"offers":{"price":"99","availability":"InStock"}}</script>`;
    expect(parseProductJsonLd(html)!.rating).toEqual({ stars: 4.6, count: 31 });
  });
});

describe('ozbargain + fx', () => {
  it('parses the real RSS fixture', () => {
    const items = parseFeed(fx('ozbargain-feed.xml'));
    expect(items.length).toBeGreaterThan(5);
    expect(items[0].url).toMatch(/^https:\/\/www\.ozbargain\.com\.au\/node\/\d+$/);
    expect(items[0].title).not.toMatch(/&amp;|&#039;/);
  });
  it('maps deals to parts, merges, dedupes by url and keeps 30 days', () => {
    const xml = `<rss><channel><item><title>Corsair RM750e 750W PSU $120 @ Umart</title><link>https://www.ozbargain.com.au/node/1</link><pubDate>Sat, 12 Dec 2026 10:00:00 +1000</pubDate></item>
      <item><title>Beer $5</title><link>https://www.ozbargain.com.au/node/2</link><pubDate>Sat, 12 Dec 2026 10:00:00 +1000</pubDate></item></channel></rss>`;
    const fresh = dealsFromFeed(xml, catalog, retailers);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].partIds).toEqual(['corsair-rm750e']);
    expect(fresh[0].retailer).toBe('umart');
    const old: Deal[] = [
      { title: 'old', url: 'https://www.ozbargain.com.au/node/1', postedAt: '2026-12-01T00:00:00Z', partIds: [] },
      { title: 'ancient', url: 'https://www.ozbargain.com.au/node/9', postedAt: '2026-10-01T00:00:00Z', partIds: [] },
      { title: 'keep', url: 'https://www.ozbargain.com.au/node/5', postedAt: '2026-12-05T00:00:00Z', partIds: [] },
    ];
    const merged = mergeDeals(old, fresh, NOW);
    expect(merged.map(d => d.url)).toEqual(['https://www.ozbargain.com.au/node/1', 'https://www.ozbargain.com.au/node/5']);
    expect(merged[0].title).toMatch(/Umart/);
  });
  it('parses frankfurter', () => {
    const r = parseFx(fx('frankfurter.json'));
    expect(r.KRW_AUD).toBeGreaterThan(0); expect(r.KRW_AUD).toBeLessThan(0.01);
  });
});

describe('robots + client', () => {
  it('applies longest match and wildcards', () => {
    const r = parseRobots('User-agent: *\nDisallow: /cgi-bin/redirect.cgi\nDisallow: /*id=*\nAllow: /cgi-bin/redirect.cgi/ok');
    expect(robotsAllows(r, '/cgi-bin/search.cgi?q=x')).toBe(true);
    expect(robotsAllows(r, '/cgi-bin/redirect.cgi?name=x')).toBe(false);
    expect(robotsAllows(r, '/cgi-bin/redirect.cgi/ok')).toBe(true);
    expect(robotsAllows(r, '/p?cid=3')).toBe(false);
  });
  const mkClient = (handler: (url: string) => { status: number; body: string }) => {
    const calls: string[] = [];
    const c = new PoliteClient({ delayMs: () => 0, sleep: async () => {}, fetchImpl: (async (u: string) => { calls.push(u); const r = handler(u); return new Response(r.body, { status: r.status }); }) as any });
    return { c, calls };
  };
  it('fetches robots once per host and skips disallowed paths', async () => {
    const { c, calls } = mkClient(u => u.endsWith('/robots.txt') ? { status: 200, body: 'User-agent: *\nDisallow: /private' } : { status: 200, body: 'ok' });
    expect(await c.get('https://a.test/x')).toBe('ok');
    expect(await c.get('https://a.test/y')).toBe('ok');
    await expect(c.get('https://a.test/private/z')).rejects.toThrow(/robots/);
    expect(calls.filter(u => u.endsWith('robots.txt'))).toHaveLength(1);
  });
  it('treats 403/429 as a block: no retry, host stays blocked', async () => {
    const { c, calls } = mkClient(u => u.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 429, body: 'slow down' });
    await expect(c.get('https://b.test/x')).rejects.toThrow(/blocked/);
    await expect(c.get('https://b.test/y')).rejects.toThrow(/blocked/);
    expect(calls).toHaveLength(2); // robots + one page, nothing more
  });
  it('treats a captcha page as a block and retries a 500 once', async () => {
    const cap = mkClient(u => u.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 200, body: '<html>Please solve this CAPTCHA</html>' });
    await expect(cap.c.get('https://c.test/x')).rejects.toThrow(/blocked/);
    let n = 0;
    const flaky = mkClient(u => u.endsWith('/robots.txt') ? { status: 404, body: '' } : (++n === 1 ? { status: 500, body: '' } : { status: 200, body: 'fine' }));
    expect(await flaky.c.get('https://d.test/x')).toBe('fine');
  });
});

describe('history', () => {
  const offer = (price: number, seenAt = NOW.toISOString()): Offer => ({ retailer: 'umart', url: 'https://www.umart.com.au/p', priceAUD: price, shippingAUD: null, inStock: true, source: 'staticice', seenAt });
  const prices = (offers: Offer[]): PricesFile => ({ updatedAt: NOW.toISOString(), sources: {}, fx: null, parts: { p1: { offers, korea: null } }, deals: [] });
  it('keeps one entry per Brisbane day, replacing today on re-run', () => {
    // 2026-12-13T02:00Z = 12:00 Brisbane (13th)
    let h = updateHistory({}, prices([offer(100)]), retailers, NOW);
    h = updateHistory(h, prices([offer(90)]), retailers, new Date('2026-12-13T08:00:00Z'));
    expect(h.p1).toEqual([{ date: '2026-12-13', bestAUD: 90, retailer: 'umart' }]);
    // 2026-12-13T15:00Z = 01:00 on the 14th in Brisbane
    h = updateHistory(h, prices([offer(95, '2026-12-13T15:00:00Z')]), retailers, new Date('2026-12-13T15:00:00Z'));
    expect(h.p1.map(r => r.date)).toEqual(['2026-12-13', '2026-12-14']);
  });
  it('ignores stale offers and caps at 365 days', () => {
    expect(updateHistory({}, prices([offer(50, '2026-12-01T00:00:00Z')]), retailers, NOW)).toEqual({});
    const long = { p1: Array.from({ length: 400 }, (_, i) => ({ date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), bestAUD: 1, retailer: 'umart' })) };
    const h = updateHistory(long, prices([offer(100)]), retailers, NOW);
    expect(h.p1).toHaveLength(365);
    expect(h.p1.at(-1)!.date).toBe('2026-12-13');
  });
});

describe('carry-forward on failure', () => {
  const old: Offer = { retailer: 'umart', url: 'https://www.umart.com.au/p', priceAUD: 139, shippingAUD: null, inStock: true, source: 'staticice', seenAt: '2026-12-10T00:00:00Z' };
  const prev: PricesFile = { updatedAt: '2026-12-10T00:00:00Z', sources: {}, fx: { KRW_AUD: 0.001, at: '2026-12-10T00:00:00Z' }, parts: { a: { offers: [old], korea: null }, b: { offers: [old], korea: null } }, deals: [] };
  const failed: Results = { staticice: { ok: false, error: 'blocked', offers: {}, failed: ['a', 'b'], count: 0 }, ozbargain: { ok: false, error: 'x', deals: [] }, fx: { ok: false, error: 'x' } };

  it('keeps previous offers (old seenAt => stale) and previous fx when everything fails', () => {
    const out = assemble(prev, ['a', 'b', 'c'], failed, NOW);
    expect(out.parts.a.offers).toEqual([old]);
    expect(out.parts.c.offers).toEqual([]);
    expect(out.fx).toEqual(prev.fx);
    expect(out.sources.staticice).toMatchObject({ ok: false, error: 'blocked' });
    expect(bestOffer(out.parts.a.offers, retailers, NOW)).toBeNull(); // shown stale, not as current
  });
  it('refreshes parts that succeeded and carries forward only the failed ones', () => {
    const fresh = { ...old, priceAUD: 120, seenAt: NOW.toISOString() };
    const out = assemble(prev, ['a', 'b'], { ...failed, staticice: { ok: false, error: 'b failed', offers: { a: [fresh] }, failed: ['b'], count: 1 } }, NOW);
    expect(out.parts.a.offers).toEqual([fresh]);
    expect(out.parts.b.offers).toEqual([old]);
  });
});

describe('alerts', () => {
  it('alerts only when best fresh total <= target', () => {
    const o: Offer = { retailer: 'umart', url: 'https://u', priceAUD: 139, shippingAUD: null, inStock: true, source: 'staticice', seenAt: NOW.toISOString() };
    const p: PricesFile = { updatedAt: '', sources: {}, fx: null, parts: { x: { offers: [o], korea: null }, y: { offers: [{ ...o, seenAt: '2026-12-01T00:00:00Z' }], korea: null } }, deals: [] };
    const parts = [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }];
    expect(computeAlerts(p, retailers, parts, { x: 139, y: 500 }, NOW).map(a => a.partId)).toEqual(['x']);
    expect(computeAlerts(p, retailers, parts, { x: 138.99 }, NOW)).toEqual([]);
  });
});

describe('tiers', () => {
  const at = (iso: string) => new Date(iso);
  it('picks the tier from the clock (UTC)', () => {
    expect(tierForTime(at('2026-12-13T03:00:00Z'))).toEqual({ kind: 'full' });   // hour%3==0, minute<10
    expect(tierForTime(at('2026-12-13T06:09:00Z'))).toEqual({ kind: 'full' });
    expect(tierForTime(at('2026-12-13T04:00:00Z'), { lastFullAt: '2026-12-13T03:01:00Z' })).toEqual({ kind: 'needed' });
    expect(tierForTime(at('2026-12-13T04:30:00Z'), { lastFullAt: '2026-12-13T03:01:00Z' })).toEqual({ kind: 'needed' });
    expect(tierForTime(at('2026-12-13T03:30:00Z'), { lastFullAt: '2026-12-13T03:01:00Z' })).toEqual({ kind: 'needed' });
    expect(tierForTime(at('2026-12-13T04:10:00Z'), { lastFullAt: '2026-12-13T03:01:00Z', lastNeededAt: '2026-12-13T04:01:00Z' })).toEqual({ kind: 'deals' });
    expect(tierForTime(at('2026-12-13T04:50:00Z'), { lastFullAt: '2026-12-13T03:01:00Z', lastNeededAt: '2026-12-13T04:31:00Z' })).toEqual({ kind: 'deals' });
  });
  it('promotes a run when GitHub skipped or delayed the slot', () => {
    // 03:00 slot missed entirely: at 04:20 the last full is > 3h45 old
    expect(tierForTime(at('2026-12-13T04:20:00Z'), { lastFullAt: '2026-12-13T00:01:00Z', lastNeededAt: '2026-12-13T04:01:00Z' })).toEqual({ kind: 'full' });
    // 'needed' slot delayed to :14 and nothing since :00 of the previous half hour
    expect(tierForTime(at('2026-12-13T04:44:00Z'), { lastFullAt: '2026-12-13T03:01:00Z', lastNeededAt: '2026-12-13T03:40:00Z' })).toEqual({ kind: 'needed' });
    // no meta at all (first run) => full
    expect(tierForTime(at('2026-12-13T04:20:00Z'))).toEqual({ kind: 'full' });
  });
  it('manual inputs override the clock; part beats tier', () => {
    const meta = { lastFullAt: '2026-12-13T03:01:00Z', lastNeededAt: '2026-12-13T04:01:00Z' };
    const now = at('2026-12-13T04:20:00Z');
    expect(chooseTier(now, meta, {})).toEqual({ kind: 'deals' });
    expect(chooseTier(now, meta, { tier: 'auto' })).toEqual({ kind: 'deals' });
    expect(chooseTier(now, meta, { tier: 'full' })).toEqual({ kind: 'full' });
    expect(chooseTier(now, meta, { tier: 'full', part: 'corsair-rm750e' })).toEqual({ kind: 'part', partId: 'corsair-rm750e' });
  });
  it('parses and validates tier names (no shell/path tricks)', () => {
    expect(parseTier('part:corsair-rm750e')).toEqual({ kind: 'part', partId: 'corsair-rm750e' });
    expect(parseTier(undefined)).toEqual({ kind: 'full' });
    expect(() => parseTier('part:x; rm -rf /')).toThrow();
    expect(() => parseTier('hourly')).toThrow();
  });
  it('selects parts: needed skips bought/skip slots', () => {
    const build = { slots: { cpu: { status: 'bought' }, ram: { status: 'bought' }, os: { status: 'skip' }, gpu: { status: 'needed' }, psu: { status: 'planned' } } } as any;
    const needed = partsForTier({ kind: 'needed' }, catalog, build);
    expect(needed.length).toBeGreaterThan(0);
    expect(needed.some(p => ['cpu', 'ram', 'os'].includes(p.slot))).toBe(false);
    expect(needed.some(p => p.slot === 'gpu') && needed.some(p => p.slot === 'psu')).toBe(true);
    expect(partsForTier({ kind: 'full' }, catalog, build)).toHaveLength(catalog.length);
    expect(partsForTier({ kind: 'deals' }, catalog, build)).toEqual([]);
    expect(partsForTier({ kind: 'part', partId: 'corsair-rm750e' }, catalog, build).map(p => p.id)).toEqual(['corsair-rm750e']);
    expect(() => partsForTier({ kind: 'part', partId: 'nope' }, catalog, build)).toThrow(/unknown part/);
  });
});

describe('merge of partial runs', () => {
  const mk = (price: number, seenAt: string): Offer => ({ retailer: 'umart', url: 'https://www.umart.com.au/p', priceAUD: price, shippingAUD: null, inStock: true, source: 'staticice', seenAt });
  const oldA = mk(100, '2026-12-13T00:00:00Z'), oldB = mk(200, '2026-12-13T00:00:00Z');
  const prev: PricesFile = {
    updatedAt: '2026-12-13T00:00:00Z',
    sources: { staticice: { ok: true, at: '2026-12-13T00:00:00Z', count: 2 }, fx: { ok: true, at: '2026-12-13T00:00:00Z' } },
    fx: { KRW_AUD: 0.001, at: '2026-12-13T00:00:00Z' },
    parts: { a: { offers: [oldA], korea: null, checkedAt: '2026-12-13T00:00:00Z' }, b: { offers: [oldB], korea: null, checkedAt: '2026-12-12T22:00:00Z' } },
    deals: [{ title: 'd', url: 'https://www.ozbargain.com.au/node/5', postedAt: '2026-12-12T00:00:00Z', partIds: ['a'] }],
    dealsCheckedAt: '2026-12-13T00:00:00Z', lastRun: { tier: 'full', at: '2026-12-13T00:00:00Z' },
  };
  it('fetched parts get checkedAt; unfetched keep offers AND checkedAt untouched', () => {
    const fresh = mk(90, NOW.toISOString());
    const out = assemble(prev, ['a', 'b'], { staticice: { ok: true, offers: { a: [fresh] }, failed: [], count: 1 } }, NOW);
    expect(out.parts.a).toMatchObject({ offers: [fresh], checkedAt: NOW.toISOString() });
    expect(out.parts.b).toEqual(prev.parts.b);
    // sources that did not run keep their previous status/data
    expect(out.sources.fx).toEqual(prev.sources.fx);
    expect(out.fx).toEqual(prev.fx);
    expect(out.deals).toEqual(prev.deals);
    expect(out.dealsCheckedAt).toBe(prev.dealsCheckedAt);
  });
  it('a failed part keeps its checkedAt; deals-only run sets dealsCheckedAt and leaves parts alone', () => {
    const out = assemble(prev, ['a', 'b'], { staticice: { ok: false, error: 'x', offers: {}, failed: ['a', 'b'], count: 0 } }, NOW);
    expect(out.parts.a.checkedAt).toBe('2026-12-13T00:00:00Z');
    const d = assemble(prev, ['a', 'b'], { ozbargain: { ok: true, deals: [], notModified: true } }, NOW);
    expect(d.parts).toEqual(prev.parts);
    expect(d.dealsCheckedAt).toBe(NOW.toISOString());
    expect(d.deals).toEqual(prev.deals);          // 304: previous deals kept
    expect(d.sources.staticice).toEqual(prev.sources.staticice);
  });
  it('a StaticICE-only run keeps the shop page offer (its stock is the truth)', () => {
    const shop: Offer = { retailer: 'umart', url: 'https://www.umart.com.au/p/1', priceAUD: 100, shippingAUD: null, inStock: false, source: 'shop', seenAt: '2026-12-13T01:00:00Z' };
    const p2: PricesFile = { ...prev, parts: { ...prev.parts, a: { offers: [shop], korea: null } } };
    const si: Offer = { ...shop, priceAUD: 95, inStock: null, source: 'staticice', seenAt: NOW.toISOString() };
    const other: Offer = { ...si, retailer: 'pccg', url: 'https://www.pccasegear.com/x' };
    const out = assemble(p2, ['a'], { staticice: { ok: true, offers: { a: [si, other] }, failed: [], count: 2 } }, NOW);
    expect(out.parts.a.offers).toEqual([shop, other]);
  });
  it('history is only written for parts fetched this run', () => {
    const p = assemble(prev, ['a', 'b'], { staticice: { ok: true, offers: { a: [mk(90, NOW.toISOString())] }, failed: [], count: 1 } }, NOW);
    p.parts.b.offers = [mk(200, NOW.toISOString())];
    const h = updateHistory({}, p, retailers, NOW, ['a']);
    expect(Object.keys(h)).toEqual(['a']);
  });
});

describe('conditional GET', () => {
  const run = (handler: (u: string, init: RequestInit) => { status: number; body: string; headers?: Record<string, string> }) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const c = new PoliteClient({ delayMs: () => 0, sleep: async () => {}, fetchImpl: (async (u: string, init: RequestInit) => {
      calls.push({ url: u, headers: init.headers as Record<string, string> });
      const r = handler(u, init); return new Response(r.status === 304 ? null : r.body, { status: r.status, headers: r.headers });
    }) as any });
    return { c, calls };
  };
  const feed = '<rss><channel><item><title>Corsair RM750e PSU $120 @ Umart</title><link>https://www.ozbargain.com.au/node/1</link><pubDate>Sat, 12 Dec 2026 10:00:00 +1000</pubDate></item></channel></rss>';
  const robots = (u: string) => u.endsWith('/robots.txt') ? { status: 404, body: '' } : null;
  it('sends validators and treats 304 as no change', async () => {
    const { c, calls } = run(u => robots(u) ?? { status: 304, body: '' });
    const r = await fetchOzbargain(c, catalog, retailers, { etag: 'W/"abc"', lastModified: 'Sat, 12 Dec 2026 00:00:00 GMT' });
    expect(r).toMatchObject({ notModified: true, deals: [], etag: 'W/"abc"' });
    const feedCall = calls.find(x => x.url.includes('/deals/feed'))!;
    expect(feedCall.headers['If-None-Match']).toBe('W/"abc"');
    expect(feedCall.headers['If-Modified-Since']).toBe('Sat, 12 Dec 2026 00:00:00 GMT');
  });
  it('on 200 returns deals and the new validators; no validators => unconditional', async () => {
    const { c, calls } = run(u => robots(u) ?? { status: 200, body: feed, headers: { ETag: 'W/"new"', 'Last-Modified': 'Sun, 13 Dec 2026 00:00:00 GMT' } });
    const r = await fetchOzbargain(c, catalog, retailers, {});
    expect(r.notModified).toBe(false);
    expect(r.deals.map(d => d.partIds)).toEqual([['corsair-rm750e']]);
    expect(r).toMatchObject({ etag: 'W/"new"', lastModified: 'Sun, 13 Dec 2026 00:00:00 GMT' });
    expect(calls.find(x => x.url.includes('/deals/feed'))!.headers['If-None-Match']).toBeUndefined();
  });
  it('a 429 on the conditional request still blocks the host', async () => {
    const { c } = run(u => robots(u) ?? { status: 429, body: '' });
    await expect(fetchOzbargain(c, catalog, retailers, { etag: 'x' })).rejects.toThrow(/blocked/);
    await expect(c.get('https://www.ozbargain.com.au/other')).rejects.toThrow(/blocked/);
  });
  it('reuses a cached robots.txt instead of re-requesting it', async () => {
    const { c, calls } = run(u => robots(u) ?? { status: 200, body: 'ok' });
    const c2 = new PoliteClient({ delayMs: () => 0, sleep: async () => {}, robotsCache: { 'https://h.test': { at: new Date().toISOString(), text: 'User-agent: *\nDisallow: /no' } }, fetchImpl: (async (u: string) => { calls.push({ url: u, headers: {} }); return new Response('ok'); }) as any });
    expect(await c2.get('https://h.test/yes')).toBe('ok');
    await expect(c2.get('https://h.test/no')).rejects.toThrow(/robots/);
    expect(calls.some(x => x.url.endsWith('robots.txt'))).toBe(false);
    void c;
  });
  it('different hosts overlap; one host never does', async () => {
    let active = 0, maxA = 0, maxAll = 0; const perHost: Record<string, number> = {}, maxHost: Record<string, number> = {};
    const c = new PoliteClient({ delayMs: () => 0, sleep: async () => {}, fetchImpl: (async (u: string) => {
      const h = new URL(u).host; active++; perHost[h] = (perHost[h] ?? 0) + 1;
      maxAll = Math.max(maxAll, active); maxHost[h] = Math.max(maxHost[h] ?? 0, perHost[h]);
      await new Promise(r => setTimeout(r, 15)); active--; perHost[h]--;
      return new Response(u.endsWith('robots.txt') ? '' : 'ok', { status: u.endsWith('robots.txt') ? 404 : 200 });
    }) as any });
    await Promise.all([1, 2, 3].flatMap(i => [c.get(`https://a.test/${i}`), c.get(`https://b.test/${i}`)]));
    expect(maxHost['a.test']).toBe(1); expect(maxHost['b.test']).toBe(1);
    expect(maxAll).toBe(2); void maxA;
  });
});

describe('quality research (open data)', async () => {
  const { parseBlender, parseSsdSheet, parseCsv, buildResearch } = await import('../scrapers/research');
  const cat = JSON.parse(readFileSync('data/catalog.json', 'utf8'));
  const cpu = parseBlender(fx('blender-cpu.json'));
  const gpu = parseBlender(fx('blender-gpu.json'));
  const ssd = parseSsdSheet(fx('newmaxx-ssd.csv'));
  it('reads Blender medians and the SSD sheet', () => {
    expect(cpu.get('Intel Core i5-14400F')).toBeGreaterThan(150);
    expect(gpu.get('AMD Radeon RX 9060 XT')).toBeGreaterThan(1000);
    expect(ssd.get('samsung|990 pro')!.category).toMatch(/High-End/);
    expect(ssd.get('crucial|p3 plus')!.nand).toBe('QLC');
    expect(parseCsv('a,"b ""q"", c"\n1,2')).toEqual([['a', 'b "q", c'], ['1', '2']]);
  });
  it('every catalogue ref points at a real row in the data', () => {
    for (const p of cat) {
      const r = p.refs; if (!r) continue;
      const t = p.slot === 'cpu' ? cpu : gpu;
      if (r.blender) expect(t.has(r.blender), r.blender).toBe(true);
      if (r.prev) expect(t.has(r.prev), r.prev).toBe(true);
      if (r.rival && p.slot === 'cpu') expect(t.has(r.rival), r.rival).toBe(true);
      if (r.rival && p.slot === 'gpu') expect(cat.some((x: any) => x.id === r.rival), r.rival).toBe(true);
      if (r.ssdSheet) expect(ssd.has(r.ssdSheet.toLowerCase()), r.ssdSheet).toBe(true);
    }
  });
  it('builds generation and class scores with sources', () => {
    const res = buildResearch(cat, { cpu, gpu, ssd });
    const c = res['intel-i5-14400f']!;
    expect(c.generation).toBeGreaterThan(3);
    expect(c.generationNote).toMatch(/i5-13400F/);
    expect(c.generationNote).toMatch(/Ryzen 5 7600/);
    expect(res['sapphire-pulse-rx9060xt-16g']!.generationNote).toMatch(/RX 7600 XT.*rival/);
    expect(res['samsung-990-pro-1tb']!.classPerf).toBeGreaterThan(res['crucial-p3-plus-1tb']!.classPerf!);
    expect(res['samsung-990-pro-1tb']!.sources[0]!.url).toMatch(/^https:\/\/docs\.google\.com/);
    // a missing table leaves those parts out instead of failing
    expect(buildResearch(cat, { ssd })['intel-i5-14400f']).toBeUndefined();
  });
});

describe('catalogue health', async () => {
  const { health } = await import('../scrapers/health');
  it('counts verified share and flags a colour-skewed slot', () => {
    const mk = (id: string, colour: string, verified: boolean) => ({ id, slot: 'case', colour, verified, specs: {} }) as unknown as Part;
    const h = health([mk('a', 'white', true), mk('b', 'white', false), mk('c', 'white', false), mk('d', 'black', false)], null, []);
    expect(h.verifiedPct).toBe(25);
    expect(h.skewed).toEqual(['case']);  // 3 of 4 white > 70%
    expect(h.livePricePct).toBe(0);
  });
});
