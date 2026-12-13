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
import { parseProductJsonLd } from '../scrapers/shops/jsonld';
import { listingsToOffers, parseStaticIce } from '../scrapers/staticice';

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
