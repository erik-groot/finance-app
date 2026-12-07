# Grafiet: warm neutral with structure

Files: `overzicht.html`, `budget.html` (static, self-contained, 390×844, light + dark via `prefers-color-scheme`),
screenshots in `shots/` (`o-*` = Overzicht, `b-*` = Budget, `-scroll` = scrolled 700 / 650 px).

## The idea
Grafiet pairs a warm paper canvas with **one deep graphite "slab" per screen**. The slab holds the screen's
headline number and a one-sentence verdict: Vermogen on Overzicht, Klaar om toe te wijzen on Budget. It nods to Bear's Red
Graphite sidebar, and on the phone it works as the hero. Everything else is calm, opaque white (or warm-dark) grouped cards.
Hierarchy comes from type, and colour appears only where it means something. Category identity is the user's own emoji on
a squircle tinted with its group's muted hue, plus a thin 4px YNAB bar (spent vs assigned) with a pace tick for "today".
Amber and brick appear only on rows that need action. Glass is limited to the floating navigation layer: a capsule tab bar
with a lens and one toolbar capsule (eye + menu), with a warm graphite tint in dark mode.

## Tokens

### Colour
| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F3F2EF` | `#141413` | canvas (warm paper / warm graphite) |
| `--surface` | `#FFFFFF` | `#1E1D1B` | cards, rows |
| `--track` | `#ECE9E4` | `#2F2D2A` | progress track, segmented track |
| `--fill` | `#F4F2EE` | `#252422` | neutral tiles, small buttons |
| `--hair` | `rgba(41,35,27,.10)` | `rgba(255,246,232,.085)` | 0.5px separators |
| `--ink` | `#1C1B19` | `#EDEAE4` | titles, amounts (expenses are ink) |
| `--ink-2` | `#66625B` (6.1:1 on white) | `#A9A49A` (6.8:1) | secondary text |
| `--ink-3` | `#76716A` (4.8:1 on white) | `#8C877E` (4.7:1) | meta, axis labels, zero amounts |
| `--accent` | `#2F6B5F` (6.2:1) | `#7DBFAF` (8.0:1) | selected tab, links, chart line |
| `--pos` | `#2E7A4B` | `#8BC99E` | income with "+", positive deltas |
| `--warn` / `-soft` / `-bar` | `#8A5A0E` / `#F7EFDD` / `#C4902F` | `#E2B068` / 12% / `#D7A256` | underfunded (with half-ring icon) |
| `--neg` / `-soft` / `-bar` | `#A3402D` / `#F9EAE5` / `#BE5640` | `#F0937F` / 12% / `#E0806B` | overspent (with minus icon + 1px border) |
| `--gr` → `--gr-top` | `#2A2926` → `#35332F` | `#262522` → `#312F2B` | graphite slab (vertical gradient + faint mint glow top-right) |
| `--on-gr` / `-2` / `-3` | `#F5F2EC` / `#BEB8AE` (7.4:1) / `#958F86` (4.5:1) | same | text on the slab |
| `--gr-mint` | `#93CDBE` | same | accent on graphite: Toewijzen button, assets bar (button text `#10231E`, 9.2:1) |

Group hues (tile / bar), muted and derived from the bright stored colours, never shown raw:
Maandelijks Vast slate `#E7ECF3 / #7187A6`, Variabele Kosten ochre `#F4ECDD / #B38F55`, Jaarlijks Vast mauve
`#F1E9EF / #977189`, Spaarpotjes sage `#E5EEE2 / #6E9664`, Inkomsten `#E2EFE6 / #3A6E4A` (glyph).
Dark: `#252B33/#8FA5C4`, `#332C20/#CDAE77`, `#33282F/#BE9AB3`, `#232E22/#95BD8A`, `#1F2F26/#9FD0AE`.

### Radii and geometry
Slab 26 · grouped card 22 · single-row card 20 · Binnenkort card 20 · tile 36px r10.5 (32px r9.5) · capsules
(buttons 44 high r22, segmented 36 r18, pills 24 r12) · tab bar 62 high r31, inset 21, lens r27 (= 31 − 4 padding, concentric) ·
toolbar capsule 44 high r22, two 42×40 buttons. Rows ≥ 60px (budget rows 64px), 16px side gutter, 4pt rhythm (section gap 30).

### Type (system stack; hero numbers `ui-rounded` → SF Pro Rounded in Safari, SF Pro in the Chrome screenshots)
Large Title 34/41 700 · hero number 44/50 700 (euro sign and cents at 26px in `--on-gr-2`) · card headline number 32/38 700 ·
section header 20/25 700, sentence case · group header 17/22 600 · row title 16/21 500 · row amount 16/21 600 ·
body/verdict 15/21 · meta 13/18 · caption 12/16 · tab label 10/12 600. Every amount: `.amt` + `tabular-nums`.

### Glass recipe (navigation only; 2 persistent layers: tab bar + toolbar capsule)
```css
background: rgba(250,249,246,.66);            /* dark: rgba(46,44,40,.64), warm graphite tint */
backdrop-filter: blur(24px) saturate(180%);   /* -webkit- first, literal values */
box-shadow: inset 0 1px 0 rgba(255,255,255,.95),   /* specular top (dark .22) */
            inset 0 0 0 .5px rgba(255,255,255,.55), /* hairline rim (dark .09) */
            inset 0 -1px 0 rgba(40,30,20,.08),      /* darker lower edge (dark rgba(0,0,0,.45)) */
            0 12px 30px -10px rgba(40,30,15,.30), 0 2px 6px rgba(40,30,15,.07);
/* + ::before 1px gradient ring (165deg, white .85 → 0 → .28) via mask-composite */
```
Lens and pressed states use a plain fill (`rgba(40,34,26,.075)` / dark `rgba(255,248,235,.11)`), so there is no glass on glass.
The top scroll edge is **gradient only** (opaque `--bg` to 86px, fading out by 140px) with a centred inline title that fades in
on scroll. A bottom gradient sits behind the tab bar. Neither adds a backdrop-filter layer.

## Overzicht: what changed and why
- **Large title + date** replace the 20px bar title (G4, G10). Privacy eye and menu share one glass capsule.
- **Graphite Vermogen slab** (G2 "hero without a card" made more personal): the number, a one-sentence verdict
  ("Gegroeid met +€ 860,23 in 30 dagen en +€ 7.135,34 sinds januari"), a quiet year sparkline (ink line, no axes; D5) and a
  **compact assets/debts split bar** with Bezittingen € 22.165,96 · Schulden € 137,65. This replaces the separate
  "Bezittingen en schulden" card (G12). Debt is neutral, not red.
- **One 60px attention row** ("2 punten vragen aandacht") replaces two large notices plus the duplicate pill (D1, D2). The
  credit-card state also shows in place on its account row ("saldo onbekend", amber with an icon).
- **November card: headline number + verdict + pace chart.** Uitgegeven € 1.642,18, "€ 163,22 minder dan op 18 oktober",
  cumulative line (accent, soft area) against last month dotted, with a "vandaag" marker. This compares at the same day of the month instead
  of a whole month (D4), and replaces the donut and the monthly bars (D3, D6, D8 move to Rapporten). Below it: Inkomsten +€ 3.450,00
  (green only because it is income) and "Over deze maand" in ink.
- **Binnenkort**: a horizontal row of upcoming fixed costs (Water, Streaming) and targets that still need money (Kerst, Gemeentelijke
  belastingen) with an amber hairline and a half-ring icon instead of a fill (finance-apps pattern 12).
- **Rekeningen** as one grouped list: neutral glyph tiles, the masked number as a separate muted token (D10), no repeated totals.
- **Recent**: five rows with in-card day headers ("Vandaag", "Gisteren"). Expenses are ink with `€ -68,13`, income green with "+". Emoji sits
  on the group-tinted squircle (G1, G3).
- Page length is about 2.3 screens (was 4+, D3).

## Budget: what changed and why
- **Month as the large title** ("November ⌄", tap for the month menu; subtitle "2026 · Leeftijd van je geld 57 dagen"). This
  removes the double header (B6).
- **RTA as the graphite slab, not a teal block** (B1, DK1): € 312,40 large, a plain-language verdict ("Kerst en de gemeentelijke
  belastingen missen nog geld. Daarna blijft er € 224,40 vrij."), the auto-assign button **with its amount** ("Nog nodig
  € 88,00", ynab 7.1 #1), and the one tinted action "Toewijzen" (mint on graphite). The ⓘ opens the breakdown (B9).
- **An overspending banner, only when it exists** ("Uit eten is overbesteed · Dekken", ynab 7.1 #5).
- **A segmented control** (Alles / Nog nodig 2 / Beschikbaar) instead of four chips; a count shows only when above 0 (B7).
- **Group headers** in sentence case 17/600 with the available total aligned to the amount column. "Beschikbaar" appears once as a column
  caption (B8). Groups are separated by space and type, not by grey bands.
- **Rows**: emoji on the group tint (no rainbow dots, B3), a **4px bar for every category** (B5): spent of assigned in the group hue,
  paid fixed costs at 45% opacity ("✓ betaald"), the overspent part in brick, underfunded targets in amber. A **pace tick** at day 18/30 sits on
  the Variabele Kosten rows. **Zero is plain muted text "€ 0,00"** with no pill (B2). Pills only for problems: overspent brick + minus icon
  + border, underfunded amber + half-ring, always with a shape (ynab 7.1 #11). Hints are neutral ("van € 450,00"); only "nog € 38,00"
  keeps the warning colour (B4, B13). Long names wrap instead of truncating.
- Dark mode: warm graphite surfaces (DK3), the slab lifts one step, and status colours are softened (B13).

## Notes for implementation
- `ui-rounded` renders only in Safari. The screenshots use SF Pro for the hero numbers.
- The glass, the scroll edge and the inline title are plain CSS. The scroll class is toggled by a 1-line listener (the app can use
  `animation-timeline: scroll()` on Safari 26).
- The slab is content, not chrome: it is solid, scrolls with the page and is never blurred.
- Amounts use the app's format (`€ 1.234,56`, `€ -68,13`, `+€ 3.450,00`) with a non-breaking space after the euro sign.
