# Grafiet & Papier — design system for Financiën (2026-12)

The chosen direction after three mockup directions were judged (design/mockups/directions/, scores: Grafiet 8/8/7.5,
Papier 7/7.5/8, Glas 6/5.5/6). It takes **Grafiet's structure** (one graphite hero slab on Overzicht and Budget, verdict sentences,
YNAB-style bars) and **Papier's skin** (warm paper, ink-blue accent, Bear-like typography, ink/cream primary buttons), plus a few
ideas from Glas. This document is the source of truth for the final mockups and the implementation. UI copy is Dutch.

Read with: design/brief.md (owner taste, fictional data), the research in the scratchpad (paths in the brief), and the judges'
must-fix list summarised in §10.

---

## 1. Principles
1. **Paper for content, glass for chrome.** Lists, cards, charts and money sit on opaque warm paper. Glass appears only on the floating
   navigation layer: the capsule tab bar, one toolbar capsule (privacy eye + menu), and temporary sheets/menus. Never glass on glass.
2. **Type makes the hierarchy.** Size, weight and three ink levels before borders and fills. Sentence-case headers written by the app.
   **User data is never transformed**: group and category names render exactly as stored (e.g. "Maandelijks Vast").
3. **Neutral by default, colour means something.** Expenses are ink. Income is green with "+". Amber = needs money, brick = overspent,
   always with an icon/shape. The accent (ink-blue) is for interaction and selection only. Category colour only as a very soft tint
   behind the emoji and as muted chart fills.
4. **One hero per screen.** Overzicht and Budget get the graphite slab; other screens use a large title and calm grouped lists.
5. **Every screen answers its question in 3 seconds**, with a one-sentence verdict generated from data.
6. **Calm at rest, alive on touch.** Springs for sheets, lens and presses; no idle animation; reduced motion respected.

## 2. Colour tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F3F1EC` | `#161514` | canvas (warm paper / warm graphite) |
| `--surface` | `#FDFCFA` | `#201F1D` | cards, rows, sheets |
| `--surface-2` | `#F7F5F1` | `#272623` | nested panels, inset areas, glass fallback base |
| `--sunken` | `#ECE9E3` | `#2E2C29` | inputs, segmented track, steppers, progress track |
| `--sunken-2` | `#ECE9E3` | `#34322E` | inputs and neutral tiles inside a `--surface-2` panel in a sheet (dark needs one step up) |
| `--scrim` | `rgba(0,0,0,.20)` | `rgba(0,0,0,.52)` | sheet scrim (not blurred); dark needs more to separate a `#201F1D` sheet from a `#161514` page |
| `--hair` | `rgba(41,35,27,.10)` | `rgba(255,246,232,.09)` | 0.5px separators |
| `--hair-strong` | `rgba(41,35,27,.16)` | `rgba(255,246,232,.15)` | input borders, focus-less outlines |
| `--ink` | `#1F1E1B` | `#EDEAE4` | titles, amounts |
| `--ink-2` | `#64605A` | `#AAA59C` | secondary text (≥ 5:1) |
| `--ink-3` | `#6F6A63` | `#928D84` | meta, axis labels, zero amounts (≥ 4.5:1 on bg and surface) |
| `--accent` | `#3E5C86` | `#93AEDA` | links, selected tab glyph/label, focus ring, chart highlight |
| `--accent-soft` | `rgba(62,92,134,.12)` | `rgba(147,174,218,.16)` | selected row, active filter |
| `--pos` | `#2E7552` | `#7FC29E` | income "+", positive deltas, funded check |
| `--pos-soft` | `#E6F0E9` | `rgba(127,194,158,.14)` | funded pill background (rarely) |
| `--warn` | `#8A5A0E` | `#E2B068` | underfunded text/icon |
| `--warn-soft` | `#F6EEDC` | `rgba(226,176,104,.14)` | underfunded pill |
| `--warn-bar` | `#C4902F` | `#D7A256` | hatched "still needed" bar segment |
| `--neg` | `#A3402D` | `#F0937F` | overspent text/icon, negative balance |
| `--neg-soft` | `#F8E9E4` | `rgba(240,147,127,.14)` | overspent pill (+ 1px border `--neg` at 30%) |
| `--neg-bar` | `#BE5640` | `#E0806B` | overrun bar segment |
| `--bar-spent` | `#D9D3C9` | `#4A4742` | spent part of a budget bar |
| `--bar-avail` | `#5B574F` | `#BDB7AD` | available part of a budget bar (matches the big number) |

**Graphite slab** (hero, content layer — opaque, scrolls with the page):

| Token | Light mode | Dark mode |
|---|---|---|
| `--gr` → `--gr-top` (vertical gradient) | `#2A2926` → `#36342F` | `#2C2B28` → `#383631` |
| slab rim | `inset 0 1px 0 rgba(255,255,255,.08)` | `inset 0 1px 0 rgba(255,255,255,.10), 0 0 0 .5px rgba(255,246,232,.10)` |
| slab shadow | `0 18px 40px -18px rgba(30,25,15,.45)` | `0 18px 40px -18px rgba(0,0,0,.7)` |
| `--on-gr` / `--on-gr-2` / `--on-gr-3` | `#F5F2EC` / `#C3BDB3` / `#A7A197` | same |
| primary on slab ("Toewijzen") | cream capsule `#F5F2EC`, text `#1F1E1B` | same |
| secondary on slab | `rgba(255,255,255,.10)` fill, `--on-gr` text, `inset 0 0 0 .5px rgba(255,255,255,.14)` | same |
| chart on slab | line `#E9E4DB` 1.75px, area `rgba(233,228,219,.14)`→0, grid `rgba(255,255,255,.07)` | same |
No mint, no glow. In dark mode the slab is one step lighter than `--surface` and carries the hairline rim so it reads as the hero.

**Primary buttons outside the slab**: ink capsule (`--ink` fill, `--surface` text). Secondary: `--sunken` fill, `--ink` text.
Destructive: `--neg` text on `--sunken`. Links: `--accent`.

**Category colour (calm derivation, in code).** The DB keeps the user's stored hex. A helper `calmCategoryColor(hex)` converts to
OKLCH and returns, for light and dark:
- `tile`: L 0.955 / 0.30, C = min(C, 0.030), same hue — the squircle behind the emoji;
- `fill`: L 0.60 / 0.74, C = min(C, 0.075) — chart fills (donut/treemap/bars) and the category's single-focus charts;
- `ink`: L 0.45 / 0.82, C = min(C, 0.07) — glyph/initial on the tile when there is no emoji.
CSS gets both themes via inline custom properties (`--cat-tile-l`, `--cat-tile-d`, …) selected under `prefers-color-scheme`.
Uncategorised = neutral `--sunken` tile with a dashed `--hair-strong` outline and "?" in `--ink-3`.
**Palette note.** Calm fills can land close together (Energie `#947D4A` vs Uit eten `#A67259`). In donuts and stacked bars never
place two fills of similar hue next to each other: order by size and swap neighbours, or merge one into Overig (`--bar-spent`).

## 3. Typography
System stack: `-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, sans-serif`.
Display (hero numbers, large titles optional): `ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif`.
Every amount: class `amt`, `font-variant-numeric: tabular-nums`. If `ui-rounded` loses tabular figures on device, hero numbers keep
rounded (single figure) and list amounts use SF Pro.

| Style | Size/line | Weight | Use |
|---|---|---|---|
| Large Title | 34/41 | 700, −0.01em | screen title (left-aligned), month on Budget |
| Hero number | 50/54 display | 700, −0.025em | slab number; `€` and cents at 0.56em in `--on-gr-2` (or `--ink-2` off-slab) |
| Title 2 | 22/28 | 700 | section titles ("November", "Rekeningen") |
| Card number | 32/38 display | 700 | e.g. Uitgegeven € 2.081,09; cents full size (small cents only on the hero number) |
| Headline | 17/22 | 600 | group headers, sheet titles, attention row title |
| Body | 17/22 | 400 | row titles (payee, category) |
| Row amount | 17/22 | 500 tnum | amounts in rows |
| Callout | 16/21 | 400 | verdict sentence on cards |
| Subheadline | 15/20 | 400 | verdict on slab, secondary lines |
| Footnote | 13/18 | 400/600 | meta lines, day headers (600), captions |
| Caption | 12/16 | 500 | axis labels, badges |
| Tab label | 10/12 | 600 | tab bar |
Phone base font 17px. Use `rem` for the scale; on iOS set `html { font: -apple-system-body }` (feature-detected) so Larger Text
flows through. Rows wrap (amount under the title) at large sizes instead of truncating amounts.

## 4. Geometry and spacing
4-pt rhythm: 4 · 8 · 12 · 16 · 20 · 24 · 32. Phone side gutter 16px. Section gap 28–32px; section title sits 10px above its card.

| Element | Radius | Notes |
|---|---|---|
| Graphite slab | 26 | padding 20 |
| Grouped card (list) | 22 | rows inside: no radius; tile r = 22 − 14 ≈ 9–10 |
| Single-row card (attention, banner) | 20 | |
| Emoji/category tile | 36px box r10 (list), 44px r12 (sheet hero), 28px r8 (compact) | emoji 20px / 24px / 16px |
| Buttons, chips, inputs, segmented, pills | capsule | button 44 high; sheet-footer button 50 high r25 17/600 (`.btn-lg`, only in `.sh-actions`); segmented 36 (hit area 44); pill 26; field 52, inline field 38 |
| Floating tab bar | 62 high, r31, inset 16px sides / ~21px bottom (`max(12px, safe-b − 13px)`) | padding 4, lens r27 |
| Toolbar capsule | 44 high r22 | two 42×40 buttons, 0.5px hairline divider |
| Sheet (phone) | 47 | inset 8px left/right/bottom; two detents (medium, large, see §6); desktop centred dialog r26, max 560 wide |
| Menu/popover | 22 | items r16 (22 − 6) |
Rows: transaction ≥ 60px, budget ≥ 64px, menu 52px. Tap targets ≥ 44×44 (use `::after` hit-area expansion for small controls).

## 5. Glass (navigation layer only)
Budget: **2 persistent** backdrop layers (tab bar, toolbar capsule) + **1 temporary** (sheet chrome or menu). Scroll edges are
gradient-only. Range control, month steppers, Toewijzen, segmented controls and banners are **never** glass.

```css
.glass {
  background: var(--surface-2);                       /* fallback first */
  box-shadow: inset 0 1px 0 rgba(255,255,255,.95), inset 0 0 0 .5px rgba(255,255,255,.55),
              inset 0 -1px 0 rgba(40,30,20,.08), 0 12px 30px -10px rgba(40,30,15,.28), 0 2px 6px rgba(40,30,15,.07);
}
@supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
  .glass { background: rgba(250,248,244,.72); -webkit-backdrop-filter: blur(24px) saturate(180%); backdrop-filter: blur(24px) saturate(180%); }
}
/* dark: background rgba(44,42,38,.68); rims .22/.09; lower edge rgba(0,0,0,.45); shadow rgba(0,0,0,.6) */
```
Optional 1px gradient ring via `::before` with `-webkit-mask-composite: xor; mask-composite: exclude` (both declared).
Things on glass (selected-tab lens, pressed state) use a plain fill: `rgba(40,34,26,.075)` / dark `rgba(255,248,235,.11)`.
Selected tab: glyph + label in `--accent`, only under the lens. Unselected: `--ink` at 85%.
Settings › Weergave › **Glas: Helder / Getint / Uit** (`<html data-glass>`, set before first paint): Getint raises alpha to .88/.84;
Uit = solid `--surface-2`, no blur. `prefers-contrast: more` → solid + 1px outline. `prefers-reduced-motion` → no springs.

**Top bar**: transparent. A gradient-only scroll edge (opaque `--bg` through the inline title's baseline + 8px, fading out over 40px)
appears after 24px of scroll, with a centred inline title (17/600) + optional subtitle (13, `--ink-2`) that fades in. The large title
scrolls away. The toolbar capsule stays top-right. **Bottom**: a gradient fade behind the tab bar so text never shows through labels.

## 6. Components
- **Graphite slab**: label (15/500 `--on-gr-2`) · hero number · verdict (15/21 `--on-gr-2`, key amounts in `--on-gr` 600) ·
  optional chart · actions row. ≤ 200px tall on Budget (≥ 4 category rows visible on first screen).
- **Attention row** (only when needed): 36px amber tile with ⚠ glyph, "2 punten vragen aandacht" (17/600) + reasons (13 `--ink-2`), chevron.
- **Status banner** (Budget, only when overspent > 0): brick ⊖ tile, "Uit eten is overbesteed", "€ 26,20 meer dan toegewezen", capsule
  button "Dekken".
- **Segmented control**: `--sunken` track 36px, selected segment `--surface` + soft shadow, counts as small badges only when > 0
  (amber for Nog nodig, brick for Overbesteed). The Overbesteed segment exists only when count > 0.
- **Budget row**: tile(emoji) · name (17/400, wraps) · right: available (17/500 tnum; zero = `--ink-3` "€ 0,00"; pills only for
  underfunded/overspent) · below the name a 4px bar spanning the text column to the amount column's left edge, then a meta line
  (13, `--ink-2`). Bar = assigned (or target) width; light part = spent (`--bar-spent`), dark part = available (`--bar-avail`);
  overrun = `--neg-bar` end segment; underfunded = hatched `--warn-bar` segment for the missing part
  (`repeating-linear-gradient(135deg, var(--warn-bar) 0 3px, transparent 3px 6px)`). **Paid fixed costs and rows with nothing
  assigned and nothing spent show no bar** — just the meta line. Pace tick (1×8px, `--ink-3` 50%) only on rows with spending and no
  target, explained once in the column caption ("│ = tempo t/m vandaag").
  Meta copy (data-generated): "€ 312,35 van € 450,00 uitgegeven"; "✓ betaald"; "€ 45 per maand · op schema"; "✓ Doel bereikt";
  "+€ 200,00 toegewezen in november"; warn: "Nog € 38,00 nodig vóór 31 jan"; neg: "€ 26,20 te veel uitgegeven · **Dekken**".
- **Group header**: name exactly as stored (17/600), chevron, available total right-aligned with the amount column (15/500 `--ink-2`).
  Column caption once above the first group: "Categorie" … "Beschikbaar" (13/600 `--ink-3`).
- **Transaction row**: 36px tile (calm category tint + emoji; uncategorised dashed "?"), payee (17/400, 1 line), meta (13 `--ink-2`:
  "Boodschappen · Betaal"; uncategorised meta "Kies categorie" in `--accent`), amount right (17/500 tnum; expense ink `€ -68,13`;
  income `--pos` `+€ 3.450,00`; transfer `--ink-2` with ⇄). Pending: italic meta "In behandeling". Split: neutral split tile, meta
  "Gesplitst · 2". **No coloured dots** for split parts (non-negotiable 4); the split editor shows one muted allocation bar (`.alloc`).
  Split parts are called **delen** ("Deel toevoegen", "2 delen"); "regel" only means the categorisation rule that "Onthoud deze
  verdeling" creates.
- **Day section**: header outside the card: "Vandaag" / "Gisteren" / "Maandag 16 november" (13/600 `--ink-2`) and the day total
  right (13 `--ink-3` tnum). Rows in a grouped card per day, hairlines inset to the text start. **Day totals leave out transfers
  between own accounts and include pending transactions.** Budget activity leaves pending out until it is booked (so Kleding can show
  € 0,00 next to a pending Zalando).
- **Account row**: 36px neutral tile with a line glyph (card, piggy bank, wallet), name (17/400), masked number as its own muted token
  "··6789", balance right (17/500). Flags inline: amber **"saldo geschat"** with ⚠ (never "onbekend" next to a shown balance);
  Rekeningen explains it once in a footnote ("Geschat uit je transacties sinds het laatste afschrift."). Attention-row reason:
  "Creditcardsaldo geschat · 10 zonder categorie".
- **Chevrons**: rows in navigation lists (Meer, Rekeningen, report detail lists) end in a chevron; rows on dashboard summary cards
  (Overzicht, desktop Overzicht) that are tappable as a whole get none.
- **Toolbar capsule**: only on screens that show amounts or have a menu (all tabs except Meer, and pushed pages like Rekeningen).
  Meer and Weergave have none: no amounts, no menu, and the privacy switch sits in their list.
- **Ranked bar list** ("Grootste uitgaven"): tile · name · amount; under it a 6px bar on `--sunken` track in the category's calm fill.
- **Charts**: hand-written SVG. Line 1.75–2px round caps; area gradient 14%→0; ≤ 3 dashed gridlines (`--hair`); labels 12px `--ink-3`
  on the trailing edge, class `amt y-tick`; no axis lines. Net worth: 1M/3M daily, 6M weekly closes, 1J/Alles month-end closes
  (step-free, straight segments). Pace chart: cumulative spending this month (solid accent) vs last month to the same day (dotted
  `--ink-3`), today dot. Scrubbing updates the header figure. Comparison = dotted, everywhere.
- **Sheet**: inset 8px, r47, `--surface` panel (opaque: sheets hold forms), grabber, header with a round `--sunken` close (✕) on the
  left, centred title (17/600). Enters with 400ms `cubic-bezier(.32,.72,0,1)` slide + fade of the `--scrim` (.20 light / .52 dark,
  not blurred); exits 250ms. Drag down on the grabber/header to dismiss. While a sheet is open the tab bar is covered (no glass under
  glass), the page behind stays put, and the status bar stays above the scrim.
  - **Detents**: *medium* = content height, or fixed at a stop (Budget sheets stop just below the title + subtitle);
    *large* = iOS page sheet, the presenting screen recedes into a dimmed card on black. One large style only.
  - **Confirm rule**: *edit sheets* (Categorie, Splitsen) confirm with "Gereed" (ink capsule) in the header; *action sheets*
    (Dekken, Toewijzen) have no header action and end with a full-width 50px verb button that names the result ("Verplaats € 26,20",
    "Wijs € 88,00 toe"). Detail sheets where every row applies at once (Transactie) have neither.
  - **Inside**: nested panels are `--surface-2` with a 0.5px `--hair` ring; inputs/neutral tiles in them use `--sunken-2`. One hero
    (44px tile, name 22/700, number 34/41 display, optional sub line or pill), one section-head pattern (13/600 label + trailing meta or
    accent link), capsule fields (52) and two-line quick-amount capsules whose label says what a tap does ("Nog nodig +€ 38,00" adds,
    "Gemiddeld € 31,20" sets the value).
- **Grouped list (settings/menus)**: section header outside (13/600 `--ink-2`), 52px rows, neutral 30px glyph tiles (`--sunken` +
  `--ink-2` glyph), chevrons `--ink-3`.
- **Empty states**: 44px line glyph in `--ink-3`, title 17/600, one sentence 15 `--ink-2`, one text button.
- **Toasts**: glass-free, `--ink` capsule with `--surface` text (light) / `--surface-2` with `--ink` text (dark), above the tab bar.

## 7. Icons
24-grid line icons, stroke 1.75, round caps (extend `web/src/components/icons.tsx`). Tabs: house (Overzicht), **wallet** (Budget, never
an envelope), arrows-left-right (Transacties), chart-bar (Rapporten), ellipsis-circle (Meer). 26px in the tab bar.

## 8. Screens
**Overzicht** (≈ 2–2.5 screens): large title + date · Vermogen slab (number, verdict "Gegroeid met +€ 860,23 in 30 dagen en
+€ 7.135,34 sinds januari.", month-end line chart, compact range chip "1 jaar ⌄", quiet text line "Bezittingen € 22.165,96 ·
Schulden € 137,65") · attention row · budget row "Klaar om toe te wijzen € 312,40 · ⊖ 1 overbesteed · ◔ 2 nog nodig ›" ·
"November" card (Uitgegeven + verdict + pace chart, Inkomsten / Over deze maand) · "Grootste uitgaven" top 3 · "Binnenkort"
(vertical, needs-money first, max 3) · Rekeningen · Recent (5 rows) · link "Alle transacties".

**Budget**: large title "November ⌄" with sunken ‹ › steppers; subtitle "Nog 12 dagen · Leeftijd van je geld 57 dagen" ·
RTA slab (€ 312,40; verdict "Kerst en Gemeentelijke belastingen missen nog € 88,00. Daarna blijft er € 224,40 vrij."; secondary
"⚡ Nog nodig € 88,00", primary cream "Toewijzen"; ⓘ opens the breakdown) · overspent banner · segmented · groups in stored order ·
inline scrolled title "November" / "€ 312,40 toe te wijzen". Category sheet (large detent): hero (tile, name, available big, breakdown), assign field with
quick capsules carrying amounts ("Nog nodig +€ 38,00", "Vorige maand € 30,00", "Gemiddeld € 31,20"), target card with a ring, recent
activity (Gemeentelijke belastingen: previous charge € -241,80 on 27 feb). Toewijzen sheet (medium): every strategy shows the extra
amount it takes from Klaar om toe te wijzen ("Nog nodig +€ 88,00", "Als vorige maand +€ 0,00 · al gelijk" disabled, "Gemiddeld
uitgegeven +€ 62,50"); an option worth € 0,00 or more than is available is disabled with a one-line reason. Dekken sheet (medium):
preselects the source with most room (Boodschappen) and says why a source is risky (Kleding: "€ 59,95 onderweg").

**Transacties**: large title + a two-line subtitle ("523 transacties" / "In +€ 44.116,75 · Uit € 37.038,44") · search capsule (`--sunken`, 44px)
+ round filter button · segmented "Alles / In / Uit" · optional review row "10 zonder categorie · Bekijken" · day sections.
Transaction sheet: hero (44px tile, payee 22/700, amount 34 display, "dinsdag 17 november · Creditcard"), grouped actions
(Categorie ›, Splitsen ›, Overboeking toggle, Notitie), "Technische details" disclosure (closed). Split editor = large detent pushed
inside it: summary card with the allocation bar and "✓ Alles verdeeld € 0,00" (`--pos` check, amount `--ink-3`; `--warn` only while
something is left), parts with inline 38px amount fields, "Deel toevoegen", "Onthoud deze verdeling" (creates a rule), "Gereed".

**Rapporten**: large title + period chip ("Laatste 12 maanden ⌄") · summary card (In / Uit / Netto, three columns) · report list cards
with mini previews (Uitgaven per categorie → ranked bars; Inkomsten en uitgaven → quiet bars: income `--pos` at 70%, expenses
`--bar-avail`/grey, net = accent line, partial month dashed; Vermogen (card number, full-size cents); Vaste lasten; Top ontvangers)
→ each opens a detail page. A detail page reuses the same period chip in its title row (no second period control) and a short large
title ("Uitgaven", subtitle "Per categorie · 1 dec 2025 – 18 nov 2026"). Category names wrap everywhere; ellipsis only on payee titles.

**Rekeningen**: large title, net-worth line, grouped list per type (subtotal only with ≥ 2 accounts), "+" in the toolbar capsule menu.
**Meer**: grouped lists (Gegevens binnenhalen: Importeren, Bankkoppeling · Indelen: Categorieën, Regels · App: Weergave (Glas),
Bedragen verbergen, Gegevens, versie + "Laatst bijgewerkt vandaag 07:15 · Rabobank"). One sync time everywhere (desktop sidebar:
"Bijgewerkt om 07:15 · Vandaag · Rabobank").

**Desktop (≥ 900px)**: floating inset **graphite sidebar** (inset 10px, r22, `--gr` colours, `--on-gr` text, monochrome icons, selection =
`rgba(255,255,255,.10)` fill with cream text; Beheer items in Meer's order: Importeren, Bankkoppeling, Categorieën, Regels, Weergave,
Gegevens), content column left-aligned with a page toolbar (title left, actions right). Desktop inputs and chips are capsules too
(inline table field, inspector field, quick amounts). Net-worth chart: plain line with only the "now" dot (no month markers). Budget ≥ 1280px:
table + inspector (inspector = paper cards, sticky with a bottom fade). Dashboard: two-column grid with `align-items: start`; the slab
spans the left column top.

## 9. Motion
Sheets 400ms in / 250ms out `cubic-bezier(.32,.72,0,1)`; tab lens spring `linear()` ~450ms (transform only); presses `scale(.97)` 120ms;
changed amounts cross-fade 150ms; charts draw in once (500ms) on first view. `prefers-reduced-motion`: fades only.

## 9b. Terms (UI copy)
"Doel bereikt" (never "gehaald") · "Wijzigen" (never "Bewerken") for goal/note · "Gereed" confirms an edit sheet · "saldo geschat" for
an estimated card balance · split parts are "delen", "regel" is a categorisation rule · "In behandeling" for pending rows.

## 10. Must-fix list from the judges (all addressed above; verify in mockups and implementation)
ink-blue accent, no mint/teal; no assets/debts bar; month-end net-worth chart; slab lift in dark mode; slab only on Overzicht and
Budget; glass budget 2+1; glass visible on paper (rim + shadow); user names untouched; no double lines on budget rows; quiet paid
rows; bar convention matches the number; pace tick explained; 17px row titles; wallet tab icon; nothing clipped in scrollers;
`.amt` on every money string including chart ticks and inline titles; AA contrast for `--ink-3` and slab text; 44px hit areas;
`-webkit-mask-composite: xor` alongside `mask-composite`; groups in stored order; tints derived in code from stored colours.
