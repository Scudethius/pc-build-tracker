# OptiRig roadmap

A living list. Reviewed after every round of work. The owner has the final say; Claude proposes.

## In progress
- [ ] Compare view per slot, alternative chips, swap preview, presets (Budget / Balanced / Pretty / Performance)
- [ ] Best-value defaults (not just cheapest); good / better / best tiers
- [ ] Bigger catalogue: 6–10 AU-available parts per slot
- [ ] "Your rig" to-scale 3D preview, exploded view, RGB colours; AR on phones if reliable

## Next up (proposed)
- [ ] "I checked the maker's page" button, so the owner can mark specs verified themselves
- [ ] Stock confidence: show "stock unknown" for StaticICE-only prices (e.g. Scorptec)
- [ ] Price-drop alerts set from the site (target price per part), not by editing JSON
- [ ] Performance estimate: expected Overwatch FPS range at 1080p/1440p for the chosen build
- [ ] Shopping plan: group the remaining parts into the fewest shop orders / pickup trips, with total cost
- [ ] Price-history insights: "lowest in 30 days", "usually cheaper on weekends"
- [ ] Share link: read-only build page to show her (or friends)

## Watch list (risks)
- Scheduled GitHub runs can be late or disabled after 60 days inactive (keepalive in place)
- StaticICE load (~1,050 requests/day); reduce if they ever block us
- Specs from MSI, Gigabyte, Corsair, Kingston, Crucial, Intel, Montech can't be auto-verified (their sites block bots)
- Catalogue is curated by hand; new GPU launches need adding

## Done
- Tracker, compatibility rules, trusted-shop pricing, recommendations (v1)
- Scrapers that respect robots.txt and blocks; tiered checks every 10 min; data branch
- OptiRig brand and dark redesign
