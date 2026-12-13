# Phase C: Deal Maths Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The usual-price display, the similar-performance band, the OptiRig Pick (signals, guards, ranking,
hysteresis), the category banner and the backtest, as pure, exhaustively tested functions, wired into the Phase A
merge so every `prices/<category>.json` entry carries its deal fields.

**Architecture:** `src/stats.ts` (generic statistics) ← `src/normal.ts` (usual price, similar band, tier drop) ←
`src/pick.ts` (constants, guards, deal state, ranking, banner). No I/O anywhere in `src/`. The pipeline computes
build-independent fields; the browser (Phase D) calls `pickOne` with the build's fit check and price range.

**Tech Stack:** TypeScript, Vitest. No dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (section 6)

**Depends on:** Phase A Task A1 (`src/model.ts`, `src/series.ts`) for C1–C6; Phase A Task A10 (merge) for C7.
Picks need family scores (Phase B), so live Picks start after B; everything here is testable before that.

## Global Constraints
- All money in integer cents; ratios as plain numbers (0.08 = 8%).
- Every threshold is an exported constant in `src/pick.ts`, nowhere else.
- Window statistics are time-weighted (`segments` from `src/series.ts`) and skip null days.
- The score used here is price-free (spec 6.5).
- `N_MIN` is the owner's open choice (14 or 30); default it to 14 and change only the constant.

## Review Focus
1. **A product with no history at all, or only null points** (never in stock): every function returns
   "watching"/`null`/not-in-deal; nothing throws or divides by zero. Owned by C2/C4.
2. **A category with fewer than 8 products with a performance index**: no similar band and no tier drop, not a
   regression through 2 points. Owned by C3.
3. **A price that dropped today** must not lower its own baseline: M excludes the last 3 days. Owned by C2.
4. **Ties**: two candidates with identical U always resolve the same way on every machine. Owned by C5.
5. **A glitch price far below every other shop** (a $99 RTX 5090) never becomes a Pick, even after it persists for
   one sweep. Owned by C4 (floor guard) and C5.

## File Structure
| File | Responsibility |
|---|---|
| `src/stats.ts` | `wQuantile`, `median`, `mad`, `theilSen` |
| `src/normal.ts` | `usualPrice`, `dealStats`, `similarBand`, `tierDrop` |
| `src/pick.ts` | constants, `guards`, `qualifies`, `nextDealState`, `confidence`, `utility`, `pickOne`, `banner` |
| `src/model.ts` (modify) | `PriceEntry` gains `bestSince: string` and `deal?: DealFields` |
| `scrapers/v2/merge.ts` (modify) | computes `deal` per product each run |
| `scrapers/backtest.ts` | `npm run backtest` |
| `tests/stats.test.ts`, `tests/normal.test.ts`, `tests/pick.test.ts`, `tests/backtest.test.ts` | tests |

---

### Task C1: Statistics

**Files:** Create `src/stats.ts`; Test `tests/stats.test.ts`

**Interfaces:**
- Produces:
  - `wQuantile(segs: { value: number; weight: number }[], q: number): number`: the smallest value v such that the
    total weight of values ≤ v is ≥ q × total weight (lower weighted quantile, no interpolation). Throws on empty input.
  - `median(xs: number[]): number` (mean of the middle two for even length), `mad(xs: number[]): number` (median of
    |x − median|).
  - `theilSen(xs: number[], ys: number[]): { a: number; b: number }`: b = median of (yⱼ − yᵢ)/(xⱼ − xᵢ) over pairs
    with xᵢ ≠ xⱼ; a = median of (yᵢ − b·xᵢ).

- [ ] **Step 1: Write the failing tests:**
  - `wQuantile([{value:100,weight:1},{value:200,weight:3}], 0.25) === 100`, `(…, 0.5) === 200`, `(…, 0.1) === 100`,
    `(…, 1) === 200`; order of input segments doesn't matter (shuffle and repeat).
  - `median([3,1,2]) === 2`, `median([4,1,3,2]) === 2.5`, `mad([1,2,3,4,100]) === 1`.
  - `theilSen` on x = 0…9, y = 2x + 1, plus outlier (10, 100) → `b === 2`, `a === 1`.
  - Property: for random segments, `wQuantile` is non-decreasing in q (q = 0, 0.1, …, 1).
- [ ] **Step 2: Run** `npx vitest run tests/stats.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/stats.ts`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: time-weighted quantiles, MAD, Theil-Sen"`.

### Task C2: Usual price and deal statistics

**Files:** Create `src/normal.ts`; Test `tests/normal.test.ts`

**Interfaces:**
- Consumes: `segments`, `observedDays` (A1); `wQuantile` (C1).
- Produces:
  - `type Usual = { kind: 'usual'; p25: number; p75: number; below: number } | { kind: 'seen'; min: number; max: number; days: number } | { kind: 'watching'; sinceDay: number } | null`
    where `below` = share of time-weight priced strictly below today's price.
  - `usualPrice(s: Series, today: number): Usual`: window `[today − 89, today + 1)`; n ≥ 21 → `usual`;
    7 ≤ n < 21 → `seen`; 1 ≤ n < 7 → `watching` (first non-null day); no price ever → `null`.
  - `interface DealStats { B: number | null; M: number; p10: number; p15: number; n: number; delta: number; lowestSpan: number | null }`
  - `dealStats(s: Series, today: number): DealStats | null`: baseline window `[today − 90, today − 2)` (days t−90 … t−3);
    `null` when n = 0. `B` = value of the series' last point (null if the last point is null). `delta = B === null ? 0 : max(0, 1 − B/M)`.
    `lowestSpan` = days from the first observed day in the baseline window to today when B < every value in that
    window, else `null`.

- [ ] **Step 1: Write the failing tests** (today = 100):
  - Clear drop: `dealStats([[10,10000],[98,8800]], 100)` → `M === 10000`, `p10 === 10000`, `n === 88`, `B === 8800`,
    `delta ≈ 0.12`, `lowestSpan === 90`.
  - Today's drop excluded from its baseline: same result with an extra point `[99, 8700]` changes `B` to 8700 but
    `M` stays 10000.
  - Volatile part: `[[10,10000],[40,8500],[67,10000],[98,9000]]` → `M === 10000`, `p10 === 8500`, `B === 9000`
    (δ = 0.10 but B > P10: used by C4's "both needed" test).
  - Never priced: `dealStats([[5,null]], 100) === null`; `usualPrice([], 100) === null`.
  - `usualPrice` kinds: 30 observed days → `usual` with p25/p75 from hand-computed segments; 10 days → `seen` with
    min/max; 3 days → `watching` with `sinceDay`.
- [ ] **Step 2: Run** `npx vitest run tests/normal.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `usualPrice` and `dealStats`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: usual price and deal statistics"`.

### Task C3: Similar-performance band and tier drop

**Files:** Modify `src/normal.ts`; Test `tests/normal.test.ts`

**Interfaces:**
- Produces:
  - `similarBand(points: { merit: number; cents: number }[], merit: number): { e: number; lo: number; hi: number } | null`:
    `null` with fewer than 8 points or merit ≤ 0. Fit `theilSen(log merit, log cents)`; residual spread
    `s = 1.4826 × mad(residuals)`; `e = exp(a + b·log merit)`; `lo = e·exp(−0.674 s)`; `hi = e·exp(0.674 s)`; all rounded to cents.
  - `tierDrop(merit: number, B: number, peers: { merit: number; M: number }[]): boolean`: lower tier = peers with
    merit in `[0.70·merit, 0.90·merit]` (10–30% lower); needs ≥ 3 such peers; true when `B ≤ 1.05 × median(their M)`.

- [ ] **Step 1: Write the failing tests:**
  - Exact line: merit 1…10, cents = 100·merit → for merit 5: `e === 500`, `lo === 500`, `hi === 500`.
  - Robustness: add one point (merit 5, cents 5000) → `e` for merit 5 stays within 1% of 500.
  - 7 points → `null`.
  - `tierDrop(100, 760, [{merit:80,M:800},{merit:75,M:780},{merit:85,M:820},{merit:50,M:400}]) === true` (median 800,
    1.05 × 800 = 840 ≥ 760); same with B = 900 → false; with only 2 lower-tier peers → false.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "core: similar-performance band and tier drop"`.

### Task C4: Constants, guards, qualification and deal state

**Files:** Create `src/pick.ts`; Test `tests/pick.test.ts`

**Interfaces:**
- Produces constants (exact values from spec 6.3):
  `DELTA_MIN = 0.08`, `DELTA_MIN_TIER = 0.04`, `EXIT_GAP = 0.02`, `ENTRY_PCT = 'p10'`, `EXIT_PCT = 'p15'`,
  `FLOOR = 0.5`, `CORROB_PCT = 0.05`, `HOLD_HOURS = 5`, `SCORE_MIN = 6.0`, `SCORE_PCTL = 0.40`, `N_MIN = 14`,
  `BANNER_SHARE = 0.30`, `BANNER_MIN = 5`.
- Produces:
  - `interface GuardInput { entry: PriceEntry; M: number; now: Date; score: number | null; categoryScoreP40: number }`
  - `guards(g: GuardInput): { stock: boolean; corroborated: boolean; floor: boolean; score: boolean; ok: boolean }`:
    stock: the cheapest counting offer has `inStock === true`, or another counting offer within `CORROB_PCT` of it
    does. corroborated: ≥ 2 shops with counting offers ≤ (1 + CORROB_PCT)·B, or `now − bestSince ≥ HOLD_HOURS`.
    floor: B ≥ FLOOR·M **and**, with ≥ 2 other counting offers, B ≥ FLOOR × median(their prices). score: non-null,
    ≥ SCORE_MIN and ≥ categoryScoreP40. (Used/bundle listings never count, per Phase A, so they need no guard here.)
  - `qualifies(st: DealStats, tier: boolean, nMin = N_MIN): boolean`: `st.B !== null && st.n >= nMin &&
    st.B <= st.p10 && st.delta >= (tier ? DELTA_MIN_TIER : DELTA_MIN)`.
  - `nextDealState(prev: boolean, st: DealStats, tier: boolean, guardsOk: boolean, nMin = N_MIN): boolean`: enter when
    `qualifies && guardsOk`; stay when `prev && guardsOk && st.n >= nMin && st.B <= st.p15 && st.delta >= (entry threshold − EXIT_GAP)`.

- [ ] **Step 1: Write the failing tests** (use C2's series):
  - Clear drop qualifies; the volatile part (δ 0.10, B > P10) does **not**; a 1-cent dip on a flat series does not.
  - n = 13 with a 20% drop → false at `N_MIN = 14`; n = 14 → true.
  - Tier: δ = 0.05 with B ≤ P10 → false without tier, true with tier.
  - Hysteresis: in deal at δ 0.09 → next run δ 0.07, B ≤ P15 → stays; δ 0.05 → leaves; not in deal at δ 0.07 → doesn't enter.
  - Guards: glitch: B = 9900 cents for an item with M = 300000 → `floor === false`; one shop, `bestSince` 2 h ago →
    `corroborated === false`; 6 h ago → true; second shop within 5% → true at 0 h. Out-of-stock cheapest offer with
    no in-stock offer within 5% → `stock === false`. Score 5.9 → false; score null → false.
- [ ] **Step 2: Run** `npx vitest run tests/pick.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; add `bestSince: string` to `PriceEntry` in `src/model.ts` and set it in Phase A's merge
  (time when `bestCents` first took its current value; unchanged while it holds).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: guards, qualification and hysteresis"`.

### Task C5: Ranking, one Pick per slot, banner

**Files:** Modify `src/pick.ts`; Test `tests/pick.test.ts`

**Interfaces:**
- Produces:
  - `confidence(n: number): number`: n < 30 → 0.7; 30 ≤ n < 60 → 0.85; n ≥ 60 → 1.0.
  - `interface Candidate { id: string; score: number; delta: number; n: number; inDeal: boolean; landedCents: number }`
  - `utility(c: Candidate): number`: `(c.score / 10) × c.delta × confidence(c.n)`.
  - `pickOne(cands: Candidate[], fits: (id: string) => boolean, range?: { min?: number; max?: number }): Candidate | null`:
    only `inDeal`, `fits(id)` and landed price inside the range; order by utility desc, then score desc, then
    landedCents asc, then id asc; first or `null`.
  - `banner(cands: { inDeal: boolean; n: number }[], nMin = N_MIN): { inDeal: number; eligible: number } | null`:
    eligible = n ≥ nMin; returns when eligible ≥ BANNER_MIN and inDeal / eligible ≥ BANNER_SHARE.
  - `whyLine(st: DealStats, shopsInStock: number, tier: string | null): string`: e.g.
    `"18% below its usual $640 · lowest in 74 days · 3 shops in stock"`; the tier part reads
    `"costs what a <tier> usually costs"`; parts with nothing to say are left out.

- [ ] **Step 1: Write the failing tests:**
  - `utility({score:8, delta:0.2, n:60,…}) === 0.16`; with n = 30 → 0.136; with n = 20 → 0.112.
  - `pickOne`: a higher-U candidate that doesn't fit loses to the next; a candidate outside `range.max` is skipped;
    two candidates with equal U and score → lower landedCents wins; fully equal → id 'a' beats 'b'; no inDeal → null.
  - Property (guards passing): lowering `delta` never raises `utility`; raising `n` never lowers it.
  - `banner` with 10 eligible, 3 in deal → `{inDeal:3, eligible:10}`; 2 in deal → null; 4 eligible all in deal → null.
  - `whyLine` for the clear-drop stats with 3 shops → `"12% below its usual $100 · lowest in 90 days · 3 shops in stock"`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: ranking, banner, why line"`.

### Task C6: Backtest

**Files:** Create `scrapers/backtest.ts`; Modify `package.json` (`"backtest": "tsx scrapers/backtest.ts"`);
Test `tests/backtest.test.ts`

**Interfaces:**
- Produces: `backtest(h: Record<string, Series>, meta: Record<string, { category: string; score: number }>, from: number, to: number):
  { picks: number; regret: number; baselineRegret: number; medianSaving: number }`.
  For each day d in [from, to − 30]: per category, the top-utility product among those with
  `qualifies(dealStats(series ≤ d), false)` and the floor/score guards (stock/corroboration aren't recorded in
  history, so they're skipped here). A Pick **regrets** when the minimum price in days (d, d + 30] ≤ 0.95 × its price.
  Baseline = the same regret rate over every product-day with a price (deterministic, all of them, not a random sample).
  `medianSaving` = median of the Picks' δ.

- [ ] **Step 1: Write the failing tests** on synthetic histories:
  - A product that drops 15% on day 60 and returns to normal on day 75 → it's picked on day 60 and doesn't regret.
  - A product falling 3% every 10 days → baseline regret high; any pick of it regrets.
  - Fewer than 30 days after `from` → `{picks: 0, …}` with no NaN.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**; the CLI reads `v2/history/*.json` and `v2/catalog/*.json` from `DATA_DIR` and prints the
  four numbers plus a per-category breakdown.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pick: backtest (regret vs baseline)"`.

### Task C7: Deal fields in the published prices

**Files:** Modify `src/model.ts`, `scrapers/v2/merge.ts`; Test `tests/merge.test.ts`

**Interfaces:**
- Produces in `PriceEntry`: `deal?: { M: number; p10: number; p15: number; n: number; delta: number; inDeal: boolean;
  tierDrop: boolean; conf: number; lowestSpan: number | null; why: string; band?: { lo: number; hi: number } }`,
  and per category in `v2/index.json`: `banner` (or absent) and `scoreP40`.
  `inDeal` comes from `nextDealState(prev.deal?.inDeal ?? false, …)`, so state carries between runs.

- [ ] **Step 1: Write the failing tests:** a product whose fixture history gives the clear drop gets `deal.inDeal === true`
  after merge (with a score supplied through a test families map); the next merge with δ 0.07 keeps it; a product
  with no score has `inDeal === false` but its `M`/`n` are still published (they drive the "usually" display).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the derivation in `merge.ts` after history is appended: `dealStats`, `tierDrop` (gpu/cpu
  only, peers from the same category's current deal stats and merit), `guards`, `nextDealState`, `whyLine`, `similarBand`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "pipeline: publish deal fields"`.
