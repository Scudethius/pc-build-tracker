# Phase C: Deal Maths Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The usual-price display, the trend-aware deal baseline, the similar-performance band, the OptiRig Pick
(signal, guards, ranking, scope, stability), the category banner, the backtest and the hourly re-check of deals, as
pure, exhaustively tested functions wired into the Phase A pipeline. Fully automatic: no AI, no manual steps.

**Architecture:** `src/stats.ts` (generic statistics) ← `src/normal.ts` (usual price, baseline, similar band, tier
drop) ← `src/pick.ts` (constants, reputation, guards, deal state, ranking, scope, banner). No I/O in `src/`. The
pipeline computes everything that doesn't depend on the shopper; the browser (Phase D) calls `pickOne` with the
shopper's view.

**Tech Stack:** TypeScript, Vitest. No dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (section 6)

**Depends on:** Phase A Task A1 (`src/model.ts`, `src/series.ts`: `History`, `observations`, `dayIndex`) for C1–C5;
Phase A Tasks A10/A12 (merge, archive) for C6–C7.

## Global Constraints
- Money in integer cents; ratios as plain numbers (0.08 = 8%).
- Every threshold is an exported constant in `src/pick.ts`, nowhere else.
- Window statistics are time-weighted and come only from `observations(history, from, to)` (own data + archive points).
- The OptiRig score (spec 6.5) is **not** a Pick input. The Pick uses deal maths, evidence and reputation only.
- Shop identity never affects ranking.

## Review Focus
1. **A part slowly getting cheaper** (normal ageing) must not become a Pick just for being below its old median.
   Owned by C2 (trend baseline) and C6 (backtest reports regret on downward-trending parts).
2. **No history, only nulls, or only archive points**: every function returns "watching"/`null`/not-in-deal without
   throwing or dividing by zero. Owned by C2/C4.
3. **A shopper browsing cheap parts** must not be shown an expensive Pick by default, and one who filters to a top
   model must still get its best deal. Owned by C5.
4. **Ties** resolve identically on every device. Owned by C5.
5. **A glitch price** far below every other shop never becomes a Pick, even if it persists for one sweep. Owned by C4.

## File Structure
| File | Responsibility |
|---|---|
| `src/stats.ts` | `wQuantile`, `median`, `mad`, `theilSen` |
| `src/normal.ts` | `usualPrice`, `baseline`, `similarBand`, `tierDrop` |
| `src/pick.ts` | constants, `bayesRating`, `guards`, `qualifies`, `nextDealState`, `confidence`, `repFactor`, `utility`, `priceBands`, `pickOne`, `banner`, `whyLine` |
| `src/model.ts` (modify) | `PriceEntry` gains `bestSince: string` and `deal?: DealFields` |
| `scrapers/v2/merge.ts` (modify) | computes `deal` per product each run |
| `scrapers/v2/run.ts` (modify) | `--pass hot` |
| `scrapers/backtest.ts` | `npm run backtest` |
| `tests/stats.test.ts`, `tests/normal.test.ts`, `tests/pick.test.ts`, `tests/backtest.test.ts` | tests |

---

### Task C1: Statistics

**Files:** Create `src/stats.ts`; Test `tests/stats.test.ts`

**Interfaces:**
- Produces:
  - `wQuantile(segs: { value: number; weight: number }[], q: number): number`: the smallest value v such that the total
    weight of values ≤ v is ≥ q × total weight (lower weighted quantile, no interpolation). Throws on empty input.
  - `median(xs: number[]): number` (mean of the middle two for even length); `mad(xs: number[]): number`.
  - `theilSen(xs: number[], ys: number[]): { a: number; b: number }`: b = median of pairwise slopes over pairs with
    xᵢ ≠ xⱼ; a = median of (yᵢ − b·xᵢ). Throws when fewer than 2 distinct x.

- [ ] **Step 1: Write the failing tests:**
  - `wQuantile([{value:100,weight:1},{value:200,weight:3}], q)`: q 0.1 → 100, 0.25 → 100, 0.5 → 200, 1 → 200; shuffled input
    gives the same answers.
  - `median([3,1,2]) === 2`, `median([4,1,3,2]) === 2.5`, `mad([1,2,3,4,100]) === 1`.
  - `theilSen` on x = 0…9, y = 2x + 1, plus outlier (10, 100) → `b === 2`, `a === 1`.
  - Property: `wQuantile` is non-decreasing in q for random segments.
- [ ] **Step 2: Run** `npx vitest run tests/stats.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/stats.ts`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: time-weighted quantiles, MAD, Theil-Sen"`.

### Task C2: Usual price and the trend-aware baseline

**Files:** Create `src/normal.ts`; Test `tests/normal.test.ts`

**Interfaces:**
- Consumes: `observations`, `History` (A1); `wQuantile`, `median`, `theilSen` (C1); `N_MIN` (C4 constant; define it in
  `src/pick.ts` now and import it).
- Produces:
  - `type Usual = { kind: 'usual'; p25: number; p75: number; below: number } | { kind: 'seen'; min: number; max: number; checks: number } | { kind: 'watching'; sinceDay: number } | null`
  - `usualPrice(h: History, today: number): Usual`: n₉₀ over `[today − 89, today + 1)` ≥ 21 → `usual` (`below` = share of
    weight priced strictly below today's price); else n₃₆₅ over `[today − 364, today + 1)` ≥ 5 → `seen`; else any
    observation → `watching` (first observed day); none → `null`.
  - `interface Baseline { B: number | null; mMed: number; trend: number | null; M: number; p10: number; p15: number;
    nW: number; recent: number; delta: number; lowestSpan: number | null; windowFrom: number }`
  - `baseline(h: History, today: number): Baseline | null`:
    1. W = `[today − 90, today − 2)`; if its observed days < N_MIN, W = `[today − 365, today − 2)`. `null` when W has none.
    2. `mMed`, `p10`, `p15` = weighted quantiles of `observations(h, W)`.
    3. Trend: one value per observed day in W (own segments expanded to days, plus archive points); group into weeks
       `floor((day − W.from) / 7)`; weekly median at x = the week's middle day; needs ≥ 4 weeks with data and
       ≥ 21 days between first and last x, else `trend = null`. Fit `theilSen(x, log(price))`;
       `trend = round(exp(a + b·today))`.
    4. `M = trend === null ? mMed : min(mMed, trend)`.
    5. `B` = the last own point's value (null if that point is null or there's no own data).
       `delta = B === null ? 0 : max(0, 1 − B / M)`.
    6. `recent` = own observed days in `[today − 6, today + 1)`.
    7. `lowestSpan` = `today − (first observed day in W)` when B < every value in W, else `null`.

- [ ] **Step 1: Write the failing tests** (today = 100; `h = { own, archive: [] }` unless stated):
  - **Clear drop:** own `[[10,10000],[98,8800]]` → `mMed === 10000`, `trend === 10000`, `M === 10000`, `p10 === 10000`,
    `nW === 88`, `B === 8800`, `delta ≈ 0.12`, `recent === 7`, `lowestSpan === 90`.
  - **Today's drop doesn't move the baseline:** add `[99, 8700]` → `B === 8700`, `M === 10000`.
  - **Ageing part (the trend fix):** own points every 7 days from day 0 to day 98 with price
    `round(10000 × 0.98^(day/7))` (the day-98 point is 7536) → `M < mMed`, `trend` within 7300–7700, and
    `qualifies(baseline, false) === false` (C4) even though `1 − B/mMed > 0.08`.
  - **Ageing part with a real drop:** same, but the day-98 point is 6500 → `delta` within 0.10–0.16.
  - **Archive makes a part eligible within days:** own `[[97, 9000]]`, archive = 20 points at 10000 on days −250, −240, …,
    −60. The 90-day window has only 1 observed day, so W extends to `[−265, 98)`: `nW === 21` (20 archive days + own day 97),
    `mMed === 10000`, `B === 9000`, `recent === 4` (own days 97–100).
  - **Volatile part:** own `[[10,10000],[40,8500],[67,10000],[98,9000]]` → `p10 === 8500`, `B === 9000` (used by C4).
  - **Never priced:** own `[[5, null]]` → `baseline(...) === null`; `usualPrice({ own: [], archive: [] }, 100) === null`.
  - `usualPrice` kinds: 30 observed days in 90 → `usual`; 10 → `seen` with min/max/checks; 3 → `watching`.
- [ ] **Step 2: Run** `npx vitest run tests/normal.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `usualPrice` and `baseline`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: usual price and trend-aware baseline"`.

### Task C3: Similar-performance band and tier drop

**Files:** Modify `src/normal.ts`; Test `tests/normal.test.ts`

**Interfaces:**
- Produces:
  - `similarBand(points: { merit: number; cents: number }[], merit: number): { e: number; lo: number; hi: number } | null`:
    `null` with fewer than 8 points or merit ≤ 0. `theilSen(log merit, log cents)`; `s = 1.4826 × mad(residuals)`;
    `e = exp(a + b·log merit)`; `lo = e·exp(−0.674 s)`; `hi = e·exp(0.674 s)`; rounded to cents.
  - `tierDrop(merit: number, B: number, peers: { merit: number; mMed: number }[]): boolean`: peers with merit in
    `[0.70·merit, 0.90·merit]`; needs ≥ 3; true when `B ≤ 1.05 × median(their mMed)`.

- [ ] **Step 1: Write the failing tests:**
  - merit 1…10 with cents = 100·merit → at merit 5: `e === lo === hi === 500`; adding (5, 5000) keeps `e` within 1% of 500;
    7 points → `null`.
  - `tierDrop(100, 760, [{merit:80,mMed:800},{merit:75,mMed:780},{merit:85,mMed:820},{merit:50,mMed:400}]) === true`;
    B = 900 → false; only 2 peers in range → false.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: similar-performance band and tier drop"`.

### Task C4: Reputation, guards, qualification, stability

**Files:** Create/extend `src/pick.ts`; Test `tests/pick.test.ts`

**Interfaces:**
- Produces constants (spec 6.6): `DELTA_MIN = 0.08`, `DELTA_MIN_TIER = 0.04`, `EXIT_GAP = 0.02`, `FLOOR = 0.5`,
  `CORROB_PCT = 0.05`, `HOLD_HOURS = 5`, `N_MIN = 14`, `RECENT_MIN = 3`, `REP_MIN = 3.5`, `REP_MIN_REVIEWS = 10`,
  `BAYES_C = 20`, `BANNER_SHARE = 0.30`, `BANNER_MIN = 5`.
- Produces:
  - `bayesRating(rs: { stars: number; count: number }[], categoryMean: number): { stars: number; count: number } | null`:
    `null` with no reviews; else stars = (BAYES_C·m + Σ starsᵢ·countᵢ) / (BAYES_C + Σ countᵢ), count = Σ countᵢ.
  - `guards(g: { entry: PriceEntry; M: number; now: Date; rating: { stars: number; count: number } | null }): { stock: boolean; corroborated: boolean; floor: boolean; reputation: boolean; ok: boolean }`
    exactly as spec 6.6 guards 1–4 (reputation fails only when `count ≥ REP_MIN_REVIEWS && stars < REP_MIN`).
  - `qualifies(b: Baseline, tier: boolean): boolean`: `b.B !== null && b.nW >= N_MIN && b.recent >= RECENT_MIN &&
    b.B <= b.p10 && b.delta >= (tier ? DELTA_MIN_TIER : DELTA_MIN)`.
  - `nextDealState(prev: boolean, b: Baseline, tier: boolean, guardsOk: boolean): boolean`: enter when
    `qualifies && guardsOk`; stay when `prev && guardsOk && b.nW >= N_MIN && b.B !== null && b.B <= b.p15 &&
    b.delta >= (entry threshold − EXIT_GAP)`.

- [ ] **Step 1: Write the failing tests** (baselines from C2):
  - Clear drop qualifies; volatile part (δ 0.10, B > P10) doesn't; ageing part doesn't; ageing part with a real drop does;
    archive-eligible part qualifies on day 100 (δ 0.10, B ≤ P10, recent 4).
  - `recent = 2` → false; `nW = 13` → false.
  - Tier: δ 0.05 with B ≤ P10 → false without tier, true with tier.
  - Stability: in deal at δ 0.09 → δ 0.07 and B ≤ P15 stays; δ 0.05 leaves; out of deal at δ 0.07 doesn't enter.
  - `bayesRating([{stars:5,count:3}], 4.2).stars` ≈ 4.304; `bayesRating([{stars:4.5,count:300}], 4.2).stars` ≈ 4.481
    (300 good reviews beat 3 glowing ones); `bayesRating([], 4.2) === null`.
  - Guards: B = 9,900 cents with M = 300,000 → `floor === false`; one shop, `bestSince` 2 h ago → `corroborated === false`,
    6 h → true, a second shop within 5% → true at 0 h; cheapest offer out of stock and none within 5% → `stock === false`;
    rating 3.4 from 12 reviews → `reputation === false`, from 8 reviews → true; no rating → true.
- [ ] **Step 2: Run** `npx vitest run tests/pick.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; add `bestSince: string` to `PriceEntry` and set it in `merge.ts` (time `bestCents` took its
  current value; unchanged while it holds).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: reputation, guards, qualification, stability"`.

### Task C5: Ranking, scope ("follows the shopper's view"), banner, why line

**Files:** Modify `src/pick.ts`; Test `tests/pick.test.ts`

**Interfaces:**
- Produces:
  - `confidence(nW: number): number`: < 30 → 0.7; 30–59 → 0.85; ≥ 60 → 1.0.
  - `repFactor(r: { stars: number } | null): number`: null → 0.9; else `clamp(0.8 + 0.2·(stars − 3.5)/1.5, 0.8, 1)`.
  - `interface Candidate { id: string; delta: number; nW: number; rating: { stars: number } | null; inDeal: boolean; landedCents: number }`
  - `utility(c: Candidate): number` = `delta × confidence(nW) × repFactor(rating)`.
  - `priceBands(prices: number[]): { q1: number; q2: number; q3: number }`: lower quantiles 0.25/0.5/0.75 (weight 1 each).
    Bands: Budget ≤ q1 < Mainstream ≤ q2 < Performance ≤ q3 < Enthusiast.
  - `interface View { fits(id: string): boolean; min?: number; max?: number; band?: 'budget' | 'mainstream' | 'performance' | 'enthusiast'; modelFilter: boolean }`
  - `pickOne(cands: Candidate[], view: View, bands: { q1: number; q2: number; q3: number }): { pick: Candidate | null; cappedAt: number | null }`:
    keep `inDeal`, `fits`, inside `min`/`max`/`band` by landed price; when the view has **no** price limit (no min, max or
    band) and `!modelFilter`, also drop landed > q3 and return `cappedAt = q3`. Order: utility desc, delta desc,
    landedCents asc, id asc.
  - `banner(cands: { inDeal: boolean; nW: number }[]): { inDeal: number; eligible: number } | null` (eligible = nW ≥ N_MIN;
    needs ≥ BANNER_MIN eligible and share ≥ BANNER_SHARE).
  - `whyLine(b: Baseline, shopsInStock: number, tierName: string | null): string`, e.g.
    `"18% below its usual $640 · lowest we've seen in 74 days · 3 shops in stock"`; tier part
    `"costs what a <tierName> usually costs"`; empty parts left out.

- [ ] **Step 1: Write the failing tests:**
  - `utility({delta:0.2, nW:60, rating:{stars:5}, …}) === 0.2`; `{delta:0.2, nW:20, rating:null}` → 0.126.
    `repFactor({stars:5}) === 1`, `({stars:3.5}) === 0.8`, `({stars:4.25}) === 0.9`.
  - `priceBands([100,200,300,400,500,600,700,800])` → `{ q1: 200, q2: 400, q3: 600 }`.
  - Scope, with bands q3 = 115,000 cents, A = $3,000 at δ 0.20, B = $500 at δ 0.10 (both inDeal, both fit):
    no limits → pick B, `cappedAt === 115000`; `modelFilter: true` → A, `cappedAt === null`; `band: 'enthusiast'` → A;
    `max: 60000` → B; A doesn't fit and no limits → B; nothing in deal → `{ pick: null, cappedAt: 115000 }`.
  - Ties: equal utility → larger delta wins; then lower landedCents; fully equal → id 'a' beats 'b'.
  - Property (guards pass): lowering delta never raises utility; raising nW never lowers it.
  - `banner`: 10 eligible / 3 in deal → `{inDeal:3, eligible:10}`; 2 → null; 4 eligible all in deal → null.
  - `whyLine(clear-drop baseline, 3, null) === "12% below its usual $100 · lowest we've seen in 90 days · 3 shops in stock"`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: ranking, view scope, banner, why line"`.

### Task C6: Backtest

**Files:** Create `scrapers/backtest.ts`; Modify `package.json` (`"backtest": "tsx scrapers/backtest.ts"`);
Test `tests/backtest.test.ts`

**Interfaces:**
- Produces: `backtest(h: Record<string, History>, meta: Record<string, { category: string; rating: { stars: number } | null }>, from: number, to: number):
  { picks: number; regret: number; baselineRegret: number; medianSaving: number; trendingDownRegret: number | null }`.
  For each day d in [from, to − 30]: per category, compute `baseline(h truncated to ≤ d, d)` for every product; candidates =
  `qualifies(…, false)` plus floor and reputation guards (stock/corroboration aren't in history, so they're skipped);
  Pick = top `utility` with no view limits except the default cap. A Pick **regrets** when some observed price in
  (d, d + 30] ≤ 0.95 × its price. Baseline = the same rate over every product-day with an own price.
  `trendingDownRegret` = regret over Picks whose `trend < mMed` (null when none).

- [ ] **Step 1: Write the failing tests** on synthetic histories:
  - a product dropping 15% on day 60 and recovering on day 75 is picked on day 60 and doesn't regret;
  - a product falling 2% a week is never picked (the trend fix) while baseline regret for it is high;
  - fewer than 30 days of range → `{ picks: 0, … }` with no NaN.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**; the CLI reads `v2/au/history/*.json` and `v2/au/catalog/*.json` from `DATA_DIR` and prints the
  numbers plus a per-category table.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: backtest (regret vs baseline, trend check)"`.

### Task C7: Deal fields in published prices, and the hourly hot pass

**Files:** Modify `src/model.ts`, `scrapers/v2/merge.ts`, `scrapers/v2/run.ts`, `.github/workflows/sweep.yml`;
Test `tests/merge.test.ts`

**Interfaces:**
- Produces in `PriceEntry`: `deal?: { M: number; mMed: number; trend: number | null; p10: number; p15: number; nW: number;
  recent: number; delta: number; inDeal: boolean; tierDrop: boolean; conf: number; rating: { stars: number; count: number } | null;
  lowestSpan: number | null; why: string; band?: { lo: number; hi: number }; usual: Usual }`.
  Per category in `v2/au/index.json`: `bands` (`priceBands` of current best prices), `banner` (or absent), `ratingMean`.
  `inDeal` = `nextDealState(prev.deal?.inDeal ?? false, …)`, so state carries between runs.
- `--pass hot`: re-reads only products with `inDeal === true` (their shop product pages through the shop's JSON-LD/microdata
  price, and one StaticICE query per model for non-bulk shops), then re-runs merge for them. Cron `'37 * * * *'`.

- [ ] **Step 1: Write the failing tests:** after merge, a product with the clear-drop history has `deal.inDeal === true` and a
  `why` line; the next merge at δ 0.07 keeps it; an ageing product has `inDeal === false` with `trend < mMed`
  published; a product with too little evidence has `inDeal === false` and `usual.kind === 'watching'`; the hot pass
  touches only in-deal products (fake client records URLs).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the derivation after history is appended (`baseline`, `tierDrop` for categories with merit,
  `guards`, `nextDealState`, `whyLine`, `similarBand`, `usualPrice`) and the hot pass.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pipeline: deal fields and hourly hot pass"`.
