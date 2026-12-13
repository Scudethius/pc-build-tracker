import { pathToFileURL } from 'node:url';
import type { BuildState, Part, PricesFile, Retailer } from '../src/types';
import { bestOffer } from '../src/pricing';
import { readJson, writeJson } from './util';

export interface Alert { partId: string; name: string; targetAUD: number; totalAUD: number; retailer: string; retailerName: string; url: string; pickup: boolean; shippingEstimated: boolean; at: string }

export function computeAlerts(prices: PricesFile, retailers: Retailer[], parts: Pick<Part, 'id' | 'name'>[], targets: Record<string, number>, now = new Date()): Alert[] {
  const out: Alert[] = [];
  for (const [pid, target] of Object.entries(targets)) {
    const p = prices.parts[pid]; if (!p || !(target > 0)) continue;
    const best = bestOffer(p.offers, retailers, now);
    if (!best || best.totalAUD > target) continue;
    out.push({ partId: pid, name: parts.find(x => x.id === pid)?.name ?? pid, targetAUD: target, totalAUD: best.totalAUD, retailer: best.retailer, retailerName: best.retailerName, url: best.url, pickup: best.pickup, shippingEstimated: best.shippingEstimated, at: now.toISOString() });
  }
  return out;
}

export function alertsMarkdown(alerts: Alert[]): string {
  if (!alerts.length) return 'No price alerts.\n';
  return alerts.map(a =>
    `### ${a.name}\n\n- Best total **$${a.totalAUD.toFixed(2)}** at [${a.retailerName}](${a.url}) (target $${a.targetAUD})\n` +
    `- ${a.pickup ? 'Free Brisbane pickup' : a.shippingEstimated ? 'Shipping unknown: includes an estimate' : 'Shipping included'}\n`).join('\n');
}

export async function runAlerts(root = 'data', dataDir = process.env.DATA_DIR || root) {
  const prices = await readJson<PricesFile | null>(`${dataDir}/prices/latest.json`, null);
  if (!prices) throw new Error('no latest.json');
  const retailers = await readJson<Retailer[]>(`${root}/retailers.json`, []);
  const parts = await readJson<Part[]>(`${root}/catalog.json`, []);
  const build = await readJson<BuildState>(`${root}/build.json`, { targets: {} } as BuildState);
  const alerts = computeAlerts(prices, retailers, parts, build.targets ?? {});
  await writeJson(`${dataDir}/prices/alerts.json`, alerts);
  console.log(alertsMarkdown(alerts));
  return alerts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runAlerts().catch(e => { console.error(e); process.exit(1); });
