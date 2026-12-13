# OptiRig roadmap

A living list. Reviewed after every round of work. The owner has the final say; Claude proposes.

## Next round (proposed, in priority order)
1. **Fix: automatic price checks.** The every-10-minute schedule hasn't started on GitHub yet (manual runs work). Investigate; add a fallback if GitHub keeps skipping it.
2. **Fix: hide pointless alternatives.** "Runner-up" chips can be slower AND pricier than the current pick; only show options that win on something.
3. **Fix: 3D canvas sizing** after scrolling (seen once in testing); RGB colour buttons are 34 px on phones (target 44 px).
4. **Accurate 3D sizes:** add case outer dimensions, GPU height/fans, cooler fans to the catalogue.
5. **Budget-aware presets and chips:** set a budget once; presets fit under it, and swaps show whether you stay under.
6. **Shopping plan:** group the remaining parts into the fewest orders / Brisbane pickup trips, with the total.
7. **Sourced FPS estimate:** per-GPU Overwatch benchmarks instead of one rough constant.
8. **"I checked the maker's page" button**, so the owner can mark specs verified.
9. **Price insights on choices:** "lowest in 30 days", a buy-now-or-wait hint on chips and in Compare.
10. **Share link:** a read-only build or "this or that?" link to send her.

## Watch list (risks)
- Scheduled GitHub runs can be late or disabled after 60 days inactive (keepalive in place)
- StaticICE load (~1,050 requests/day); reduce if they ever block us
- Specs from MSI, Gigabyte, Corsair, Kingston, Crucial, Intel, Montech can't be auto-verified (their sites block bots)
- 3D engine is 164 kB gzipped (lazy-loaded only when scrolled to)
- iOS "View on your desk" AR is untested on a real phone

## Done
- Tracker, compatibility rules, trusted-shop pricing, recommendations (v1)
- Scrapers that respect robots.txt and blocks; tiered checks; prices on a `data` branch
- OptiRig brand and dark redesign
- 53-part AU catalogue (6–10 per slot)
- Best-value defaults; Budget / Best value / Premium / Prettiest tiers; swap preview with price, speed, fit, power, looks
- Compare view: filters, sorting, side-by-side specs, price-vs-speed chart
- Presets: Budget, Balanced, Pretty, Performance
- To-scale 3D rig preview with exploded view, RGB colours, 3D model download, iOS AR
