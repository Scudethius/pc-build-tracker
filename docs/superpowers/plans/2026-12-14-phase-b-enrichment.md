# Phase B: Enrichment (specs, fit, score, shipping) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every product gets the facts PCPartPicker-style filtering and fit checks need (specs with an automatic
confirmed/single/disputed status), a fit verdict against any partial build, an automatic price-free OptiRig score, and
a landed price for the shopper's location, all produced by the hourly job with no AI and no manual step.

**Architecture:** Phase A's enrich pass (Task A9b) already caches each shop product page's raw label/value pairs in
`state.pages`; a pure per-category dictionary in `src/specs.ts` turns them into typed fields and merges sources into a status. Fit
reuses v1's rules in `src/compat.ts` unchanged, wrapped by `src/fit.ts`, which adds the field-status verdict. The
score (`src/optiscore.ts`) and landed price (`src/landed.ts`) are pure; reference data is fetched weekly.

**Tech Stack:** TypeScript (ESM), tsx, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (sections 5.1, 5.2, 6.0, 6.3, 6.4, 6.5, 7 Location, 8)

## Global Constraints
- Everything in Phase A's Global Constraints applies (free, trusted shops, polite, no CAPTCHA/evasion, no AI, cents, Brisbane days, `data-v2`).
- Fit wording is exact: **Fits** only when every field read is `confirmed`; **Likely fits** when a rule passes with any `single` or `disputed` field; **Unknown** when a needed field is missing; **Won't fit** when a rule fails. Never "fits" on unconfirmed facts.
- The score never uses price and is never a Pick input. Looks (colour, RGB, glass) are facts and filters only, never scored.
- v1 keeps working until Phase E: `src/compat.ts` rules are reused, not changed; v1's `src/score.ts` stays until E removes it.
- Product pages are read only by Phase A's enrich pass (shared 25-min run deadline; a page is re-read at most every 30 days).

## Review Focus
1. **A value in the wrong unit or a typo** ("3200 mm" GPU length, "85W" for an 850 W PSU) must be rejected by the
   field's physical range, not stored. Owned by Task B1.
2. **Two shops disagree** (GPU 304 mm vs 310 mm, beyond 2 mm): the field is `disputed`, the conservative value (310)
   is used, and fit can't say "Fits". Owned by Tasks B2 and B4.
3. **A field a rule needs is missing** (case without max GPU length): the verdict is `unknown` with the field named,
   never `fits` and never `won't fit`. Owned by Task B4.
4. **A product page that has moved or 404s** must not wipe the stored specs; it is retried next cycle. Owned by Task A9b.
5. **Title-only facts** (e.g. "850W" in a title, seen at 5 shops) never count as confirmation: shops copy titles from
   each other. Owned by Task B2.

## File Structure
| File | Responsibility |
|---|---|
| `src/specs.ts` (new) | per-category field dictionary, unit parsers, ranges, `normalise`, `mergeField` (status) |
| `src/fit.ts` (new) | `toPart` (v2 product → v1 `Part`), `RULE_FIELDS`, `fitOf` verdict |
| `src/optiscore.ts` (new) | automatic score (6.5), RAM merit, generation |
| `src/landed.ts` (new) | shipping rule + location → landed price and pickup |
| `scrapers/v2/merge.ts`, `scrapers/v2/enrich.ts` (modify) | specs on each product from cached pages + titles; queue prefers missing fit fields |
| `scrapers/v2/reference.ts` (new) | weekly Blender / NewMaxx fetch, reusing `parseBlender` and `parseSsdSheet` from `scrapers/research.ts` |
| `data/perf-gpu.json` (new) | relative gaming performance per GPU chip, each row with a cited source |
| `data/retailers.json` (modify) | per shop: `shipping` rule and `stores` (city, state) |

---

### Task B1: Spec dictionary and unit parsers

**Files:** Create `src/specs.ts`. Test: `tests/specs.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export type SpecValue = string | number | boolean | string[];
  export interface FieldDef { key: string; labels: RegExp[]; parse: (text: string) => SpecValue | null;
    range?: [number, number]; worse?: 'max' | 'min'; critical?: boolean; fromTitle?: RegExp }
  export const FIELDS: Record<Category, FieldDef[]>;
  export function normalise(category: Category, raw: Record<string, string>): Record<string, SpecValue>;
  export function fromTitle(category: Category, title: string): Record<string, SpecValue>;
  ```
- Field keys are the v1 `SpecsBySlot` names (so `src/compat.ts` reads them unchanged), plus filter-only fields
  named in the table below (the filters Phase D1 shows; Phase B extracts exactly these). `critical: true` on every
  field a compat rule reads (`RULE_FIELDS`, Task B4). Ranges: GPU `lengthMm` 100–450, case `maxGpuMm` 150–500,
  cooler `heightMm` 20–200, case `maxCoolerMm` 40–200, PSU `watts` 200–2000, RAM `speedMT` 1600–10000, GPU
  `boardPowerW` 10–700. `worse`: `max` for GPU length, cooler height, RAM height, board power; `min` for case clearances, PSU
  watts, PCIe connector count.

| Category | Filter fields (besides maker, price, rating, score, in stock) |
|---|---|
| cpu | socket, memTypes, cores, threads, boostGHz, maxPowerW, hasIgpu, boxCooler, generation |
| motherboard | socket, chipset, formFactor, memType, memSlots, m2Slots, wifi, biosFlashback, colour |
| ram | type, capacityGB, modules, speedMT, cl, heightMm, colour, rgb |
| gpu | chip, vramGB, lengthMm, slotWidth, boardPowerW, recommendedPsuW, connectorType, connectorCount, colour, rgb |
| ssd | capacityGB, pcieGen, formFactor, nand, dram |
| psu | watts, formFactor, efficiency, modular, atx3, has12v2x6, pcie8pinCount, colour |
| case | boards, maxGpuMm, maxCoolerMm, psuFormFactors, includedFans, glass, colour, rgb |
| cooler | type (air/liquid), heightMm, radiatorMm, sockets, ratedW, ramClearanceMm, colour, rgb |
| fan | sizeMm, count, rpmMax, noiseDb, colour, rgb |
| os | edition |

Every field any compat rule reads is `critical` (the full list is `RULE_FIELDS` in B4; a B4 test checks every critical
field there appears in this table). GPU power connectors are two fields (`connectorType` '8pin' | '12v-2x6',
`connectorCount`); B4's `toPart` rebuilds v1's `connectors: { type, count }`.

- [ ] **Step 0: Gather the real labels.** Add `npm run labels` (`scrapers/v2/labels.ts`): from a `data-v2` checkout, print
  each shop's distinct spec labels per category with counts and one example value, from `au/pages/*.json`. Build the
  dictionary from that output (by Phase B, Phase A has cached thousands of real pages), and save the 2 most common
  product pages per category and shop-with-a-spec-table as fixtures, trimmed as in A4.
- [ ] **Step 1: Write the failing tests:**
  - `normalise('gpu', { 'card length': '304 mm' }).lengthMm === 304`; `{ 'length': '30.4 cm' }` → 304; `'12.0 in'` → 305.
  - `normalise('gpu', { 'length': '3040 mm' }).lengthMm === undefined` (out of range).
  - `normalise('psu', { 'wattage': '850W' }).watts === 850`; `normalise('psu', { 'wattage': '85W' }).watts === undefined`.
  - `normalise('case', { 'motherboard support': 'E-ATX, ATX, Micro-ATX, Mini-ITX' }).boards` equals `['ATX','mATX','ITX']`.
  - `normalise('cpu', { 'socket': 'Socket AM5' }).socket === 'AM5'`; `'LGA 1700'` → `'LGA1700'`.
  - `fromTitle('ram', 'Corsair Vengeance 32GB (2x16GB) DDR5 6000MHz CL30')` includes `type: 'DDR5'`, `capacityGB: 32`,
    `modules: 2`, `speedMT: 6000`, `cl: 30`.
- [ ] **Step 2: Run** `npx vitest run tests/specs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the dictionary for all categories (labels gathered from the six fixtures plus the phase-1
  reports) and the parsers: `mm` (mm/cm/in), `watts`, `int`, `bool` (yes/no/✓), `enumOf(map)`, `list(map)`.
- [ ] **Step 4: Run** the tests. Expected: PASS. **Commit** `git commit -m "core: spec dictionary and unit parsers"`.

### Task B2: Source merge and status

**Files:** Modify `src/specs.ts`, `src/model.ts` (`SpecField.value` becomes `SpecValue`; `sources[].kind`). Test: `tests/specs.test.ts`.

**Interfaces:**
- Produces: `mergeField(def: FieldDef, sources: { shop: string; kind: 'page' | 'title' | 'maker'; value: SpecValue }[]): SpecField | null`.
- Rules (spec 5.2): numbers agree within max(2 mm, 2%) (non-mm numbers: 2%); enums and lists exact. **confirmed** = ≥ 2
  agreeing `page` sources from different shops, or one `maker`; **single** = otherwise agreeing; **disputed** = page
  sources disagree → value = the `worse` extreme (no `worse` → the most common value). `title` sources fill a field only
  when no `page` source has it, and never make it `confirmed`.

- [ ] **Step 1: Write the failing tests:** two shops 304 and 305 mm → confirmed 304 (lower-sorted first value kept);
  304 vs 310 → disputed 310 (`worse: 'max'`); one page source → single; five title sources only → single; page 850 +
  title 850 → single; case `maxGpuMm` 360 vs 340 → disputed 340 (`worse: 'min'`).
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: spec status from sources"`.

### Task B3: Specs on every product

**Files:** Modify `scrapers/v2/merge.ts`, `scrapers/v2/enrich.ts`. Test: `tests/merge.test.ts` (`describe('specs')`).

**Interfaces:**
- Consumes: `State.pages`, `enrichQueue` (A9b); `normalise`, `fromTitle`, `mergeField` (B1–B2).
- Produces: `specsOf(p: Product, pages: ProductPage[], titles: { shop: string; title: string }[]): Record<string, SpecField>`,
  run for every product on each merge (no requests: pages are already cached). `enrichQueue` additionally queues
  products missing a `critical` field at a shop not yet read, preferring shops with spec tables (centrecom, jw,
  pccasegear, computeralliance).

- [ ] **Step 1: Write the failing tests:** a product with cached pages from two shops agreeing on length → `confirmed`;
  a product with only titles → fields `single`; a product missing `maxGpuMm` is queued at a shop with a spec table.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "pipeline: specs with status on every product"`.

### Task B4: Fit verdict on v2 products

**Files:** Create `src/fit.ts`. Test: `tests/fit.test.ts`.

**Interfaces:**
- Consumes: `checkBuild`, `Check`, `Selection` (existing `src/compat.ts`); `Product`, `SpecField` (A1, B2).
- Produces:
  ```ts
  export type Fit = 'fits' | 'likely' | 'unknown' | 'wont';
  export const RULE_FIELDS: Record<string, Partial<Record<Category, string[]>>>;  // rule id → fields it reads per category
  export function toPart(p: Product): AnyPart;  // spec values only, verified: true (status handled here, not by v1)
  export function fitOf(build: Product[], candidate: Product): { fit: Fit; notes: string[]; missing: string[] };
  ```
- Algorithm: build one v1 `Selection` from the whole build plus the candidate (the candidate replaces the build's item
  in its slot; for multi-item slots the first item stands in) and run `checkBuild` once; keep the checks whose
  `partIds` include the candidate. A rule whose categories are all present but some field it reads is missing →
  `unknown` (fields named in `missing`), and its v1 check is ignored. Any `fail` →
  `wont` (message in `notes`). Otherwise `fits` if every field read is `confirmed`, else `likely`. `warn`/`info`
  messages go to `notes`. Overall verdict = worst over rules in order wont > unknown > likely > fits. An empty build → `fits`.
  `RULE_FIELDS` lists exactly what each rule in `src/compat.ts` reads (e.g. `gpufit: { case: ['maxGpuMm'], gpu: ['lengthMm'] }`,
  `psuwatts: { cpu: ['maxPowerW'], gpu: ['boardPowerW', 'recommendedPsuW'], psu: ['watts'] }`).
  Two rules v1 lacks, for multi-item slots, live in `src/fit.ts`: `m2count` (number of M.2 SSDs ≤ board `m2Slots`) and
  `ramslots` (Σ kit `modules` × qty ≤ board `memSlots`). `fitOf` takes the build as a flat list (an item with qty 2
  appears twice).

- [ ] **Step 1: Write the failing tests:** AM5 CPU vs LGA1700 board → `wont`; both sockets confirmed and equal → `fits`;
  board socket single → `likely`; case missing `maxGpuMm` with a GPU → `unknown`, `missing` = `['case.maxGpuMm']`;
  disputed GPU length 310 (conservative) vs case 305 → `wont`; a test that every rule id returned by `checkBuild`
  appears in `RULE_FIELDS` (so a new v1 rule can't silently skip status); CPU + GPU + 550 W PSU where the GPU wants
  650 W → `psuwatts` note (warn), and with 300 W → `wont`; three M.2 SSDs on a 2-slot board → `wont`; two 2-stick kits
  on a 2-slot board → `wont`.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: fit verdict with field status"`.

### Task B5: Automatic score, merit and value band

**Files:** Create `src/optiscore.ts`, `scrapers/v2/reference.ts`, `data/perf-gpu.json`, `data/cpu-gen.json`; export
`SSD_CAT` from `scrapers/research.ts`; modify `scrapers/v2/run.ts`
(adds `reference` to `passesFor`: Mondays at h = 3; merit, score and Phase C's `similarBand` derived on each publish). Test: `tests/optiscore.test.ts`.

**Interfaces:**
- Consumes: `parseBlender`, `parseSsdSheet`, `SSD_CAT` (existing `scrapers/research.ts`); `bayesRating` (C4, `src/pick.ts`;
  so B5 runs after C4).
- Produces:
  ```ts
  export function ramMerit(speedMT: number, cl: number | undefined): number | null;  // bandwidth / first-word latency
  export function meritOf(p: Product, ref: { cpu: Map<string, number>; ssd: Map<string, SsdRow>; gpu: Record<string, number> }): number | null;
  export function scoreOf(merit: number | null, meritsInCategory: number[], rating: { stars: number; count: number } | null,
    ratingMean: number, generation: number | null): { score: number; factors: { key: 'perf' | 'rating' | 'generation'; value: number; weight: number }[] } | null;
  ```
  `Product` gains `merit?: number`, `score?: number`. Weights 0.5 / 0.35 / 0.15, renormalised over available factors; none → `null`.
  Performance = percentile of merit in category × 10. Rating = Bayesian (C = 20, m = category mean) mapped 1–5 → 0–10.
  Generation = 10 − 2.5 × generations behind current (floor 0), from `perf-gpu.json` (GPUs) and `data/cpu-gen.json`
  (`[{ pattern: string (regex on title), family: string, gen: number }]`, e.g. Ryzen `\b9\d{3}X?3?D?\b` = current).
- **Matching products to reference rows** (automatic): CPU → model token = the title token matching
  `/\b(\d{3,5}[a-z]{0,3})\b/i` after the family words (Ryzen 5/7/9, Core i5/i7/i9, Core Ultra 5/7/9); a Blender device
  matches when its name, lower-cased with "processor", "(r)", "(tm)" and "n-core" removed, contains the same family
  and model token. SSD → NewMaxx row whose "brand|model" words all appear in the title; merit = v1's formula (`SSD_CAT`
  base, −1 QLC, +0.5 DRAM). GPU → `modelKey` chip (D1-2's rule, implemented here first in `src/group.ts`) looked up
  in `perf-gpu.json`. No match → no performance factor.
- `data/perf-gpu.json`: `{ chip: { perf: number, gen: number, source: string } }`, ~40 current and previous-generation
  chips, perf relative to RTX 5060 Ti 16GB = 100, each with a cited review URL. Built once during development.

- [ ] **Step 1: Write the failing tests:** `ramMerit(6000, 30)` > `ramMerit(6000, 36)` > `ramMerit(4800, 40)`; `scoreOf` with only
  rating renormalises to it alone; with no data → `null`; a 3-review 5.0★ part scores below a 300-review 4.6★ part on
  rating; a GPU chip missing from `perf-gpu.json` gets no performance factor (shown as "not rated yet"); "AMD Ryzen 7
  9800X3D 8-Core Processor" matches the title "AMD Ryzen 7 9800X3D Processor" and not "AMD Ryzen 7 9700X"; update
  A10's `passesFor` test for Monday 03:20 to include `reference`.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement**, including the reference pass (weekly; reuses `PoliteClient`) and publishing
  `similarBand` (C3) per product where merit exists.
- [ ] **Step 4: Run**: PASS. **Commit** `git commit -m "core: automatic score and merit"`.

### Task B6: Shipping, pickup and location

**Files:** Create `src/landed.ts` (`Location` lives here; D1 imports it); modify `data/retailers.json`, `src/types.ts` (`Retailer` gains `shipping`, `stores`).
Test: `tests/landed.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export interface ShippingRule { flatCents: number; freeOverCents: number | null; source: string }  // source = policy URL
  export interface Location { state: 'QLD' | 'NSW' | 'VIC' | 'SA' | 'WA' | 'TAS' | 'ACT' | 'NT'; city?: string }
  export function landed(itemCents: number, shop: Retailer, loc: Location | null): { cents: number; pickup: boolean; estimated: boolean };
  ```
  Pickup when the shop has a store in `loc.city` (then 0 shipping); else flat or free-over rule, `estimated: true`.
  No location → shipping rule, never pickup. `pickupBrisbane` stays for v1 until Phase E.
- [ ] **Step 1: Fill `shipping` and `stores`** for every shop in `retailers.json` from its published policy page (URL in `source`).
- [ ] **Step 2: Write the failing tests:** Brisbane shopper + Umart → pickup, 0; Perth shopper + Umart $500 → flat rule;
  Centre Com $160 → free (free over $150); null location → rule, `pickup: false`.
- [ ] **Step 3: Run**: FAIL. **Step 4: Implement.** **Step 5: Run**: PASS. **Commit** `git commit -m "core: landed price by location"`.

### Task B7: Health and exit check
- [ ] Add to `healthV2`: compat-critical fields filled % and confirmed % per category; scored % (weighted by listings);
  GPU chips missing from `perf-gpu.json`; shops without a shipping rule; match rate. Test the numbers on a small State.
- [ ] After one week of enrich runs: `npm run health`. Exit measures (roadmap Phase B): critical fields ≥ 95% filled,
  ≥ 60% confirmed; scored ≥ 90%; every current GPU chip covered; every shop has a rule; match rate ≥ 90%.
- [ ] **Commit** `git commit -m "health: phase B metrics"`.
