# OptiRig v2: roadmap (phases, milestones, measures)

Spec: `docs/superpowers/specs/2026-12-14-optirig-v2-design.md` (revision 2). Each phase has its own detailed task plan
in this folder, written once the phase before it gives its inputs. Written now: Phase A (pipeline) and Phase C (deal maths).

## Order and why
```
A  Pipeline + archive backfill ─┬─> B  Enrichment (specs, scores, shipping) ─┐
                                └─> C  Deal maths (pure; parallel with A/B) ──┼─> D  Site v2 ──> E  Cut-over + ops
                                                          mockups (owner) ────┘
```
- **A first:** every day without the pipeline is price history lost. A also backfills past prices from the Internet
  Archive, so the site has history on day one.
- **C in parallel with A:** pure functions; needs only fixtures.
- **B after A:** spec tables (fit checks), automatic scores and shipping rules enrich what A discovered.
- **D last:** consumes A–C's files; the owner picks a look from mockups before D's plan is written.
- **v1 stays live** until D reaches parity (E).
- **Running the site needs no AI and no manual work** at any phase; AI is only how we build it.

## Milestones and exit measures (from `npm run health` unless stated)

| Phase | Plan | Done when | Measures |
|---|---|---|---|
| **A** Pipeline | `2026-12-14-phase-a-pipeline.md` | 2-hourly sweep publishes catalogue/prices/history for all 8 hardware categories; archive backfill running every hour until done | own `data-v2` branch, one hourly job; ≥ 4 bulk shops live; products per category ≥ 150 (GPU, PSU, case, board), ≥ 60 (others); cross-shop match ≥ 80%; fresh price ≥ 95%; scheduled runs firing ≥ 95% over 7 days; archive coverage reported |
| **B** Enrichment | written after A | specs with automatic status, scores, shipping rules | compat-critical fields ≥ 95% filled, ≥ 60% confirmed; scored products ≥ 90% (weighted by listings); GPU reference table covers every current chip; every shop has a shipping rule; match rate ≥ 90% |
| **C** Deal maths | `2026-12-14-phase-c-deal-maths.md` | Pick maths complete; deal fields published; hourly hot pass | every formula unit- and property-tested; backtest runs on own + archive history |
| **D** Site v2 | written after the owner picks mockups | pre-rendered builder, category and part pages on v2 data | build page parity with v1; every part/category page pre-rendered with structured data; first category view < 300 KB; interactive < 2 s on a mid-range phone; WCAG AA; 44 px targets |
| **E** Cut-over + ops | written with D | v2 replaces v1; free host without GitHub Pages' limits | owner's build imported; track-record page live; Pick regret ≤ 20% and ≤ half baseline; schedule self-re-enable and price-age display live; zero manual or AI steps in daily operation |

## How the work runs
- **General before specific:** adapters and rules, never hand-researching single parts.
- **Agents build, nothing AI runs:** parallel agents write adapters (A5–A8 are independent) and compile the GPU
  reference table once; each task gets a fresh reviewer (subagent-driven execution).
- **Fixtures are the contract:** every adapter is tested against saved real pages (and archived old ones).
- **Measure, don't guess:** each phase ends on its numbers.
