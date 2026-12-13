import { pathToFileURL } from 'node:url';
import type { HistoryFile, Part, PricesFile, Retailer } from '../src/types';
import { assemble, type Results } from './assemble';
import { updateHistory } from './history';
import { PoliteClient } from './http';
import { scrapeFx } from './fx';
import { scrapeOzbargain } from './ozbargain';
import { checkShops } from './shops/jsonld';
import { scrapeStaticIce } from './staticice';
import { errMsg, readJson, writeJson } from './util';

export async function main(root = 'data') {
  const now = new Date();
  const parts = await readJson<Part[]>(`${root}/catalog.json`, []);
  const retailers = await readJson<Retailer[]>(`${root}/retailers.json`, []);
  const prev = await readJson<PricesFile | null>(`${root}/prices/latest.json`, null);
  const history = await readJson<HistoryFile>(`${root}/prices/history.json`, {});
  const client = new PoliteClient();
  const log = (s: string) => console.log(s);

  const results: Results = {
    staticice: { ok: false, offers: {}, failed: parts.map(p => p.id), count: 0 },
    shops: null,
    ozbargain: { ok: false, deals: [] },
    fx: { ok: false },
  };
  try { results.staticice = await scrapeStaticIce(client, parts, retailers, now, log); }
  catch (e) { results.staticice = { ...results.staticice, error: errMsg(e) }; }

  if (Object.keys(results.staticice.offers).length) {
    try {
      const s = await checkShops(client, results.staticice.offers, now, log);
      results.shops = { ok: s.errors.length === 0, count: s.checked, ...(s.errors.length ? { error: s.errors.slice(0, 3).join('; ') } : {}) };
    } catch (e) { results.shops = { ok: false, count: 0, error: errMsg(e) }; }
  }
  try { results.ozbargain = { ok: true, deals: await scrapeOzbargain(client, parts, retailers) }; }
  catch (e) { results.ozbargain = { ok: false, deals: [], error: errMsg(e) }; }
  try { results.fx = { ok: true, fx: await scrapeFx(client) }; }
  catch (e) { results.fx = { ok: false, error: errMsg(e) }; }

  const prices = assemble(prev, parts.map(p => p.id), results, now);
  await writeJson(`${root}/prices/latest.json`, prices);
  await writeJson(`${root}/prices/history.json`, updateHistory(history, prices, retailers, now));
  for (const [k, v] of Object.entries(prices.sources)) console.log(`source ${k}: ${v.ok ? 'ok' : 'FAILED'} count=${v.count ?? '-'}${v.error ? ' error=' + v.error : ''}`);
  console.log(`requests: ${client.requests}`);
  return prices;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
