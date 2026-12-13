# OptiRig brand

**Positioning.** OptiRig shows you your PC build, what it costs today in Australia, and the one thing to do next.

**Personality.** Calm, sure, kind.

**Voice.** Plain, warm, confident. Short sentences. Sentence case. A word of jargon only with a plain explanation next to it ("PSU" becomes "Power supply"). At most one gentle pun per screen, never in data, prices or warnings. Buttons say exactly what happens ("Plan this", "Open at Umart"), and the toast repeats the verb ("Planned").

## Logo

- **Lockup:** the mark (an open ring with a falling price line leaving through its gap) left of the wordmark, gap = 0.35 × mark height, wordmark cap height ≈ 0.62 × mark height. Built in `site/brand.ts` (`lockupSvg`).
- **Clear space:** half the mark's height on every side. Nothing else lives in the top bar's left third.
- **Minimum size:** lockup 20 px tall; mark alone 16 px.
- **Mark vs wordmark:** lockup in the top bar and the boot screen; mark alone for favicons, app icons, the footer and anywhere under 20 px tall. Never the wordmark alone.
- The ring is white ink; only the price line and the two i-dots carry the accent. Don't recolour, outline, add effects or place it on the accent.

## Signature: the ring

The mark's open ring is the one recurring detail. Each part row's icon sits inside a ring that says where that part is:
closed ring = bought, open ring (the logo's gap) = planned, dashed ring = suggested, no ring = skipped.
A ring turns amber or red only when that part has a fit problem. The ring is the status; there are no status pills.

## Colour tokens (each has one job)

| Token | Value | Job |
|---|---|---|
| `--bg` | #121317 | Page |
| `--surface` | #191B20 | Rows, cards, sheets |
| `--raised` | #22252C | Hover, open row, selected control |
| `--line` | #2A2D35 | Dividers and outlines |
| `--ink` | #ECEDF1 | Primary text, prices, the ring when bought |
| `--ink-2` | #AEB2BD | Secondary text |
| `--ink-3` | #8A8F9B | Captions, currency signs, hints |
| `--accent` | #A796FF | Brand and the single primary action per view (plus keyboard focus) |
| `--good` | #4FC98E | Money saved, "fits" |
| `--warn` | #EDB54C | Needs checking |
| `--bad` | #F27D74 | Won't work |
| `--rgb` | conic gradient | Only to mean "has RGB lighting" |

## Type

System UI stack (fast, native on every phone). Four sizes: **12** caption, **14** body, **17** title, **30** display (24 on phones). Weights 400 / 550 / 650. Prices always tabular numerals, weight 600, with the `$` in `--ink-3` at 0.8 em: `priceHtml()`. Whole dollars in summaries; cents only in shop tables.

## Space, shape, icons, motion

- **Spacing:** 4, 8, 12, 16, 24, 32, 48 (`--sp-1`…`--sp-7`). Nothing in between.
- **Radius:** 8 controls, 14 surfaces, full for rings, dots and segmented thumbs.
- **Icons:** 24-unit grid, 1.7 stroke, round caps and joins, no fills (dots excepted), drawn at 18 px. One set, in `site/brand.ts`.
- **Motion:** 160 ms for state, 240 ms for sheets, one ease (`--ease`). Motion only answers an action (open, preview, confirm). The 3D rig is the only ambient motion; everything respects reduced motion.
- **Touch:** every target ≥ 44 px on phones. Sheets rise from the bottom on phones; nothing scrolls sideways.

## Content rules

1. **One primary action per view.** One accent button, at most.
2. **Show a number only if it changes a decision.** Spent, to-finish and budget live one tap behind the total.
3. **Details one tap away.** Rows open; alternatives, shops, history and specs live inside.
4. **Labels over paragraphs.** If a sentence needs a legend, replace both with a label.
5. **One-line empty states** that say what to do.
6. **Never repeat the same number on one screen.**
7. **At most one hint per row,** and only when an alternative really wins (≥ $10 cheaper, ≥ 3% faster, better built, or prettier for a white/RGB build) and isn't slower-and-pricier.
8. **Explain once.** "Specs not confirmed" is explained in the fit details, never badged on every row.
