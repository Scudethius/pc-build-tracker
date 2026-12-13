// Catalogue health: the numbers ROADMAP.md milestones are measured by.  npm run health [-- --json]
// Reads data/catalog.json and, if present, $DATA_DIR/prices/latest.json (the data branch in CI).
import { pathToFileURL } from 'node:url';
import type { Part, PricesFile, Retailer } from '../src/types';
import { bestOffer } from '../src/pricing';
import { readJson } from './util';

export interface Health {
  parts: number; verifiedPct: number; livePricePct: number; researchedPct: number; ramClPct: number;
  perSlot: Record<string, { n: number; verified: number; colours: Record<string, number> }>;
  /** slots where one colour is >70% of parts (white skew etc.); ignores colour-less slots */
  skewed: string[];
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

export function health(catalog: Part[], prices: PricesFile | null, retailers: Retailer[], now = new Date()): Health {
  const perSlot: Health['perSlot'] = {};
  for (const p of catalog) {
    const s = (perSlot[p.slot] ??= { n: 0, verified: 0, colours: {} });
    s.n++; if (p.verified) s.verified++; s.colours[p.colour] = (s.colours[p.colour] ?? 0) + 1;
  }
  const skewed = Object.entries(perSlot).filter(([, s]) => !s.colours.other && Math.max(...Object.values(s.colours)) / s.n > 0.7).map(([k]) => k);
  const live = catalog.filter(p => prices && bestOffer(prices.parts[p.id]?.offers ?? [], retailers, now)).length;
  const researched = catalog.filter(p => p.review || prices?.research?.parts[p.id]).length;
  const ram = catalog.filter(p => p.slot === 'ram');
  return {
    parts: catalog.length, verifiedPct: pct(catalog.filter(p => p.verified).length, catalog.length),
    livePricePct: pct(live, catalog.length), researchedPct: pct(researched, catalog.length),
    ramClPct: pct(ram.filter(p => (p.specs as { cl?: number }).cl).length, ram.length), perSlot, skewed,
  };
}

async function cli() {
  const dir = process.env.DATA_DIR || 'data';
  const h = health(await readJson<Part[]>('data/catalog.json', []), await readJson<PricesFile | null>(`${dir}/prices/latest.json`, null), await readJson<Retailer[]>('data/retailers.json', []));
  if (process.argv.includes('--json')) return console.log(JSON.stringify(h, null, 2));
  console.log(`parts ${h.parts} · verified ${h.verifiedPct}% · live price ${h.livePricePct}% · researched ${h.researchedPct}% · RAM CL ${h.ramClPct}%`);
  for (const [k, s] of Object.entries(h.perSlot)) console.log(`  ${k.padEnd(12)} ${String(s.n).padStart(3)} parts, ${s.verified} verified, ${JSON.stringify(s.colours)}`);
  console.log(h.skewed.length ? `colour-skewed slots: ${h.skewed.join(', ')}` : 'no colour-skewed slots');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cli().catch(e => { console.error(e); process.exit(1); });
