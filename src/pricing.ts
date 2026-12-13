import type { Offer, Retailer } from './types';

/** Used only when a shop's shipping cost is unknown; shown to the user as an estimate. */
export const EST_SHIPPING_AUD = 15;
/** Prices older than this are shown greyed-out as stale, never as current. */
export const STALE_HOURS = 30;

export interface RankedOffer extends Offer {
  retailerName: string;
  totalAUD: number;
  shippingEstimated: boolean;
  pickup: boolean;
  stale: boolean;
}

export function rankOffers(offers: Offer[], retailers: Retailer[], now = new Date()): RankedOffer[] {
  const byId = new Map(retailers.map(r => [r.id, r]));
  return offers
    .filter(o => byId.has(o.retailer))           // whitelist only – never show unknown sellers
    .filter(o => o.inStock !== false)
    .filter(o => Number.isFinite(o.priceAUD) && o.priceAUD > 0)
    .map(o => {
      const r = byId.get(o.retailer)!;
      const pickup = r.pickupBrisbane;
      const ship = pickup ? 0 : o.shippingAUD;
      const shippingEstimated = ship === null;
      const totalAUD = Math.round((o.priceAUD + (ship ?? EST_SHIPPING_AUD)) * 100) / 100;
      const stale = now.getTime() - new Date(o.seenAt).getTime() > STALE_HOURS * 3600e3;
      return { ...o, retailerName: r.name, totalAUD, shippingEstimated, pickup, stale };
    })
    .sort((a, b) => Number(a.stale) - Number(b.stale) || a.totalAUD - b.totalAUD);
}

export const bestOffer = (offers: Offer[], retailers: Retailer[], now = new Date()) =>
  rankOffers(offers, retailers, now).find(o => !o.stale) ?? null;
