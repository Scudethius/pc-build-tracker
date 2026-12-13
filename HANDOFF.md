# OptiRig: handoff for a new session

Read this first, then `BRAND.md`, `ROADMAP.md` and `docs/SCORING.md`.

## What this is
A free PC-build tracker for one real build (Brisbane, AU; mainly Overwatch). Static site on GitHub Pages, prices scraped by scheduled GitHub Actions.
- Live site: https://scudethius.github.io/pc-build-tracker/
- Already bought: Intel i5-14400F ($200), Kingston FURY Beast RGB DDR5-6000 2×8GB ($399). Other slots are "needed".

## How it works
- `data/catalog.json`: curated parts (specs, `verified`, match words, `perf` for GPUs, `refs` for the quality research). `data/retailers.json`: trusted AU shops only. `data/build.json`: bought/planned parts.
- `scrapers/`: StaticICE search, Umart/MSY product-page JSON-LD (price, stock, photo, star rating), OzBargain RSS, FX rates, and the weekly `research.ts` (Blender Open Data + NewMaxx SSD sheet). Output goes to the orphan `data` branch (`prices/latest.json`, `history.json`, `meta.json`).
- Tiers: deals every 10 min, needed every 30 min, full every 3 h, research weekly on a full run. Run by hand: Actions → scrape → Run workflow → tier `full`.
- `src/`: compatibility rules (`compat.ts`), pricing (`pricing.ts`), recommendations (`recommend.ts`), quality score 0–10 (`score.ts`, spec in `docs/SCORING.md`).
- `site/`: Vite + plain TypeScript. Each empty part slot shows "Choose a …" and opens a list sorted by quality score; tap a score for its breakdown.

## Commands
```
npm install
npx tsc --noEmit -p .   # types
npx vitest run          # tests (80 passing)
npm run build           # site → site/dist
npm run dev             # local site
npx tsx scrapers/run.ts full   # local scrape (behind a proxy, set NODE_USE_ENV_PROXY=1)
```

## Owner's rules (do not break)
- 100% free to run. No paid APIs, no ads ever.
- Only trusted AU retailers from `data/retailers.json`; Amazon only when sold by Amazon AU.
- Scrapers are polite (one request at a time per host, 1.5–3 s gap) with an honest User-Agent. **Changed 2026-12-14:** the owner lifted the "never bypass blocks" rule; use other readable sources (spec PDFs, manuals, review sites) to get data. Still no paid services, no CAPTCHA solving. Danawa is a link only.
- The site makes **no judgements about looks**. Colour, RGB, glass and size are facts and filters only. No pre-filled or AI-suggested parts; the user browses and chooses.
- Compatibility must be strict: unconfirmed specs show as "unverified", never "fits".
- Product photos are hotlinked from shop page data, never copied into the repo.
- Keep the UI simple and clean; follow `BRAND.md`. The owner has the final say: propose changes, don't assume.
- Usage is limited: prefer doing work directly over spawning sub-agents.

## State at handoff (2026-12-13)
- Done: browse lists with quality score, looks logic removed, shop star ratings, weekly open-data research (first run succeeded: research for 20 parts, ratings for 16, photos for 27).
- Known: Umart and MSY share one review pool (deduplicated in `ratingsOf`). OzBargain sometimes returns HTTP 502 (their side). The scheduled cron has not fired on GitHub, only manual runs (on hold at the owner's request).
- Score inputs still missing: expert review scores and warranty/reliability. Power supplies, cases, coolers, boards and RAM are scored from specs and buyer ratings.

## Suggested next steps (need the owner's OK)
1. Widen the catalogue: it was picked with white parts in mind; add black and other versions so browsing is neutral. Add more CPUs and RAM kits so those lists are real lists.
2. Buyer ratings from more trusted shops, where their pages publish them and robots.txt allows.
3. RAM CAS latency (`specs.cl`) for each kit, checked on the maker's page.
4. Fix the scheduled cron (on hold).
5. The rest of `ROADMAP.md`.

## Session 2026-12-14 (local)
- Audit fixes: StaticICE-only (needed) runs no longer overwrite Umart/MSY shop-page stock; weekly research date saved even when one source fails; dead code removed.
- Cron: the schedule had never fired. GitHub runs a schedule as whoever last edited the `cron:` line, and that was the `claude` bot. The line was changed to `3-59/10` in a commit authored by the owner; it starts working once the owner pushes it.
- Catalogue 57 → 83: black versions of 19 white parts, 5 more LGA1700 CPUs, 2 RAM kits. All matched live on StaticICE; new specs unverified unless the maker page covers both colours.
- Open proposals: colour filter is "White" only (should list each colour present); quality-score buttons are 32 px tall (brand minimum 44 px on phones); 11 px chart/score text below the 12 px caption size; price alerts never re-fire after an issue is closed (`--state all`).
