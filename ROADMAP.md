# OptiRig roadmap

A living list. Reviewed after every round of work. The owner has the final say; Claude proposes.

## Next round (proposed, in priority order)
1. **Fix: automatic price checks.** The every-10-minute schedule hasn't started on GitHub yet (manual runs work). Investigate; add a fallback if GitHub keeps skipping it.
2. **Accurate 3D sizes:** add case outer dimensions, GPU height/fans, cooler fans to the catalogue.
3. **Expert review scores for the quality score** (docs/SCORING.md): no free open source exists; options are a one-off AI research pass or a paid scraping service. Warranty years too. Until then the Reviews factor is marked "early estimate".
   - **Widen the catalogue:** it was picked with white parts in mind; add black and other variants so the list is neutral.
   - **Budget filter:** set a budget once; lists and swaps show whether you stay under.
4. **Shopping plan:** group the remaining parts into the fewest orders / Brisbane pickup trips, with the total.
5. **Sourced FPS estimate:** per-GPU Overwatch benchmarks instead of one rough constant.
6. **"I checked the maker's page" button**, so the owner can mark specs verified.
7. **Price insights on choices:** "lowest in 30 days", a buy-now-or-wait hint on chips and in Compare.
8. **Share link:** a read-only build or "this or that?" link to send her.
9. **Own brand typeface** for the wordmark and headings (self-hosted, free licence).


## Watch list (risks)
- Scheduled GitHub runs can be late or disabled after 60 days inactive (keepalive in place)
- StaticICE load (~1,050 requests/day); reduce if they ever block us
- Specs from MSI, Gigabyte, Corsair, Kingston, Crucial, Intel, Montech can't be auto-verified (their sites block bots)
- 3D engine is 164 kB gzipped (lazy-loaded only when scrolled to)
- iOS "View on your desk" AR is untested on a real phone

## Done
- Weekly automatic research for the quality score: Blender Open Data (CPU/GPU speed, older/newer/rival chips) plus spec-based class scores for RAM, boards, PSUs, cases, coolers and SSDs
- Tapping a preset shows it on the 3D rig (phones too); only true wins shown in green; 3D size labels hidden on phones
- Brand guide (BRAND.md) + design tokens; simplified UI (~80% less default text); meaningful-only alternatives; 3D control fixes
- Tracker, compatibility rules, trusted-shop pricing, recommendations (v1)
- Scrapers that respect robots.txt and blocks; tiered checks; prices on a `data` branch
- OptiRig brand and dark redesign
- 53-part AU catalogue (6–10 per slot)
- Best-value defaults; Budget / Best value / Premium / Prettiest tiers; swap preview with price, speed, fit, power, looks
- Compare view: filters, sorting, side-by-side specs, price-vs-speed chart
- Presets: Budget, Balanced, Pretty, Performance
- To-scale 3D rig preview with exploded view, RGB colours, 3D model download, iOS AR
