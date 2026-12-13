# OptiRig — Build smarter. Pay less.

A free, self-updating tracker for one PC build: what's bought, what's left, the best trusted AU price for each part, compatibility checks, and better-value suggestions.

- **Hosting:** GitHub Pages (free). **Price checks:** GitHub Actions — deals every 10 min, parts you need every 30 min, full sweep every 3 h, plus "Check now" per part. Prices are published to the `data` branch.
- **No ads, ever.** Prices only come from the trusted shops in `data/retailers.json`.

## How it works
| Piece | Where |
|---|---|
| Your build (bought / planned / needed, prices paid) | `data/build.json` |
| Curated parts + specs | `data/catalog.json` (`verified: true` = checked against the maker's page) |
| Trusted shops | `data/retailers.json` |
| Latest prices / history | `data/prices/latest.json`, `data/prices/history.json` (written by the Action) |
| Compatibility rules | `src/compat.ts` |
| Price ranking (shipping, Brisbane pickup, stale prices) | `src/pricing.ts` |
| Recommendations / "better part for less" | `src/recommend.ts` |
| Website | `site/` (brand rules and design tokens: `BRAND.md`) |

## Commands
```bash
npm install
npm test          # logic tests
npm run dev       # local site
npm run build     # build site to site/dist
npm run scrape    # fetch prices (writes data/prices)
```

## Adding a part
Add an entry to `data/catalog.json` with full specs, `mustMatch` words (all must appear in a shop listing title) and `mustNotMatch` words (exclude wrong variants like DDR4 or 8GB). Leave `verified: false` until every spec is checked on the maker's page; until then the site shows "unverified", never "OK".

## Price alerts
Set `targets` in `data/build.json` (part id → price in AUD). When the best price drops to or below it, the Action opens a GitHub Issue, which emails you.
