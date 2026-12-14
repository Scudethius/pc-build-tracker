# Phase D1: Site Function (the PCPartPicker core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything a shopper does on PCPartPicker works on v2 data: fill a build skeleton slot by slot, see only parts
that fit (with Fits / Likely fits / Unknown), filter and sort every category, search, open a part page with every
shop's offer and its price history, see one OptiRig Pick per view, and share or save builds. Plain, accessible markup
only: the look is Phase D2, after the owner picks a mockup.

**Architecture:** The view logic is pure and lives in `src/` (filters, sorts, grouping, the category view, the build
codec), so it is unit-tested and runs the same in the page generator and the browser. `site/gen/` pre-renders one HTML
page per part and category from the `data-v2` files at build time (search engines see real pages); small browser
modules in `site/v2/` re-run the same view functions on the shopper's filters, build and location.

**Tech Stack:** TypeScript, Vite (existing), Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (sections 1, 5.1 model grouping, 6.1, 6.4, 6.6 Scope, 7)

## Global Constraints
- Static files only: no server, accounts or database. Builds live in the URL and `localStorage`.
- Fit wording exact (Phase B): "Fits", "Likely fits", "Unknown", "Won't fit" (hidden by default, a toggle shows them with the reason).
- One OptiRig Pick per view, from `pickOne` (Phase C5) over exactly the rows the shopper sees.
- No judgement about looks; colour/RGB/glass are filters only. Ranking never depends on which shop sells a part.
- WCAG AA, 44 px touch targets, works without the 3D preview. First category view < 300 KB.
- Every number shown carries its age or source (price age, "est." shipping, "sources disagree").
- v1 (`site/main.ts` and friends) keeps working until Phase E; v2 lives beside it (`site/v2/`, `site/gen/`).

## Review Focus
1. **A saved or shared build names a part that no longer exists** (delisted or merged): the slot shows "No longer
   listed" with its last name and price, never a crash or a silent swap. Owned by Task D1-1.
2. **Filters that leave nothing:** zero rows shows which filter emptied the list and a one-tap undo; facet counts never
   offer a value that gives zero rows. Owned by Task D1-2.
3. **A huge category** (2,000+ GPU listings): filtering and sorting stay under 50 ms on a mid-range phone; the
   pre-rendered page holds the first 50 model groups only. Owned by Tasks D1-3 and D1-5.
4. **No location chosen:** prices show with shipping estimates, never a pickup assumption. Owned by Task D1-3.
5. **Two storage drives or several fan packs** in one build: totals, power and fit count each item. Owned by Task D1-1.

## File Structure
| File | Responsibility |
|---|---|
| `src/group.ts` (from B5) | `modelKey(product)` (design 5.1) |
| `src/filters.ts` (new) | filter definitions per category, apply, facet counts, URL codec for filter state |
| `src/view.ts` (new) | sorts, the category view (rows, fit, Pick, bands), the build summary |
| `src/buildcodec.ts` (new) | build state ↔ URL string; multi-item slots; saved builds list |
| `site/gen/generate.ts` (new) | pre-render category and part pages, `search.json`, `sitemap.xml` (`npm run gen`) |
| `site/v2/{builder,category,part,search}.ts` (new) | browser modules: hydrate pre-rendered pages, re-run the view |
| `site/chart.ts` (reuse) | price-history chart, given v2 points and the usual band |

---

### Task D1-1: Build codec, multi-item slots and saved builds

**Files:** Create `src/buildcodec.ts`. Test: `tests/buildcodec.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export type BuildSlot = 'cpu' | 'cooler' | 'motherboard' | 'ram' | 'ssd' | 'gpu' | 'case' | 'psu' | 'fan' | 'os';
  export const MULTI: BuildSlot[] = ['ram', 'ssd', 'fan'];   // several items allowed
  export interface BuildItem { id: string; qty: number; bought?: { cents: number; shop: string; on: string } }
  export interface Build { v: 1; name: string; slots: Partial<Record<BuildSlot, BuildItem[]>>; location?: Location }
  export function encodeBuild(b: Build): string;   // URL-safe, compact; ids + qty only (+ bought when present)
  export function decodeBuild(s: string): Build | null;   // null on garbage, never throws
  export function resolve(b: Build, products: Record<string, Product>): { slot: BuildSlot; item: BuildItem; product: Product | null }[];
  ```
  Saved builds: `localStorage['optirig.builds'] = Build[]`; the open build is the one in the URL.
- [ ] **Step 1: Write the failing tests:** round trip of a 10-slot build with 2 SSDs and 3 fan packs; a typical build
  encodes to ≤ 300 characters; `decodeBuild('%%%')` → null; a single-item slot given two items keeps the first;
  `resolve` returns `product: null` for an unknown id (Review Focus 1).
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement** (JSON → base64url; no compression library). **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: build codec with multi-item slots"`.

### Task D1-2: Model grouping and filters

**Files:** Create `src/filters.ts`; extend `src/group.ts` (B5 created it for GPU chips) to every category. Test: `tests/filters.test.ts`.

**Interfaces:**
- Consumes: `Product`, `SpecField` (A1, B2); the filter-field table in Phase B Task B1.
- Produces:
  ```ts
  export function modelKey(p: Product): string;   // GPUs: brand-free chip ("rtx 5070"); others: brand + model words without capacity/colour/edition words
  export type FilterDef = { key: string; label: string; kind: 'range' | 'enum' | 'bool'; get: (p: Product) => SpecValue | undefined };
  export const FILTER_DEFS: Record<Category, FilterDef[]>;   // spec fields from B1's table + maker, price, rating, score, inStock
  export type FilterState = Record<string, { min?: number; max?: number } | string[] | boolean>;
  export function applyFilters(rows: Product[], f: FilterState, priceOf: (id: string) => number | null): Product[];
  export function facets(rows: Product[], f: FilterState, priceOf: (id: string) => number | null): Record<string, Record<string, number>>;  // counts as if that filter were cleared
  export function filtersToQuery(f: FilterState): string; export function filtersFromQuery(q: string): FilterState;
  ```
  A product missing a filtered field is excluded by that filter (it is not shown as matching an unknown).
- [ ] **Step 1: Write the failing tests:** `modelKey` gives the same key for "ASUS TUF RTX 5070 OC 12GB" and "MSI RTX 5070
  Ventus 2X" chips and different keys for RTX 5070 vs 5070 Ti; RAM "32GB" and "64GB" kits of one model share a key;
  range + enum + bool filters combine with AND, values within one enum with OR; facet counts exclude their own filter;
  query round trip.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: model grouping and filters"`.

### Task D1-3: Category view, sorts and build summary

**Files:** Create `src/view.ts`. Test: `tests/view.test.ts`.

**Interfaces:**
- Consumes: `fitOf` (B4; pass the build as a flat list, an item with qty 2 twice), `landed`, `Location` (B6), `pickOne`, `Candidate`, `View` (C5), `applyFilters`, `modelKey` (D1-2).
- Produces:
  ```ts
  export type Sort = 'best' | 'price' | 'deal' | 'value' | 'score' | 'rating' | 'name';
  export interface Row { product: Product; itemCents: number | null; landed: { cents: number; pickup: boolean; estimated: boolean } | null;
    fit: Fit; fitNotes: string[]; usual: Usual; deal: DealFields | undefined }
  export interface Group { key: string; rows: Row[]; from: number | null }   // "RTX 5070 · 14 versions from $899"
  export function categoryView(input: { category: Category; products: Product[]; prices: Record<string, PriceEntry>;
    build: Product[]; filters: FilterState; sort: Sort; showWontFit: boolean; location: Location | null;
    shops: Retailer[]; bands: { q1: number; q2: number; q3: number }; band?: string; min?: number; max?: number }):
    { groups: Group[]; pick: Row | null; cappedAt: number | null; emptyBecause: string | null };
  export function buildSummary(build: Build, products: Record<string, Product>, prices: Record<string, PriceEntry>,
    shops: Retailer[], location: Location | null): { totalCents: number; perShop: Record<string, number>; fit: Fit; checks: Check[]; drawW: number | null };
  ```
  **Best match** (default sort; my call): fit (fits, likely, unknown) → in stock → OptiRig score desc (unscored last) →
  item price asc → id. Deal = δ desc; Value = merit per dollar desc (no merit last); Rating = Bayesian rating desc.
  Groups take their order from their best row. Won't-fit rows are dropped unless `showWontFit`. `pick` = `pickOne`
  over exactly the visible rows.
- [ ] **Step 1: Write the failing tests:** with a build holding an AM5 CPU, LGA1700 boards are absent and present with
  `showWontFit`; Best match puts a confirmed-fit part above a likely-fit one with a better score; a 1,500-product
  synthetic category views in < 50 ms (`performance.now()`); no location → `pickup === false` everywhere; a filter that
  empties the list sets `emptyBecause` to its label; `buildSummary` counts 2 SSDs and qty 3 fans in total and power;
  the Pick is never a row the filters hid.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: category view, sorts, build summary"`.

### Task D1-4: Page generator, search index and sitemap

**Files:** Create `site/gen/generate.ts`; modify `package.json` (`"gen": "tsx site/gen/generate.ts"`; `build` becomes
`vite build site && npm run gen`: gen runs **after** Vite, because Vite empties `site/dist`), `site/vite.config.ts`
(`build.manifest: true`, so gen reads the hashed script names from `site/dist/.vite/manifest.json`),
`.github/workflows/deploy.yml` (check out `data-v2` into `site/public-v2/`; add `schedule: '41 */6 * * *'` so
pre-rendered pages refresh every 6 h: ≤ 124 deploys a month, inside the free hosts' limits).
Test: `tests/generate.test.ts`.

**Interfaces:**
- Consumes: everything above; `chartSlot`/`drawCharts` (existing `site/chart.ts`, fed v2 points and the usual band).
- Produces in `site/dist/`: `/<category>/index.html`, `/part/<id>/index.html`, `/build/index.html`, `/search.json`
  (`[id, title, category, itemCents | null][]`), `sitemap.xml`. Part pages carry JSON-LD `Product` + `AggregateOffer`
  (lowPrice, highPrice, offerCount, priceCurrency AUD, availability). Category pages pre-render the default view's
  first 50 groups and the Pick. Pages use plain semantic markup and `site/style.css` tokens only.
  Pre-rendered prices say "prices as of <time>"; on load the browser fetches `au/live/<cat>.json` from `data-v2` (same
  raw-URL approach as v1's `dataUrl`) and replaces them, so shown prices are never older than the hourly job.
  File count = products + categories + a few; warn in the build log above 15,000 (free hosts cap at 20,000 files).
- [ ] **Step 1: Write the failing tests** on a 3-product fixture State: one part page per product with valid JSON-LD
  (`JSON.parse` of the script block; `offerCount` equals counting offers); a part with no counting offer has no
  `AggregateOffer` and says "Not in stock at trusted shops"; `search.json` has 3 rows; `sitemap.xml` lists every page.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS; `npm run build` with the real `data-v2`
  checkout prints page count and the largest category page size (< 300 KB including JS).
- [ ] **Step 5: Commit** `git commit -m "site: pre-rendered pages, search index, sitemap"`.

### Task D1-5: Browser modules (builder, category, part, search)

**Files:** Create `site/v2/builder.ts`, `site/v2/category.ts`, `site/v2/part.ts`, `site/v2/search.ts`.
Test: `tests/site-v2.test.ts` (DOM-free helpers) plus a manual check in the browser pane.

**Interfaces:**
- Consumes: D1-1 to D1-4.
- Behaviour:
  - Builder: the skeleton (CPU, cooler, board, memory, storage ×n, GPU, case, PSU, fans ×n, OS); empty slots say
    "Choose a …" and link to the category page carrying the build in the URL; totals (landed, with "est." shipping or
    pickup), fit summary with each check's message, power estimate, share link, saved builds list, location picker
    (state + city, stored in the build and `localStorage`).
  - Category: hydrates the pre-rendered page; filters, sorts, price bands, price range and the won't-fit toggle update
    the URL (`filtersToQuery`) and re-run `categoryView`; "Add" puts the part in the build and returns to the builder.
  - Part: offers per shop (price, landed, stock, price age), price history chart, usual range, specs with status
    ("sources disagree" where disputed), score breakdown, similar-performance band.
  - Search: loads `search.json` on first focus; matches every query word against title or MPN, case-insensitive; ≤ 20 results.
- [ ] **Step 1: Write the failing tests** for the DOM-free helpers: `searchIndex(rows)(q)` matches "5070 ti asus"
  regardless of word order and ignores case; location round trip through `localStorage` stub.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Browser check** (`npm run dev`, browser pane, mobile 375 px and desktop): build a full PC from empty
  slots using only links; a won't-fit board never appears unless toggled; a shared link opens the same build in a fresh
  tab; keyboard-only flow works; tap targets ≥ 44 px.
- [ ] **Step 6: Commit** `git commit -m "site: v2 builder, category, part and search modules"`.
