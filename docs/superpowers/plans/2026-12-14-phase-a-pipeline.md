# Phase A: Pipeline and History Clock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A scheduled job that reads whole categories from the bulk-readable trusted shops (plus StaticICE for the
rest), joins listings into products by maker part number and barcode, and publishes sharded catalogue, price and
change-point history files every 2 hours, and backfills past prices from the Internet Archive, so the site has price
history from day one. Everything runs automatically: no AI and no manual steps in operation.

**Architecture:** Pure core in `src/` (model types, series codec, identity), I/O in `scrapers/` (one adapter per shop
behind a common interface, merge, publish). v1's files and workflow keep running untouched; v2 writes to a `v2/`
folder on the `data` branch.

**Tech Stack:** TypeScript (ESM), tsx, Vitest, GitHub Actions. No new dependencies: HTML is parsed with targeted
regexes over saved fixtures, as `scrapers/staticice.ts` already does.

**Spec:** `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (sections 4, 5, 6.0, 8)

## Global Constraints
- 100% free: GitHub Actions on the public repo; no paid APIs, no new runtime dependencies.
- Trusted shops only (`data/retailers.json`); Amazon only when sold by Amazon AU.
- Polite: honest `USER_AGENT`, one request at a time per host, ≥ 1.5 s gap, robots.txt obeyed including `Crawl-delay`.
- No CAPTCHA solving, no bot-detection evasion, no embedded private API keys (Algolia keys seen at JB Hi-Fi/JW are not used).
- Scorptec is blocked (Cloudflare challenge): its prices come only via StaticICE.
- Money is stored as integer cents with a currency (`'AUD'`); files live under `v2/au/` so other countries can follow.
- No AI and no manual step in any scheduled job (owner's rule, 2026-12-15).
- Days are `Australia/Brisbane` calendar days.
- Product photos are hotlinked URLs, never downloaded into the repo.
- v1 (`prices/latest.json`, `history.json`, site) must keep working until Phase E.

## Review Focus
1. **An adapter silently breaks** (shop changes its HTML) and returns 0 or far fewer items: the merge must keep the
   previous offers (which then age into stale) instead of deleting products. Owned by Task A10.
2. **Rate limits:** Mwave answers ~1 in 3 requests with 429; PCCG asks for a 10 s crawl-delay. The client must back
   off and retry, not mark the host blocked. Owned by Task A2.
3. **Price text variants:** `$1,299.00`, sale price next to a struck-out RRP, "From $…", whole dollars without cents.
   The adapter must take the selling price. Owned by Tasks A5–A8 (each fixture test includes a discounted item).
4. **Bundles and combos** ("RTX 5070 + game code", "CPU + board combo") and open-box/refurb listings must never join
   a plain product's identity. Owned by Task A3.
5. **Day boundary:** a run at 23:30 Brisbane (13:30 UTC) and one at 00:30 Brisbane fall on different days; Brisbane
   has no DST. Owned by Task A1.

## File Structure
| File | Responsibility |
|---|---|
| `src/model.ts` (new) | v2 types: `Category`, `Listing`, `Product`, `SpecValue`, `PriceEntry`, `Series` |
| `src/series.ts` (new) | Brisbane day index, change-point append, window segments, archive points, v1 history import |
| `src/identity.ts` (new) | MPN normalisation, GTIN validation, title-MPN match, exclusion rules, union-find graph |
| `scrapers/http.ts` (modify) | robots `Crawl-delay`, 429 backoff with `Retry-After` |
| `scrapers/history.ts` (modify) | v1 rows gain `itemAUD` (Task A0) |
| `scrapers/sources/types.ts` (new) | `Source` interface, `CategoryRef` |
| `scrapers/sources/{pccasegear,umart,computeralliance,mwave}.ts` (new) | one adapter each; `umart.ts` also serves MSY |
| `scrapers/sources/staticice-family.ts` (new) | model-family queries for shops without a bulk read |
| `scrapers/sources/archive.ts` (new) | Internet Archive backfill through the same shop parsers |
| `scrapers/v2/merge.ts` (new) | listings → products + price entries; source-failure guard |
| `scrapers/v2/publish.ts` (new) | write `v2/catalog/<cat>.json`, `v2/prices/<cat>.json`, `v2/history/<cat>.json`, `v2/index.json` |
| `scrapers/v2/run.ts` (new) | sweep entry point (`npm run sweep`) |
| `scrapers/health.ts` (modify) | v2 metrics |
| `.github/workflows/sweep.yml` (new) | 2-hourly sweep, 6-hourly StaticICE family pass, nightly backfill |
| `.github/workflows/heartbeat.yml` (new) | weekly: keep schedules alive, alarm on stale data |
| `tests/fixtures/shops/*` (new) | trimmed real pages from the phase 1 test |
| `docs/research/phase1/*.json` (new) | the phase 1 per-shop reports (evidence for adapters) |

---

### Task A0: Start the item-price clock in v1 (ship tonight-sized change first)

**Files:**
- Modify: `src/types.ts` (`HistoryFile` row), `scrapers/history.ts`
- Test: `tests/scrapers.test.ts`

**Interfaces:**
- Produces: `HistoryFile` rows `{ date; bestAUD; retailer; itemAUD?: number }`, where `itemAUD` = lowest `priceAUD` among
  fresh, in-stock-or-unknown, trusted offers (shipping excluded). Rows written before this change have no `itemAUD`.

- [ ] **Step 1: Write the failing test** `'history rows record the lowest item price, shipping excluded'`: two fresh
  offers (A: $500 item, shipping null, non-pickup shop → total $515; B: $505 item at a pickup shop → total $505).
  Expect `bestAUD === 505`, `retailer === B`, `itemAUD === 500`.
- [ ] **Step 2: Run** `npx vitest run tests/scrapers.test.ts -t "lowest item price"`. Expected: FAIL (`itemAUD` undefined).
- [ ] **Step 3: Implement** in `updateHistory`: compute `itemAUD` from `rankOffers(...).filter(o => !o.stale)` min `priceAUD`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "history: record item price (v2 history seed)"` (tests + 2 files).

### Task A1: Model types and the series codec

**Files:**
- Create: `src/model.ts`, `src/series.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Produces (`src/model.ts`):
  ```ts
  export type Category = 'cpu' | 'ram' | 'motherboard' | 'gpu' | 'psu' | 'case' | 'cooler' | 'ssd';
  export interface Listing { shop: string; category: Category; url: string; title: string; priceCents: number; currency: 'AUD';
    inStock: boolean | null; via: 'shop' | 'staticice'; seenAt: string; shopUpdated?: string; // ISO date (StaticICE)
    sku?: string; mpn?: string; gtin?: string; brand?: string; imageUrl?: string; rating?: { stars: number; count: number } }
  export interface SpecField { value: string | number | boolean; sources: { shop: string; value: string | number | boolean }[];
    status: 'confirmed' | 'single' | 'disputed' }   // filled in Phase B
  export interface Product { id: string; category: Category; brand: string; mpn: string; gtins: string[];
    skus: Record<string, string>; urls: Record<string, string>; title: string; imageUrl?: string; firstSeen: string;
    specs: Record<string, SpecField>; modelKey?: string }
  export interface PriceEntry { offers: (Listing & { counts: boolean })[]; bestCents: number | null; checkedAt: string }
  export type Point = [day: number, cents: number | null];
  export type Series = Point[];
  export interface History { own: Series; archive: [day: number, cents: number][] }   // archive sorted by day, one per day
  ```
- Produces (`src/series.ts`):
  - `dayIndex(at: Date): number`: whole days since 2026-01-01 in Australia/Brisbane (UTC+10, no DST).
  - `appendPoint(s: Series, day: number, cents: number | null): Series`: returns `s` unchanged if the last point's value
    equals `cents`; replaces the last point if it has the same `day`; else appends. Never mutates the input.
  - `segments(s: Series, from: number, to: number): { value: number; weight: number }[]`: each non-null value with the
    number of days it held inside `[from, to)`; a point holds until the next point (or `to`).
  - `observedDays(s: Series, from: number, to: number): number`: sum of segment weights.
  - `observations(h: History, from: number, to: number): { value: number; weight: number }[]`: `segments(h.own, …)`
    plus each archive point in the window with weight 1, **except** on days covered by a non-null own segment.
  - `fromV1(rows: { date: string; itemAUD?: number }[]): Series`: rows without `itemAUD` are skipped; cents = round(itemAUD × 100).

- [ ] **Step 1: Write the failing tests** in `tests/series.test.ts`:
  - `dayIndex(new Date('2026-01-01T00:00:00+10:00')) === 0`; `dayIndex(new Date('2026-12-14T13:29:00Z')) === 347` and
    `dayIndex(new Date('2026-12-14T14:30:00Z')) === 348` (23:29 vs 00:30 Brisbane).
  - `appendPoint([[1, 500]], 2, 500)` deep-equals `[[1, 500]]`; `appendPoint([[1, 500]], 1, 450)` → `[[1, 450]]`;
    `appendPoint([[1, 500]], 3, null)` → `[[1, 500], [3, null]]`; the input array is unchanged after each call.
  - `segments([[0, 100], [3, null], [5, 80]], 0, 10)` → `[{ value: 100, weight: 3 }, { value: 80, weight: 5 }]`;
    `observedDays(same, 0, 10) === 8`; window clipping: `segments([[0, 100]], 4, 6)` → `[{ value: 100, weight: 2 }]`.
  - `fromV1([{ date: '2026-12-13' }, { date: '2026-12-14', itemAUD: 499.5 }])` → `[[347, 49950]]`.
  - `observations({ own: [[0, 100], [3, null]], archive: [[1, 90], [5, 80]] }, 0, 10)` → `[{ value: 100, weight: 3 },
    { value: 80, weight: 1 }]` (day 1 is covered by our own data, so its archive point is ignored).
- [ ] **Step 2: Run** `npx vitest run tests/series.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `src/model.ts` (types only) and `src/series.ts` with the signatures above. `dayIndex`:
  `Math.floor((at.getTime() + 10 * 3600e3) / 86400e3) - Math.floor(Date.UTC(2026, 0, 1) / 86400e3)`.
- [ ] **Step 4: Run** `npx vitest run tests/series.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: v2 model types and change-point series"`.

### Task A2: Polite client handles crawl-delay and 429

**Files:**
- Modify: `scrapers/http.ts`
- Test: `tests/scrapers.test.ts`

**Interfaces:**
- Produces: `parseRobotsFull(text: string): { rules: Robots; crawlDelaySec: number | null }` (`parseRobots` stays and
  returns `.rules`). `PoliteClient` waits `max(delayMs(), crawlDelaySec × 1000)` between requests to a host.
  On 429: wait `Retry-After` seconds (number form; default 8 s; capped at 60 s), retry up to 2 times, then throw
  `BlockedError`. 401/403 and challenge pages still block immediately.

- [ ] **Step 1: Write the failing tests:**
  - `'robots crawl-delay is parsed for our group'`: `parseRobotsFull('User-agent: *\nCrawl-delay: 10\nDisallow: /cart')`
    → `crawlDelaySec === 10`, `/cart` disallowed.
  - `'crawl-delay stretches the gap between requests'`: fake fetch serving that robots.txt; fake `sleep` records waits;
    two GETs to the same host → a recorded wait ≥ 10000 ms.
  - `'429 is retried after Retry-After, then succeeds'`: fake fetch returns 429 with `Retry-After: 3`, then 200 →
    `get()` resolves the body; recorded sleeps include 3000.
  - `'three 429s in a row block the host'`: always 429 → rejects with `BlockedError`; a later `get()` to that host
    rejects without calling fetch.
- [ ] **Step 2: Run** `npx vitest run tests/scrapers.test.ts -t "crawl-delay|429"`. Expected: FAIL.
- [ ] **Step 3: Implement** in `scrapers/http.ts`: store crawl-delay per origin alongside rules; in `request`, branch 429
  before the 401/403 block.
- [ ] **Step 4: Run** `npm test`. Expected: all pass (existing block-detection tests unchanged).
- [ ] **Step 5: Commit** `git commit -m "http: honour Crawl-delay; back off on 429"`.

### Task A3: Identity: part numbers, barcodes, exclusions, union-find

**Files:**
- Create: `src/identity.ts`
- Test: `tests/identity.test.ts`

**Interfaces:**
- Produces:
  - `normMpn(raw: string): string`: upper-case, strip everything but A–Z/0–9, then drop one trailing regional suffix
    `AU|WW|APAC` only when the remainder is ≥ 6 chars.
  - `validGtin(raw: string): string | null`: digits only, length 8/12/13/14 with a valid GS1 mod-10 check digit →
    left-padded to 14 digits; otherwise `null`.
  - `titleHasMpn(title: string, mpnNorm: string): boolean`: true when some run of 1–6 consecutive title tokens
    (split on whitespace, `[](),/|`) normalises (with `normMpn` minus suffix rule) to exactly `mpnNorm`.
    `mpnNorm` shorter than 6 chars never matches (too ambiguous).
  - `excluded(title: string): 'bundle' | 'used' | null`: `used` for `/open[- ]?box|refurb|ex[- ]?demo|pre[- ]?owned|b-?grade/i`;
    `bundle` for `/\bbundle\b|\bcombo\b|\bkit\b.*\+|\s\+\s/i`.
  - `class IdentityGraph { add(keys: string[]): void; find(key: string): string; groups(): string[][] }`: union-find
    with path compression; keys are namespaced strings: `mpn:<brandSlug>:<normMpn>`, `gtin:<14 digits>`, `sku:<shop>:<sku>`.
  - `conflicts(groups: string[][]): string[][]`: groups holding two different `mpn:` keys of the same brand.
  - `productId(brand: string, mpnNorm: string): string`: `<brandSlug>-<mpnNorm lower-case>`; brandSlug = lower-case,
    non-alphanumerics → `-`.

- [ ] **Step 1: Write the failing tests** in `tests/identity.test.ts`:
  - `normMpn('ROG-ASTRAL-RTX5090-O32G-GAMING') === 'ROGASTRALRTX5090O32GGAMING'`; `normMpn('CP-9020270-AU') === 'CP9020270'`;
    `normMpn('RM850E-AU')` keeps `'RM850E'` (remainder 6 chars); `normMpn('AB-AU') === 'ABAU'`.
  - `validGtin('4711081880592')` → `'04711081880592'` (check digit verified); `validGtin('4711081880590') === null` (wrong check digit);
    `validGtin('12345') === null`.
  - `titleHasMpn('ASUS ROG Astral GeForce RTX 5090 32GB (ROG-ASTRAL-RTX5090-O32G-GAMING)', 'ROGASTRALRTX5090O32GGAMING') === true`;
    `titleHasMpn('Gigabyte RTX 5070 Ti Gaming OC 16G', 'RTX5070')` is false (shorter than 6 → false) and
    `titleHasMpn('Corsair RM850e 850W', 'RM850EX') === false` (no exact token run).
  - `excluded('MSI RTX 5070 + Doom bundle') === 'bundle'`; `excluded('Ryzen 7 9800X3D (Open Box)') === 'used'`;
    `excluded('Noctua NH-D15 G2') === null`; `excluded('Corsair Vengeance 32GB (2x16GB) Kit') === null`.
  - Union-find bridging: `add(['mpn:asus:X1','gtin:A'])`, `add(['gtin:A','sku:mwave:9'])`, `add(['mpn:asus:X1','sku:pccg:7'])`
    → one group of 4. `conflicts` flags a group containing `mpn:asus:X1` and `mpn:asus:X2`.
- [ ] **Step 2: Run** `npx vitest run tests/identity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/identity.ts` with the signatures above (no I/O).
- [ ] **Step 4: Run** `npx vitest run tests/identity.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: product identity (MPN, GTIN, union-find, exclusions)"`.

### Task A4: Source contract, fixtures and research evidence

**Files:**
- Create: `scrapers/sources/types.ts`, `tests/fixtures/shops/` (trimmed fixtures), `docs/research/phase1/*.json`
- Test: `tests/sources.test.ts` (fixture-loading helper only in this task)

**Interfaces:**
- Produces:
  ```ts
  export interface CategoryRef { category: Category; url: string }   // first page URL
  export interface Source {
    id: string;                                     // retailers.json id ('umart', 'msy', ...)
    host: string;
    categories: CategoryRef[];
    pageUrls(first: string, firstPageHtml: string): string[];   // remaining pages, from the first page's pager/count
    parseListing(body: string, category: Category, seenAt: string): Listing[];
  }
  export async function sweepSource(src: Source, http: PoliteClient, seenAt: string): Promise<{ listings: Listing[]; errors: string[]; perCategory: Record<Category, number> }>
  ```
  `sweepSource` fetches each category's first page, then `pageUrls`, parses all; a `BlockedError` stops that source;
  other errors are recorded per URL and the sweep continues.

- [ ] **Step 1:** Copy the phase 1 reports from the scratchpad (`.../scratchpad/phase1/*.json`) to `docs/research/phase1/`.
  Copy category/product fixtures for pccasegear, umart, msy, computeralliance, mwave and staticice to
  `tests/fixtures/shops/`, trimmed to ≤ 200 KB each by cutting `<script>`/`<style>` blocks and markup outside the
  product list (keep JSON-LD scripts in product pages). Check: `du -k tests/fixtures/shops/*` all ≤ 200.
- [ ] **Step 2: Write the failing test** `'sweepSource follows pages and survives one bad page'`: a fake `Source` with
  2 categories × 2 pages; the fake fetch throws on one page → result has listings from the other 3 pages and 1 error.
- [ ] **Step 3: Run** `npx vitest run tests/sources.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `scrapers/sources/types.ts`.
- [ ] **Step 5: Run** `npm test`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "sources: adapter contract, phase 1 fixtures and reports"`.

### Tasks A5–A8: Shop adapters (independent; run in parallel)

Each adapter task has the same shape. Per-shop facts come from `docs/research/phase1/<shop>.json`.

**Files (per shop):** Create `scrapers/sources/<shop>.ts`; Test `tests/sources.test.ts` (one `describe` per shop).

**Interfaces:** Each exports `const <shop>: Source` (A6 exports `umart` and `msy`, the same parser with two hosts).

**Steps (per shop):**
- [ ] **Step 1: Write the failing fixture test** `'<shop> listing parses'`: parse the category fixture and assert
  (a) the item count equals the count visible in the fixture (write the number in the test); (b) the first item's
  title, price in cents, stock and URL equal the values read by hand from the fixture; (c) a discounted item's
  `priceCents` is the selling price, not the RRP; (d) every listing has `priceCents > 0`, an `https://<host>/` URL,
  and `category === 'gpu'`.
  Plus `'<shop> pageUrls'`: from the first page fixture, the computed remaining page URLs (exact list in the test).
- [ ] **Step 2: Run** `npx vitest run tests/sources.test.ts -t "<shop>"`. Expected: FAIL.
- [ ] **Step 3: Implement** `parseListing`, `pageUrls` and `categories` (all 8 categories; find each category URL on the
  shop's own menu and list them in the file).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Live smoke check** (manual, once): `npx tsx scrapers/v2/run.ts --only <shop> --dry` (from Task A10)
  prints per-category counts, each ≥ 20. If Task A10 isn't merged yet, run a 5-line script calling `sweepSource`.
- [ ] **Step 6: Commit** `git commit -m "sources: <shop> adapter"`.

Shop-specific decisions:
- **A5 PC Case Gear:** sub-category URLs with `?per_page=500` (whole sub-category in one page; `pageUrls` returns `[]`
  unless the item count exceeds 500). GPUs span several sub-categories: list them all under `gpu`. Fields: name,
  price, stock, URL, shop id as `sku`. robots `Crawl-delay: 10` is handled by Task A2.
- **A6 Umart + MSY:** `?page=N` only (`pagesize` is disallowed); 20 per page; pages from the result count. MPN is
  inside the name's brackets: set `mpn` from the last bracketed token when it passes `normMpn(...).length >= 6`.
  `sku` = `data-id`; `brand` = `data-brand`. Skip "hot deal" promo boxes (they are duplicates).
- **A7 Computer Alliance:** `?per_page=100`; `mpn` from `p.ca_loopPN` ("PN: …"); stock from `instock`/`onbackorder`
  classes (backorder → `false`); prices are whole-dollar text.
- **A8 Mwave:** `/collections/<handle>/products.json?limit=250&page=N` (robots allows). Fields: title, first variant
  price, `available` → stock, handle → URL, variant SKU, vendor → brand. No MPN/GTIN here: barcodes arrive in Phase B
  enrichment, so Mwave listings join products only via title MPN match until then. Stop paging on an empty `products` array.

### Task A9: StaticICE model-family pass

**Files:**
- Create: `scrapers/sources/staticice-family.ts`
- Test: `tests/sources.test.ts` (`describe('staticice family')`)

**Interfaces:**
- Consumes: `Product` (A1), `titleHasMpn`, `normMpn` (A3), existing StaticICE row parser in `scrapers/staticice.ts`
  (reuse its row parsing; extend it to return the shop-update date).
- Produces:
  - `familyQueries(products: Product[]): string[]`: distinct queries from each product's `family` if set, else its
    brand + model words from the title with capacity/colour words removed; capped at 80 queries per run, ordered by
    how many products a query covers.
  - `staticIceUrl(q: string): string`: `https://www.staticice.com.au/cgi-bin/search.cgi?q=<q>&spos=3&links=500`.
  - `parseFamily(html: string, products: Product[], retailers: Retailer[], seenAt: string): Listing[]`: keeps rows
    from trusted retailers **not** read in bulk (`scorptec`, `centrecom`, `jw`, `jbhifi`, `amazonau`), sets
    `via: 'staticice'`, `shopUpdated` (dd-mm-yyyy → `yyyy-mm-dd`), `inStock` = `true` when the title says "In Stock",
    else `null`; sets `mpn` only when `titleHasMpn` confirms one of the products' MPNs.

- [ ] **Step 1: Write the failing tests** on `tests/fixtures/shops/staticice-category.html`: row count kept for
  trusted non-bulk shops (number in the test); a row whose title contains a catalogue MPN gets that `mpn`; a row
  without one has no `mpn`; `shopUpdated` of the first row equals the hand-read date; rows from bulk shops are dropped.
- [ ] **Step 2: Run** `npx vitest run tests/sources.test.ts -t "staticice family"`. Expected: FAIL.
- [ ] **Step 3: Implement** with the signatures above.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "sources: StaticICE model-family pass"`.

### Task A10: Merge, source-failure guard, publish, run

**Files:**
- Create: `scrapers/v2/merge.ts`, `scrapers/v2/publish.ts`, `scrapers/v2/run.ts`
- Modify: `package.json` (`"sweep": "tsx scrapers/v2/run.ts"`)
- Test: `tests/merge.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `counts(o: Listing, now: Date): boolean`: spec 6.0: `inStock !== false`; fresh (`via === 'shop'` and seen ≤ 30 h,
    or `via === 'staticice'` and `shopUpdated` is today or yesterday in Brisbane); confirmed match (has `mpn` or
    `gtin` that resolved to this product); not `excluded(title)`.
  - `merge(prev: State, fresh: Listing[], sourcesOk: Record<string, Record<Category, number>>, now: Date): State`, where
    `State = { products: Record<string, Product>; prices: Record<string, PriceEntry>; history: Record<string, History>; lastCounts: Record<string, Record<Category, number>>; lastRunAt: string | null }`.
    Rules:
    1. Build the identity graph from `prev.products` keys plus fresh listing keys. A group becomes a product when it has
       an `mpn:` key or a valid GTIN; id from `productId(brand, mpn)` (GTIN-only groups: `gtin-<14 digits>` until an
       MPN joins).
    2. **Source-failure guard:** if a shop's fresh count for a category < 50% of `prev.lastCounts[shop][category]`,
       treat that shop+category as failed: keep its previous offers unchanged (they age into stale via `counts`).
    3. Per product per shop keep the cheapest listing (a shop listing the same product twice).
    4. **Outage cap:** if `dayIndex(now) − dayIndex(lastRunAt) > 2`, first append `[dayIndex(lastRunAt) + 2, null]` to
       every series, so a price is never assumed to hold more than 2 days without being seen.
    5. `bestCents` = min `priceCents` over counting offers, or `null`. Append to `history[id].own` with
       `appendPoint(series, dayIndex(now), bestCents)`. Record `product.urls[shop]` (used by the archive backfill).
    6. Conflicting groups (`conflicts`) are not merged: each MPN stays its own product; the conflict is logged in `index.json`.
  - `publish(state: State, dir: string, now: Date): Promise<void>`: writes `v2/au/catalog/<cat>.json` (Product[] sorted
    by id), `v2/au/prices/<cat>.json`, `v2/au/history/<cat>.json`, `v2/au/index.json`
    (`{ updatedAt, categories: { [c]: { products, withPrice } }, sources: { [shop]: { ok, at, perCategory, error? } }, conflicts }`).
    Writes are atomic per file (write `.tmp`, rename).
  - `run.ts`: flags `--only <shop>`, `--dry` (no writes; prints counts), `--pass sweep|family`. Seeds history once
    from v1 (`fromV1`) for products whose MPN matches a v1 catalogue part's MPN, when `v2/history` doesn't exist yet.

- [ ] **Step 1: Write the failing tests** in `tests/merge.test.ts`:
  - `'listings from two shops join by GTIN bridge'`: listing A (pccg, mpn X), listing B (centrecom, mpn X, gtin G),
    listing C (mwave, gtin G) → 1 product with 3 offers.
  - `'bestCents ignores stale, out-of-stock, unconfirmed and open-box offers'`: 5 offers, one of each kind plus one
    valid → `bestCents` equals the valid one.
  - `'a shop that returns under half its usual count keeps its old offers'`: prev count 100, fresh 30 → previous offers
    retained, `index.sources[shop].ok === false`.
  - `'history appends only on change'`: two merges with the same best price on consecutive days → series length 1.
  - `'an outage longer than 2 days is not counted as observed'`: last run day 10 at 500, next run day 16 at 500 →
    own series `[[10, 500], [12, null], [16, 500]]`; `observedDays(…, 10, 17) === 3`.
  - `'a shop listing one product twice keeps the cheaper'`.
  - `'publish writes one file per category and an index'` (temp dir; read back; JSON parses).
- [ ] **Step 2: Run** `npx vitest run tests/merge.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Live dry run:** `npm run sweep -- --dry`. Expected: per-shop per-category counts; total requests
  printed ≤ 500; no `BlockedError` except where expected.
- [ ] **Step 6: Commit** `git commit -m "pipeline: v2 merge, publish and sweep runner"`.

### Task A11: Schedule, health and the first live week

**Files:**
- Create: `.github/workflows/sweep.yml`, `.github/workflows/heartbeat.yml`
- Modify: `scrapers/health.ts`, `HANDOFF.md`
- Test: `tests/scrapers.test.ts` (health on a fixture state)

**Interfaces:**
- Produces: `healthV2(dir: string): { products: Record<Category, number>; matchRate: number; freshPct: number; unmatchedPct: number; conflicts: number; sources: Record<string, boolean> }`.
  `matchRate` = share of listings from bulk shops that joined a product with ≥ 2 shops; `freshPct` = share of
  products with `bestCents !== null`.

- [ ] **Step 1: Write the failing test** `'v2 health on a tiny state'`: 3 products, 1 without a price, 1 conflict →
  `freshPct ≈ 0.667`, `conflicts === 1`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** `healthV2`; `npm run health` prints v1 and (when `v2/index.json` exists) v2 numbers.
- [ ] **Step 4: Write** `sweep.yml`: `cron: '17 */2 * * *'` (sweep), `'47 */6 * * *'` (family pass) and
  `'7 16 * * *'` (backfill, 02:07 Brisbane); `workflow_dispatch` with `pass` input; checks out `data` into `data-branch/`, runs `npm run sweep -- --pass <p>`
  with `DATA_DIR=data-branch`, commits `v2/` to the `data` branch with the same force-push pattern as `scrape.yml`;
  `timeout-minutes: 30`; `concurrency: { group: data-branch, cancel-in-progress: false }`, and change `scrape.yml`'s
  group to `data-branch` too so the two never push at once. **The owner must make the last commit to both workflow files**
  (GitHub runs schedules as whoever last changed them; under the cloud bot they never fired). Commit with the
  repo-local owner identity and push from the owner's signed-in machine, then confirm a scheduled run appears.
  `heartbeat.yml` (weekly, `'23 20 * * 0'`): re-enables every workflow (`gh workflow enable` for each, which resets
  GitHub's 60-day inactivity timer for scheduled jobs) and opens an issue titled "Data stale" when `v2/au/index.json`
  `updatedAt` is more than 6 h old. (The site also shows each price's age, so a total stop is visible to anyone.)
- [ ] **Step 5: Run** `npm test && npm run typecheck`; trigger `workflow_dispatch` (pass=sweep) via `gh workflow run sweep.yml`.
  Expected: run succeeds; `data` branch has `v2/index.json`.
- [ ] **Step 6: Commit** `git commit -m "ops: 2-hourly v2 sweep, heartbeat, health"`; update `HANDOFF.md` with the v2 data layout.
- [ ] **Step 7: Milestone check after 7 days:** `npm run health` and `gh run list --workflow sweep.yml --limit 40`.
  Exit measures (roadmap Phase A): ≥ 4 bulk shops ok; products per category ≥ 150 (gpu, psu, case, motherboard) and
  ≥ 60 (others); match rate ≥ 80%; fresh ≥ 95%; ≥ 90% of scheduled runs fired; usual-price coverage (A12) reported.

### Task A12: Internet Archive backfill

**Files:**
- Create: `scrapers/sources/archive.ts`
- Modify: `scrapers/http.ts` (per-host minimum gap), `scrapers/v2/run.ts` (`--pass backfill`)
- Test: `tests/archive.test.ts`, fixture `tests/fixtures/shops/archive-cdx.json` (a saved CDX answer)

**Interfaces:**
- Consumes: every `Source` (A5–A8) and its `parseListing`; `parseProductJsonLd` (existing, `scrapers/shops/jsonld.ts`);
  `State` and `History` (A10, A1).
- Produces:
  - `ClientOptions.minGapMsByHost?: Record<string, number>` in `PoliteClient`; backfill uses `{ 'web.archive.org': 3000 }`.
  - `cdxUrl(pattern: string, fromYear: number): string` →
    `https://web.archive.org/cdx/search/cdx?url=<pattern>&from=<year>&output=json&fl=timestamp,original&filter=statuscode:200&collapse=timestamp:8`.
  - `parseCdx(json: string): { day: number; original: string; timestamp: string }[]` (first row is the header; `day`
    from the 14-digit timestamp's date via `dayIndex`, which may be negative for 2025).
  - `snapshotUrl(timestamp: string, original: string): string` → `https://web.archive.org/web/<timestamp>id_/<original>`
    (the raw archived page, without the archive's toolbar).
  - `backfill(state: State, sources: Source[], http: PoliteClient, budget: number, cursor: BackfillCursor): Promise<{ state: State; cursor: BackfillCursor; requests: number; parsedPct: number }>`:
    1. **Category snapshots:** for each source's category URLs, list snapshot days since 2025; parse each snapshot with
       the source's own `parseListing`; a listing joins a product through identity keys or by `product.urls[shop]`.
    2. **Product-page snapshots:** for products with < 14 observed days, list snapshot days of `product.urls[shop]`
       and read the price with `parseProductJsonLd` (or the adapter's microdata price for PC Case Gear). Products with
       the most shops first, then newest.
    3. Per product per day keep the lowest price as `[day, cents]` in `history[id].archive` (sorted, deduplicated).
    4. Snapshots that fail to parse (old layouts) are skipped and counted; `parsedPct` reports the share parsed.
    5. Stops at `budget` requests; `cursor` records what's done so the next night continues. Stored in `v2/au/backfill.json`.

- [ ] **Step 1: Write the failing tests:** `parseCdx` on the fixture (row count and first day by hand);
  `snapshotUrl('20250615123000', 'https://www.umart.com.au/x')` equals
  `'https://web.archive.org/web/20250615123000id_/https://www.umart.com.au/x'`; `backfill` with a fake client serving
  the CDX fixture and a category fixture adds archive points to the matching products; with `budget = 2` it stops after
  2 requests and the cursor resumes at the third; a snapshot that doesn't parse lowers `parsedPct` but doesn't throw;
  two snapshots on one day keep the lower price.
- [ ] **Step 2: Run** `npx vitest run tests/archive.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with the signatures above.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Live run:** `npm run sweep -- --pass backfill --budget 200`. Expected: requests ≤ 200; archive points
  added; `parsedPct` printed. Then let the nightly job continue.
- [ ] **Step 6: Commit** `git commit -m "pipeline: Internet Archive price backfill"`.
