// Direct product-page check for Brisbane-pickup shops (Umart, MSY). Only product pages that StaticICE
// already linked to are fetched (never their /search pages, which robots.txt disallows). The pages carry
// schema.org Product JSON-LD with price + availability. Computer Alliance returned HTTP 403 to a plain
// fetch, so it is not checked (block respected, not worked around). Any block stops that host for the run.
import type { Offer } from '../../src/types';
import { BlockedError, type PoliteClient } from '../http';
import { errMsg } from '../util';

export const SHOP_RETAILERS = ['umart', 'msy'];

/** First https image URL from a schema.org `image` value (string, array, or ImageObject). */
export function pickImage(v: unknown): string | undefined {
  const first = Array.isArray(v) ? v[0] : v;
  const url = typeof first === 'string' ? first : (first as { url?: unknown } | undefined)?.url;
  return typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : undefined;
}

/** schema.org AggregateRating → stars out of 5 + count, or undefined when missing/odd. */
export function pickRating(v: any): { stars: number; count: number } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const best = Number(v.bestRating ?? 5) || 5;
  const stars = Number(v.ratingValue) / best * 5;
  const count = Math.trunc(Number(v.reviewCount ?? v.ratingCount));
  return stars > 0 && stars <= 5 && count > 0 ? { stars: Math.round(stars * 100) / 100, count } : undefined;
}

export function parseProductJsonLd(html: string): { priceAUD: number; inStock: boolean | null; imageUrl?: string; rating?: { stars: number; count: number } } | null {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let j: any; try { j = JSON.parse(m[1]); } catch { continue; }
    for (const node of Array.isArray(j) ? j : [j]) {
      if (node?.['@type'] !== 'Product') continue;
      const o = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      const price = Number(o?.price ?? o?.lowPrice);
      if (!o || !(price > 0) || (o.priceCurrency && o.priceCurrency !== 'AUD')) continue;
      const a = String(o.availability ?? '');
      const imageUrl = pickImage(node.image);
      const rating = pickRating(node.aggregateRating);
      return { priceAUD: price, inStock: /InStock|LimitedAvailability/i.test(a) ? true : /OutOfStock|SoldOut|Discontinued/i.test(a) ? false : null, ...(imageUrl ? { imageUrl } : {}), ...(rating ? { rating } : {}) };
    }
  }
  return null;
}

/** Replace StaticICE offers from SHOP_RETAILERS with the shop's own price/stock where the page is readable. */
export async function checkShops(client: PoliteClient, offersByPart: Record<string, Offer[]>, now = new Date(), log: (s: string) => void = () => {}) {
  let checked = 0; const errors: string[] = []; const stopped = new Set<string>();
  for (const [pid, offers] of Object.entries(offersByPart)) {
    for (let i = 0; i < offers.length; i++) {
      const o = offers[i];
      if (!SHOP_RETAILERS.includes(o.retailer) || stopped.has(o.retailer)) continue;
      try {
        const info = parseProductJsonLd(await client.get(o.url));
        if (!info) { errors.push(`${o.retailer}: no JSON-LD at ${o.url}`); continue; }
        offers[i] = { ...o, priceAUD: info.priceAUD, inStock: info.inStock, source: 'shop', seenAt: now.toISOString(), ...(info.imageUrl ? { imageUrl: info.imageUrl } : {}), ...(info.rating ? { rating: info.rating } : {}) };
        checked++; log(`shop ${pid} ${o.retailer}: $${info.priceAUD} stock=${info.inStock}`);
      } catch (e) {
        errors.push(`${o.retailer}: ${errMsg(e)}`);
        if (e instanceof BlockedError) stopped.add(o.retailer);
      }
    }
  }
  return { checked, errors };
}
