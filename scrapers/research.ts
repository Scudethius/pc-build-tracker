// Weekly research run (docs/SCORING.md): one request to Blender Open Data, written to research.json on the data branch.
// Skips itself if the last research is under 6.5 days old, unless FORCE_RESEARCH=1. A failure keeps the old file.
import { pathToFileURL } from 'node:url';
import type { AnyPart, ResearchFile } from '../src/types';
import { BLENDER_URL, buildResearch, parseBlender } from '../src/research';
import { PoliteClient } from './http';
import { errMsg, readJson, writeJson } from './util';

export const RESEARCH_EVERY_MS = 6.5 * 24 * 3600e3;

export async function research(o: { root?: string; dataDir?: string; now?: Date; force?: boolean; client?: PoliteClient; log?: (s: string) => void } = {}) {
  const root = o.root ?? 'data', dataDir = o.dataDir ?? (process.env.DATA_DIR || root);
  const now = o.now ?? new Date(), log = o.log ?? ((s: string) => console.log(s));
  const file = `${dataDir}/research.json`;
  const prev = await readJson<ResearchFile | null>(file, null);
  if (!o.force && prev && now.getTime() - new Date(prev.updatedAt).getTime() < RESEARCH_EVERY_MS) { log(`research: fresh (${prev.updatedAt}), skipped`); return prev; }
  const catalog = await readJson<AnyPart[]>(`${root}/catalog.json`, []);
  const client = o.client ?? new PoliteClient();
  try {
    const bench = parseBlender(JSON.parse(await client.get(BLENDER_URL, 'application/json')));
    const out = buildResearch(catalog, bench, now);
    await writeJson(file, out);
    log(`research: ${Object.keys(out.parts).length} part(s) from ${bench.size} Blender devices`);
    return out;
  } catch (e) {
    log(`research FAILED: ${errMsg(e)} (keeping previous file)`);
    if (prev) await writeJson(file, { ...prev, sources: { ...prev.sources, blender: { ...prev.sources.blender!, ok: false, error: errMsg(e) } } });
    return prev;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  research({ force: process.env.FORCE_RESEARCH === '1' }).catch(e => { console.error(e); process.exit(1); });
