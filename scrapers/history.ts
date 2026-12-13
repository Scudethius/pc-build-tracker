import type { HistoryFile, PricesFile, Retailer } from '../src/types';
import { bestOffer } from '../src/pricing';
import { brisbaneDate } from './util';

const MAX_DAYS = 365;

/** One entry per part per Brisbane day: best FRESH offer total. Re-runs replace today's entry. `only` limits it to parts fetched this run. */
export function updateHistory(history: HistoryFile, prices: PricesFile, retailers: Retailer[], now = new Date(), only?: Iterable<string>): HistoryFile {
  const date = brisbaneDate(now);
  const out: HistoryFile = { ...history };
  const filter = only ? new Set(only) : null;
  for (const [pid, p] of Object.entries(prices.parts)) {
    if (filter && !filter.has(pid)) continue;
    const best = bestOffer(p.offers, retailers, now);
    if (!best) continue;
    const rows = (out[pid] ?? []).filter(r => r.date !== date);
    rows.push({ date, bestAUD: best.totalAUD, retailer: best.retailer });
    rows.sort((a, b) => a.date.localeCompare(b.date));
    out[pid] = rows.slice(-MAX_DAYS);
  }
  return out;
}
