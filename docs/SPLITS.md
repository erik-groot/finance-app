# Split transactions

A transaction can be divided over several categories, like YNAB's split transactions. Example: one insurance debit of € 74,80 = Aansprakelijkheid € 12,40 + Auto € 17,15 + Inboedel € 18,90 + Woonhuis € 26,35.

## Data model (migration 003)

- `transaction_splits(transaction_id, category_id, amount_cents, memo, sort_order, source)` holds the lines. `source` is `manual` (set by the user) or `rule` (from a rule's split template).
- `transactions.is_split = 1` marks a split parent. Its `category_id` is NULL. `category_source` is `manual` for manual splits, or `rule` with `rule_id` for rule splits.
- Invariant: Σ line amounts = parent `amount_cents`, at least 2 lines, no zero lines. Lines may have different signs (like YNAB), but each line is non-zero.
- `rules.split_json`: an optional split template `[{categoryId, share}]` with shares in parts per million summing to 1 000 000.
- The **view `tx_lines`** yields one row per category line: unsplit transactions as themselves, split transactions as one row per line, with the line's category and amount. Its `id` is the transaction id; `split_id` is NULL for unsplit rows; `transaction_amount_cents` is the parent amount.

## Rules

1. **Every aggregation by category reads `tx_lines`, not `transactions`.** That covers the budget engine's activity/income/U classification, monthly totals, category reports, payee report, recurring detection, dashboard spending, the uncategorised count, transaction filters and totals, and the CSV export (one row per line, marked as split). Aggregations by account or balance (balances, net worth, age of money, transfers) keep using `transactions`, because a split never changes the account amount.
2. A line with `category_id` NULL counts as uncategorised (U in the budget, "Niet gecategoriseerd" in reports).
3. **Transfers cannot be split.** Splitting a row with `is_transfer = 1` is refused (400). Transfer detection skips split rows.
4. **The rules engine never overwrites a manual split.** `categorizeTransactions` treats `is_split = 1` with `category_source = 'manual'` like a manual category. A rule with `split_json` creates rule splits (`source = 'rule'`). Rule splits are replaced when the rules change, and removed when the rule no longer matches (the row becomes unsplit and uncategorised, unless another rule matches).
5. **Applying a template**: line amount = round(amount × share / 1 000 000), and the last line takes the remainder so the sum is exact. Lines that come out at 0 are dropped. When fewer than 2 lines remain, the whole amount goes to the largest-share category as a normal (unsplit) categorisation.
6. **Amount changes** (a pending bank row that books with a different amount): ingest rescales existing splits proportionally, with the last line taking the remainder. This applies to manual and rule splits alike. Enable Banking gives a pending row a hash id that includes the amount, so a changed amount always arrives as a new row: the removed pending row's manual split (or manual category, or notes) moves to the new row with the same amount first, else to the new row with the same counterparty (same IBAN or merchant), the same sign, a booking date within the pending window and an amount within a factor 4, closest amount first. Pending twins that are still in the feed are only replaced by a booked row with the same amount.
7. **Remember** (`SplitInput.remember`): create or update an `origin = 'learned'` rule keyed on the strongest identifier (same logic as `learnFromCorrection`), with `split_json` shares taken from the line amounts and `category_id` NULL. Not possible when a line has no category, a line goes the other way than the transaction, or a line is too small for a share of 1 ppm (`ruleSkipped: 'invalid-template'`; the editor disables the toggle and says why), or when the row has no identifier (`ruleSkipped: 'no-identifier'`).
8. **Patch interplay**: setting a single `categoryId` through PATCH `/api/transactions/:id` removes an existing split. Setting a split clears `category_id` and the transfer flag. "Apply to similar" is not offered for splits; "remember" plays that role.
9. **Learning from corrections** (`learnFromCorrection`) and `similarTransactions` ignore split rows as sources.

## API

- `PUT /api/transactions/:id/splits` with `SplitInput` returns `TransactionPatchResponse` (the `rule` field holds the remembered rule, if any; `ruleSkipped` says why "remember" made none).
- `Transaction.isSplit` and `Transaction.splits` are filled everywhere transactions are returned (`attachSplits(db, txs)` in `server/db/mappers.ts`).
- `RuleInput.split` / `Rule.split` hold the template. Validation: 2 or more lines, integer shares > 0 summing to 1 000 000, existing expense or income categories, and `categoryId` must be null when `split` is set. A PATCH without `split` keeps the stored template as it is (it is not validated again).
- Templates refer to categories by id without a foreign key. A category used in a template counts as history: deleting it needs a category to move to, and the template line moves along. Category ids are never reused (`AUTOINCREMENT`, migration 004), so a template line can never point to an unrelated new category; a line whose category is missing books as uncategorised.
- `GET /api/transactions?categoryId=X` returns transactions with any line in X. `incomeCents`/`expenseCents` then sum only the matching lines.

## UI

- The transaction sheet has a **Splitsen** button that opens a split editor:
  - Lines with a category picker, an amount (MoneyInput with the expression parser) and an optional memo, plus "+ Regel".
  - A "Nog te verdelen" counter that must reach € 0,00 before saving.
  - Prefilled with the current category and the full amount.
  - "Onthoud deze verdeling voor <payee>" (remember).
  - "Splitsing opheffen".
- Lists show split rows as **Gesplitst** with the line count and small category dots. The detail view lists the lines. Filtered on a category (or on "Niet gecategoriseerd"), a split row shows and the day total counts only its lines in that category (or without a category), "(deel van € 74,80)", like the In/Uit totals.
- Saving or removing a split refreshes every list (rows, In/Uit totals, filters). When the server refuses a save because the amount changed meanwhile, the editor fetches the transaction again and rescales the typed lines to the new amount.
- The rule editor can switch between "Categorie" and "Splitsen (verdeling in %)". Shares are entered in % with 2 decimals and converted to ppm.
- The budget's category sheet "Transacties deze maand" shows the line amount for split transactions, marked "(deel van € 74,80)".
