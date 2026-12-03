# Envelope budget (YNAB-style)

This document is the specification for the budget feature. It follows YNAB's current rules (researched and verified against YNAB's help centre and API docs on 2026-12-02), with a few deliberate deviations listed at the end. Money is integer cents. Months are calendar months `YYYY-MM`. "RTA" means *Klaar om toe te wijzen* (Ready to Assign).

## 1. Concepts

- **Budget accounts** (`accounts.on_budget = 1`): checking, savings, cash, credit card. Their money is in the plan. **Tracking accounts** (`on_budget = 0`): investments, loans, other. Their own transactions never touch the plan.
- **Categories (envelopes)**: every category in a group of kind `expense`, hidden ones included. Categories in `income` groups are the *Inflow: Ready to Assign* equivalent: money categorised there goes to RTA. Categories in `transfer` groups are only for own-account transfers.
- **Start month** `s` (setting `budget_start_month`): the first budget month. Nothing before it counts. Its RTA includes the opening balance of all budget accounts. Months before `s` are read-only (`editable: false`, `beforeStart: true` in the month response; every write is refused), also when `s` lies in the future. The dashboard summary describes `max(current month, s)`.
- **Assigned** `Asg(c,m)` is stored in `budget_allocations`. Every change is logged in `budget_moves` (for undo/redo and history).

## 2. Classifying transactions

Only rows that are `status = 'booked'`, have `booking_date <= today` (future-dated = scheduled, ignored), fall in a month `>= s`, and sit on a **budget account** count. For each such row `t` in month `m`:

| Case | Effect |
|---|---|
| `is_transfer = 1` and `transfer_account_id` is a budget account | **Neutral** (no effect). This covers betaal ↔ spaar and the credit card settlement. |
| Category in an `income` group (either sign) | `Inc(m) += amount` |
| Category in an `expense` group | `Act(c,m) += amount` (refunds are positive activity) |
| Anything else: no category, a `transfer`-group category on a transfer whose other side is a tracking account or unknown, or a transfer to a tracking account without a category | `Act(U,m) += amount` for the pseudo-envelope **U = Niet gecategoriseerd** |

`U` behaves like a category that can never be assigned to. Its negative balance is cash overspending.

**Balance adjustments (Saldocorrecties).** Account balances (`balanceOn`, the Accounts page) also move without a row the table above counts: a later balance snapshot (a counted cash wallet, a bank or CSV balance that differs from the rows) and the mirrored legs of transfers into a savings account outside PSD2 (one-legged transfers seen only on another account). They are computed once over all budget accounts together, for every month `m` from `s` to the current month:

```
B(e)   = Σ balanceOn(budget account, e)          (snapshot-aware, mirrored savings legs included)
adj(m) = (B(end of m) - B(end of m-1)) - counted(m)    end of the current month = today, B(end of s-1) = opening balance
counted(m) = Σ every non-neutral row of m the engine counted (income + Σ activity + U)
```

`adj(m)` goes to RTA in month `m` (like YNAB's balance adjustments on a cash account). A transfer between budget accounts whose other leg is only a mirrored leg nets to zero; a mirrored leg from a tracking account, a snapshot correction, or a credit card balance with more debt than its rows show lands in `adj`. Future months have none. Without a snapshot before `s`, the first later snapshot still sets the opening balance (walk-back, so a bank balance fetched after the start fixes the startsaldo); only the next correction is an adjustment.

## 3. Category recurrence

For every expense category `c` (including hidden) and for `U`:

```
Carry(c,s) = 0
Carry(c,m) = max(0, Avail(c,m-1))
Avail(c,m) = Carry(c,m) + Asg(c,m) + Act(c,m)
CashOverspend(c,m) = max(0, -Avail(c,m))
```

Positive balances roll over. A negative balance shows as 0 next month, and its amount is deducted from next month's RTA. Future months (`m > currentMonth`) have no activity, so `Avail = Carry + Asg`.

## 4. Ready to Assign

```
Inc(m)    = income-category amounts in m + adj(m) (§2) (+ opening balance of budget accounts on the day before s, for m = s)
A(m)      = Σ_c Asg(c,m)
CashOS(m) = Σ_c CashOverspend(c,m)   (including U)
X(m)      = X(m-1) + Inc(m) - CashOS(m-1) - A(m)        X(s-1) = 0, CashOS(s-1) = 0
D(m)      = max(0, max over k > m of Σ_{j=m+1..k} A(j))  (prefix-max of future assignments; = Σ future A when they are all >= 0)
RTA(m)    = X(m) - min(D(m), max(0, X(m)))
```

Consequences (all YNAB behaviour, and all must be tested):
- The current month never goes negative because of money assigned in future months. The shortfall shows in the future month.
- In the furthest month with assignments `L`, `RTA(L) = X(L)` ("the most accurate RTA").
- Assigning more now while RTA is 0 because of future assignments lowers the future month.
- Uncovered cash overspending in the current month lowers next month's RTA, not this month's.
- Negative RTA is allowed (shown red: "Je hebt € x te veel toegewezen").
- Any change in a past month flows through `X` into every later month.

**Breakdown** for month `m` (the lines add up to RTA): Over van vorige maand `X(m-1)`, Inkomsten `Inc(m) - adj(m)` (of which startsaldo; API `rta.incomeCents`), Saldocorrecties `adj(m)` (API `rta.adjustmentCents`, its own line, not part of `incomeCents`), Overbesteed vorige maand `-CashOS(m-1)`, Toegewezen `-A(m)`, Vooruit toegewezen `-min(D(m), max(0,X(m)))`.

## 5. Invariants (test oracles)

- Current month `c`: `X(c) + Σ_cat Avail(cat,c) + Avail(U,c) = Σ balanceOn(budget account, today)` (booked, credit cards negative, later snapshots and mirrored savings legs included: the balances the Accounts page shows). This holds by construction through `adj` (§2).
- Furthest month `L ≥ c`: `Σ Avail(L) + Avail(U,L) + RTA(L)` equals the same.
- Moving money between two categories leaves `X` unchanged. Assigning from RTA moves `X` by the same amount.
- Transfers between budget accounts, tracking-account transactions, pending and future-dated rows change nothing (except a tracking-account transfer into a budget savings account that `balanceOn` mirrors: it is an adjustment, §2).
- Raising `Inc` or lowering `Asg`/`CashOS` in month `m` raises `X(k)` by the same amount for every `k ≥ m`, and changes nothing before `m`.

## 6. Targets (`category_targets`, one per category)

Notation for month `m`: `carry`, `asg`, `avail` as above. `n` = number of months from `m` to the due month inclusive. All divisions round **up** to whole cents, recomputed every month so the last month absorbs the remainder.

**Need (Nodig voor uitgaven)**, `behavior`: `set_aside` (Elke keer opnieuw opzij zetten) or `refill` (Aanvullen tot).
- *Monthly*: `T` = amount. Refill: `under = max(0, T - carry - asg)`. Viewed from a future month, carry is ignored: `under = max(0, T - asg)`. Set aside: `under = max(0, T - asg)`. Optional `day` (1..31, clamped to month length) is the due date. Without it the due date is end of month.
- *Weekly*: `T_m = amount × number of weekday 'day' in month m`, then the refill/set-aside rule.
- *Yearly / custom (every N months) with a due date*: the period ends in the due month `D` and starts the month after the previous due month (`D - 12 + 1` for yearly, `D - N + 1` for custom). The first period, ending at the stored due date `D0`, starts at the target's created month (`created_month`, set when the target is created or its schedule edited; an edit between dated targets keeps the start of the running period, see `upsertTarget`): when `D0` is more than `N` months away it is simply one longer first period. The start never depends on the month being viewed, so it cannot jump at `D0 - N + 1` and ask for the money again. `F_prior = Σ Asg` over earlier months of the period (refill also adds the carry at period start). `need = ceil((T - F_prior) / n)`, `under = max(0, need - asg)`, `overallLeft = max(0, T - F_prior - asg)`. With `repeat`, the next period starts after `D`. Without it, nothing is asked after `D`: the target is **expired** (`progress.expired`), `need = under = 0`, its progress shows what the final period reached (`(Σ Asg over that period (+ carry at its start for refill)) / T`), and it never counts as met.
- Spending during the period does not reduce progress. Refunds count only through next month's carry.

**Balance (Saldo bereiken van)**:
- Without a date: progress `= avail / T`. Never underfunded (green when `avail > 0`).
- With a date: `need = ceil(max(0, T - (avail - asg)) / n)`, `under = max(0, need - asg)`.

**Category need** (drives colour, "Nog nodig" and auto-assign): `need = max(0, under) + max(0, -avail)` (an overspent category needs its overspending covered *and* its target funded). A snoozed target has `under = 0` (snooze is current month only, stored in `target_snoozes`). `overfunded = max(0, funded - required)`, with funded `= asg` (set aside) or `carry + asg` (refill).

**Wat een maand kost** = Σ of this month's required amounts over all targets. Assigning or spending does not change it.

**Pill state** (in this order): `overspent` (avail < 0, red) → `underfunded` (need > 0, yellow) → `funded` (avail > 0 or target met, green) → `zero` (grey). Snoozed and expired targets are never "met".

**Hint line**: overspent → `€ 40 te veel uitgegeven`; underfunded → `€ 90 nodig` (+ ` voor 27 dec` when dated); expired one-off target → `Einddatum 30 nov verstreken`; snoozed → `Deze maand overgeslagen`; met target → `Doel gehaald`; no target → `Toegewezen € 200 · besteed € 160` (or empty when both are 0).

## 7. Auto-assign (Automatisch toewijzen)

Scope: the given `categoryIds`, otherwise all non-hidden expense categories. All strategies except `underfunded` **set** `Asg` to a value:

| Strategy | New `Asg(c,m)` |
|---|---|
| `underfunded` (Nog nodig) | `asg + need`, in tiers until RTA hits 0. The category where RTA runs out gets a partial amount. With explicit `categoryIds` it funds them fully even if RTA goes negative. |
| `assigned_last_month` | `Asg(c,m-1)` |
| `spent_last_month` | `max(0, -Act(c,m-1))` |
| `average_assigned` | mean of `Asg` over months `k..m-1`, `k = max(first month with an assignment for c, m-12, s)` |
| `average_spent` | mean of `max(0, -Act)` over the same kind of window (first month with activity or assignment) |
| `reduce_overfunding` | `asg - overfunded` |
| `reset_available` | for `avail > 0`: `asg - avail` (not allowed in future months) |
| `reset_assigned` | `0` |

Underfunded tiers: (1) overspent categories; (2) targets due on a specific date this month (weekly, monthly with `day`, yearly/custom due this month), by due date; (3) end-of-month monthly targets; (4) later-due yearly/custom and dated balance targets, by due date. Ties follow display order (group sort order, then category sort order). Every apply is one `budget_moves` group (undoable).

## 8. Moving money

- Assign `x` to `c`: `Asg(c,m) += x` (logged as a move from RTA to c). Setting Assigned to a value logs the difference.
- Move `x` from A to B in month `m`: `Asg(A,m) -= x`, `Asg(B,m) += x`. `null` = RTA.
- Covering overspending = moving into the overspent category (current month).
- Undo applies the inverse of the newest non-undone group. Redo is only possible directly after undo (a new action clears it).
- Deleting a category requires a target category when it has history (transactions, split lines, allocations, or a line in a rule's split template): transactions, allocations (added per month), rules (split templates included) and its target move to the target category. Without history, its money returns to RTA. Category ids are never reused.

## 9. Age of money (Leeftijd van je geld)

FIFO over budget **cash** accounts (checking, savings, cash): inflows (non-neutral, including the opening balance at `s` as one bucket) are buckets in date order. Outflows are cash-account spending, transfers to tracking accounts, and credit card payments (transfer cash → card). Transfers between cash accounts and card purchases are excluded. The age of an outflow is the amount-weighted average of the days since each bucket slice it consumed. Age of money = round(mean of the last 10 outflow ages) as of the month end (today for the current month). It is `null` with fewer than 10 outflows. Balance adjustments (§2) are ignored: a later snapshot correction or a mirrored savings leg neither adds a bucket nor consumes one (only the opening bucket uses `balanceOn`, on the day before `s`).

## 10. Import of an earlier budget

`POST /api/budget/import` accepts a CSV with columns `Year,Month,Category Group,Category,Assigned` (other columns are ignored), or YNAB's plan export (`Month` like `dec 2026` / `Dec 2026` / `2026-12`, `Category Group/Category` or `Category Group` + `Category`, `Assigned` or `Budgeted`). Amounts use `.` or `,` decimals and may carry a currency sign. Categories are matched by exact name within the group, then by name only (emoji and spacing kept). Missing categories are created in their group (the group is created when needed). Assigned values **replace** existing allocations for the imported months. One `budget_moves` group of kind `import`. The start month becomes the earliest imported month when it is earlier than the current start (or unset).

## 11. Target suggestions

`GET /api/budget/target-suggestions` returns suggestions for categories without a target:
- A due day from the name, e.g. `Netflix (27e)` → monthly need, `day = 27`.
- Group name containing `Jaarlijks` → yearly need. The amount is the total spent over the last 12 months (or the sum assigned when there is no spending). The due date is the next occurrence of the month with the largest outflow.
- Otherwise monthly `set_aside` with the median assigned over the last 6 complete months, falling back to the average spent.
- Group `Spaarpotjes` → no suggestion.
- Amounts are rounded up to whole euros, and only suggestions with amount > 0 are returned. `reason` explains the basis in Dutch.

## 12. Deliberate deviations from YNAB

- **No Credit Card Payment categories.** Rabobank settles the credit card in full every month by automatic debit, and the settlement is detected as an own-account transfer. Card purchases come straight out of their envelopes, the card is a budget account with a negative balance, and all overspending is cash overspending (red). YNAB's yellow credit overspending and the CCP Underfunded alert don't exist here. The invariants in §5 hold with card balances counted negative.
- No scheduled transactions (future-dated rows are ignored). No loan/debt targets.
- Uncategorised **inflows** go to the `U` envelope, exactly like YNAB's Uncategorized. The UI pushes the user to categorise them (income → RTA).

## 13. Module map

| Path | Owner | Exports |
|---|---|---|
| `server/budget/engine.ts` | engine | `loadBudgetData(db, today): BudgetData`, `computeBudget(data, throughMonth): BudgetComputation`, `budgetMonth(db, month, today, opts?): BudgetMonthResponse`, `budgetSummary(db, today): BudgetSummary`, `getStartMonth(db): string \| null` |
| `server/budget/targets.ts` | engine | `evaluateTarget(target, ctx): TargetProgress`, `targetLabel(target): string`, `categoryNeed(...)` |
| `server/budget/autoassign.ts` | engine | `planAutoAssign(comp, month, strategy, opts): Array<{ categoryId, fromCents, toCents }>` (pure) |
| `server/budget/aom.ts` | engine | `ageOfMoney(db, asOf: string, startMonth: string \| null): number \| null` |
| `server/budget/store.ts` | api | `setStartMonth`, `setAssigned`, `moveMoney`, `applyAllocationChanges`, `undo`, `redo`, `canUndo`, `canRedo`, `listMoves`, `upsertTarget`, `deleteTarget`, `setSnooze`, `deleteCategoryWithReassign` |
| `server/budget/import.ts` | api | `importBudgetCsv(db, bytes, filename): BudgetImportResponse` |
| `server/budget/suggest.ts` | api | `suggestTargets(db, today): TargetSuggestion[]` |
| `server/api/budget.ts` | api | routes listed in `shared/types.ts` |
| `web/src/views/Budget.tsx` + `web/src/components/budget/*` | frontend | budget screen, category sheet, move/cover, assign mode, target editor, start/import |
