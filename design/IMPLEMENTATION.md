# Grafiet & Papier: implementation notes

## Foundation API

What the shell, tokens and shared components give the screen passes. Source of truth for the look stays
`design/DESIGN.md` + `design/mockups/final/KIT.md`; this section says how to use it in the app.

### Page header (`web/src/page.tsx`)
The shell renders the header for every route. Without a call the route title from `app.tsx` is shown, so call
this once at the top of each screen component (every render; the options may hold JSX):

```tsx
usePageHeader({
  title: 'November',                       // large + inline + document title (default: route title)
  largeTitle: <button class="title-btn">November<span class="title-chev"><Icon name="chevronDown" /></span></button>,
  subtitle: <>Nog 12 dagen · Leeftijd van je geld 57 dagen</>,
  titleAccessory: <div class="steppers"><button class="stepper" aria-label="Oktober">…</button>…</div>,
  inlineTitle: 'November',                 // centred title after 24px scroll (phone)
  inlineSubtitle: <><span class="amt">€ 312,40</span> toe te wijzen</>,
  actions: <><ToolbarButton icon="undo" label="Ongedaan maken" onClick={…} /><ToolbarMenu items={[…]} /></>,
  desktopActions: <div class="mswitch">…</div>, // paper controls left of the capsule, desktop only
  toolbar: false,                          // no capsule (Meer, Weergave)
  back: { href: '#/accounts', label: 'Rekeningen' }, // or null; default from parentOf(route)
});
```
- Phone: the glass capsule (`.toolcap`: privacy eye first, then the page actions, as in the kit) and the back link
  float in the nav row; the large title block scrolls away; `html.is-scrolled` (set by the shell after 24px) fades
  in `.scroll-edge` and the inline title. When the inline title would touch the back label, the shell sets
  `html.nav-tight` and the label fades out while scrolled (chevron only); otherwise a back label wider than the
  title block's 112px inset pushes the block in on both sides (`--title-inset`, set by the shell), so a long inline
  subtitle truncates before the label. Desktop ≥ 900px: the same header is a
  sticky page toolbar (title left, actions right; capsule = page actions, then the eye). The desktop shell adds the
  safe-area insets (a large iPhone in landscape is ≥ 900px wide) and gets 44px targets on `pointer: coarse`.
- `ToolbarButton` (icon, label, onClick | href, pressed, disabled), `ToolbarSep`, `ToolbarMenu` (items:
  `{ label, icon?, onSelect, danger?, disabled?, separated? }`; opens the one temporary glass menu, portalled to body).
  Any `.glass-menu` is capped to the room under it and scrolls (landscape, Larger Text, small phones): whoever
  places one sets `--menu-top` (its top edge in px) in the inline style; wrap the items in `.menu-scroll` to keep
  the specular ring still while the list scrolls (ToolbarMenu does).
- `useTitle(name)` still works (account detail). `Page` (`wide` for dashboards/tables) is the content column:
  760px for lists, 1220px wide; left-aligned on desktop.
- Use `.phone-only` / `.desk-only` to show a header accessory on one layout only (e.g. steppers on the phone,
  `.mswitch` via `desktopActions` on desktop).
- Do not render your own top bar, month bar glass or tab bar. Sticky elements use `top: var(--header-h)`
  (phone: safe area + 48px toolbar row; desktop: the 84px page toolbar). The old hard-coded `64px`/`57px`
  offsets in budget.css and transactions.css must move to these tokens (`--subbar-h` for a screen's own sticky bar).

### Category identity
- `web/src/lib/colors.ts`: `calmCategoryColor(hex)` → `{ light, dark }` each `{ tile, fill, ink }` (OKLCH, DESIGN §2;
  matches the KIT.md table); `categoryVars(hex)` → inline style with `--cat-tile-l/-d`, `--cat-fill-l/-d`,
  `--cat-ink-l/-d` (empty object for a missing colour); `splitEmoji(name)` → `{ emoji, label }` (emoji is the
  first leading emoji; label is the stored name minus its whole run of leading emoji, otherwise untouched, so
  "🎩👗👚Kleding" → 🎩 + "Kleding"); `tileInitial(label)`.
- `web/src/components/CategoryTile.tsx`: `<CategoryTile name={c.name} color={c.color} size={28|36|44} />`,
  `uncategorised` (dashed "?"), `icon="split"` (neutral glyph tile). Pair with `categoryLabel(name)` for the text.
- Put `class="cat"` + `style={categoryVars(hex)}` on a row to get theme-resolved `var(--cat-fill)` /
  `var(--cat-tile)` / `var(--cat-ink)` for bars and chart fills (`.rank-bar > i` and donut slices read
  `--cat-fill-l/-d` directly, like the kit). `Dot` now shows the calm fill, never the raw hex.

### Tokens (`web/src/styles/tokens.css`)
Kit names as in KIT.md (`--bg --surface --surface-2 --sunken --sunken-2 --scrim --hair --hair-strong --ink --ink-2
--ink-3 --accent --accent-soft --pos/--warn/--neg (+ -soft, -bar) --bar-spent --bar-avail --seg-on`, slab `--gr*
--on-gr* --cream`, glass `--glass-*`, type `--t-large … --t-tab` (rem, 17px phone / 16px desktop), geometry
`--gutter --r-slab --r-card --r-card-1 --r-tile --r-sheet --r-menu --tabbar-h --tabbar-b --amt-col`, motion
`--ease-sheet --ease-spring`). Extra: `--press` (row press), `--card-shadow`, `--pop-shadow`, `--chart-line
--chart-area --chart-grid --chart-label --chart-dot-ring` (the slab overrides them), `--header-h --topbar-h
--subbar-h --tabbar-space` (layout), `--sidebar-w --sidebar-inset --desk-pad-x --content-max` (desktop),
`--series-1…8` (calm), `--seq-N/--seq-ink-N` (accent-hue heatmap). The pre-redesign aliases (`--muted --border
--track --accent-text --danger-* --warn-ink …`) were removed once every view used the kit names;
`test/web/css-vars.test.ts` fails when a `var(--x)` without a fallback has no definition.
Glass modes: `<html data-glass="helder|getint|uit">` (set before first paint from `fin.glass`; `setGlassMode()` in
state.ts). prefers-contrast / prefers-reduced-transparency make glass solid.

### CSS classes (shared, `components.css` / `shell.css`)
Everything in KIT.md works under the same name, with these differences:
- capsule field = `.cfield` (+ `.cfield-label`, `.cfield-value`, `.cfield-foot`; or an `<input>` inside), because
  `.field` stays the label wrapper used by forms; inline field `.field-sm` (may hold an `<input>`).
- toolbar capsule = `.toolcap` (rendered by the shell; `.toolbar` stays the legacy filter row).
- `.card` keeps 16/20px padding for legacy content, but a card whose direct children are `.row`, `.lrow`,
  `.brow`, `.trw`, `.rank-row` or `.sel` (or `.card.list`, `.card-flush`) has none, so kit list markup works as is.
- Switch = `<input type="checkbox" role="switch" class="switch">` (the `Toggle` component), not a span.
- Segmented: `.seg` + `button[aria-pressed|aria-checked]`, `.seg-eq`, `.seg-count.warn|.neg`; the `Segmented`
  component renders it (`block` = full width equal segments, options take `count` + `tone`).
- Shared row/list styles included: `.row .row-main .row-title .row-meta .row-trail .row-amt .row-note .row-chev
  .row-line`, `.tile*`, `.attn`, `.banner`, `.day-head .day-total .trow`, `.mask .flag-warn` (accounts),
  `.rank-row …`, `.list-head .lrow* .list-foot .status-foot`, `.sel*`, `.choice .radio`, `.search-row .search
  .filter-btn`, `.slab*` (+ `.hero-num .card-num .range .btn-cream .btn-on-slab`), `.section-head .section-title
  .section-link`, `.pill*`, `.badge*`, `.empty`, `.toast`, `.sheet-hero .sh-name .sh-sub .sh-label .sh-sec
  .sh-actions .sh-caption`, `.quick-amts`, `.stepper(s) .period-chip .title-btn .title-chev .mswitch`.
  Not included (screen-specific, add them in your view CSS from kit.css): budget `.brow .bar .b-* .col-caption
  .group-head .breakdown .ring`, desktop table `.tcol .trw .ghead .tcap .insp`, charts (`.chart .donut .alloc`
  — chart colours via the `--chart-*` tokens), `.delta` (dashboard.css already defines one).
- Helpers: `.amt` (+ `.amt-pos .amt-zero .amt-transfer`), `.hit` (44px hit area), `.one-line`, `.pos .neg .warn
  .accent .ink-2 .ink-3`, `.phone-only .desk-only`, `.sr-only`, `.stack-12`.

### Components (`web/src/components/ui.tsx`)
- `Button` variants `primary|ink` (ink capsule), `secondary` (sunken), `ghost`, `danger|destructive`, `cream`,
  `on-slab`, `accent`, `link`; `size="sm|md|lg"` (or `small`), `block`. `LinkButton` same. `IconButton round`.
- `Card` (`list`, `single`, `pad={false}`), `SectionHead({ title, link })`, `Pill({ tone: 'warn'|'neg'|'pos'|'neutral' })`,
  `Notice` (attention-row style: tinted tile + title + reason), `EmptyState`, `ErrorState`, `Skeleton(Rows)`,
  `Segmented`, `Chip`, `Toggle`, `Field`, `MoneyInput`, `Disclosure`.
- Toasts (`toast()` in state.ts) render in the shell, and inside the topmost open sheet while one is open
  (`toastHost` in ui.tsx, a manual popover in that `<dialog>`): a modal dialog covers the page and makes it inert,
  so only there are they visible, clickable and announced. Nothing to do in views.
- `Sheet({ open, onClose, title, subtitle?, action?, footer?, detent?: 'medium'|'large', wide? })`: native `<dialog>`;
  phone inset r47 panel, slide in 400ms / out 250ms (content stays during the exit), drag down on the grabber or
  header to dismiss, scrim tap and Esc close; header = round ✕ left, centred title, `action` right (e.g.
  `<Button variant="ink" size="sm">Gereed</Button>` on edit sheets); `footer` = full-width 50px buttons (action
  sheets); desktop = centred r26 dialog. An `.sh-actions` row inside the body (action sheets' verb buttons) sticks
  to the bottom of the body when the content scrolls. Nested panels inside: any `.card` turns `--surface-2`. The tab bar fades
  out while `html.modal-open` is set; the lock is only released when no other sheet is open.

### Routes and icons
- `#/settings/weergave` (`appearance`, parent Meer) renders `views/Appearance.tsx` (glass modes + privacy switch,
  placeholder for the Meer pass). `parentOf` now also returns `#/settings` for Rekeningen and Importeren;
  `parentLabel(hash)` gives the back-link text. On desktop the back button only shows for deeper pages (account).
- Icons (`components/icons.tsx`, 24-grid, stroke 1.75): kit names `house wallet arrowsLeftRight chartBar
  ellipsisCircle eye eyeOff ellipsis chevronLeft/Right/Up/Down arrowUpRight arrowDownRight arrowsLeftRightH trend
  alert info minusCircle checkCircle ring check bolt clock card piggyBank landmark trayIn upload calendar tag split
  note rules link sliders contrast database search refresh lock trash list history avg x plus undo redo …`; old
  names stay as aliases (`home envelope chart swap more back bank piggy zap`). The SVG carries classes `icon i`.

## Status (final check after the review fixes, 2026-12-07)

**Done.** All screens are on Grafiet & Papier, phone (light/dark) and desktop (light/dark), checked against
`design/mockups/final/shots` with the fictional demo data and, in the final check, against a copy of the live data:
- Shell: floating glass tab bar with lens, toolbar capsule (eye first on phones, page actions first on desktop),
  large titles, scroll edge + inline title, back links, inset graphite sidebar with a sync line (bank sync, or the
  newest import when no bank is linked: "Laatste import om 10:03 · 3 dec · Rabobank").
- Overzicht (Vermogen slab, attention row + sheet, budget row, month card with pace chart, top 3, Binnenkort,
  Rekeningen, Recent), Budget (start card, RTA slab, banner, segmented, rows with bars, the four sheets, ≥ 1280 table +
  inspector), Transacties (search, filters, day sections, transaction sheet with Categorie and Splitsen pages),
  Rapporten (overview cards, five detail pages, period chip), Rekeningen + detail, Meer, Weergave (glass modes),
  Categorieën, Regels, Bankkoppeling, Gegevens, Importeren.
- Dead code removed: `charts/StackedChart.tsx`, `BarList` (Donut.tsx), `PageIntro` and `ColorPicker` (ui.tsx), the
  legacy dashboard/account/table/heatmap CSS, legacy pickers, option lists, menu rows, swatches, segbar, axis classes,
  and the legacy token aliases.
- Checked: no unwrapped money text on any route or main sheet (runtime scan for "€ 1,23" text outside `.amt`). That
  scan had missed generated strings: the "Zelf verdelen" sheet (hints, chips, "Groep vullen"), the "waarvan startsaldo"
  line of the RTA breakdown, toasts, split notes and the quantity/koers of a position. They now go through `AmtText` /
  `Eur` (budget/parts.tsx), and `test/web/budget-layout.test.ts` reads the budget components for an amount outside `.amt`;
  privacy mode blurs amounts and hides chart ticks; no horizontal overflow at 375px on any route; the tab bar never
  covers the last row (pages and the fully loaded transaction list); token contrast ≥ 4.5:1 for ink/ink-2/ink-3,
  accent and status colours on bg/surface in both themes (placeholders on `--sunken` now use `--ink-2`, ink-3 was
  4.2–4.4:1 there); `:focus-visible` rings on rows, capsule, segmented, sidebar; reduced motion = fades only (tab lens
  without transition, sheets fade); budget shortcuts (↑/↓, Enter edit, Esc, ⌘Z/⌘⇧Z) work at 1440px. They
  step aside while a sheet or a glass menu is open and for Enter on a focused button or link (`budgetKeyAction` in
  budget/logic.ts; the toolbar menu is a portalled `div[role=menu]`, not a `<dialog>`).
- Budget wording: "Nog nodig" / "missen nog" always means a target shortfall of a category that is not overspent (the
  segment, its badge, the slab verdict, the inspector's Doelen line). Overspending is named as such ("…, en er is
  € 26,20 overbesteed", "Er is € 485,81 overbesteed. Na het dekken blijft er …"), and the slab capsule, which still
  runs the "Nog nodig" auto-assign (targets and overspending, docs/BUDGET.md §6), reads "Dekken € X" when overspending
  is all there is to fill. "Zelf verdelen" filters on "Tekort": both kinds.
- Review fixes (after the integration pass), all with tests where the logic is pure:
  - Shell: full focus ring on `button.row` / `button.lrow`; safe-area insets and 44px targets for the desktop shell on
    a touch device (a large iPhone in landscape); toasts render inside the topmost open sheet (`toastHost`,
    `lib/sheet-stack.ts`); `.range` and selected-row zero amounts meet 4.5:1; glass menus are capped to the room under
    them and scroll (`--menu-top`); `splitEmoji` strips a whole run of leading emoji; reduced transparency / more
    contrast win over "Getint".
  - Overzicht and server: `pace.topIncome` reads split lines; an old cached `/api/dashboard` (no `pace`, no
    `firstDataDate`) no longer crashes Overzicht; net worth carries an investment account's first snapshot back, so
    that snapshot is not counted as growth (`NetWorthReport.accounts[].firstDate`); a payee only gets a category when
    that category covers at least half of its money; the pace card's headline follows the shown day, and its
    comparison dot, dotted line and table use the same figure as the verdict.
  - Budget: see the shortcut and wording bullets above; Dutch compound names hyphenate (`hyphens: auto` after the
    `all: unset` rules); focused amount inputs are readable in privacy mode; the start card shows each account's
    name with bank and mask under it.
  - Transacties / Rapporten / beheer: counts are thousands-formatted; uncategorised spending has its own hatched
    slice and leads the verdict when it is the largest share ("Overige categorieën" is the rest slice); Vaste lasten
    compares with a normal month's income when recurring income is too small to be the base, and every surface shows
    one forward-looking amount per charge (`RecurringItem.currentCents`); the bar chart caps an outlier month with a
    break mark and its value (`outlierCap`, `trimTicks`); the heatmap is back on phones (sideways scroll, sticky
    names); stale balances are flagged on Rekeningen rows.
- Final check: `npx tsc --noEmit -p .` clean, `npm test` 849/849, `npm run build` green. On a copy of the live data
  (headless Chrome, 390×844 light and dark, 1440×900 light): Overzicht, Budget (start card, and a started budget on a
  second copy), Transacties, Rapporten and its five detail pages, Rekeningen and the three account pages, Meer,
  Categorieën, Regels, Bankkoppeling, Weergave, the attention sheet and the transaction sheet with its Categorie page.
  No script errors, no horizontal overflow. One fix came out of it: the amount in an arrow + amount delta
  (`.delta`, `.nw-chg`, `.rp-delta`) sat 2px above the words after it; the amount now gives the box its baseline.

**Known gaps.**

Not verified:
- Nothing was checked on a real iPhone or in Safari; every check ran in headless Chrome. That covers the safe-area
  and landscape rules, the `-webkit-hyphenate-limit-*` values, the popover toasts inside a sheet, and whether iOS 26
  Safari reports `prefers-reduced-transparency` (the Weergave footnote says it does).

Design (unchanged from the integration pass):
- Large sheets do not recede the page behind them (DESIGN §6 "large" detent); they are full-height inset panels.
- Dekken cannot warn "€ X onderweg" (no per-category pending amounts in the budget data).
- Rapporten: with "Laatste 36 maanden" or a long detail title the period chip wraps under the title on a phone;
  at 375px it wraps for "Rapporten" too. On desktop a report detail is its own page, not inline.
- Split parts are typed in the transaction's direction ("38", not "-38,00").
- Regels has 4 segments (kit: at most 3); they fit at 375px.
- Long stored account names wrap in rows ("Rabo / Betaalrekening"); names stay as stored by design.
- The sidebar has no per-item counts (the kit shows "Transacties 10").
- Desktop Overzicht: the capsule holds the page menu, not undo/redo as in `desktop-overzicht.html` (undo is a Budget
  action, so it lives in the Budget capsule).
- Overzicht has fewer drill-down links than before the redesign (as in the mockups); they all exist under Rapporten.
- The payee rename sits inside "Technische details" of the transaction sheet (DESIGN §8).
- A dark emoji on a dark tile is hard to see, and a category whose emoji is ❓ looks like the uncategorised tile
  (tile lightness is fixed by DESIGN §2).

Left open by the review (low severity):
- The off switch has less than 3:1 against its card by default (as the native iOS switch); it gets a ring under
  `prefers-contrast: more` only.
- `touch-action` on charts was left as is (`pan-y`); only sheets were changed to allow pinch-zoom.
- No fallbacks for `color-mix()` / `linear()` (not needed on iOS 26 or current desktop browsers).
- An iPad in the desktop shell uses the 17pt system body size, not 16px (side effect of keeping Larger Text working).
- Account charts: the line can rise above the top gridline (ticks stay inside the data range, DESIGN §6).
- Budget: the slab is 216px on a phone when the verdict names both a shortfall and overspending (guideline 200px).
- Net worth before an investment account's first snapshot uses that snapshot's value. A portfolio that really began
  with money from another account is overstated there until a snapshot of 0 is entered for the day before
  (`server/ledger/networth.ts` header, docs/ARCHITECTURE.md). Cash accounts still show a flat lead-in at their opening
  balance in the "Alles" range of their own chart.

## Follow-up fixes (2026-12-07)

Closed from "Left open by the review" (tests where the logic is pure; `npm run check` 851/851):
- Wording: the credit-card alert is "Creditcardsaldo … geschat" (server/ledger/alerts.ts); Binnenkort says
  "Verwacht sinds 6 dec" for an overdue charge, like Vaste lasten.
- Errors in sheets are inline (`.field-error`, `role="alert"`): MoveForm, the transaction sheet (under the hero) and
  Toewijzen / "Zelf verdelen" (under the row or group that failed). `setAssigned` and `moveMoney` take an optional
  `{ onError }` (`ErrorSink`, budget/actions.ts) and toast only without it. The toast stack has two live regions:
  errors `assertive`, the rest `polite`.
- 44px touch targets: `.seg-inline` (transparent 4px padding round a content-box track, so the scroller no longer
  clips the hit areas), `.chip` (`.chip-main` / `.chip-x` hit areas; the chip no longer clips with overflow hidden),
  `.as-plus`, `.weekday`. The quick-amount capsules (`.quick-amts`, 52px) and `.quick-chip` (34 + 2 × 5) already were.
- Privacy: `.privacy .amt:focus-within` (base.css) keeps the field you type in readable, the split part included;
  heatmap tooltips leave the amount out while amounts are hidden.
- Budget "Inkomsten": the server sends `rta.uncategorizedIncomeCents` (money in without a category, no transfers; not
  part of RTA) and the breakdown says "nog € X zonder categorie, telt mee na indelen" under Inkomsten.
- Pace card: a longer previous month is compared in full on the last day of the month (`paceReference`,
  `paceCompare(…, daysInMonth)`); other days stay same-day. Chart, text and the screen-reader table agree.
- ARIA: desktop budget rows use `aria-current` (CSS follows); the category listboxes have no headings inside (group
  names are `aria-hidden` text, the empty state sits outside); `Segmented` and `.range` are real radio groups (one tab
  stop, arrow keys, `radioGroupKeys` in ui.tsx); `Pill`'s label is hidden text. The capsule already had
  `role="toolbar"`.
- The range and period chip menus wrap their items in `.menu-scroll`; the "Category Group" chip stays on one line;
  account chart labels stay inside the card padding (`.ab-chart` without the -4px margin).
- `web/sw.js`: the API cache is versioned by `API_SCHEMA` (now `api-v2`); activate drops older `api-*` caches. Bump
  it when a cached response would no longer fit the client.

Still open from that list: the off switch contrast, `touch-action` on charts, `color-mix()` / `linear()` fallbacks,
the iPad body size, the net-worth lead-in, the line above the top gridline and the 216px slab. Nothing here was
checked on a real iPhone either.
