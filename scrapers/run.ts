import { pathToFileURL } from 'node:url';
import type { AnyPart, BuildState, HistoryFile, Part, PricesFile, Retailer } from '../src/types';
import { assemble, type Results } from './assemble';
import { updateHistory } from './history';
import { PoliteClient } from './http';
import { scrapeFx } from './fx';
import { fetchOzbargain } from './ozbargain';
import { checkShops } from './shops/jsonld';
import { fetchResearch } from './research';
import { scrapeStaticIce } from './staticice';
import { parseTier, partsForTier, tierName, type Meta, type Tier } from './tier';
import { errMsg, readJson, writeJson } from './util';

export const FX_EVERY_MS = 6 * 3600e3;
const RESEARCH_EVERY_MS = 7 * 24 * 3600 * 1000;

export interface RunOptions {
  /** where catalog.json / retailers.json / build.json live */
  root?: string;
  /** where prices/*.json are read from and written to (env DATA_DIR; the checked-out `data` branch in CI) */
  dataDir?: string;
  tier?: Tier | string;
  now?: Date;
  client?: PoliteClient;
  log?: (s: string) => void;
}

export async function main(o: RunOptions = {}) {
  const now = o.now ?? new Date();
  const root = o.root ?? 'data';
  const dataDir = o.dataDir ?? (process.env.DATA_DIR || root);
  const tier = typeof o.tier === 'object' ? o.tier : parseTier(o.tier ?? process.argv[2] ?? process.env.TIER);
  const name = tierName(tier);
  const log = o.log ?? ((s: string) => console.log(s));
  const t0 = Date.now();

  const catalog = await readJson<Part[]>(`${root}/catalog.json`, []);
  const retailers = await readJson<Retailer[]>(`${root}/retailers.json`, []);
  const build = await readJson<BuildState | null>(`${root}/build.json`, null);
  const prev = await readJson<PricesFile | null>(`${dataDir}/prices/latest.json`, null);
  const history = await readJson<HistoryFile>(`${dataDir}/prices/history.json`, {});
  const meta = await readJson<Meta>(`${dataDir}/prices/meta.json`, {});
  const client = o.client ?? new PoliteClient({ robotsCache: meta.robots });

  const targets = partsForTier(tier, catalog, build);
  const withShops = tier.kind === 'full' || tier.kind === 'part';
  const withDeals = tier.kind !== 'part';
  const fxDue = tier.kind === 'full' || (withDeals && (!meta.fxCheckedAt || now.getTime() - new Date(meta.fxCheckedAt).getTime() >= FX_EVERY_MS));
  log(`tier ${name}: ${targets.length} part(s) from StaticICE${withShops ? ' + shop pages' : ''}${withDeals ? ' + deals' : ''}${fxDue ? ' + fx' : ''}`);

  const results: Results = {};
  const newMeta: Meta = { ...meta };

  // Hosts are independent: StaticICE(+shop pages), OzBargain and Frankfurter run concurrently;
  // the client serialises requests per host with the polite delay.
  const shopJobs: Promise<void>[] = [];
  const shopStat = { checked: 0, errors: [] as string[] };
  const tasks: Promise<void>[] = [];

  if (targets.length) tasks.push((async () => {
    try {
      results.staticice = await scrapeStaticIce(client, targets, retailers, now, log, (pid, offers) => {
        if (!withShops || !offers.length) return;
        // shop product pages found by StaticICE are checked while StaticICE moves on to the next part
        shopJobs.push(checkShops(client, { [pid]: offers }, now, log).then(s => { shopStat.checked += s.checked; shopStat.errors.push(...s.errors); }, e => { shopStat.errors.push(errMsg(e)); }));
      });
    } catch (e) { results.staticice = { ok: false, offers: {}, failed: targets.map(p => p.id), count: 0, error: errMsg(e) }; }
    await Promise.all(shopJobs);
    if (withShops && Object.keys(results.staticice.offers).length) {
      const uniq = [...new Set(shopStat.errors)];
      results.shops = { ok: uniq.length === 0, count: shopStat.checked, ...(uniq.length ? { error: uniq.slice(0, 3).join('; ') } : {}) };
    }
  })());

  if (withDeals) tasks.push((async () => {
    try {
      const r = await fetchOzbargain(client, catalog, retailers, meta.ozbargain ?? {});
      results.ozbargain = { ok: true, deals: r.deals, notModified: r.notModified };
      newMeta.ozbargain = { etag: r.etag, lastModified: r.lastModified };
      log(`ozbargain: ${r.notModified ? '304 not modified' : r.deals.length + ' matching deals'}`);
    } catch (e) { results.ozbargain = { ok: false, deals: [], error: errMsg(e) }; }
  })());

  if (fxDue) tasks.push((async () => {
    try { results.fx = { ok: true, fx: await scrapeFx(client) }; newMeta.fxCheckedAt = now.toISOString(); }
    catch (e) { results.fx = { ok: false, error: errMsg(e) }; }
  })());

  // Quality-score research: weekly, on a full run (or when RESEARCH=1).
  const researchDue = tier.kind === 'full' && (process.env.RESEARCH === '1' || !meta.researchAt || now.getTime() - new Date(meta.researchAt).getTime() >= RESEARCH_EVERY_MS);
  if (researchDue) tasks.push((async () => {
    try { results.research = await fetchResearch(client, catalog as AnyPart[], now, log); newMeta.researchAt = now.toISOString(); } // a failed source keeps last week's data (assemble merges)
    catch (e) { log(`research FAILED ${errMsg(e)}`); }
  })());

  await Promise.all(tasks);

  const prices = assemble(prev, catalog.map(p => p.id), results, now);
  const fetched = targets.map(p => p.id).filter(id => results.staticice?.offers[id]);
  prices.lastRun = { tier: name, at: now.toISOString() };
  await writeJson(`${dataDir}/prices/latest.json`, prices);
  await writeJson(`${dataDir}/prices/history.json`, updateHistory(history, prices, retailers, now, fetched));
  newMeta.robots = { ...(meta.robots ?? {}), ...client.robotsOut };
  if (tier.kind === 'full') newMeta.lastFullAt = now.toISOString();
  if (tier.kind === 'full' || tier.kind === 'needed') newMeta.lastNeededAt = now.toISOString();
  await writeJson(`${dataDir}/prices/meta.json`, newMeta);

  for (const [k, v] of Object.entries(prices.sources)) log(`source ${k}: ${v.ok ? 'ok' : 'FAILED'} count=${v.count ?? '-'}${v.error ? ' error=' + v.error : ''}`);
  log(`requests: ${client.requests} ${JSON.stringify(client.requestsByHost)}  fetched parts: ${fetched.length}/${targets.length}  elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return prices;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
