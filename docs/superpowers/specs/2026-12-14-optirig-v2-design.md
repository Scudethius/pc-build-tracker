# OptiRig v2: design

Status: draft for the owner's approval (written 2026-12-14, overnight). Nothing here is built yet.

## 1. Intent

OptiRig helps two people (the owner and his partner), for any PC build, **buy the best possible parts at the best
possible prices in Australia**. It does what PCPartPicker does well (a build skeleton you fill slot by slot, only
compatible parts offered, many filters) with more features, a better look and easier use. Its signature feature is
the **OptiRig Pick**: in each slot, one highlighted "special find", the part that is unusually good value *right now*,
judged against that part's own normal price and against what similar parts cost, not against a whole-build budget.

Many buyers don't know what a part normally costs. OptiRig answers that for every part ("usually $X–$Y") and says
plainly when today's price is a real deal.

### Goals
- A general builder: any CPU platform, any part, not one hand-picked build.
- Every part shows its trusted best AU price (shipping and Brisbane pickup included) and its normal price range.
- One OptiRig Pick per slot, explained in one line, backed by explicit, tested conditions.
- Normal lists with popular sorts and PCPartPicker-grade filters; an optional price range per slot.
- Runs itself on free infrastructure; numbers measurable with `npm run health`.

### Non-goals (for now)
- AI search or any AI at view time (costs money per use; out of scope by the owner's call).
- Accounts, logins, a server or database. Builds live in the browser and travel as links.
- Shops outside Australia; marketplace sellers; ads; affiliate links.

### Anti-goals (failure even if it "works")
- A Pick that is not really a deal (an inflated "was" price, a pricing glitch, a wrong product match).
- Saying "fits" when a spec was never confirmed.
- Any judgement about looks. Colour, RGB, glass and size are facts and filters only.
- PCPartPicker's data or branding. We emulate the function, not the content.
- Running costs above $0.

## 2. Constraints
- 100% free: static site on GitHub Pages; scheduled GitHub Actions for data; data on the `data` branch.
- Trusted AU shops only (data/retailers.json); Amazon only when sold by Amazon AU.
- Polite collection: honest User-Agent, one request at a time per host, 1.5–3 s gap. The owner lifted the
  no-bypass rule (2026-12-14), but CAPTCHA solving and bot-detection evasion stay out.
- Strict compatibility wording (see 6.3); every number on screen traceable to a source.

## 3. Approaches considered

| | A. Extend today's per-part search | B. Bulk catalogue pipeline (chosen) | C. Hand-curated catalogue + bulk prices |
|---|---|---|---|
| How | Keep StaticICE one search per hand-added part | Read whole shop categories (listings/sitemaps/product data); identity by maker part number and barcode; specs from shop spec tables | Curate parts by hand, fetch prices in bulk |
| Scale | ~12 requests/part/day; 83 parts already ≈1,000 req/day | Requests per *page of 20–100 products*, not per product | Prices scale; parts don't |
| Owner effort | High (every part by hand) | Low after adapters exist | High |
| Risk | StaticICE load; misses new parts | Shop HTML changes (fixtures + health alarms) | Stale, biased catalogue (today's problem) |

B is the only one that makes a general builder possible. Today's per-part StaticICE search stays as a **fallback**
source and as cross-shop corroboration.

## 4. Architecture (macro)

Three layers, one direction of dependency (`core` ← `pipeline`, `core` ← `web`). `core` has no I/O and no DOM, so
every rule and formula runs identically in the scheduled job, in the browser and in tests.

```
core/      pure TypeScript: model, compat rules, pricing, score, stats, history codec, pick
pipeline/  scheduled job: sources (one adapter per shop) → identity → specs → merge → derive → publish shards
web/       static site: store (build in URL + localStorage), router, pages, components, brand, lazy 3D preview
```

Decision (mine): keep today's folder names to avoid churn (`src/` = core, `scrapers/` = pipeline, `site/` = web) and
add sub-folders; the rename buys nothing.

### 4.1 Module boundaries (each replaceable on its own)
- `src/model.ts`: types only (Product, Offer, SpecValue, Build, Category).
- `src/stats.ts`: time-weighted quantiles, median/MAD, Theil–Sen regression. Pure maths, exhaustively unit-tested.
- `src/history.ts`: change-point codec for price series (encode/decode/append), window views.
- `src/pricing.ts`: landed price, best offer, freshness (exists; generalised).
- `src/compat/`: one file per rule group, data-driven (exists as compat.ts; split).
- `src/score.ts`: quality score (exists; per-category merit adapters added).
- `src/normal.ts`: usual price (6.1) and similar-performance band (6.2).
- `src/pick.ts`: deal signals, guards, ranking, hysteresis (6.3).
- `scrapers/sources/<shop>.ts`: each implements one interface (4.2). Tested against saved fixtures.
- `scrapers/identity.ts`, `scrapers/specs/<category>.ts`, `scrapers/publish.ts`, `scrapers/run.ts`.
- `site/store.ts`, `site/router.ts`, `site/pages/{build,category,part}.ts`, `site/components/*`; `main.ts` becomes ≈50 lines of wiring.

### 4.2 Source adapter contract
```ts
interface Source {
  id: string;                                   // retailers.json id
  categories(): CategoryRef[];                  // shop URLs per OptiRig category
  list(cat: CategoryRef, http: PoliteClient): AsyncIterable<RawListing>;   // whole category, page by page
  product?(url: string, http: PoliteClient): Promise<RawProduct>;          // optional deep read (specs, rating, GTIN)
}
interface RawListing { shop: string; url: string; title: string; priceAUD: number; inStock: boolean | null;
  sku?: string; mpn?: string; gtin?: string; brand?: string; imageUrl?: string; rating?: ShopRating; seenAt: string }
```
An adapter is ~50–150 lines, owns nothing global and can be developed and tested in isolation (parallelisable).

## 5. Data model

### 5.1 Product identity
Canonical id = `brand-slug + normalised MPN` (MPN upper-cased, non-alphanumerics removed). Aliases: GTINs, shop SKUs.
Matching cascade for a listing, first hit wins:
1. GTIN exact → 2. normalised MPN exact → 3. MPN minus known regional suffixes (`-AU`, `/AU`, `-WW`) →
4. title tokens: same brand + same model tokens (Jaccard ≥ 0.8 on alphanumeric tokens containing a digit) →
   recorded as an **unconfirmed match**: shown, but never used to corroborate a Pick or a lowest price.
Unmatched listings become new products if they carry brand + MPN or a GTIN. Others are left out and counted in
health ("unmatched %"). No human review queue (my call): an agent batch resolves the unmatched listings and MPN conflicts
that matter most (most shops, highest price) into `data/identity-overrides.json`, committed like any other data fix.

### 5.2 Specs with provenance (per field, not per part)
`specs[field] = { value, source: 'maker' | 'shop' | 'derived', ref?: url, agree?: n }`.
Shop spec tables are parsed per category with a synonym dictionary and unit parsers; values outside physical ranges
are rejected (e.g. GPU length 100–450 mm). Two shops disagreeing → majority, conflict flagged. Maker checks upgrade
fields to `maker`. This replaces today's whole-part `verified` flag, which hid which field was unconfirmed.

### 5.3 Published data (the `data` branch, under `v2/` until v1 is retired), sharded
- `catalog/<category>.json`: products with specs and score inputs (changes slowly).
- `prices/<category>.json`: current offers per product, best landed price, normal range, deal fields (changes every run).
- `history/<category>.json`: change-point series per product (6.0).
- `index.json`: categories, counts, versions, source health.
The site fetches only the categories a page shows. Expected size ≈ 100–400 KB per category (gzip far smaller).

## 6. The maths

Notation for product *p* on day *t*: B = best price (6.0); n = observed days (days with a trusted price) in the
90-day window; M = usual price; Pₖ = time-weighted k-th percentile. Every threshold below is a named constant in
`src/pick.ts` (one place to tune), and is a starting value: changed only from the backtest (6.6).

### 6.0 Price series
Two prices, two jobs:
- **Item price** (what the shop charges) drives every statistic: history, usual range, deal signals. Shipping
  depends on the shop and the user's pickup setting, so it must not leak into "what this part normally costs".
- **Landed price** = item price + shipping (0 with Brisbane pickup when the user has pickup on; otherwise the shop's
  rule in retailers.json, labelled "est.") decides which offer a buyer is sent to and the build total.

An offer **counts** when all hold:
- **confirmed match** (5.1): for StaticICE rows, the title must contain the product's normalised MPN or GTIN;
  rows matched only by title words are listed as "listed as …" and never count;
- **fresh**: read from the shop ≤ 30 h ago, or a StaticICE row whose shop-update date is today or yesterday (AEST);
- **stock not known to be out** (`inStock !== false`): StaticICE only lists what a shop's feed currently lists, so
  "unknown" is allowed here; the Pick adds a stricter stock guard (6.3).

B(p,t) = min item price over counting offers. Each run appends change points of B: `[day, cents]` only when B changes,
`[day, null]` when no offer counts. A part that changes weekly costs ~50 points a year, not 365. Window statistics are
**time-weighted** (a price counts for as many days as it held) and **skip null days**, so a burst of runs or a
stock-out can't distort them.

### 6.1 Usual price (what the user sees on every part)
- **n ≥ 21:** "Usually $P25–$P75" over the last 90 days, plus where today's price sits in that range.
- **7 ≤ n < 21:** "Seen $min–$max over the last n days" (honest raw range, no percentiles).
- **n < 7:** "Watching since <date>": no range.
The usual price M used by the Pick = time-weighted median over days t−90 … t−3. The last 3 days are excluded so a
fresh drop can't drag its own baseline down.

### 6.2 "Parts with similar performance cost $X–$Y" (GPUs and CPUs only)
Shown next to the usual price, labelled separately; it answers "is this good value for what it is?".
- Merit = one fixed definition per category: the performance index (Blender Open Data score per chip, already
  collected weekly). No category mixes two merit scales; categories without a performance index don't get this line.
- Fit log(price) = a + b·log(merit) by **Theil–Sen** (median of pairwise slopes; robust to outliers; n ≤ ~500 per
  category, so O(n²) pairs is fine). Price = each product's M where n ≥ 21, else its current B.
- Expected E = exp(a + b·log merit); band [E·e^(−0.674 s), E·e^(0.674 s)] with s = 1.4826·MAD of the residuals:
  where the middle half of *similar-performing parts* sit. Never called "usual" for this part.
- Also powers the **Value** sort (merit per $) and the "tier drop" label (6.3).

### 6.3 OptiRig Pick
**What makes a special find** (explicit, all computed in `src/pick.ts`):

**Signal: below its own usual price.** δ = 1 − B/M. Qualifies when **all** hold:
- δ ≥ 0.08 (meaningful in dollars), **and** B ≤ P10 of the 90-day window (unusual for *this* product).
  Both are needed: 8% alone fires on parts whose price routinely swings ±10%; P10 alone fires on a 1-cent dip of a
  flat-priced part.
- n ≥ N_MIN observed days (owner's choice pending: 14 or 30; see section 12).
- Labels: "lowest in N days" when B < every price in the observed span, where N = that observed span (never "90"
  unless 90 days were observed).

**Booster: tier drop** (GPUs and CPUs). The product's B ≤ 1.05 × the median M of the next tier down (products with
10–30% lower merit). It lowers the δ threshold to 0.04, because crossing into a cheaper tier's price is a special
find even at a smaller drop. It is never enough on its own (δ must still be ≥ 0.04 and B ≤ P10), so a part that is
*always* cheap for its tier is a Value story, not a Pick. Label: "costs what a <lower tier> usually costs".

**Guards** (every one must pass):
1. **Stock:** the offer giving B is in stock (`inStock === true`), or a second counting offer within 5% is.
2. **Not a glitch:** B held across ≥ 2 sweeps at least 5 h apart, **or** ≥ 2 shops have counting offers within 5% of B.
   (A shop's own listing doesn't corroborate itself: a $99 RTX 5090 on its own page is still a glitch.)
3. **Floor:** B ≥ 0.5·M **and**, when ≥ 2 other counting offers exist, B ≥ 0.5 × their median. A drop bigger than
   that is held back and logged for review; it's almost always an error or a wrong match.
4. **New and sold by the shop:** not open-box, refurbished, ex-demo or marketplace (title and shop-flag filters).
5. **Good part:** has a score (6.5), score ≥ 6.0 and ≥ the category's 40th percentile.
6. **In the browser:** fits the current build (anything but "won't fit"; "likely fits" is allowed and shown) and is
   inside the user's optional price range for the slot.

**Ranking, one Pick per slot:** U = (score/10) · δ · c.
- δ is the single discount above (not combined with another baseline: one price drop is one drop).
- c = confidence from observed days: n 14–29 → 0.7 (only if N_MIN = 14), 30–59 → 0.85, ≥ 60 → 1.0.
- Score enters once and is price-free (6.5), so price isn't counted twice.
- Highest U wins; ties → higher score, then lower landed price, then product id (deterministic).
- No candidate → "No special find right now", never a forced Pick.

**Stability (hysteresis), in the pipeline per product:** a product *enters* deal state when it qualifies and *stays*
while δ ≥ 0.06, B ≤ P15 and guards 1–5 pass (lower exit than entry, like a thermostat). This stops a product
flickering on and off around a threshold. The browser only chooses among products in deal state, and U changes only
when a price changes, so the Pick is stable between sweeps with no stored "yesterday's Pick" (works for shared links
and new devices).

**Category banner (breadth, not an index):** when ≥ 5 products and ≥ 30% of a category's products with n ≥ N_MIN are
in deal state: "Memory: 4 in 10 kits are below their usual price right now." Uses the same per-product statistics,
so it has no baseline drift and works from the day the Pick does.

**Where it's computed:** the pipeline writes per product: M, P10, P15, n, δ, deal state, tier-drop flag, corroboration,
confidence. The browser applies guard 6 and takes the max U over a slot: O(n), instant.

**Why line:** from the facts that fired, e.g. "18% below its usual $640 · lowest in 74 days · 3 shops in stock".

### 6.4 Compatibility at scale
Rules stay data-driven (socket, memory type, form factor, clearances, power, connectors, BIOS). Each rule result
reports the provenance of the fields it read:
- **Fits:** every field read is maker-confirmed.
- **Likely fits:** rule passes, at least one field is shop-sourced. Shown, labelled (owner's decision, 2026-12-14).
  This is the normal state for most parts; that's expected, not a gap.
- **Unknown:** a needed field is missing: shown last, greyed, with what's missing.
- **Won't fit:** hidden by default (a toggle shows them with the reason), as PCPartPicker does.
Maker confirmation is spent only where it changes the answer (my call): **borderline** clearances (margin < 10 mm or
< 5%) and fields where shops **disagree**. These go on a queue in `npm run health`; agents clear it in batches
(maker pages, manuals, the in-app browser for sites that block plain fetches).

### 6.5 Quality score at scale: "how good is the part", never "how good is the price"
- **Price leaves the score** (my call, flagged): SCORING.md's 15% "price vs class" factor is removed and the other
  weights renormalised. Deal = 6.3; value = 6.2 and the Value sort.
- **Scores attach to a model family, not a SKU** (my call): a family = brand + model line, minus colour and
  board-partner trim where they don't change the part (e.g. "Ryzen 5 7600X", "Corsair RM850e (2023)",
  "Lancool 207"). GPUs score per chip + partner card line (cooler quality differs between partner lines).
  Every SKU inherits its family score; shop buyer ratings (≥ 20 reviews, pooled as today) adjust per SKU.
- Family research (reviews, reliability, generation standing) is done by agents in batches into
  `data/families.json` with sources, prioritised by how many listed products a family covers. Core categories hold
  a few hundred families, a one-off job then upkeep for new releases.
- Performance index for GPUs/CPUs comes automatically from Blender Open Data per chip.
- A product without a family score is listed and sortable but never a Pick, marked "not scored yet". Health tracks
  scored %.

### 6.6 Validation
- **Unit tests** per signal, guard, label, tie rule and statistic (time-weighted quantiles against hand-computed series;
  Theil–Sen against known lines with injected outliers).
- **Property tests**, stated only where every guard passes: lowering B never lowers U; adding an identical day of
  history never changes M; percentiles are monotonic in k.
- **Backtest** (`npm run backtest`, once ≥ 60 days of history exist): replay each past day, take each category's
  top-U product (build-independent guards), and measure:
  - **regret rate**: share of Picks undercut by ≥ 5% within the next 30 days, compared with the same rate for a random
    in-stock product bought on a random day (the baseline). Target: Pick regret ≤ 20% and ≤ half the baseline.
  - **realised saving**: median (M − B)/M of Picks (reported; ≥ 8% by construction, so a sanity check).
  This can't be passed by a flat price, and it compares against doing nothing clever.

## 7. Site
- **Build page:** the skeleton (CPU, cooler, board, memory, storage ×n, GPU, case, PSU, OS, fans ×n), each empty
  slot "Choose a …"; totals; fit summary; share link (build encoded in the URL).
- **Category page:** the OptiRig Pick card on top (highlighted), then the list: filters (PCPartPicker-grade per
  category: maker, chipset, memory, length, wattage, colour, RGB, …), optional price range, sorts: **OptiRig score,
  Price, Deal (% below usual), Value (score per $100), Rating, Name**. Each row: best price, "usually $X–$Y" bar.
- **Part page:** offers per shop, price history chart with the normal band, specs with provenance, score breakdown.
- Look: reworked within BRAND.md (calm, dark, one primary action per view); mockups for the owner to choose before build.

## 8. Data sources, schedule and budget (from the phase 1 data test, 2026-12-14)

Evidence: per-shop reports and raw fixtures saved during the test (to be committed under `tests/fixtures/shops/`).

| Source | Verdict | Whole-category read | Identity on listing | Identity on product page | Notes |
|---|---|---|---|---|---|
| PC Case Gear | bulk | 1 page per sub-category (`per_page=500`); ~60 req whole catalogue | shop id | MPN, SKU (microdata), spec table | robots crawl-delay 10 s; sitemap 6.3k URLs with lastmod |
| Umart | bulk | 20/page (`?page=N`; `pagesize` disallowed); GPUs 10 pages | SKU, MPN inside name | MPN, SKU, rating (JSON-LD) | sitemap ~27.8k with lastmod |
| MSY | bulk | same platform as Umart | same | same | separate shop, own prices |
| Computer Alliance | bulk | `per_page=100`; GPUs 2 pages | **MPN** | MPN + spec attributes (JSON-LD) | old 403 gone |
| Mwave | bulk | Shopify `products.json?limit=250`; GPUs 2 req | SKU, vendor | **GTIN** (JSON-LD); MPN as text | 429s ~1 in 3: needs backoff |
| Centre Com | product pages | only page 1 allowed (robots) | – | **MPN + GTIN**, rating | sitemap 10.9k with lastmod; free delivery > $150 |
| JW | product pages | listings via Algolia (not used) | – | **MPN + GTIN13**, spec table | sitemaps ~30k, split by stock |
| JB Hi-Fi | product pages | listings client-side; `products.json` rate-limited | – | GTIN (no MPN) | sitemap lastmod useless |
| Scorptec | **blocked** | Cloudflare CAPTCHA on every path | – | – | prices via StaticICE only |
| StaticICE | aggregator | `&links=500` = whole result set per query; broad queries truncate | part codes in titles | – | model-family queries: ~40–60 req per GPU sweep |
| PriceHipster | **excluded** | – | – | – | terms forbid public display/mirroring: no borrowed history |

**Consequences for the design**
1. **Prices:** bulk shops are read directly. Product-page-only and blocked shops get their prices from StaticICE,
   queried by *model family* generated from our own catalogue (e.g. "RTX 5070 Ti"), never one query per product.
2. **Identity is a graph, not a lookup:** keys (normalised MPN, GTIN, shop SKU) are joined with union-find. Centre Com
   and JW carry both MPN and GTIN, so they bridge shops that show only one (Mwave/JB Hi-Fi: GTIN; PCCG/Umart: MPN).
   A component holding two different MPNs from one brand is a conflict, reported, never merged silently.
3. **Product pages are an enrichment queue, not a refresh path:** read once for new products (MPN/GTIN/specs/rating),
   then re-read when a sitemap `lastmod` changes or after 30 days; hard budget per host per run.
4. **Shipping:** checkout-only everywhere → one-off research of each shop's published shipping policy into
   retailers.json (`shipping: { flatAUD, freeOverAUD }`, Brisbane pickup) (my call); totals that use it say "est.".
5. **History starts at zero** for every new product (no licensed outside history); v1's own observations seed the
   83 products it tracked (section 11). The pipeline therefore ships **first**, before the new site, so the history
   clock starts; Picks appear as products reach N_MIN observed days.
6. **GitHub Actions minutes:** the repo is public, so scheduled runs are free; ~4,000 requests a day stay within
   polite limits per host.

**Schedule (GitHub Actions, free for public repos):**
| Tier | Every | What | Requests/run (approx.) |
|---|---|---|---|
| deals | 10 min | OzBargain RSS (conditional GET) | 1 |
| sweep | 6 h | all bulk shops, all categories (hosts in parallel, polite per host) | ~450 (PCCG 60, Umart 150, MSY 150, CA 30, Mwave 30 + retries) |
| aggregator | 12 h | StaticICE model-family queries for the remaining shops | ~500 |
| enrich | 6 h, after sweep | product-page queue, ≤ 60 pages per host per run | ≤ 300 |
| research | weekly | Blender Open Data, NewMaxx SSD sheet | 3 |
Wall time per sweep is bounded by the slowest host (PCCG at 10 s crawl-delay ≈ 10 min); job timeout raised to 30 min.
Daily total ≈ 4,000 requests across 9 hosts (≈ today's StaticICE load spread out); every host stays ≤ 1 request / 2 s.

## 9. Measures of success
| Metric | Target | Measured by |
|---|---|---|
| Products per core category | ≥ all current-gen models sold by ≥ 2 trusted shops | health |
| Confirmed cross-shop match rate | ≥ 90% | health |
| Compat-critical fields filled | ≥ 95% (any source) | health |
| Borderline / disputed fields maker-confirmed | ≥ 80% | health queue |
| Families scored (weighted by products covered) | ≥ 90% in core categories | health |
| Fresh counting price (6.0) | ≥ 95% of listed products | health |
| Scheduled runs that fire | ≥ 90% over 7 days | Actions API |
| Pick regret (backtest, 6.6) | ≤ 20% and ≤ half the random baseline | backtest script |
| Page weight | first category view < 300 KB transferred | build check |
| Tests | every core formula and rule; every adapter against a fixture | vitest |

## 10. Left to the builder
Exact filter sets per category; component structure inside pages; chart rendering details; fixture refresh cadence;
family boundaries in edge cases.

## 11. What happens to v1 (my calls, flagged for the owner)
- **Price history:** v1's own observations (`history.json`) seed the matching v2 products. v1 recorded shipping-inclusive
  totals and only started on 2026-12-13, so it first starts recording the bare item price (Phase A, Task A0); only
  those rows are imported.
- **Your build:** `build.json` (chosen parts, bought parts, prices paid) becomes the first saved build, with bought parts
  marked; you can still track it.
- **Price-target alerts** (GitHub Issues): kept, driven by a watchlist (`data/watch.json`), with the same re-arm rule.
- **OzBargain:** kept as an "on OzBargain" badge and a trigger to re-read that product early; not a Pick signal.
- **Removed:** Korea/Danawa/FX, Overwatch FPS estimates, build-specific recommend.ts logic, "first gaming PC" copy.
- **3D preview:** kept, lazy-loaded behind a toggle; no new work on it in v2.
- v1 stays live until v2's build page reaches parity; then v2 replaces it at the same address.

## 12. Open question for the owner
**When can a part first be an OptiRig Pick?**
- **14 observed days** (my pick): Picks start about two weeks after launch for new products, at lower confidence and
  labelled "early read". A 2-week baseline already catches real drops from a part's recent price.
- **30 observed days:** stricter. No Picks for new products in the first month, only "Watching since …".
Either way the 83 v1 products with seeded history can qualify sooner.
