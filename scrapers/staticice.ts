import type { Offer, Part, Retailer } from '../src/types';
import { BlockedError, type PoliteClient } from './http';
import { matchesPart } from './match';
import { decodeEntities, errMsg } from './util';

const BASE = 'https://www.staticice.com.au';

export interface Listing { store: string; priceAUD: number; title: string; url: string; inStock: boolean | null; text: string }

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Unwrap affiliate wrappers such as t.cfjump.com/...?Url=<encoded real url>. */
function realUrl(u: string): string {
  try {
    const x = new URL(u);
    const inner = x.searchParams.get('Url') ?? x.searchParams.get('url');
    if (inner && /^https?:\/\//i.test(inner)) return inner;
  } catch { /* fall through */ }
  return u;
}

/**
 * Parse a StaticICE results page. The redirect.cgi links are only DECODED to read the shop URL
 * (robots.txt disallows requesting redirect.cgi, so we never fetch it).
 */
export function parseStaticIce(html: string): Listing[] {
  const out: Listing[] = [];
  const rowRe = /<tr valign="top"><td align="left"><a ([^>]*)>\$([\d,]+(?:\.\d+)?)<\/a><br><\/td><td valign="bottom">([\s\S]*?)<\/td>\s*<\/tr>/g;
  for (const m of html.matchAll(rowRe)) {
    const attrs = m[1];
    const href = /href="([^"]+)"/.exec(attrs)?.[1];
    if (!href) continue;
    const q = new URL(decodeEntities(href), BASE).searchParams;
    const store = q.get('name'); const newurl = q.get('newurl');
    if (!store || !newurl) continue;
    const shown = stripTags(m[3].split('<br>')[0]);
    const alt = decodeEntities(/alt="([^"]*)"/.exec(attrs)?.[1] ?? '').replace(/^.*?: Click to see the latest price for /, '');
    const title = alt.length > shown.length ? alt : shown;
    const text = stripTags(m[3]);
    const inStock = /\(in stock\)/i.test(title + shown) ? true : /out of stock|sold out|\(no stock\)/i.test(title + shown) ? false : null;
    out.push({ store, priceAUD: Number(m[2].replace(/,/g, '')), title: title.replace(/\s*\(In Stock\)$/i, ''), url: realUrl(newurl), inStock, text });
  }
  return out;
}

/** Whitelist + title matcher. One (cheapest) offer per retailer. */
export function listingsToOffers(listings: Listing[], part: Pick<Part, 'mustMatch' | 'mustNotMatch'>, retailers: Retailer[], now: Date): Offer[] {
  const byName = new Map<string, Retailer>();
  for (const r of retailers) for (const n of r.staticIceNames) byName.set(n.toLowerCase(), r);
  const best = new Map<string, Offer>();
  for (const l of listings) {
    const r = byName.get(l.store.toLowerCase());
    if (!r) continue;
    let host = ''; try { host = new URL(l.url).hostname.replace(/^www\./, ''); } catch { continue; }
    if (!r.domains.some(d => host === d || host.endsWith('.' + d))) continue; // link must be the retailer's own site
    if (r.id === 'amazonau' && !/sold by amazon/i.test(l.text)) continue; // marketplace sellers
    if (!(l.priceAUD > 0)) continue;
    let slug = ''; try { slug = decodeURIComponent(new URL(l.url).pathname).replace(/[/.]/g, ' '); } catch { /* ignore */ }
    if (!matchesPart(`${l.title} ${slug}`, part)) continue;
    const prev = best.get(r.id);
    if (prev && prev.priceAUD <= l.priceAUD) continue;
    best.set(r.id, { retailer: r.id, url: l.url, priceAUD: l.priceAUD, shippingAUD: null, inStock: l.inStock, source: 'staticice', seenAt: now.toISOString(), title: l.title });
  }
  return [...best.values()];
}

export interface StaticIceResult { ok: boolean; error?: string; offers: Record<string, Offer[]>; failed: string[]; count: number }

export async function scrapeStaticIce(client: PoliteClient, parts: Part[], retailers: Retailer[], now = new Date(), log: (s: string) => void = () => {}, onPart?: (id: string, offers: Offer[]) => void): Promise<StaticIceResult> {
  const res: StaticIceResult = { ok: true, offers: {}, failed: [], count: 0 };
  const errors: string[] = [];
  for (const part of parts) {
    try {
      const url = `${BASE}/cgi-bin/search.cgi?q=${encodeURIComponent(part.query)}&spos=3`;
      let html = await client.get(url);
      let listings = parseStaticIce(html);
      const total = Number(/showing 1-\d+ of (\d+)/.exec(html)?.[1] ?? 0);
      const next = /href="(\/cgi-bin\/search\.cgi\?[^"]*start=21[^"]*)"/.exec(html)?.[1];
      if (total > 20 && next) { // one extra page at most
        html = await client.get(new URL(decodeEntities(next), BASE).href + '&spos=3');
        listings = listings.concat(parseStaticIce(html));
      }
      const offers = listingsToOffers(listings, part, retailers, now);
      res.offers[part.id] = offers; res.count += offers.length;
      onPart?.(part.id, offers);
      log(`staticice ${part.id}: ${listings.length} listings -> ${offers.length} offers`);
    } catch (e) {
      res.failed.push(part.id); errors.push(`${part.id}: ${errMsg(e)}`);
      if (e instanceof BlockedError) { // stop hitting a host that blocked us
        for (const p of parts) if (!(p.id in res.offers) && !res.failed.includes(p.id)) res.failed.push(p.id);
        break;
      }
    }
  }
  if (res.failed.length) { res.ok = false; res.error = errors.slice(0, 3).join('; ') + (errors.length > 3 ? ` (+${errors.length - 3} more)` : ''); }
  return res;
}
