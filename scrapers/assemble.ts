import type { Deal, Offer, PricesFile, SourceStatus } from '../src/types';
import { mergeDeals } from './ozbargain';

export interface Results {
  staticice: { ok: boolean; error?: string; offers: Record<string, Offer[]>; failed: string[]; count: number };
  shops?: { ok: boolean; error?: string; count: number } | null;
  ozbargain: { ok: boolean; error?: string; deals: Deal[] };
  fx: { ok: boolean; error?: string; fx?: { KRW_AUD: number; at: string } };
}

/**
 * Build the new latest.json. A part that StaticICE did not successfully refresh keeps its previous
 * offers unchanged (old seenAt, so the site shows them as stale). Manual offers are always kept.
 */
export function assemble(prev: PricesFile | null, partIds: string[], r: Results, now = new Date()): PricesFile {
  const at = now.toISOString();
  const st = (s: { ok: boolean; error?: string }, count?: number): SourceStatus =>
    ({ ok: s.ok, at, ...(s.error ? { error: s.error } : {}), ...(count !== undefined ? { count } : {}) });

  const parts: PricesFile['parts'] = {};
  for (const id of partIds) {
    const old = prev?.parts[id];
    const fresh = r.staticice.offers[id];
    const offers = fresh
      ? [...fresh, ...(old?.offers ?? []).filter(o => o.source === 'manual')]
      : old?.offers ?? [];
    parts[id] = { offers, korea: old?.korea ?? null };
  }
  const sources: PricesFile['sources'] = { staticice: st(r.staticice, r.staticice.count) };
  if (r.shops) sources.shops = st(r.shops, r.shops.count);
  sources.ozbargain = st(r.ozbargain, r.ozbargain.deals.length);
  sources.fx = st(r.fx);
  return {
    updatedAt: at,
    sources,
    fx: r.fx.ok && r.fx.fx ? r.fx.fx : prev?.fx ?? null,
    parts,
    deals: mergeDeals(prev?.deals ?? [], r.ozbargain.ok ? r.ozbargain.deals : [], now),
  };
}
