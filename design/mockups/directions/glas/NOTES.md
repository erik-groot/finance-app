# Helder Glas: direction notes

Files: `overzicht.html`, `budget.html` (static, self-contained, 390×844, light + dark via `prefers-color-scheme`),
screenshots in `shots/` (`o-*` Overzicht, `b-*` Budget, `*-scroll` scrolled 700 / 650 px).

## Idea
Helder Glas is the most Apple option: what the app would look like if Apple's own iOS 26 apps (Wallet, Stocks, Settings) had
a budgeting tab. The base is the plain iOS grouped look: `#F2F2F7` / black backgrounds with opaque, very round white or
`#1C1C1E` lists. Each screen starts with a soft, low-chroma blue/teal/lilac haze behind the large title and hero. That haze
gives the floating glass something to refract and makes the first screen feel lit, while every number stays on solid ground.
Only the navigation layer is glass: a capsule tab bar with a lens, round 44 px toolbar buttons, the month switcher, the
chart-range control, and a scroll-edge material that appears once content scrolls under the bar. Colour is reserved for one
deep-blue accent (the selected tab and the single tinted "Toewijzen" action), green for income, and amber/brick only on the
rows that need action.

## Tokens

### Colour
| Token | Light | Dark | Note |
|---|---|---|---|
| `--bg` | `#F2F2F7` | `#000000` | systemGroupedBackground |
| `--card` | `#FFFFFF` | `#1C1C1E` | inset grouped lists, RTA card |
| neutral tile | `#EEF0F3` | `#2C2C2E` | account icons |
| `--ink` | `#111114` | `#F5F5F7` | |
| `--ink-2` | `#6C6C70` | `#AEAEB2` | 5.2:1 on white, 4.6:1 on bg / 7.6:1 on card |
| `--ink-3` | `#8E8E93` | `#8E8E93` | non-essential only (chevrons, "2026") |
| `--sep` | `rgba(60,60,67,.15)` | `rgba(84,84,88,.55)` | 0.5 px, inset to the text column |
| `--accent` (text/icon) | `#2B62B8` | `#7FA6EE` | 5.9:1 on white / 7.1:1 on `#1C1C1E` |
| `--accent-fill` (tinted button) | `#2B62B8` | `#3A6CC4` | white label 5.9 / 5.1:1 |
| `--pos` | `#2F7D52` | `#6CC795` | income "+", funded checks (5.0:1) |
| `--warn` / soft | `#9A6200` / `#F7EEDB` | `#E0A644` / 16 % | underfunded (5.1:1) |
| `--neg` / soft / line | `#B4442F` / `#FAEAE6` / `#EDC9C1` | `#EE8B76` / 15 % / 38 % | overspent (5.4:1) |
| haze 1/2/3 | blue `rgba(118,160,232,.40)`, teal `rgba(104,196,204,.30)`, lilac `rgba(176,156,232,.32)` | `rgba(58,96,178,.50)`, `rgba(28,112,124,.38)`, `rgba(92,72,160,.34)` | 3 radial gradients, masked out by ~600 px, scroll with the page |

Category tiles: the finance-apps §8.3 hue families, one per budget group, so the hue tells you the group and the emoji tells
you the category:
Maandelijks Vast = slate `#E8F1FE` / fill `#57749F` (dark `#263141` / `#84A0CA`); Variabele Kosten = ochre `#F7EFE2` / `#AC8B52`
(`#392F1D` / `#D8B984`); Jaarlijks Vast = lavender `#F1EEFD` / `#8E82B4` (`#312D3F` / `#BAAFE0`); Spaarpotjes = sea teal
`#E2F5F2` / `#3D8078` (`#1C3632` / `#69A69D`); Inkomsten = sage `#E7F4E9` / `#62946C` (`#253528` / `#90BF99`).
The tile colour is the background behind the emoji, and the fill colour is used for progress bars. Text never takes a category colour.

### Radii (concentric)
Tab bar 31 (capsule, 62 tall) → lens 29 (2 px padding) · toolbar buttons 22 (44 circle) · month capsule 22 · range control 19
→ lens 16 (3 px padding) · cards 22 · tiles 11 (38 px) · tinted button 22 (capsule) · filter 18 → thumb 16 · pills 13 · bars 2.

### Type (system stack, SF on Apple; hero numbers `ui-rounded`)
| Role | Spec |
|---|---|
| Large title | 34/41 700, left-aligned (Overzicht, "November 2026" with "2026" in ink-3) |
| Inline title (scrolled) | 17/22 600, centred in the nav row |
| Hero number | 46/54 700 rounded (RTA 42/50); € at 0.65em and cents in ink-2 |
| Section title | 20/25 700 + chevron ("Rekeningen ›") |
| Group header | 17/22 600 + chevron, total 15/20 ink-2 |
| Row title / amount | 17/22 400 / 17/22 400–600, tabular |
| Card label, subline | 15/20 600 ink-2 |
| Meta, day header | 13/18 400 ink-2 / 13/18 600 ink-2 |
| Axis, tab label | 11/13 500 / 10/12 600 |
Every amount carries `.amt` (tabular-nums, nowrap, privacy hook); chart ticks carry `.y-tick`.

### Glass recipe
```css
background: rgba(255,255,255,.62);            /* dark: rgba(56,56,62,.60) */
backdrop-filter: blur(22px) saturate(190%);   /* + -webkit- prefix, literal values */
box-shadow: inset 0 1px 0 rgba(255,255,255,.95),     /* specular top (dark .26) */
            inset 0 0 0 .5px rgba(255,255,255,.55),  /* hairline rim (dark .09) */
            inset 0 -1px 0 rgba(0,0,0,.05),          /* darker lower edge (dark .40) */
            0 10px 30px -10px rgba(20,28,48,.24), 0 2px 6px rgba(20,28,48,.07), 0 0 0 .5px rgba(0,0,0,.06);
::before  1px gradient ring (160°, white .95 → .25 → 0 → .55) via mask-composite: exclude
```
Things on glass (tab lens, range lens) use a plain fill, `rgba(0,0,0,.065)` / `rgba(255,255,255,.12)`, never a second blur.
Tinted "Toewijzen" = accent-fill at 90 % + blur, white specular inset, top sheen, accent-coloured drop shadow.
Scroll edge: fixed 132 px band, `bg` at 86→72→0 % + `blur(16px) saturate(180%)`, masked from 72 %. It fades in when
`scrollY > 28`, together with the inline title. A gradient-only fade sits behind the tab bar.
There are two persistent glass layers (tab bar, top buttons) and one temporary layer (the scroll edge). The range control scrolls away with the
content. On the device, consider making it glass only while it is being dragged.

## Overzicht: what changed and why
- **No alerts on top (D1, D2).** Two big notices and a duplicate pill become one 60 px row, "2 dingen vragen aandacht ›".
  The creditcard warning also sits on the Creditcard row itself ("saldo onbekend", amber with an icon).
- **One hero instead of ten equal cards (G2, D3).** The large title, then net worth straight on the haze (rounded 46 px, € and
  cents muted), then the 30-day and year deltas in calm green. Only the deltas are tinted, never the big number.
- **Net-worth chart (D5).** A 2 px accent line with a 20 % → 0 fade, a dotted grid, labels on the trailing side, an end dot with a halo,
  and a glass range control (1M…Alles) under the chart instead of between the number and the chart.
- **"November tot nu toe" (D4, D7).** Income vs spending, with spending compared with the same day last month
  (€ 163,22 minder, with a pace bar marking October's € 1.805,40). The same card ends with the budget loop: "Klaar om toe te wijzen
  € 312,40" plus "1 overbesteed · 2 nog nodig" (icon + colour), one tap target instead of two links and a teal block.
- **Accounts as one inset list (G12, D10).** Neutral icon tiles, masked numbers as their own muted token ("Rabobank ·· 6789"),
  and the debt in ink, not red.
- **Recent transactions (G1).** Day groups ("Vandaag", "Gisteren"), emoji on a group-tinted squircle, expenses in neutral ink
  (`€ -68,13`) and income green with "+". No rainbow dots. Donut and month bars move to Rapporten (D3, D8).
- **Length.** About 2 screens (≈ 1.68k px) instead of 4+.

## Budget: what changed and why
- **Month in the nav area (B6).** A glass capsule with ‹ › for the month, the large title "November 2026 ⌄" opens a picker,
  the word "Budget" is gone (the tab already says it), and the inline title "November 2026" appears on scroll. The eye and ⋯ menu stay in
  the same place on every tab. The caption reads "Nog 12 dagen".
- **RTA hero (B1, DK1, B9).** The amount sits on an opaque white / `#1C1C1E` card in ink, rounded 42 px. The state is shown by a small green ⊕ and
  "Nog te verdelen over je categorieën", not by a full colour fill. The one tinted-glass "Toewijzen" capsule is the only accented action.
  The label "Klaar om toe te wijzen ›" opens the breakdown. "Leeftijd van je geld · 57 dagen" sits in the card footer.
- **Filter (B7).** A plain segmented control: "Alles", "Nog nodig 2", "Overbesteed 1". Counts appear only when above 0, and the
  count badges are tinted.
- **Groups (B8).** A 17/600 group name with a collapse chevron and a quiet total in ink-2, the column label "Beschikbaar" shown once, and no grey tint bands.
- **Rows (B2, B3, B4, B5, B13).** Emoji in a fixed 38 px tile with the group tint (no dots). Available is plain ink, and zero is plain
  muted "€ 0,00" (no pill). Huur and Energie get a green ✓ because their target is met. A quiet 4 px bar on every row with money assigned:
  the light part is spent, the solid part is still available. Status appears only where action is needed, always with a shape: overspent = brick pill with ⊖ and a 1 px border, a brick
  bar end, and "€ 26,20 te veel uitgegeven · Dekken". Underfunded = amber pill with a partial-ring icon, a hatched "still needed"
  bar segment, and "Nog € 38,00 nodig vóór 31 jan" / "Nog € 50,00 nodig vóór 15 dec". Wegenbelasting shows "€ 45 per maand · op schema",
  and the savings pots without a target show "+€ 200,00 toegewezen in november" instead of a meaningless full bar. Long names wrap to two
  lines instead of being cut off.
- **Dark (DK1–DK3).** True black with `#1C1C1E` cards, desaturated tiles and bars, no bright mint anywhere. Status is shown only on the 3 rows that need action.

## Open points for implementation
- Safari cannot detect Reduce Transparency: offer an in-app "Glas: Helder / Getint / Uit" setting, with `#F7F7F9` / `#1F1F22` fallbacks.
- On the device, check that `ui-rounded` keeps tabular figures. If it does not, fall back to SF Pro for amounts.
- The lens should slide with a spring (`transform` only). The scroll edge can use `animation-timeline: scroll()` on Safari 26.
