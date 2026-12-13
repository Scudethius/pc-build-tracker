import type { Deal, Part, Retailer } from '../src/types';
import type { Conditional, PoliteClient } from './http';
import { matchesPart } from './match';
import { decodeEntities } from './util';

export const FEED_URL = 'https://www.ozbargain.com.au/deals/feed';
const DAY = 86400e3;

export function parseFeed(xml: string): { title: string; url: string; postedAt: string }[] {
  const items: { title: string; url: string; postedAt: string }[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag: string) => {
      const t = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[1])?.[1] ?? '';
      return decodeEntities(t.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim();
    };
    const title = get('title'), url = get('link'), pub = new Date(get('pubDate'));
    if (title && url && !isNaN(pub.getTime())) items.push({ title, url, postedAt: pub.toISOString() });
  }
  return items;
}

export function dealsFromFeed(xml: string, parts: Pick<Part, 'id' | 'mustMatch' | 'mustNotMatch'>[], retailers: Retailer[]): Deal[] {
  const deals: Deal[] = [];
  for (const it of parseFeed(xml)) {
    const partIds = parts.filter(p => matchesPart(it.title, p)).map(p => p.id);
    if (!partIds.length) continue;
    const at = it.title.split('@').slice(1).join('@').toLowerCase();
    const r = retailers.find(r => [r.name, ...r.staticIceNames].some(n => n && at.includes(n.toLowerCase())));
    deals.push({ ...it, partIds, ...(r ? { retailer: r.id } : {}) });
  }
  return deals;
}

/** Merge previous + fresh, dedupe by url (fresh wins), keep last 30 days, newest first. */
export function mergeDeals(prev: Deal[], fresh: Deal[], now: Date): Deal[] {
  const map = new Map<string, Deal>();
  for (const d of [...prev, ...fresh]) map.set(d.url, d);
  return [...map.values()]
    .filter(d => now.getTime() - new Date(d.postedAt).getTime() <= 30 * DAY)
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt));
}

export async function scrapeOzbargain(client: PoliteClient, parts: Part[], retailers: Retailer[]): Promise<Deal[]> {
  return dealsFromFeed(await client.get(FEED_URL, 'application/rss+xml,application/xml;q=0.9'), parts, retailers);
}

export interface OzbargainFetch extends Conditional { notModified: boolean; deals: Deal[] }

/** Conditional GET of the feed. 304 => notModified (deals empty, caller keeps what it has). */
export async function fetchOzbargain(client: PoliteClient, parts: Part[], retailers: Retailer[], cond: Conditional = {}): Promise<OzbargainFetch> {
  const r = await client.getConditional(FEED_URL, cond, 'application/rss+xml,application/xml;q=0.9');
  if (r.status === 304) return { notModified: true, deals: [], etag: r.etag, lastModified: r.lastModified };
  return { notModified: false, deals: dealsFromFeed(r.body, parts, retailers), etag: r.etag, lastModified: r.lastModified };
}
