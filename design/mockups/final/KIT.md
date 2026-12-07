# kit.css: class reference (Grafiet & Papier final mockups)

Source of truth: `design/DESIGN.md`. Files in this folder:
- `kit.css`: tokens (§2–5, light + dark) and all components below. Each block in the file has a commented HTML usage example.
- `sprite.svg`: icon symbols (24-grid, stroke 1.75). Paste the `<svg class="sprite">…</svg>` block inline at the end of `<body>`. External `<use href="sprite.svg#…">` does not work from `file://`.
- `kit.html`: a gallery of every shared component. `kit.html#sheet` shows an edit sheet with its scrim.
- `overzicht.html` and `budget.html`: reference screens. Copy their skeleton. `desktop-*.html` for the desktop shell.
- `index.html`: gallery of all screenshots with what changed compared to the current app.
- The five sheet pages (`transactie`, `splitsen`, `categorie`, `dekken`, `toewijzen`) are generated: base screen (`transacties.html` or
  `budget.html`) + a fragment in `src/sheets/`, by `node src/build.mjs`, which also re-injects `sprite.svg` into every page.
  `python3 src/gallery.py` regenerates `index.html`; `src/pace.mjs` holds the pace-chart series.

## Page skeleton (phone, 390×844, window scrolling)
```html
<html lang="nl" class="phone">  <!-- .phone = 54px status / 34px home safe areas + centred 390px frame on wide windows -->
<head>… <link rel="stylesheet" href="kit.css"><style>/* page-only CSS */</style></head>
<body>
  <div class="statusbar" aria-hidden="true"><span class="sb-time">9:41</span><span class="sb-glyphs">(3 svgs, copy)</span></div>
  <div class="island" aria-hidden="true"></div>
  <div class="scroll-edge" aria-hidden="true"></div>
  <div class="topbar-title" aria-hidden="true"><b>Transacties</b><small>523 transacties</small></div>
  <div class="glass toolbar" role="toolbar" aria-label="Acties">
    <button class="tb-btn" aria-label="Bedragen verbergen"><svg class="i"><use href="#i-eye"/></svg></button><span class="tb-sep"></span>
    <button class="tb-btn" aria-label="Menu"><svg class="i"><use href="#i-ellipsis"/></svg></button></div>
  <main class="page"> <header class="title-block">…</header> … </main>
  <div class="bottom-fade" aria-hidden="true"></div>
  <nav class="glass tabbar" aria-label="Hoofdnavigatie" style="--tab:2">…5 tabs…</nav>
  <div class="home-ind" aria-hidden="true"></div>
  <svg class="sprite">…</svg>
  <script>(()=>{const h=document.documentElement,f=()=>h.classList.toggle('is-scrolled',scrollY>24);addEventListener('scroll',f,{passive:true});f();})();</script>
</body></html>
```
Header layout: the toolbar capsule floats in the nav row (y 56–100). The large title row sits below it (y 98–139), with optional trailing controls such as the month steppers, then the subtitle. `.page` already pads for the status bar, the toolbar row and the tab bar.

## Tokens (CSS custom properties)
Colour: `--bg --surface --surface-2 --sunken --sunken-2 --scrim --hair --hair-strong --ink --ink-2 --ink-3 --accent --accent-soft --pos --pos-soft --warn --warn-soft --warn-bar --neg --neg-soft --neg-bar --bar-spent --bar-avail --seg-on`.
`--sunken-2` = inputs and neutral tiles inside a `--surface-2` panel in a sheet (light = `--sunken`, dark `#34322E`). `--scrim` = sheet scrim (light `rgba(0,0,0,.20)`, dark `.52`). Never hardcode either.
Slab: `--gr --gr-top --gr-rim --gr-shadow --on-gr --on-gr-2 --on-gr-3 --gr-hair --cream --on-cream`.
Glass: `--glass-bg --glass-bg-tinted --glass-rim-top --glass-rim --glass-edge --glass-shadow --glass-press --glass-ring`.
Type (font shorthands in rem, 1rem = 17px): `--t-large --t-hero --t-title2 --t-cardnum --t-headline --t-body --t-callout --t-subhead --t-footnote --t-caption --t-tab`. Use them as `font:var(--t-body)`. Families: `--font` and `--font-display`.
Geometry: `--gutter --r-slab --r-card --r-card-1 --r-sheet --r-menu --tabbar-h --safe-t --safe-b --tabbar-b --fx --amt-col`. Motion: `--ease-sheet --ease-spring`.
Glass modes: `<html data-glass="helder|getint|uit">`. `prefers-contrast: more` makes glass solid with an outline. `prefers-reduced-motion` reduces motion to fades.

## Components (one line each)
| Component | Usage |
|---|---|
| Amount (always) | `<span class="amt">€&nbsp;1.234,56</span>` · income `amt-pos` · zero `amt-zero` · transfer `amt-transfer` |
| Icon | `<svg class="i"><use href="#i-wallet"/></svg>` (ids are listed in sprite.svg) |
| Status bar / island / home | `.statusbar > .sb-time + .sb-glyphs` · `.island` · `.home-ind` |
| Glass material | `.glass` (navigation only: `.toolbar`, `.tabbar`, a temporary menu) |
| Toolbar capsule | `<div class="glass toolbar"><button class="tb-btn">…</button><span class="tb-sep"></span><button class="tb-btn">…</button></div>` |
| Large title + subtitle | `<header class="title-block"><div class="title-row"><h1 class="large-title">Budget</h1></div><p class="subtitle">…</p></header>` |
| Period chip (title-row trailing control) | `<button class="period-chip hit">Laatste 12 maanden<svg class="i"><use href="#i-chev-d"/></svg></button>` (paper, never glass). A detail page reuses its parent's chip; no second period control |
| Back link (pushed pages) | `<div class="nav-edge"></div><a class="nav-back" href="meer.html" aria-label="Terug naar Meer"><svg class="i"><use href="#i-chev-l"/></svg>Meer</a>` |
| Title menu chevron | `<h1 class="large-title">November<span class="title-chev"><svg class="i"><use href="#i-chev-d"/></svg></span></h1>` |
| Month steppers | `<div class="steppers"><button class="stepper hit" aria-label="Oktober">#i-chev-l</button><button class="stepper hit">#i-chev-r</button></div>` (inside `.title-row`) · disabled: `aria-disabled="true"` |
| Search + filter | `<div class="search-row"><label class="search" role="search">#i-search<input type="search" placeholder="Zoek in transacties"></label><button class="filter-btn hit">#i-sliders</button></div>` |
| Inline scrolled title + edge | `<div class="scroll-edge"></div><div class="topbar-title"><b>November</b><small><span class="amt">€&nbsp;312,40</span> toe te wijzen</small></div>` and the scroll script toggles `html.is-scrolled` |
| Tab bar + lens | `<nav class="glass tabbar" style="--tab:1"><span class="tab-lens"></span><a class="tab" aria-current="page"><svg class="i">…</svg><span>Budget</span></a>…</nav>` icons: `i-house i-wallet i-swap i-chart i-more` |
| Bottom fade | `<div class="bottom-fade" aria-hidden="true"></div>` (before the tab bar) |
| Section title | `<div class="section-head"><h2 class="section-title">Rekeningen</h2><a class="section-link" href="#">Beheren<svg class="i"><use href="#i-chev-r"/></svg></a></div>` |
| Graphite slab | `<section class="slab"><div class="slab-head"><span class="slab-label">Vermogen</span><button class="slab-chip hit">1 jaar #i-chev-d</button></div><div class="hero-num amt"><span class="cur">€</span>22.028<span class="cents">,31</span></div><p class="slab-verdict">… <b class="amt">+€&nbsp;860,23</b> …</p>…<p class="slab-foot">…</p></section>` · info button `.slab-icon.hit` · actions `.slab-actions` |
| Hero number off-slab | `.hero-num` (€ and cents switch to `--ink-2` automatically). Small cents only here |
| Card number | `<div class="card-num amt">€&nbsp;2.081,09</div>` (32/38 display, full-size cents; Uitgegeven, Vermogen on paper) |
| Grouped card | `<section class="card">rows…</section>` (r22) · single-row card `.card.card-1` (r20) |
| Generic row | `<a class="row"><span class="tile">…</span><span class="row-main"><span class="row-title one-line">…</span><span class="row-meta">…</span></span><span class="row-trail"><span class="row-amt amt">…</span><span class="row-note">…</span></span>[<span class="row-chev">#i-chev-r</span>]</a>` |
| Title + amount on one line | `<span class="row-main"><span class="row-line"><span class="row-title">…</span><span class="row-amt amt">…</span></span><span class="row-meta">…</span></span>` |
| Hairlines | automatic between rows in a `.card`, inset to the text start (`--row-inset`, default 64px) |
| Category tile | `<span class="tile" style="--cat-tile-l:#E3F6E6;--cat-tile-d:#233226">🛒</span>` · sizes `.tile-lg` (44) `.tile-sm` (28) · `.tile-neutral` `.tile-uncat` ("?") `.tile-warn` `.tile-neg` |
| Attention row | `<a class="card card-1 row attn"><span class="tile tile-warn">#i-alert</span><span class="row-main"><span class="row-title strong">2 punten vragen aandacht</span><span class="row-meta">…</span></span><span class="row-chev">…</span></a>` |
| Status banner | `<div class="card card-1 row banner"><span class="tile tile-neg">#i-minus-c</span><span class="row-main">…</span><button class="btn btn-sm btn-secondary hit">Dekken</button></div>` |
| Segmented | `<div class="seg"><button aria-pressed="true">Alles</button><button aria-pressed="false">Nog nodig<span class="seg-count warn">2</span></button></div>` · counts `.seg-count.warn` / `.neg` · max 3 segments on a phone · equal widths: `.seg.seg-eq` |
| Buttons | `.btn.btn-ink` · `.btn.btn-secondary` · `.btn.btn-destructive` · `.btn.btn-cream` (on slab) · `.btn.btn-on-slab` · `.btn-link` · `.btn-round.hit` (36px ✕) · modifiers `.btn-sm` (+`.hit`), `.btn-lg` (50 high, r25, 17/600: sheet footers only), `.btn-block` |
| Pills | `<span class="pill pill-warn"><svg class="i"><use href="#i-need"/></svg><span class="amt">€&nbsp;210,00</span></span>` · `.pill-neg` with `#i-minus-c` · never for zero |
| Column caption | `<div class="col-caption"><span>Categorie<span class="pace-key"><i></i>= tempo t/m vandaag</span></span><span>Beschikbaar</span></div>` (Budget, report detail) |
| Group header | `<div class="group-head"><span class="group-name">Maandelijks Vast<svg class="i"><use href="#i-chev-d"/></svg></span><span class="group-total amt">€&nbsp;34,76</span></div>` |
| Budget row | `<a class="brow" style="--cat-tile-l:…;--cat-tile-d:…"><span class="tile">🛒</span><span class="brow-name">Boodschappen</span><span class="brow-amt amt">€&nbsp;137,65</span><span class="bar" style="--pace:60%"><i class="b-spent" style="flex:69.4"></i><i class="b-avail" style="flex:30.6"></i><b class="b-tick"></b></span><span class="brow-meta">…</span></a>` |
| Budget bar segments | `.b-spent` (light) · `.b-avail` (dark, matches the number) · `.b-over` (brick end) · `.b-need` (hatched amber). `flex:` = share of the bar · `.b-tick` + `--pace` only on rows with spending and no target · no `.bar` on paid rows or rows with nothing assigned and nothing spent |
| Meta variants | `.meta-ok` (+ #i-check) · `.meta-warn` · `.meta-neg` (doubled-class specificity, so a page's own `.x-meta` colour never wins) · `<b class="meta-link">Dekken</b>` · any `*-meta` gets 13px inline glyphs |
| Transaction row | `<a class="row trow">tile · <span class="row-main"><span class="row-title one-line">Albert Heijn</span><span class="row-meta">Boodschappen · Betaal</span></span><span class="row-amt amt">€&nbsp;-68,13</span></a>` · `.meta-pick` "Kies categorie" · `.meta-pending` (+ #i-clock) · split: `.tile-neutral` #i-split + meta "Gesplitst · 2", **no dots** · transfer: `.amt-transfer` + #i-swap-h |
| Day section header | `<div class="day-head"><span>Vandaag</span><span class="day-total amt">+€&nbsp;3.369,47</span></div>` then a `.card` |
| Account row | `<a class="row arow"><span class="tile tile-neutral">#i-wallet</span><span class="row-main"><span class="row-title">Betaalrekening</span><span class="row-meta">Rabobank <span class="mask amt">··6789</span></span></span><span class="row-trail"><span class="row-amt amt">…</span>[<span class="flag-warn">#i-alert saldo geschat</span>]</span></a>` (flag copy is always "saldo geschat") |
| Ranked bar list | `<a class="row rank-row" style="--cat-tile-l;--cat-tile-d;--cat-fill-l;--cat-fill-d"><span class="tile">🏠</span><span class="rank-name">Huur</span><span class="rank-amt amt">…</span><span class="rank-meter"><span class="rank-bar"><i style="--w:55.3%"></i></span><span class="rank-pct amt">55%</span></span></a>` · in navigation lists `.rank-row.has-chev` + `.row-chev` · names wrap |
| Chart (SVG) | `<svg class="chart" viewBox="0 0 W H">` with `.grid` (dashed) · `.line` · `.line-cmp` (dotted comparison) · `.now` · `.dot` · `.dot-cmp` · `<text class="amt y-tick">` · `<text class="x-tick [strong]">` · area `<stop style="stop-opacity:.14">` (stop colour comes from CSS). Colours switch automatically inside `.slab` · legend `.chart-legend` + `.sw` / `.sw.sw-cmp` |
| Bar chart (in/uit) | `.bar-in` (--pos .70) · `.bar-out` (--bar-avail .55) · `.bar-out.bar-part` (open month, dashed) · `.net-halo` + `.net` (+ `.net-part`) + `.net-dot` · legend swatches `.blk.blk-in/-out/-part`, `.sw.sw-net` |
| Donut | `<svg class="chart donut">` · slices `<path class="sl" style="--cat-fill-l:…;--cat-fill-d:…">` · rest `<path class="sl sl-rest">` (--bar-spent) · `.lead` · `.dl-name` · `.dl-pct` · `.dn-num` / `.dn-sub` centre. No per-category classes |
| Split allocation bar | `<div class="alloc" role="img" aria-label="…"><i style="flex:25;--cat-fill-l:…;--cat-fill-d:…"></i>…</div>` (muted fills, row order) |
| Sheet | `<html class="phone sheet-open sheet-medium|sheet-large">` · `<div class="sheet-scrim"></div><section class="sheet" role="dialog" [style="--sheet-top:167px"]><div class="sheet-grabber"></div><header class="sheet-head"><button class="btn-round hit">#i-x</button><h2 class="sheet-title">…</h2><button class="btn btn-sm btn-ink hit">Gereed</button> or <span class="head-spacer"></span></header><div class="sheet-body">…</div></section>` · large: wrap the screen behind in `<div class="presenter" inert>` (recedes on black) |
| Sheet parts | hero `.sheet-hero` > `.tile.tile-lg` + `h3.sh-name` + `p.sh-sub` + `.hero-num` (34/41) + `.pill` (or `.sh-label` instead of tile+name) · section head `<div class="sh-sec"><h3>Doel</h3><a href="#">Wijzigen</a></div>` · nested panels: any `.card` (auto `--surface-2` + hairline) · footer `<div class="sh-actions"><button class="btn btn-lg btn-ink">Verplaats €&nbsp;26,20</button></div>` |
| Field | `<label class="field [is-focus]"><span class="field-label">In november</span><span class="field-value amt"><span class="cur">€</span>30,00</span></label>` + `<p class="field-foot">` · inline 38px: `<span class="field-sm amt [is-focus]" role="textbox"><span class="cur">€</span>-25,00</span>` |
| Quick amounts | `<div class="quick-amts"><button><small>#i-zap Nog nodig</small><span class="amt">+€&nbsp;38,00</span></button>…×3</div>` (two-line --sunken capsules, 52 high; "+" adds, no "+" sets) |
| Radio rows | `<label class="row choice is-on">tile · row-main · row-trail · <span class="radio" role="radio" aria-checked="true">#i-check</span></label>` |
| Checkmark list | `<label class="lrow sel"><input type="radio" checked>…<span class="sel-text"><span class="sel-title">Helder</span><span class="sel-sub">…</span></span><svg class="i sel-check">#i-check</svg></label>` |
| Breakdown | `<dl class="card breakdown"><div><dt>Over van oktober</dt><dd class="amt">€&nbsp;180,00</dd></div>…×3</dl>` |
| Progress ring | `<div class="ring-wrap"><svg class="ring" viewBox="0 0 64 64"><circle class="r-track" cx="32" cy="32" r="27"/><path class="r-need" d="…"/><path class="r-fill" d="…"/></svg><span class="ring-pct amt">85%</span></div>` (60 phone / 72 desktop via `--ring-size`) |
| Settings list | `<h3 class="list-head">Indelen</h3><section class="card list"><a class="lrow"><span class="tile tile-neutral lrow-tile">#i-tag</span><span class="lrow-title">Categorieën</span><span class="lrow-value">54</span><span class="row-chev">…</span></a></section><p class="list-foot">…</p>` · `.lrow-danger` · `.list.no-tiles` · two-line: `<span class="lrow-text"><span class="lrow-title">…</span><span class="lrow-sub">…</span></span>` |
| Status line | `<p class="status-foot [center]"><svg class="i">#i-check-c</svg><span>Laatst bijgewerkt vandaag 07:15 · Rabobank</span></p>` (under a list, or centred at a page end) |
| Empty slot | `<div class="row slot"><span class="tile tile-slot">#i-trend</span><span class="row-main">…</span><a class="btn-link">Toevoegen</a></div>` |
| Switch | `<span class="switch"><input type="checkbox" checked><i></i></span>` (inside a `label.lrow`) |
| Empty state | `<div class="empty"><svg class="i"><use href="#i-search"/></svg><h3>Geen transacties</h3><p>…</p><a class="btn-link">Filter wissen</a></div>` |
| Toast | `<div class="toast" role="status">Categorie gewijzigd<button class="toast-action">Ongedaan maken</button></div>` (fixed above the tab bar) |
| Helpers | `.hit` (44px target) · `.one-line` · `.pos .neg .warn .accent .ink-2 .ink-3` · `.delta` (arrow + amount) · `.sr-only` · `.stack-12` |
| Desktop shell (kit §26) | `<html class="desktop">` · `.sidebar` (`.sb-brand .sb-nav .sb-item[aria-current] .sb-count .sb-head .sb-foot`) · `.dmain` > `.dtb` (`.dtb-title .dtb-sub .dtb-actions`, `.mswitch`, `.glass.dcap`) · table `.tcol` (`--cols`) > `.tcap` / `.ghead` / `.card > a.trw[aria-selected]` (`.trw-main .trw-name .trw-sub .trw-meta .num`, inline `.field-sm`) · `.insp` > `.insp-scroll` + `.insp-fade` · slab `.range` |

## Calm category tints (computed with OKLCH per DESIGN §2; use these exact values on every screen)
Format: tile light / tile dark · fill light / fill dark (fill = chart and ranked-bar colour).
| Category | stored | `--cat-tile-l` / `-d` | `--cat-fill-l` / `-d` |
|---|---|---|---|
| 🏠 Huur | #3B82F6 | #E8F1FE / #252E3D | #6681AD / #8FACDB |
| ⚡️ Energie | #EAB308 | #F9EFDA / #352D1C | #947D4A / #C0A873 |
| 💧 Water | #06B6D4 | #DBF6FD / #1B3237 | #458C9C / #71B7C9 |
| 📱 Telefoon | #8B5CF6 | #F0EEFE / #2E2B3C | #8178A9 / #ACA2D7 |
| 📺 Streaming | #EF4444 | #FFEBE9 / #3C2826 | #A96F69 / #D69993 |
| 🛡️ Zorgverzekering | #14B8A6 | #DBF7F2 / #1C332F | #478F84 / #72BBAF |
| 🛒 Boodschappen | #22C55E | #E3F6E6 / #233226 | #5F8D68 / #89B992 |
| 🍽️ Uit eten | #F97316 | #FFECE3 / #3B2921 | #A67259 / #D39D82 |
| ⛽️ Brandstof | #F59E0B | #FEEDDB / #382B1D | #9D784D / #CAA377 |
| 🚆 OV | #6366F1 | #ECEFFE / #2A2D3D | #757CAD / #9EA7DA |
| 👕 Kleding | #EC4899 | #FEEAF1 / #3A282F | #A46D83 / #D197AE |
| 🎁 Cadeaus | #D946EF | #FAEAFC / #352937 | #96719B / #C29BC7 |
| 🚗 Wegenbelasting | #64748B | #E8F1FE / #242E3D | #718199 / #9BACC5 |
| 🏛️ Museumkaart | #A855F7 | #F4ECFF / #312A3A | #8A75A5 / #B5A0D2 |
| 🧾 Gemeentelijke belastingen | #78716C | #F6EEE9 / #322C28 | #867F7A / #B1A9A4 |
| ✈️ Vakantie | #0EA5E9 | #E2F3FF / #1F303B | #5387A8 / #7DB2D5 |
| 🛠️ Onderhoud huis | #84CC16 | #E9F5E0 / #293121 | #718A5A / #9AB583 |
| 🎄 Kerst | #10B981 | #DFF7EA / #203329 | #548E73 / #7FBA9D |
| 💰 Inkomsten (Salaris) | #16A34A | #E3F6E5 / #233226 | #608D68 / #8AB991 |
Uncategorised: `.tile.tile-uncat` (no tint).

## Rules
- **Chevrons**: rows in navigation lists (Meer, Rekeningen, report detail) get `.row-chev`; rows on dashboard summary cards (Overzicht, desktop Overzicht) that are tappable as a whole get none.
- **Toolbar capsule**: only on screens that show amounts or have a menu. Meer and Weergave have none (the privacy switch is in their list).
- **Sheet confirm**: edit sheets (Categorie, Splitsen) put "Gereed" in the header. Action sheets (Dekken, Toewijzen) have no header action (`.head-spacer`) and end with a `.btn-lg` verb button in `.sh-actions` that names the result. Detail sheets that apply each change at once (Transactie) have neither.
- **Sheet detents**: `.sheet-medium` (content height, or a stop via `--sheet-top`) and `.sheet-large` (presenter recedes on black). No other large style.
- **Palette**: calm fills can land close together (Energie `#947D4A` vs Uit eten `#A67259`). In a donut or stacked bar never put two similar hues side by side: order by size and swap neighbours, or merge one into Overig.
- **No rainbow dots**: split parts show their emoji tile; the editor has one muted `.alloc` bar.
- **Names**: category and group names wrap, never ellipsis (`.rank-name`, `.trw-name`, report previews). Ellipsis only on payee titles (`.row-title.one-line`).
- **Terms**: "Doel bereikt" · "Wijzigen" · "Gereed" · "saldo geschat" · split parts are "delen" ("Deel toevoegen", "2 delen"); "regel" only for the rule "Onthoud deze verdeling" creates.
- **Totals**: day totals leave out transfers and include pending rows; budget activity leaves pending out until booked.

## Conventions
- Money: `€&nbsp;1.234,56` · `€&nbsp;-68,13` · `+€&nbsp;3.450,00`. Always `.amt`, including SVG tick labels and inline titles.
- User data is never transformed: "Maandelijks Vast", "Gemeentelijke belastingen". The emoji goes in the tile and the name renders without it.
- Group order follows storage: Maandelijks Vast, Jaarlijks Vast, Variabele Kosten, Spaarpotjes, Inkomsten.
- Glass only on `.toolbar`, `.tabbar` and one temporary menu. Sheets are opaque `--surface`. Steppers, segmented controls, banners and Toewijzen are never glass.
- Screenshot tool: names containing `dark` render dark; `@N` scrolls; `-full` captures the full page.
- Fictional data: November spending is the sum of budget activity (€ 2.081,09). See design/brief.md.

## Known deviations from DESIGN.md (all others are now written into DESIGN.md)
- `--seg-on` is `--surface` in light mode but `#45423D` in dark mode. `--surface` would sit darker than the `--sunken` track there and read as a hole.
- Segmented controls: at most 3 segments on a 390pt phone. On Budget that is Alles · Nog nodig · Overbesteed, and Beschikbaar returns when nothing is overspent.
- Budget first screen: the RTA slab is exactly 200px. Because the steppers need the title row below the toolbar row, only about 2.5 category rows clear the tab bar, not the 4 in §6.
