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

## Where the data comes from (automatic, weekly, free)
- **Blender Open Data** (opendata.blender.org): median benchmark results from thousands of real PCs. Used to compare CPUs with their predecessor and rival, and graphics cards with their own predecessor (its GPU test is 3D rendering, which favours NVIDIA, so it is never used to compare different makers).
- **NewMaxx SSD spreadsheet** (public Google Sheet): category, NAND type and DRAM cache for each SSD.
- **AU shop star ratings** (Umart, MSY page data).
- **Specs already in the catalogue** for boards, power supplies, coolers, cases and RAM.
- What each part is compared with is set once in `refs` in `data/catalog.json`. Sites that block automated reading are not used.

## Rules
- **Shop ratings are shrunk toward the average** so 5.0★ from 4 reviews doesn't beat 4.6★ from 900: `adjusted = (10 × 4.2 + n × rating) / (10 + n)`.
- **Missing data doesn't count as zero.** The weight is spread over the factors that do exist, and the part shows a **confidence** level (High = 4–5 factors with ≥3 review sources; Medium; Low).
- **Every number keeps its source link.** Automatic sources refresh weekly on a full price run (free); a failed source keeps last week’s data.
- **Price vs class updates automatically** with each price check; the rest weekly.
- **Deterministic:** the score is computed by `src/score.ts` from `data/catalog.json` + live prices, with unit tests. No hidden AI judgement at view time.

## How lists work
- Every category starts **empty**: "Choose a graphics card".
- The list shows parts that **fit your bought and chosen parts** by default; a toggle shows the rest greyed out with the reason they don't fit.
- Sort: **Score** (default), Price, Value (score per $100), Name. Filters: price range, in stock, and factual attributes (colour, RGB, glass, size).
- No presets, no pre-filled picks, no "prettiest" labels.
