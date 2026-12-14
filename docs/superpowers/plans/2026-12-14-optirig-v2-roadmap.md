# OptiRig v2: roadmap (phases, milestones, measures)

Spec: `docs/superpowers/specs/2026-12-14-optirig-v2-design.md`. The goal every phase serves: **PCPartPicker's function
(a build skeleton filled slot by slot, only fitting parts offered, rich filters, every shop's price), done better**
(usual price on every part, one honest OptiRig Pick per view, history from day one, a calmer look, no AI and no manual
work to run). Plans written: A, B, C, D1. D2 (the look) is written after the owner picks a mockup; E with D2.

## Order and why
```
A  Pipeline + identity + archive ──> B  Specs, fit, score, shipping ──┐
        └──────────────> C  Deal maths (pure; C1–C6 parallel with A/B) ┼─> D1 Site function ─> D2 Look ─> E Cut-over
                                                                        mockups (owner) ─────┘
```
- **A first:** every day without the pipeline is price history lost; the archive backfill gives history on day one.
  A reads a product page once wherever a shop's list page lacks a part number (PC Case Gear, Mwave), so every bulk
  shop joins products, and it keeps each page's spec table for B.
- **B after A:** turns A's saved spec tables into facts with a status, then fit verdicts, scores and landed prices.
- **C alongside:** C1–C6 are pure maths on fixtures; C7 (deal fields in the pipeline) needs A's merge.
- **D1 after B and C:** the PCPartPicker core (builder, filters, sorts, fit, search, part pages, Pick) on plain
  accessible markup, testable without a chosen look.
- **D2:** the owner picks a mockup; D2 styles D1 and reaches parity with v1's build page.
- **v1 stays live** until E. **Running the site needs no AI and no manual work** at any phase.

## Milestones and exit measures (from `npm run health` unless stated)

| Phase | Plan | Done when | Measures |
|---|---|---|---|
| **A** Pipeline | `2026-12-14-phase-a-pipeline.md` | hourly job publishes catalogue/prices/history to `data-v2` for all 10 categories; product-page identity filled; archive backfill running | ≥ 4 bulk shops joining products; products per category ≥ 150 (GPU, PSU, case, board), ≥ 60 (others); cross-shop match ≥ 80%; best offer ≤ 2 h for ≥ 95% of products (≤ 6 h StaticICE-only); scheduled runs firing ≥ 95% over 7 days; archive coverage reported |
| **B** Enrichment | `2026-12-14-phase-b-enrichment.md` | specs with status, fit verdicts, scores, landed prices | fit-critical fields ≥ 95% filled, ≥ 60% confirmed; scored ≥ 90% (by listings); GPU table covers every current chip; every shop has a shipping rule; match ≥ 90% |
| **C** Deal maths | `2026-12-14-phase-c-deal-maths.md` | Pick maths complete; deal fields published; hourly hot pass | every formula unit- and property-tested; backtest runs on own + archive history |
| **D1** Site function | `2026-12-14-phase-d1-site-function.md` | a full PC can be built from empty slots using only fitting parts, filters, search and part pages | every part/category page pre-rendered with structured data; filter + sort < 50 ms on 1,500 products; first category view < 300 KB; WCAG AA; 44 px targets |
| **D2** Look | written after the owner picks a mockup | D1 styled within BRAND.md; v1 build-page parity | interactive < 2 s on a mid-range phone; owner sign-off |
| **E** Cut-over + ops | written with D2 | v2 replaces v1 on a free host without GitHub Pages' limits | owner's build imported; Pick regret ≤ 20% and ≤ half baseline; track-record page live once real Picks exist; zero manual or AI steps in daily operation |

## How the work runs
- **General before specific:** adapters and rules, never hand-researching single parts.
- **Agents build, nothing AI runs:** parallel agents write adapters (A5–A8 are independent) and compile the GPU
  reference table once; each task gets a fresh reviewer (subagent-driven execution).
- **Fixtures are the contract:** every adapter is tested against saved real pages (`docs/research/phase1/`).
- **Measure, don't guess:** each phase ends on its numbers.
