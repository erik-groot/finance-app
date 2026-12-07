# Papier & Inkt (Bear-forward)

## Idea
The calmest of the directions: the app looks like warm paper with graphite ink. Type, spacing and hairlines set the hierarchy. There are no coloured boxes. Nearly every pixel is paper, graphite or warm grey. Ink-blue appears only where you can tap or where something is selected, and the semantic green, amber and brick appear only where money needs attention, always next to an icon. Liquid Glass sits only on the floating layer: a frosted warm-white capsule tab bar and the round toolbar group. All content (cards, rows, charts, money) stays opaque paper.

Files: `overzicht.html`, `budget.html`, screenshots in `shots/` (390×844 @2x, light, dark and scrolled).

## Tokens

### Colour
| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F4F2EE` | `#191817` | warm paper canvas |
| `--surface` | `#FCFBF9` | `#22211F` | opaque cards |
| `--sunken` | `#ECE9E3` | `#2B2A27` | tracks, segmented control, stepper buttons |
| `--tile` | `#EFECE6` | `#2E2C29` | neutral emoji/icon tile (no hue) |
| `--hairline-2` | `rgba(38,32,24,.16)` | `rgba(255,245,230,.14)` | 0.5px separators |
| `--text-1` | `#262523` | `#EDE9E3` | titles, amounts (14.8:1 / 13.3:1) |
| `--text-2` | `#6A665F` | `#A9A39A` | secondary text, zero amounts (5.5:1 / 6.4:1) |
| `--text-3` | `#858079` | `#837D75` | axis labels, chevrons, dates only (never essential) |
| `--accent` | `#3E5C86` | `#93AEDA` | ink-blue: selected tab, links, chart line, available bar |
| `--accent-soft` | `rgba(62,92,134,.12)` | `rgba(147,174,218,.16)` | secondary button ("Dekken") |
| `--ink` / `--on-ink` | `#262523` / `#FCFBF9` | `#EDE9E3` / `#191817` | primary button ("Toewijzen") |
| `--pos` | `#2E7552` | `#7FC29E` | income "+", funded check |
| `--warn` | `#94600F` | `#DDAA5E` | underfunded, attention, estimated balance |
| `--neg` | `#B23E35` | `#EE8A80` | overspent (brick) |
| `--*-soft` | same hues at 10–15% | 14–15% | status pill and badge fills |
| `--spent` | `rgba(133,128,121,.30)` | `rgba(169,163,154,.26)` | warm grey "already spent" bar |
| `--seg-on` | `#FCFBF9` | `#3D3B37` | selected segment (lighter than the track in both modes) |

Charts use one ink-blue ramp (accent at 100 / 62 / 40%) plus warm grey. No category hues. Emoji tiles are neutral.

### Radii (concentric)
Tab bar 62px tall → 31 (capsule). Tab lens 29 (= 31 − 2). Toolbar group 22 (44px capsule). Cards 22. Tiles 34px → 10. Segmented 32–36px → capsule (inner 14–16). Buttons and pills: capsules. Status pill 28px → 14.

### Type (system stack, `tabular-nums` on every `.amt`)
| Role | Spec |
|---|---|
| Large title | 34/41 700, left-aligned, with a 13/18 600 `text-2` eyebrow above ("Woensdag 18 november", "Nog 12 dagen deze maand") |
| Hero number | 50/54 (net worth), 44/52 (RTA) 600 `ui-rounded`; € sign and cents at 0.56–0.58em in `text-2` |
| Section title | 20/25 600 (Overzicht), group name 17/22 600 (Budget) |
| Card value | 24/30 600 `ui-rounded` |
| Row title / amount | 17/22 500; amount 500 (lists) or 600 (available) |
| Secondary | 15/20 and 13/18 400 `text-2` |
| Axis | 11px 500 `text-3` |
| Tab label | 10/12 600 |

`ui-rounded` renders as SF Pro Rounded in Safari/iOS. Headless Chrome, which made the screenshots, has no rounded system face, so the hero numbers in the PNGs fall back to SF Pro. On the iPhone they will look slightly softer.

### Glass recipe (navigation layer only, 2 persistent backdrop layers)
```css
.glass {
  background: rgba(252,251,249,.70);                 /* dark: rgba(48,46,43,.66) */
  backdrop-filter: blur(22px) saturate(160%);
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.95),             /* specular top rim; dark .18 warm white */
    inset 0 0 0 .5px rgba(38,32,24,.08),             /* hairline rim; dark rgba(255,245,230,.10) */
    inset 0 -1px 0 rgba(38,32,24,.05),               /* lower edge; dark rgba(0,0,0,.35) */
    0 10px 30px -10px rgba(34,30,15,.24), 0 2px 6px rgba(34,30,15,.06);
}
```
Things on glass (the tab lens) use a plain fill, `rgba(38,32,24,.07)` (dark `rgba(255,245,230,.10)`), never a second blur. The scroll-edge effects (top under the status bar, bottom behind the tab bar) are gradient-only, so they add no blur layer. Tab bar: 21px insets, 62px tall, 2px padding, monochrome icons, ink-blue icon and label under the lens.

## Overzicht: what changed and why
- **Alerts no longer take over the first screen (D1, D2).** The two notices and the duplicate pill become one 60px row, "2 dingen vragen aandacht ›". The estimated credit-card balance also shows in place, on the account row ("··9876 · geschat" in amber with an icon).
- **The hero sits straight on paper (G2 level 1).** "Vermogen" with a 50px rounded number, then one tinted delta (+€ 860,23 in 30 dagen) and a neutral year delta. Only the delta carries colour (D4).
- **A calm net-worth line (D5).** A 2px ink-blue line, a faint wash that fades to nothing (so it doesn't suggest a baseline), three dotted gridlines labelled on the trailing edge, the end dot as the only accent, and the range control *below* the chart as a small segmented capsule. The series is a modelled weekly sample of the payday sawtooth, smoothed with a monotone cubic. It ties out: 1 Jan = € 14.892,97 (= 22.028,31 − 7.135,34), 19 Oct = € 21.168,08 (→ +€ 860,23).
- **"November" replaces three stat tiles, the budget card and the donut (D3, D4, D7, D8).** Inkomsten (green, "+") and Uitgaven (ink) side by side. A plain-language verdict replaces the alarming "tekort": "€ 163,22 minder dan op 18 oktober". A ranked bar list of the top 3 categories (ink-blue ramp on a warm track) replaces the blue donut. One tappable row, "Klaar om toe te wijzen € 312,40 ›", replaces the teal block and its duplicate link, and drops the "leeftijd van je geld" jargon here.
- **"Bezittingen en schulden" and "Rekeningen" merge into one list (G12).** Neutral tiles with line icons. The masked number is a separate token, so it is never ellipsised (D10). The credit-card debt stays ink, not red.
- **Recent: one continuous list with day headers (T4).** Emoji in a fixed neutral slot (G1). Expenses in ink as `€ -68,13`, income `+€ 3.450,00` in green.
- The page is about 2.2 screens instead of 4+.

## Budget: what changed and why
- **Ready to Assign is a quiet paper card (B1).** "Klaar om toe te wijzen ›" with a small green plus badge for the state. The label opens the breakdown, which replaces the separate "Hoe komt dit…" line (B9). A 44px rounded number and the one primary action, an ink "Toewijzen" capsule. The footer shows Toegewezen € 2.793,85 and Leeftijd van je geld 57 dagen.
- **Month in the title (B6).** Large title "November ⌄" with sunken ‹ › steppers. On scroll it collapses to an inline "November 2026 ⌄" under the status bar. The word "Budget" is gone (the tab says it), and so is the second sticky bar.
- **An overspending status row instead of an "Overbesteed" chip (YNAB §7.1-5).** "Uit eten € 26,20 rood · 1 categorie overbesteed" with an accent-soft "Dekken" button. It shows only when the count is above 0.
- **Filter as a 3-option segmented control (B7):** Alles / Nog nodig 2 / Beschikbaar. Counts show only when above 0. Nothing is clipped.
- **Groups (B8).** Sentence-case 17/600 names with a collapse chevron, and the group available total on the right in `text-2`. The column label "Beschikbaar" appears once. No grey header bands or uppercase. The group order follows the owner's real order: Maandelijks vast, Jaarlijks vast, Variabele kosten, Spaarpotjes.
- **Rows: emoji slot, name, quiet 3px bar, available.**
  - No category dots (B3).
  - Zero is plain `text-2` "€ 0,00" with no pill (B2). A green check marks a met target (Huur, Energie, Museumkaart).
  - Positive available is plain ink 600, not 11 green pills (B13).
  - Only underfunded (amber pill with a partial-ring icon, plus a hatched "still needed" bar segment) and overspent (brick pill with a minus icon, plus a brick overrun segment) get colour, always paired with a shape.
  - Every row with money has a bar (B5): warm grey = spent, ink-blue = left.
  - Hint lines are neutral (B4). They are coloured only for "nog € 38,00 nodig vóór 31 jan", "nog € 50,00 nodig vóór 15 dec" and the overspent line. Long names wrap instead of truncating.

## Data notes
- Derived, not in the brief: group totals (€ 34,76 / 669,00 / 303,00 / 1.770,00), Toegewezen € 2.793,85 (sum of assigned), target totals for the bars (Gemeentelijke belastingen € 248, Kerst € 200), and the day dates in Recent.
- Inconsistency in the brief: the listed category spending adds up to € 1.994,05, which is more than uitgaven € 1.642,18. Overzicht therefore shows only the top 3 as shares of € 1.642,18 and no "overig" amount.
