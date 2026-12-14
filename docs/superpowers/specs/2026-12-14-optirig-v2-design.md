# OptiRig v2: design

Status: revision 2 (2026-12-15) for the owner's approval. Nothing here is built yet.
Revision 2 changes: no AI in day-to-day running; Pick follows the shopper's view; history backfilled from public
archives; trend-aware deal maths; fully automatic scoring, matching and fit confirmation; pre-rendered pages for search.

## 1. Intent

OptiRig helps anyone **buy the best possible PC parts at the best possible prices**, starting in Australia. It does
what PCPartPicker does well (a build skeleton you fill slot by slot, only compatible parts offered, many filters) with
more features, a better look and easier use, built to the standard of the most-used parts site in the world.

Its signature feature is the **OptiRig Pick**: one highlighted "special find" among the parts the shopper is looking
at, the part that is unusually cheap *right now* judged against its own price history and price trend, not against
a whole-build budget. Many buyers don't know what a part normally costs; OptiRig shows it for every part
("usually $X–$Y") and says plainly when today's price is a real deal.

The owner is the key stakeholder and approves changes.

### Goals
- A general builder: any platform, any part; every trusted shop's catalogue, not a hand-picked list.
- Every part shows its best trusted price (with shipping or local pickup) and its usual price range from day one.
- One OptiRig Pick per view, explained in one line, backed by explicit, tested, automatic conditions.
- PCPartPicker-grade filters and popular sorts; one-tap price bands; an optional price range.
- Prices at most ~2 hours old (Pick prices ~1 hour), with the age shown.
- Found by search engines: every part and category has its own real page.
- Runs itself: **no AI and no manual work in day-to-day operation**. AI is a development tool only.

### Non-goals (for now)
- AI anywhere in the running site or pipeline (owner's rule, 2026-12-15).
- Accounts, logins, a server or database. Builds live in the browser and travel as links.
- Countries other than Australia at launch (the data model is ready for them).
- Making money: ads never; commission links possibly later (owner, 2026-12-15), out of scope until the site is built.
- A paid domain: a free address until the site is finished (owner, 2026-12-15).

### Anti-goals (failure even if it "works")
- A Pick that isn't a real deal: an inflated "was" price, a glitch, a wrong match, or a part that's simply ageing
  down in price.
- A Pick far outside what the shopper is looking at (a $3,000 card for someone browsing $500 cards).
- Saying "fits" when the facts weren't confirmed.
- Any judgement about looks. Colour, RGB, glass and size are facts and filters only.
- PCPartPicker's data or branding. We emulate the function, not the content.
- Rankings influenced by which shop sells it (stays true if commission links ever arrive).

## 2. Constraints
- $0 running cost: static site; scheduled GitHub Actions on the public repo; v2 data on the `data-v2` branch.
- Trusted shops only (data/retailers.json); Amazon only when sold by Amazon AU.
- Polite collection: honest User-Agent, one request at a time per host, ≥ 1.5 s gap, robots.txt obeyed including
  `Crawl-delay`. CAPTCHA solving and bot-detection evasion stay out.
- Data used only from sources whose terms allow it (PriceHipster excluded; Internet Archive used through its public API).
- Every number on screen traceable to a source and a time.

## 3. Approaches considered

| | A. Extend today's per-part search | B. Bulk catalogue pipeline (chosen) | C. Hand-curated catalogue + bulk prices |
|---|---|---|---|
| How | StaticICE, one search per hand-added part | Read whole shop categories; identity by maker part number and barcode; specs from shop spec tables | Curate parts by hand, fetch prices in bulk |
| Scale | ~12 requests/part/day | Requests per *page of 20–500 products* | Prices scale; parts don't |
| Owner effort | High | None after adapters exist | High |
| Risk | Misses new parts | Shop HTML changes (fixtures + drift alarms) | Stale, biased catalogue |

B is the only one that makes a general builder possible. Shop load also stays flat however many people use the
site: visitors read our static files, never the shops.

Site delivery, considered: (1) single-page app (today) — invisible to search engines; (2) **pre-rendered static pages
plus light interactivity (chosen)** — every part/category is a real page, still free to host; (3) server-rendered —
needs a server. Hosting: GitHub Pages while building; before public launch move to a free host without GitHub
Pages' 100 GB/month soft limit and commercial-use clause (Cloudflare Pages free: unlimited bandwidth, 500
deploys/month, 20,000 files). The build is host-agnostic either way.

## 4. Architecture (macro)

Three layers, one direction of dependency (`core` ← `pipeline`, `core` ← `web`). `core` has no I/O and no DOM, so
every rule and formula runs identically in the pipeline, the page generator, the browser and tests.

```
src/       core: model, series, stats, identity, compat, pricing, score, normal, pick (pure TypeScript)
scrapers/  pipeline: sources (one adapter per shop + archive) → identity → specs → merge → derive → publish
site/      web: page generator (static HTML per part/category) + small browser modules (builder, filters, Pick)
```
Folder names stay as today to avoid churn.

### 4.1 Module boundaries (each replaceable on its own)
- `src/model.ts`: types only. `src/series.ts`: day index, change points, archive points, window views.
- `src/stats.ts`: time-weighted quantiles, median/MAD, Theil–Sen. `src/identity.ts`: MPN/GTIN, union-find.
- `src/normal.ts`: usual price, trend baseline, similar-performance band. `src/pick.ts`: signals, guards, ranking, scope.
- `src/optiscore.ts`: automatic OptiRig score (6.5). `src/specs.ts`: spec dictionary and status (5.2). `src/fit.ts`: fit
  verdict (6.4) over v1's existing rules in `src/compat.ts`. `src/filters.ts`, `src/view.ts`, `src/buildcodec.ts`: the site's view logic.
- `scrapers/sources/<shop>.ts`: one `Source` each (4.2). `scrapers/sources/archive.ts`: Wayback backfill.
- `scrapers/v2/{merge,publish,run}.ts`. `site/gen/`: page generator; `site/v2/`: browser modules.

### 4.2 Source adapter contract
```ts
interface Source {
  id: string; host: string;
  categories: { category: Category; url: string }[];
  pageUrls(first: string, firstPageHtml: string): string[];
  parseListing(body: string, category: Category, seenAt: string): Listing[];
}
```
An adapter is ~50–150 lines, owns nothing global and is tested against saved real pages. The same parser reads
archived copies of the page (section 8), so backfill costs no extra parsing code.

## 5. Data model

### 5.1 Product identity (automatic)
Product id = `brand-slug + normalised MPN` (brand slug = lower-case letters and digits only, so "Cooler Master" and
"CoolerMaster" match). A product is created **only from a maker part number**, so its id never changes; barcodes and
shop codes only attach to it. Keys: normalised MPN, GTIN (check digit verified), shop SKU, joined by
union-find, so shops that show only a barcode (Mwave, JB Hi-Fi) join shops that show only a part number (PCCG, Umart)
through shops that show both (Centre Com, JW). Bundles, combos, open-box and refurbished listings never join.
A group with two different MPNs of one brand is a **conflict**: kept as separate products automatically, counted in
health. Listings without a part number or barcode are left out (counted as "unmatched %"); StaticICE rows matched only
by title words are shown as "listed as …" and never count toward prices. No manual or AI review queue.

**Model grouping** (automatic): a `modelKey` = brand + model words with capacity, colour and edition words removed;
GPUs group by chip ("RTX 5070") with partner versions inside. Lists show one row per model ("RTX 5070 · 14 versions
from $899") that expands to versions.

### 5.2 Specs with provenance (per field)
`specs[field] = { value, sources: { shop, value }[], status: 'confirmed' | 'single' | 'disputed' }`.
Shop spec tables are parsed per category with a synonym dictionary and unit parsers; values outside physical ranges
are rejected (e.g. GPU length 100–450 mm). Status is automatic:
- **confirmed**: ≥ 2 independent shops agree (numbers within 2 mm / 2%; enums exact), or a maker data file says so;
- **single**: one source;
- **disputed**: sources disagree → the **conservative** value is used for fit checks (longest GPU, tallest cooler,
  smallest clearance) and the part page says "sources disagree".

### 5.3 Published data
On its own orphan branch `data-v2` (v1 keeps `data`, so the two jobs never overwrite each other), under `au/`, and
copied into the site at each build:
- `catalog/<category>.json`: products, specs, score inputs. `prices/<category>.json`: offers, best price, usual range,
  deal fields. `history/<category>.json`: own change points + archive points. `index.json`: counts, freshness, health. `live/<category>.json`: compact current prices the browser fetches. `state.json` and
  `pages/<shop>.json`: pipeline state and the product-page cache (never loaded by the site).
- Money as integer cents; one currency per region (in `index.json`); days are local calendar days of the region.

## 6. The maths

Notation for product *p* on day *t*: B = best price today (6.0); n_W = observed days in window W; Pₖ = time-weighted
k-th percentile. Every threshold is a named constant in `src/pick.ts`; values are starting points, changed only
from the backtest (6.7).

### 6.0 Price series
- **Item price** drives every statistic. **Landed price** (item + shipping, or 0 with local pickup) decides which offer a
  buyer is sent to and the build total. Shipping comes from each shop's published policy, labelled "est.".
- An offer **counts** when: confirmed match; fresh (shop read ≤ 30 h ago, or a StaticICE row updated today/yesterday);
  not known out of stock; not used/bundle.
- B = min item price over counting offers. Own observations are stored as change points `[day, cents | null]`. A price
  holds until the next point, **at most 2 days**: if the pipeline misses runs, a `null` is inserted after 2 days so an
  outage can't be counted as days of observed price.
- **Archive points** `[day, cents]` (section 8) are separate single-day observations (weight 1 day each, ignored on days
  we observed ourselves). They extend history back up to 2 years for parts the Internet Archive captured.

### 6.1 Usual price (shown on every part)
- **n₉₀ ≥ 21:** "Usually $P25–$P75 (last 90 days)", plus where today sits.
- else **n₃₆₅ ≥ 5:** "Seen $min–$max over the past year (k price checks)".
- else "Watching since <date>". Never a made-up range.

### 6.2 Trend-aware baseline (the core of "is this a deal?")
Problem it solves: most parts slowly get cheaper over their life, so against a plain past median an ageing part looks
like a "deal" every week.
- Window W = days [t−90, t−3] (today and the 2 days before are excluded so a fresh drop can't lower its own baseline). If n_W < N_MIN,
  W extends to [t−365, t−3] (archive points make this useful from day one).
- **M_med** = time-weighted median over W.
- **Trend T**: Theil–Sen fit of log(price) against day over weekly medians in W (≤ 52 points, so it's fast for 10,000+
  products); needs ≥ 4 weekly points spanning ≥ 21 days, else no trend. T = the fitted price for today.
- **Baseline M = min(M_med, T)**: a deal must beat both the usual price *and* where the price was heading anyway. A rising
  trend never raises the bar (a rising part can't be a deal unless it also beats P10).
- δ = max(0, 1 − B/M).

### 6.3 "Parts with similar performance usually cost $X–$Y" (GPUs, CPUs, SSDs)
- Merit = one performance index per category (6.5). Fit log(price) = a + b·log(merit) by Theil–Sen over the category
  (prices = each product's M_med where known, else B); s = 1.4826·MAD of residuals; band = E·e^(±0.674 s).
- Labelled as a fact about *similar parts*, never "usual" for this part. Powers the Value sort.

### 6.4 Compatibility (automatic)
Data-driven rules (socket, memory type, form factor, clearances, power, connectors, BIOS), each reporting the status of
the fields it read:
- **Fits**: every field read is *confirmed* (5.2). **Likely fits**: rule passes, some field is *single* — shown,
  labelled (owner's decision, 2026-12-14). **Unknown**: a needed field is missing — shown last, greyed, with what's
  missing. **Won't fit**: hidden by default (a toggle shows them with the reason). Disputed fields use conservative
  values, so a disputed fit errs toward "won't fit", never toward a false "fits".

### 6.5 OptiRig score (automatic, price-free)
A 0–10 "how good is the part" figure for display and sorting. It is **not** a Pick input (6.6), so budget parts aren't
penalised in the Pick. Factors, each 0–10, weighted mean over the factors available (weights renormalised), with the
available factors shown:
- **Performance in class (0.5):** percentile of merit within the category. Merit sources, all fetched automatically
  except one small reference table:
  CPU → Blender Open Data (weekly); SSD → NewMaxx sheet (weekly); RAM → derived from speed and CAS latency
  (first-word latency 2000·CL/MT ns, and bandwidth); GPU → `data/perf-gpu.json`, a reference table of relative gaming
  performance per chip compiled during development from cited reviews (~40 chips). It changes only when a new chip
  launches (a few times a year: development work, not daily operation). Until a new chip is added, its cards show
  "not rated yet" for performance. Blender GPU data is not used for gaming merit (it measures 3D rendering and
  skews by vendor).
- **Buyer rating (0.35):** only where shops publish product ratings (Centre Com's pages do; Umart's and MSY's don't,
  phase-1 check), so many parts will have none and the score uses the other factors. Bayesian average over all shops' ratings: R = (C·m + Σ starsᵢ·countᵢ)/(C + Σ countᵢ), with
  C = 20 reviews and m = the category's mean, so 3 glowing reviews don't beat 300 good ones.
- **Generation (0.15):** CPUs/GPUs: current generation 10, minus 2.5 per generation older (floor 0), from the reference
  tables.
SCORING.md's hand-researched factors (expert reviews, reliability) and its price factor are retired.

### 6.6 OptiRig Pick
**Signal: a real price drop.** Qualifies when all hold:
- δ ≥ 0.08 (meaningful) **and** B ≤ P10 of W (unusual for this product). Both: 8% alone fires on parts that routinely
  swing ±10%; P10 alone fires on a 1-cent dip of a flat-priced part.
- Evidence: n_W ≥ N_MIN = 14 observed days (archive points count) **and** our own checks held a price on ≥ 3 of the last 7 days (a price we saw
  counts for at most 2 more days, 6.0).
  With backfill, popular parts can qualify a few days after launch; others show "Watching since …" until they have
  the evidence. There is no fixed waiting period.
- Labels: "lowest we've seen in N days" when B < every observed price in W (N = observed span, never overstated).

**Deferred: tier-drop booster** (a lower δ threshold when a part costs what the tier below usually costs). It needs
Phase B's performance data and adds a second threshold path; revisit after the first backtest.

**Guards** (all must pass):
1. **Stock:** some counting offer within 5% of B is confirmed in stock (`unknown` stock doesn't count).
2. **Not a glitch:** the price held ≥ 5 h across sweeps, or ≥ 2 shops have counting offers within 5% of it.
3. **Floor:** B ≥ 0.5·M **and**, with ≥ 2 other counting offers, B ≥ 0.5 × their median (bigger drops are almost
   always errors; logged, not shown).
4. **Reputation:** Bayesian buyer rating ≥ 3.5/5 when the part has ≥ 10 reviews (parts with fewer aren't blocked).
5. **In view** (computed in the browser, 6.6 "Scope"): fits the build (anything but "won't fit") and is inside the view.

**Scope: one Pick per view, always relevant** (owner's choice, 2026-12-15, "follows filters"):
- The Pick is chosen from the parts the shopper is looking at: their filters, price range or price band, and fit.
- Category pages offer one-tap **price bands** from the category's item-price quartiles (bands, price range and the cap all use item price; landed price only breaks ties and totals builds): Budget · Mainstream ·
  Performance · Enthusiast (edges recomputed each sweep).
- With no price limit and no model-defining filter (chipset/series), the Pick skips the Enthusiast band and says so:
  "Best deal up to $1,150 · see Enthusiast deals". A shopper browsing $500 cards is never shown a $3,000 Pick by
  default, and someone filtering to RTX 5090s gets the best 5090 deal.

**Ranking:** U = δ · c. c = confidence from evidence: n_W 14–29 → 0.7, 30–59 → 0.85, ≥ 60 → 1.0. Reputation is a guard
(above), not a multiplier. Ties → larger δ, then higher Bayesian rating, then lower landed price, then id
(deterministic on every device). No candidate → "No special find in this view right now".

**Stability:** a product enters deal state when it qualifies and stays while δ ≥ 0.06, B ≤ P15 and
guards 1–4 pass (like a thermostat, so it doesn't flicker). State lives in the published data, so shared links and new
devices see the same Pick.

**Category banner:** when ≥ 5 products and ≥ 30% of a category's eligible products are in deal state: "Memory: 4 in 10
kits are below their usual price right now."

**Why line**, from the facts that fired: "18% below its usual $640 · lowest we've seen in 74 days · 3 shops in stock".

### 6.7 Validation and public track record
- Unit tests per statistic, signal, guard, label, scope rule and tie rule; property tests where guards pass (lowering
  B never lowers U; percentiles monotonic; an outage never adds observed days).
- **Backtest** (`npm run backtest`, on own + archive history): replay each past day, take each category's top Pick
  (build-independent guards), and measure **regret** (share of Picks undercut by ≥ 5% within 30 days) against the
  baseline (the same rate over all product-days). Target: Pick regret ≤ 20% and ≤ half the baseline. Also reported:
  median saving, and regret for parts on a downward trend (checks the trend fix).
- **Track record page** on the site, updated each week from the same numbers: "Our Picks were beaten within 30 days
  X% of the time (Y% for a random part)". Trust is earned in public.

## 7. Site
- **Build page:** the skeleton (CPU, cooler, board, memory, storage ×n, GPU, case, PSU, fans ×n, OS), each empty slot
  "Choose a …"; totals with shipping or pickup; fit summary; share link (build encoded in the URL).
- **Category page** (pre-rendered, then interactive): the Pick card on top, highlighted; price-band chips; filters
  (PCPartPicker-grade per category: maker, chipset, memory, length, wattage, colour, RGB, …); sorts:
  **Best match (default), Price, Deal (% below usual), Value (merit per $), OptiRig score, Rating, Name**; rows grouped
  by model; each row: best price, "usually $X–$Y" bar, fit badge.
- **Part page** (pre-rendered): offers per shop with stock and price age, price history with the usual band and
  archive points marked, specs with status, score breakdown, similar-performance band. Structured data (Product +
  AggregateOffer) so search results show price and stock.
- **Search:** a search box on every page over every part (a small index file searched in the browser).
- **Builds:** several items in storage and fan slots; several saved builds in the browser; a part that is no longer
  listed stays in the build marked "No longer listed".
- **Location:** the shopper picks their state/city once; pickup and shipping follow (replaces hard-coded Brisbane).
- Look: reworked within BRAND.md (calm, dark, mobile-first, one primary action per view); mockups for the owner to
  choose before the site plan is written. Accessibility: WCAG AA, 44 px targets. Performance: first category view
  < 300 KB, interactive < 2 s on a mid-range phone.

## 8. Data sources, schedule and budget

Evidence: phase 1 reports (`docs/research/phase1/`) and fixtures, 2026-12-14.

| Source | Verdict | Whole-category read | Identity on listing | Identity on product page | Notes |
|---|---|---|---|---|---|
| PC Case Gear | bulk | sub-category with `per_page=500`; ~60 req whole catalogue | shop id | MPN, SKU (microdata), spec table | crawl-delay 10 s; sitemap 6.3k with lastmod |
| Umart | bulk | `?page=N`, 20/page | SKU, MPN in name | MPN, SKU, rating (JSON-LD) | `pagesize` disallowed |
| MSY | bulk | same platform as Umart | same | same | own prices |
| Computer Alliance | bulk | `per_page=100` | **MPN** | MPN + spec attributes | old 403 gone |
| Mwave | bulk | Shopify `products.json?limit=250` | SKU, vendor | **GTIN**; MPN as text | 429 ~1 in 3: backoff |
| Centre Com | product pages | page 1 only (robots) | – | **MPN + GTIN**, rating | free delivery > $150 |
| JW | product pages | listings via Algolia (not used) | – | **MPN + GTIN13**, spec table | sitemaps split by stock |
| JB Hi-Fi | product pages | client-side listings | – | GTIN | |
| Scorptec | **blocked** | Cloudflare CAPTCHA | – | – | prices via StaticICE only |
| StaticICE | aggregator | `&links=500` per query | part codes in titles | – | model-family queries |
| Internet Archive | **history backfill** | public CDX API + raw snapshots of the same shop pages | as the shop | as the shop | Umart GPU category: 53 snapshot days since 2025; PCCG product pages: thousands of snapshot days; others to check (archive timed out during the test) |
| PriceHipster | **excluded** | – | – | – | terms forbid display/mirroring |

**Schedule:** **one** hourly GitHub Actions job (free on public repos) that picks its passes from the hour, like v1's
`tier.ts`. Hosts run in parallel; each host stays polite on its own.
| Pass | When | What | Requests (approx.) |
|---|---|---|---|
| hot | every run | re-check products in deal state | ≤ 60 |
| sweep | even hours | all bulk shops, all categories | ~450 (each host ≤ 1 req / 20 s averaged over the day) |
| family | every 6 h | StaticICE model-family queries for non-bulk shops | ≤ 80 |
| enrich | every run | product pages of listings without a part number, then of products missing fit facts; ≤ 150 pages per host; all passes share a 25-min run deadline (first fill ~1 day) | ≤ 400 |
| backfill | every run until done, then weekly | Internet Archive snapshots, 1 req / 3 s | ≤ 250 |
| reference | weekly | Blender Open Data, NewMaxx sheet | 3 |
v1's 10-minute OzBargain/StaticICE job keeps running on the `data` branch until cut-over. GitHub disables schedules
after 60 days without repo activity: the hourly job pushes every hour and re-enables its own workflow each run; the
site shows each price's age, so a stop is visible to anyone.

## 9. Measures of success
| Metric | Target | Measured by |
|---|---|---|
| Products per core category | every current model sold by ≥ 2 trusted shops | health |
| Confirmed cross-shop match rate | ≥ 90% | health |
| Compat-critical fields filled | ≥ 95%; confirmed ≥ 60% | health |
| Usual-price coverage on day one | ≥ 50% of products show a range (archive) | health |
| Price age | best offer ≤ 2 h for 95% of products (≤ 6 h where only StaticICE lists it); Picks ≤ 1 h | health |
| Scheduled runs that fire | ≥ 95% over 7 days | Actions API |
| Pick regret (6.7) | ≤ 20% and ≤ half the baseline | backtest |
| Search readiness | every part/category page pre-rendered with structured data | build check |
| Page weight / speed | first category view < 300 KB; interactive < 2 s mid-range phone | build check |
| Manual or AI work in daily operation | zero | ops log |

## 10. Left to the builder
Exact filter sets per category; component structure; chart details; fixture refresh cadence; edge cases of model grouping.

## 11. What happens to v1 (my calls)
- **Price history:** not imported (v1 has ~2 days of shipping-inclusive totals; the archive backfill gives far more).
- **Owner's build:** `build.json` becomes the first saved build, with bought parts marked.
- **Price-target alerts** (GitHub Issues): kept for the owner's watchlist (`data/watch.json`).
- **OzBargain:** an "on OzBargain" badge and an early re-check trigger; not a Pick signal.
- **Removed:** Korea/Danawa/FX, Overwatch FPS estimates, build-specific recommend.ts logic, "first gaming PC" copy,
  hand-researched score factors.
- **3D preview:** kept, lazy-loaded behind a toggle; no new work in v2.
- v1 stays live until v2's build page reaches parity.

## 12. Decisions log
- 2026-12-14: unconfirmed fit shows as "likely fits".
- 2026-12-15: no AI in operation; Pick follows the shopper's view; free address for now; money out of scope (commission
  links maybe later, never affecting rankings); history as soon as possible (archive backfill, no fixed wait).
