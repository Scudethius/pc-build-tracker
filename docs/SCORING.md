# OptiRig quality score (v1 spec)

One number per part, **0–10**, used to sort category lists (highest first). Tap a score to see its breakdown and sources.
The score never includes looks. Colour, RGB, glass and size are shown as **facts** the user can filter on, but OptiRig never says what looks good.

## Inputs and weights

| Factor | Weight | What it measures | Source (all free) |
|---|---|---|---|
| **Reviews** | 35% | How well reviewers and buyers rate it | Expert review scores researched per part and saved with links (e.g. TechSpot, Tom's Hardware, TechPowerUp, Guru3D, KitGuru); plus AU shop star ratings (Umart/MSY publish them in their page data, collected automatically) |
| **Performance in its class** | 25% | How it performs against everything else in the same category | GPU: 1440p relative performance. PSU: SPL tier list tier. SSD: NAND type, DRAM/HMB, sustained-write results. Case: airflow/thermal results from reviews. Cooler: noise-normalised thermal results. Board: VRM quality + features (Wi-Fi, M.2, BIOS Flashback) |
| **Generation standing** | 15% | Is it a step forward or backward vs its predecessor, its successor, and the competitor's equivalent? | Researched per part: % change vs previous gen, vs current competitor equivalent; penalty if a newer, cheaper successor exists |
| **Price vs class** | 15% | Is the AU price fair for what it is? | Live best AU price vs the category's price-per-performance curve (computed from live prices) |
| **Reliability & warranty** | 10% | Will it last, and is it backed? | AU warranty years, known widespread faults, return-rate notes from reviews |

## Where the numbers come from today (automatic, free)

| Category | Performance in its class | Against older, newer and rival parts |
|---|---|---|
| CPU | **Blender Open Data**: % of desktop CPUs it beats | Blender: vs its predecessor and its rival (CPU scores are fair across makers) |
| Graphics card | Our 1440p gaming figure (`perf`) vs the fastest card listed | Blender vs the same maker's predecessor (3D rendering favours NVIDIA, so never across makers); rival on 1440p gaming speed |
| RAM | Specs: speed (DDR5-6000 = full marks), capacity (32 GB = full) | — |
| Motherboard | Specs: Wi-Fi 2.5, M.2 slots (4 = 2.5), BIOS Flashback 2, RAM slots 1, chipset 2 (Z = full, B = half) | — |
| Power supply | Specs: quality tier if known (A = 9, B = 7), else efficiency (Gold = 6.5); +0.5 for ATX 3 with 12V-2x6 | — |
| Case | Specs: fans included (4 = 5), GPU room (400 mm = 2.5), cooler room (175 mm = 2.5) | — |
| Cooler | Specs: rated watts (260 W = 10); else liquid 240 mm = 8.5, 360 mm = 10; air 2 fans = 8, 1 fan = 6.5 | — |
| SSD | Specs: TLC 4 (QLC 1.5), DRAM cache 2.5 (none 1.5), PCIe 4 = 2.5 (5 = 3), 2 TB+ = 1 | — |

- `scrapers/research.ts` reads Blender once a week (one request, in a full price run) and writes `research.json` to the `data` branch. Run the price workflow with **research** ticked to redo it now.
- Each CPU/GPU has a `chip` tag in `data/catalog.json` (its Blender name, predecessor, rival and, once out, successor). A newer, faster successor lowers the score by up to 2.
- Chips with fewer than 10 Blender runs are skipped.
- Spec-based scores are worked out in the browser from `data/catalog.json`, so they need no research run.
- **Still missing:** expert review scores (no free open source; would need a paid or AI research pass) and warranty years. The Reviews factor uses shop star ratings, else the old curated 1–5 rating, marked "Early estimate".
- Tried and dropped: Wikidata (has no entries for individual chips), the SSD tier list on GitHub (unmaintained, covers 1 of our 9 drives), the SPL PSU tier list (downloads turned off by its owner).

## Rules
- **Shop ratings are shrunk toward the average** so 5.0★ from 4 reviews doesn't beat 4.6★ from 900: `adjusted = (10 × 4.2 + n × rating) / (10 + n)`.
- **Missing data doesn't count as zero.** The weight is spread over the factors that do exist, and the part shows a **confidence** level (High = 4–5 factors with ≥3 review sources; Medium; Low).
- **Every researched number keeps its source link and date.** Research is refreshed only when the owner asks (no running cost).
- **Price vs class updates automatically** with each price check; the rest changes only on refresh.
- **Deterministic:** the score is computed by `src/score.ts` from `data/catalog.json` + live prices, with unit tests. No hidden AI judgement at view time.

## How lists work
- Every category starts **empty**: "Choose a graphics card".
- The list shows parts that **fit your bought and chosen parts** by default; a toggle shows the rest greyed out with the reason they don't fit.
- Sort: **Score** (default), Price, Value (score per $100), Name. Filters: price range, in stock, and factual attributes (colour, RGB, glass, size).
- No presets, no pre-filled picks, no "prettiest" labels.
