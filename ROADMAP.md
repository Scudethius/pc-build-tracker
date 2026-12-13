# OptiRig roadmap

A living plan. The owner has the final say; Claude proposes. Every milestone has numbers, and `npm run health`
prints the data ones (set `DATA_DIR` to a checkout of the `data` branch for price figures).

## Baseline (2026-12-14)
| Metric | Now | How measured |
|---|---|---|
| Parts in catalogue | 83 | `npm run health` |
| Specs verified on the maker's page | 18% | `npm run health` |
| Parts with a live trusted price | 67% (new parts not yet scraped) | `npm run health` with data branch |
| Parts with quality research | 24% | `npm run health` |
| RAM kits with CAS latency | 25% | `npm run health` |
| Colour-skewed slots (>70% one colour) | 0 | `npm run health` |
| Scheduled scrape runs that fired | 0 of ~144/day | GitHub Actions runs API (`event=schedule`) |
| Tests | 81 passing | `npx vitest run` |

## Milestones

### M1 · Data you can trust (target: 2026-12-21)
- **Progress 2026-12-14:** verified 18% → 54% (30 parts, 28 wrong values fixed) from one parallel agent pass. Left: makers that block fetching, via the in-app browser.
- Verified ≥ 80%, and **every spec a compatibility rule reads** (socket, sizes, connectors, watts) verified for parts that show as "Fits".
- Live price ≥ 90% of parts; parts with no AU listing for 14 days are dropped from the catalogue.
- RAM CAS latency 100%.
- How: background agents read makers that allow fetching (output to files, applied by the main session); the in-app browser for makers that block fetching (MSI, Gigabyte, Corsair, Kingston, Crucial, ASRock, Zotac, Palit); maker PDF manuals as fallback. Only maker sources set `verified: true`; retailer figures stay notes.
- One committed tool to add and check a part (`npm run part`), replacing one-off scripts.

### M2 · Runs on its own (target: 2026-12-21, 7 days after push)
- ≥ 90% of expected 10-minute runs fire over 7 days; needed-part prices never older than 45 min.
- No more than 3 failed runs in a row; a failure opens one issue.
- If GitHub still skips the schedule after the owner-authored cron commit: add a free external trigger (owner's choice).

### M3 · Quality score you can explain (target: 2027-01-11)
- Research ≥ 75% of parts; ≥ 70% of parts at medium confidence or better.
- Expert review scores with links (docs/SCORING.md) and AU warranty years for every part.
- Every score factor shows its source; unit tests cover each factor.

### M4 · Finishing the build (target: 2027-01-31)
- Shopping plan: remaining parts grouped into the fewest orders / Brisbane pickup trips, with total.
- Price insight on each choice: "lowest in 30 days" and buy-now-or-wait.
- Sourced Overwatch FPS estimate per graphics card.
- Success = every needed slot shows at least one in-stock option that fits, and the plan's total matches the sum of best prices.

### M5 · Polish (after M4, owner picks)
Budget filter · share link · "I checked the maker's page" button · own typeface · AMD platform (needs AM5 boards and coolers).

## How we work (lessons from 2026-12-14)
1. Measure first: every task names the metric it moves; `npm run health` before and after.
2. Offline checks before live ones: types and tests first, then StaticICE or maker sites.
3. Reusable tools over one-off scripts for anything done more than once (adding parts, checking specs).
4. Parallel agents only for independent research that splits by maker or slot; they write to files and never edit the repo.
5. UI changes are checked in the browser at phone size against BRAND.md before commit.

## Watch list (risks)
- Scheduled GitHub runs can be late or disabled after 60 days inactive (keepalive in place)
- StaticICE load (~1,050 requests/day); reduce if they ever block us
- Specs from MSI, Gigabyte, Corsair, Kingston, Crucial, Intel, Montech can't be auto-verified (their sites block bots)
- 3D engine is 164 kB gzipped (lazy-loaded only when scrolled to)
- iOS "View on your desk" AR is untested on a real phone

## Done
- Tapping a preset shows it on the 3D rig (phones too); only true wins shown in green; 3D size labels hidden on phones
- Brand guide (BRAND.md) + design tokens; simplified UI (~80% less default text); meaningful-only alternatives; 3D control fixes
- Tracker, compatibility rules, trusted-shop pricing, recommendations (v1)
- Scrapers that respect robots.txt and blocks; tiered checks; prices on a `data` branch
- OptiRig brand and dark redesign
- 53-part AU catalogue (6–10 per slot)
- Best-value defaults; Budget / Best value / Premium / Prettiest tiers; swap preview with price, speed, fit, power, looks
- Compare view: filters, sorting, side-by-side specs, price-vs-speed chart
- Presets: Budget, Balanced, Pretty, Performance
- To-scale 3D rig preview with exploded view, RGB colours, 3D model download, iOS AR
