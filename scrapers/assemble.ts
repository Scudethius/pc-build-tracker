import type { Deal, Offer, PricesFile, ResearchFile, SourceStatus } from '../src/types';
import { mergeDeals } from './ozbargain';

export interface Results {
  /** null/undefined = this tier did not run the source: previous status/data is kept untouched. */
  staticice?: { ok: boolean; error?: string; offers: Record<string, Offer[]>; failed: string[]; count: number };
  shops?: { ok: boolean; error?: string; count: number } | null;
  ozbargain?: { ok: boolean; error?: string; deals: Deal[]; /** HTTP 304: feed unchanged, previous deals kept */ notModified?: boolean } | null;
  fx?: { ok: boolean; error?: string; fx?: { KRW_AUD: number; at: string } } | null;
  /** Weekly quality research; parts a failed source left out keep their previous research. */
  research?: ResearchFile | null;
}

/**
 * Build the new latest.json by MERGING into the previous one. A part that was not (successfully) fetched this
 * run keeps its previous offers and checkedAt untouched (old seenAt, so the site shows them as stale when old).
 * A source that was not run keeps its previous status. Manual offers are always kept.
 */
export function assemble(prev: PricesFile | null, partIds: string[], r: Results, now = new Date()): PricesFile {
  const at = now.toISOString();
  const st = (s: { ok: boolean; error?: string }, count?: number): SourceStatus =>
    ({ ok: s.ok, at, ...(s.error ? { error: s.error } : {}), ...(count !== undefined ? { count } : {}) });

  const parts: PricesFile['parts'] = {};
  for (const id of partIds) {
    const old = prev?.parts[id];
    // StaticICE-only runs (needed tier) must not replace a shop page offer: its price/stock is the shop's own.
    const shopOld = new Map((old?.offers ?? []).filter(o => o.source === 'shop').map(o => [o.retailer, o]));
    const fresh = r.staticice?.offers[id]?.map(o => (o.source === 'staticice' && shopOld.get(o.retailer)) || o);
    const offers = fresh
      ? [...fresh, ...(old?.offers ?? []).filter(o => o.source === 'manual')]
      : old?.offers ?? [];
    const checkedAt = fresh ? at : old?.checkedAt;
    const withImg = offers.find(o => o.imageUrl);
    const image = withImg ? { url: withImg.imageUrl!, retailer: withImg.retailer } : old?.image;
    const ratings = { ...(old?.ratings ?? {}) };
    for (const o of offers) if (o.rating && o.source === 'shop') ratings[o.retailer] = { ...o.rating, at: o.seenAt };
    parts[id] = { offers, korea: old?.korea ?? null, ...(checkedAt ? { checkedAt } : {}), ...(image ? { image } : {}),
      ...(Object.keys(ratings).length ? { ratings } : {}) };
  }
  // keep parts that left the catalog? No: the catalog is the source of truth.
  const sources: PricesFile['sources'] = { ...(prev?.sources ?? {}) };
  // counts cover the merged result (all parts), not just what this tier fetched
  const total = (src: 'staticice' | 'shop') => Object.values(parts).reduce((n, p) => n + p.offers.filter(o => o.source === src).length, 0);
  if (r.staticice) sources.staticice = st(r.staticice, total('staticice'));
  if (r.shops) sources.shops = st(r.shops, total('shop'));
  if (r.ozbargain) sources.ozbargain = st(r.ozbargain, r.ozbargain.notModified ? prev?.sources.ozbargain?.count ?? 0 : r.ozbargain.deals.length);
  if (r.fx) sources.fx = st(r.fx);
  return {
    updatedAt: at,
    sources,
    fx: r.fx?.ok && r.fx.fx ? r.fx.fx : prev?.fx ?? null,
    parts,
    deals: mergeDeals(prev?.deals ?? [], r.ozbargain?.ok ? r.ozbargain.deals : [], now),
    ...(r.ozbargain?.ok ? { dealsCheckedAt: at } : prev?.dealsCheckedAt ? { dealsCheckedAt: prev.dealsCheckedAt } : {}),
    ...(prev?.lastRun ? { lastRun: prev.lastRun } : {}),
    ...(r.research ? { research: { ...r.research, parts: { ...(prev?.research?.parts ?? {}), ...r.research.parts } } }
      : prev?.research ? { research: prev.research } : {}),
  };
}
