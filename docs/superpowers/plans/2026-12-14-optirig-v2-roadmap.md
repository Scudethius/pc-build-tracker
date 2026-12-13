# OptiRig v2: roadmap (phases, milestones, measures)

Spec: `docs/superpowers/specs/2026-12-14-optirig-v2-design.md`. Each phase gets its own detailed task plan in this
folder, written when the phase before it gives its inputs. Two are written now: Phase A (pipeline) and Phase C (maths).

## Order and why
```
A  Pipeline + history clock ─┬─> B  Enrichment (specs, scores, shipping) ─┐
                             └─> C  Deal maths (pure, parallel with A/B) ──┼─> D  Site v2 ──> E  Cut-over + ops
                                                       mockups (owner) ────┘
```
- **A first:** price history can't be borrowed (PriceHipster's terms forbid it), so every day the pipeline isn't
  running is a day of history lost. A ships the bulk sweep and history before anything visible changes.
- **C in parallel with A:** pure functions over `src/series.ts`; needs no live data, only fixtures.
- **B after A:** spec tables, families/scores and shipping rules enrich products that A discovered.
- **D last:** it consumes A–C's published files; the owner chooses a look from mockups before D's plan is written.
- **v1 stays live** throughout and is replaced only when D reaches parity (E).

## Milestones and exit measures (all from `npm run health` unless stated)

| Phase | Plan | Done when | Measures |
|---|---|---|---|
| **A** Pipeline | `2026-12-14-phase-a-pipeline.md` | 6-hourly sweep publishes sharded catalogue/prices/history for all 8 hardware categories | ≥ 4 bulk shops live; products per category ≥ 150 (GPU, PSU, case, board), ≥ 60 (others); confirmed cross-shop match ≥ 80% (90% after B); fresh counting price ≥ 95%; scheduled runs firing ≥ 90% over 7 days; 0 failed tests |
| **B** Enrichment | written after A | specs, families/scores, shipping rules filled | compat-critical fields ≥ 95% filled; families scored ≥ 90% (weighted by products); borderline/disputed fields maker-confirmed ≥ 80%; every shop has a shipping rule |
| **C** Deal maths | `2026-12-14-phase-c-deal-maths.md` | `src/stats.ts`, `src/normal.ts`, `src/pick.ts` complete; pipeline writes deal fields | every formula unit- and property-tested; backtest script runs on fixtures; deal fields in `prices/<category>.json` |
| **D** Site v2 | written after owner picks mockups | builder, category, part pages on v2 data | build page parity with v1; first category view < 300 KB; 44 px targets, AA contrast; Pick card in every category with a candidate |
| **E** Cut-over + ops | written with D | v2 replaces v1 at the same address | v1 build imported; alerts on watchlist; backtest regret ≤ 20% and ≤ half baseline once 60 days of history exist; adapter-drift alarms live |

## How the work runs (lessons from v1)
- **General before specific:** adapters and rules, never hand-researching single parts.
- **Agents for breadth, me for design:** parallel agents for per-shop adapters (A5–A8 are independent),
  family research (B) and maker checks (B); fresh reviewer per task (subagent-driven execution).
- **Fixtures are the contract:** every adapter is tested against saved real pages; a live smoke check per category
  catches drift.
- **Measure, don't guess:** each phase ends on its health numbers, not on "looks done".
