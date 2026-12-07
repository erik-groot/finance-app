# Design brief: Financiën PWA redesign (2026-12)

Working brief for the mockup and implementation agents. UI copy is Dutch; this brief is English.

## Owner's taste
- The current UI feels bland ("vrij saai"): flat teal, identical white cards, long pages.
- References they like: **Apple Liquid Glass (iOS 26)**, **Bear** (notes app: calm, typographic, warm neutrals, one rare accent),
  **YNAB** (budget clarity).
- Explicitly **no Google/Material look with many bright colours**.
- Their real categories mostly start with an emoji (48 of 54), e.g. "🛒 Boodschappen", grouped as
  *Maandelijks Vast*, *Jaarlijks Vast*, *Variabele Kosten*, *Spaarpotjes*, plus *Inkomsten*. Stored category colours are bright
  Tailwind hexes (user-editable) — the design must calm them down (e.g. derive muted tints) rather than show them raw.

## Research (read what you need)
Reports in a temporary research folder (not kept in the repo):
`liquid-glass.md` (HIG rules + web CSS recipes, §8–9 most useful), `bear.md` (§6 palette/typography/components),
`ynab.md` (§7 budget recommendations), `finance-apps.md` (§7 patterns, §8 calm category colours), `ux-audit.md` (current problems,
constraints in §4). Screenshots of the current app: `.../scratchpad/design/before/*.png`.

## Non-negotiables (all directions)
1. **Glass only for the floating navigation/control layer**: floating capsule tab bar (5 tabs: Overzicht, Budget, Transacties,
   Rapporten, Meer) with a sliding selection lens, round glass toolbar buttons (privacy eye, menu), sheets/menus. Never glass on
   content (cards, rows, charts, money). No glass on glass. Max 2 persistent backdrop-filter layers + 1 temporary.
   On the web there is no refraction: blur + saturate + translucent fill + specular rim (inset highlights) + soft shadow.
2. **Content gives the colour, chrome is monochrome.** One accent for interaction/selection, used sparingly.
3. **Expenses are neutral ink**, income is a calm green with "+". Status colours (funded/underfunded/overspent) only where action
   is needed, always paired with an icon/shape. **No grey "€ 0,00" pills**: zero is plain muted text.
4. **Category identity = emoji in a fixed-width leading slot** (optionally on a very soft tinted squircle). No rainbow dots.
5. **Type-driven hierarchy** on the iOS text scale (Large Title 34/41 bold left-aligned, Title 2 22, Headline 17/600, Body 17,
   Subheadline 15, Footnote 13, Caption 12), system font stack (`-apple-system, system-ui, …`), `font-variant-numeric: tabular-nums`
   on every amount. Hero numbers may use `ui-rounded`. Sentence-case section headers, no ALL-CAPS labels.
6. **Concentric geometry**: inner radius = outer − padding; capsules for controls/chips/inputs; grouped cards ~20–22px;
   mobile sheets inset 8px with ~47px radius. 44px tap targets, rows ≥ 52px.
7. Light and dark mode (via `prefers-color-scheme`), WCAG AA for text (secondary ≥ 4.5:1).
8. Money format as the app does it: `€ 1.234,56`, negatives `€ -68,13`, income `+€ 3.450,00`.
9. Every money string carries class `amt` (privacy blur hook).

## Fictional data for mockups (use exactly this, all screens consistent; "today" = woensdag 18 november 2026)
- Vermogen (net worth) **€ 22.028,31**; +€ 860,23 in 30 dagen; +€ 7.135,34 dit jaar. Monthly sawtooth trend from ~€ 14.900 (dec '25) to now.
- Rekeningen: Betaalrekening (Rabobank ··6789) **€ 4.749,21**; Spaarrekening (··5264) **€ 17.416,75**; Creditcard (GoldCard ··9876) **€ -137,65**.
- November so far: inkomsten **+€ 3.450,00** (Salaris from Voorbeeld Software BV, booked 18 nov),
  uitgaven **€ 2.081,09** (= the sum of November budget activity; vs € 2.244,31 at the same day last month → "€ 163,22 minder").
  Over deze maand (inkomsten min uitgaven) **€ 1.368,91**. Grootste uitgaven: Huur 55%, Boodschappen 15%, Zorgverzekering 7%.
- Budget November: **Klaar om toe te wijzen € 312,40**. Leeftijd van je geld 57 dagen.
  - Maandelijks Vast: 🏠 Huur assigned 1.150,00 / activity -1.150,00 / available 0,00 (funded, target met);
    ⚡️ Energie 145,00 / -145,00 / 0,00 (funded); 💧 Water 24,00 / 0 / 24,00; 📱 Telefoon 28,00 / -28,00 / 0,00;
    📺 Streaming 24,75 / -13,99 / 10,76; 🛡️ Zorgverzekering 152,10 / -152,10 / 0,00.
  - Variabele Kosten: 🛒 Boodschappen 450,00 / -312,35 / 137,65; 🍽️ Uit eten 120,00 / -146,20 / **-26,20 (overspent)**;
    ⛽️ Brandstof 150,00 / -88,40 / 61,60; 🚆 OV 75,00 / -32,10 / 42,90; 👕 Kleding 60,00 / 0 / 60,00; 🎁 Cadeaus 40,00 / -12,95 / 27,05.
  - Jaarlijks Vast: 🚗 Wegenbelasting 45,00 / 0 / 270,00 (target € 45/maand, on track); 🏛️ Museumkaart 0 / 0 / 189,00 (funded);
    🧾 Gemeentelijke belastingen 30,00 / 0 / 210,00 (**underfunded: nog € 38,00 nodig** by 31 jan).
  - Spaarpotjes: ✈️ Vakantie 200,00 / 0 / 1.240,00; 🛠️ Onderhoud huis 50,00 / 0 / 380,00; 🎄 Kerst 50,00 / 0 / 150,00 (**nog € 50,00 nodig** for 15 dec).
- Recent transactions: today (woensdag 18 nov): Salaris +€ 3.450,00 (Inkomsten, Betaal); Albert Heijn € -68,13 (🛒 Boodschappen, Betaal); NS € -12,40 (🚆 OV, Betaal).
  Yesterday (dinsdag 17 nov): Restaurant De Haven € -86,50 (🍽️ Uit eten, Creditcard); Bol.com € -12,95 (🎁 Cadeaus, Betaal; equals Cadeaus activity).
  Ma 16 nov: Shell € -61,20 (⛽️ Brandstof); Jumbo € -23,87 (🛒); Zalando € -59,95 (👕 Kleding, Creditcard, in behandeling: counts in the
  day total, not yet in budget activity). Zo 15 nov: Esso € -38,35 **split** into ⛽️ Brandstof € -25,00 + 🛒 Boodschappen € -13,35;
  Naar Spaarrekening ⇄ € -250,00 (transfer, not in the day total); Thuisbezorgd.nl € -27,30 (🍽️). Za 14 nov: SumUp *Bakkerij Noord
  € -8,45 (zonder categorie); Café De Zwaan € -32,40 (🍽️); Netflix € -13,99 (📺 Streaming).
  Splits only use existing categories with room left in their November activity (never categories that Budget does not show).
- Uitgaven per categorie (November) = budget activity: Huur 1.150,00; Boodschappen 312,35; Zorgverzekering 152,10; Uit eten 146,20;
  Energie 145,00; Brandstof 88,40; OV 32,10; Telefoon 28,00; Streaming 13,99; Cadeaus 12,95 → total 2.081,09.
- Category sheet Gemeentelijke belastingen: over van oktober 180,00, toegewezen 30,00, gemiddeld 31,20, vorige afschrijving
  € -241,80 op 27 feb (aanslag 2026). Toewijzen strategies (extra uit Klaar om toe te wijzen): Nog nodig +88,00; Als vorige maand
  +0,00 (al gelijk); Gemiddeld uitgegeven +62,50 (Uit eten, Boodschappen, Brandstof).
- Sync: "Laatst bijgewerkt vandaag 07:15 · Rabobank" on every screen.
- Attention items: creditcardsaldo geschat (alert; flag copy "saldo geschat"), 10 transacties zonder categorie.
