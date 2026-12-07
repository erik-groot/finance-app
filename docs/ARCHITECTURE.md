# Architecture

Self-hosted personal finance PWA for one user. Runs on a Mac mini, reachable only over Tailscale.

```
iPhone / MacBook (Tailscale) ──HTTPS──> tailscale serve :8445 ──> Node 26 (127.0.0.1:4500) ──> SQLite (data/finance.db)
                                                                    │
                                                                    ├─> Enable Banking API (Rabobank PSD2, free restricted mode)
                                                                    ├─> Euronext (end-of-day prices for listed ISINs), FT Markets (NAVs of unlisted funds)
                                                                    └─> marketcaps.site (market capitalisations of the MSCI indices, for the target allocation)
```

## Principles

- **Zero runtime dependencies on the server.** Node 26 built-ins only: `node:http`, `node:sqlite`, `fetch`, `node:crypto`, `node:test`. TypeScript runs directly through Node's type stripping, so only *erasable* syntax is allowed (no `enum`, no `namespace`, no parameter properties). Relative imports use the `.ts` extension.
- **Frontend:** Preact + @preact/signals, TSX, bundled with esbuild into `dist/`. Hand-written service worker. Charts are hand-written SVG components.
- **Money** is integer cents. **Dates** are `YYYY-MM-DD` strings in Europe/Amsterdam. **Amount sign** is from the account's point of view (negative = money out).
- **Raw data is kept** (`raw_json`), and categorisation is re-runnable over history.
- **Single user, no login screen.** Auth = `Tailscale-User-Login` header set by `tailscale serve` (+ loopback check, optional allowlist in `.env`).
- **The repo is public.** Never commit personal data: `.env`, `data/`, `*.pem` and `*.db` are gitignored. Test fixtures are synthetic.
- **UI language is Dutch.** Code, comments and identifiers are English.

## Data sources (Rabobank)

| Account | Automatic | Manual |
|---|---|---|
| Betaalrekening | Enable Banking (PSD2), 3×/day unattended + "nu verversen" | CSV export (`CSV_A_…csv`), CAMT.053 |
| Spaarrekening | Not in PSD2. Balance rolled forward from transfers seen on the betaalrekening (marked *geschat*) | CSV export (same format as betaalrekening, has `Saldo na trn`) |
| Creditcard | Not in PSD2. Monthly settlement visible on betaalrekening | CSV export (`RA_CC_…csv`, 15 months max, desktop only) |
| Beleggen | No API. Cash flows visible on betaalrekening | Mutaties CSV, manual positions, manual value snapshots; Euronext prices for listed ISINs |

## Module map and ownership

| Path | Responsibility | Key exports |
|---|---|---|
| `shared/types.ts` | Domain + HTTP API types (the contract with the PWA) | types only |
| `shared/dates.ts`, `shared/money.ts` | Date + money helpers (server and web) | see files |
| `server/contracts.ts` | Importer/bank → ledger contract | `NormalizedTx`, `ParsedImport`, `ParsedAccountData`, `IngestOptions`, `IngestResult`, `ImportError` |
| `server/db/` | SQLite open/migrate/helpers, row mappers | `openDb`, `openMemoryDb`, `all/get/run`, `transaction`, `getSetting/setSetting`, `backupTo`, `rowTo*` |
| `server/http/` | Router, auth, static files | `Router`, `HttpError`, `readJson`, `readBody`, `sendJson`, `authenticate`, `psuHeadersFrom`, `serveStatic` |
| `server/ledger/splits.ts` | Split transactions (see [SPLITS.md](SPLITS.md)) | `setSplits`, `clearSplits`, `rescaleSplits`, `applyTemplate`, `validateSplitLines`, `validateTemplate`, `carrySplitTo`; aggregations by category read the `tx_lines` view |
| `server/import/` | **Pure** file parsers (no DB) | `parseImportFile(bytes: Uint8Array, filename: string): ParsedImport` in `server/import/index.ts`; `detectFormat(text: string, filename: string): ImportFormat \| null` |
| `server/categorize/` | Merchant normalisation, rules engine, learning, seed taxonomy | see below |
| `server/ledger/` | Ingest, dedup, transfers, balances, net worth, reports, queries | see below |
| `server/bank/` | Enable Banking client, auth flow, sync, scheduler | see below |
| `server/investments/` | Positions, prices (Euronext, FT Markets), computed snapshots, target allocation (market weights) | see below |
| `server/maintenance/` | Backups, CSV export | `startBackupSchedule({db, config}): () => void`, `runBackup(db, config): Promise<{file, sizeBytes}>`, `exportTransactionsCsv(db): string` |
| `server/api/` | HTTP routes → module calls | `registerRoutes(router: Router, ctx: AppContext): void` in `server/api/index.ts` |
| `server/app.ts`, `server/server.ts` | Wiring, startup, shutdown | `createApp`, `AppContext` |
| `web/` | PWA (Preact) | builds to `dist/` |
| `scripts/` | `build.ts` (esbuild + SW + manifest + icons copy), `make-icons.ts`, `install-launchd.sh`, `serve-tailscale.sh` | |
| `test/` | `node:test` tests (`*.test.ts`), synthetic fixtures in `test/fixtures/` | |

### server/categorize

- `normalize.ts`: `normalizeMerchant(input: { description: string; counterpartyName?: string | null; bankCode?: string | null }): { merchantKey: string | null; payee: string }`. Pure. Strips Rabobank/PSP noise (BEA, Apple Pay, CCV*, SumUp *, ZETTLE_*, SQ *, Mollie/Adyen/Buckaroo intermediaries, terminal numbers, store numbers, trailing cities, dates). `merchantKey` is lowercase and stable (e.g. `albert heijn`), `payee` is a nice display name (e.g. `Albert Heijn`).
- `rules.ts`:
  - `matchRules(rules: RuleRow[], tx: TxLike): RuleRow | null`. Pure; precedence: enabled only; origin `user` > `learned` > `seed`; then field strength (`creditor_id` > `counterparty_iban` > `merchant_key` > `counterparty_name` > `description` > `any_text`); then `priority` desc; then operator (`equals` > `starts_with` > `contains` > `regex`); then id.
  - `categorizeTransactions(db: Db, txIds?: number[]): number`. Applies rules to transactions whose `category_source != 'manual'` (all when `txIds` is omitted). Sets `category_id`, `category_source='rule'`, `rule_id`, `payee` (if `set_payee`), `is_transfer` (if `mark_transfer`). Increments `hit_count`. Returns the number changed.
  - `learnFromCorrection(db: Db, txId: number, categoryId: number | null): Rule | null`. Upserts an `origin='learned'` rule keyed on the strongest identifier present (creditor_id → counterparty_iban, but only when the IBAN is not one of the user's own accounts → merchant_key → counterparty_name). Never learns from description-only transactions.
  - `similarTransactions(db: Db, txId: number): { field, value, ids: number[] }`. Non-manual transactions sharing that identifier.
- `seed.ts`: `seedIfEmpty(db: Db): void`. Idempotent. Inserts the Dutch category taxonomy (groups + categories with colours) and `origin='seed'` rules for common Dutch merchants (AH, Jumbo, Lidl, Aldi, Plus, Dirk, NS, OV-chipkaart, Shell, BP, Bol.com, Coolblue, Zalando, Thuisbezorgd, Netflix, Spotify, Ziggo, KPN, Vodafone, Odido, Eneco, Vattenfall, Essent, Belastingdienst, zorgverzekeraars, gemeentebelastingen, waterschap, etc.) plus a `Overboeking eigen rekening` transfer category.

### server/ledger

- `ingest.ts`: `ingest(db: Db, data: ParsedAccountData[], opts: IngestOptions): IngestResult`. In one DB transaction:
  1. Resolve or create the account from `ref` (IBAN / card last4 / portfolio number / EB identification hash, which is stored on the account).
  2. Insert transactions with dedup on `(account_id, external_id)`. Cross-source dedup: a CSV row and a bank row for the same booking (same account, same amount, booking date ±2 days, compatible counterparty) must be one row. Prefer keeping the existing row and fill its missing fields. Handle multiplicity correctly: two identical €3,50 coffees on one day are two rows. Pending bank rows are replaced on every sync (delete the old pending rows for that account, then insert the current ones). A booked row supersedes its pending twin.
  3. Compute `merchant_key` + `payee` via `normalizeMerchant`.
  4. Store balances as `balance_snapshots` (source `csv` or `bank`; upsert per date).
  5. Store trades and positions for investment imports (through `server/investments`).
  6. Run `detectTransfers` for affected accounts, then `categorizeTransactions` for the new ids.
- `transfers.ts`: `detectTransfers(db: Db, accountIds?: number[]): number`. Marks own-account transfers (`is_transfer=1`, `transfer_account_id`, `transfer_pair_id` when the opposite leg exists): counterparty IBAN equals one of the user's account IBANs; credit card settlement (betaalrekening debit referencing the card ↔ card `Verrekening vorig overzicht` credit; `BIJSCHRIJVING SALDO OP UW CREDITCARD`; `OVERBOEKING VAN CREDITCARD NAAR BETAALREKENING`); savings deposits/withdrawals. Does not touch `category_source='manual'` rows' categories, but transfer flags may be set.
- `balances.ts`:
  - `balanceOn(db: Db, accountId: number, date: string): { cents: number; source: SnapshotSource | 'derived'; estimated: boolean; asOf: string | null }`.
  - `balanceSeries(db: Db, accountId: number, dates: string[]): number[]` (efficient, one pass).
  - Algorithm: nearest snapshot at or before the date plus the sum of transactions after the snapshot up to the date. With no earlier snapshot, use the nearest later snapshot minus transactions in between. With no snapshots at all, use the sum of all transactions up to the date. Snapshot source priority on the same date: `manual` > `bank` > `csv` > `computed`. Savings accounts without their own recent transactions: roll forward from the last snapshot using mirrored transfers from other accounts (`transfer_account_id` = this account, or counterparty IBAN = this IBAN; the sign is inverted), with `estimated=true`. Investment accounts: snapshots only (manual or computed), carried forward.
- `accounts.ts`: `listAccounts(db)`, `getAccount(db, id)`, `createAccount(db, input: AccountInput)`, `updateAccount(db, id, patch)`, `deleteAccount(db, id)`, `listAccountSummaries(db: Db, today: string): AccountSummary[]`, `listSnapshots(db, accountId)`, `addManualSnapshot(db, accountId, input: SnapshotInput)`, `deleteSnapshot(db, id)`.
- `networth.ts`: `netWorthSeries(db: Db, from: string, to: string, interval: 'day' | 'week' | 'month'): NetWorthReport`. Accounts with `include_in_net_worth=1`. Liabilities are negative balances (credit card, loan). An investment account counts at its first snapshot value on dates before that snapshot (the start of tracking is not growth; a snapshot of 0 marks a real start), and `accounts[].firstDate` is each account's first own data point.
- `reports.ts`: `monthlyTotals(db, months: number, today): MonthlyReport`, `categoryReport(db, from, to, kind): CategoryReport`, `payeeReport(db, from, to, limit): PayeeReport`, `recurringReport(db, today): RecurringReport`, `dashboard(db, today, config?): DashboardResponse` (alerts include: bank consent expiring in ≤14 days or expired, credit card CSV older than 35 days, savings balance estimated, investment value older than 35 days, uncategorised transactions, last sync error). Income and expense exclude `is_transfer=1` and pending rows. Income is a positive amount in a non-transfer income or uncategorised row; expense is a negative amount (refunds reduce the category's expense).
- `transactions.ts`: `queryTransactions(db, q: TransactionQuery): TransactionListResponse`, `getTransaction(db, id): Transaction`, `patchTransaction(db, id, patch: TransactionPatch): TransactionPatchResponse`, `createManualTransaction(db, input)`, `deleteManualTransaction(db, id)`, `similarInfo(db, id): SimilarResponse`.

### server/bank (Enable Banking)

- `jwt.ts`: `signEnableBankingJwt(appId: string, privateKeyPem: string, nowSec?: number, ttlSec = 3600): string` (RS256 with `node:crypto`, header `{typ, alg, kid: appId}`, payload `{iss:'enablebanking.com', aud:'api.enablebanking.com', iat, exp}`).
- `client.ts`: `class EnableBankingClient` (`constructor(opts: { appId, privateKeyPem, baseUrl?, fetchImpl? })`) with `getAspsps(country)`, `startAuth({aspspName, country, redirectUrl, state, validUntil, psuType})`, `createSession(code)`, `getSession(id)`, `deleteSession(id)`, `getBalances(uid, psu?)`, `getTransactions(uid, {dateFrom, dateTo, strategy, continuationKey}, psu?)`, `getAccountDetails(uid, psu?)`. Typed errors: `EnableBankingError { status, code, message }` (e.g. `EXPIRED_SESSION`, `ASPSP_RATE_LIMIT_EXCEEDED`, `PSU_HEADER_NOT_PROVIDED`).
- `map.ts`: `mapEbTransaction(t: EbTransaction, accountIban: string | null): NormalizedTx` (CRDT/DBIT sign, creditor/debtor as counterparty depending on direction, remittance info joined, entry_reference dedup, BOOK/PDNG status) and `pickBalance(balances): ParsedBalance | null` (prefer CLBD, then ITAV/XPCD...).
- `flow.ts`: `startBankAuth(ctx: AppContext, aspspName = 'Rabobank'): Promise<{url}>` (creates a `pending` connection with random state; `valid_until` = ASPSP max consent), `handleBankCallback(ctx, code, state): Promise<{connectionId}>` (validates state, POST /sessions, stores accounts, maps accounts to local accounts by IBAN (creating them if needed), runs the initial full-history sync with `strategy=longest`).
- `sync.ts`: `syncConnection(ctx: AppContext, connectionId: number, trigger: 'scheduled'|'manual'|'initial', psu?: Record<string,string> | null): Promise<SyncRunInfo>`; `syncAll(ctx, trigger, psu?)`. Fetches balances + transactions (`date_from` = last booked date − 7 days, or 90 days back), follows `continuation_key` with loop protection, calls `ingest(..., { source: 'bank' })`, records `sync_runs`, handles expiry (`status='expired'`), rate limits (`rate_limited`, backoff) and errors. Counts unattended calls per day and never exceeds the configured number. User-present calls use PSU headers from `psuHeadersFrom(req)`, filtered to the ASPSP's `required_psu_headers`; on a PSU header error it retries once without them.
- `scheduler.ts`: `startScheduler({db, config}): () => void`. Runs `syncAll(..., 'scheduled')` at `config.syncTimes` (local time). No-op when Enable Banking is not configured. Also runs the daily investment price refresh (`refreshPrices`) around 18:30 on weekdays, followed by the market weights (`refreshMarketWeights`, only when a position belongs to a market segment).
- `status.ts`: `bankStatus(ctx): BankStatus`, `revokeConnection(ctx, id)`, `mapConnectionAccount(ctx, connId, uid, accountId)`.

### server/investments

- `euronext.ts`: `fetchEuronextHistory(isin: string, mic: string, from: string, to: string, fetchImpl?): Promise<Array<{date, close}>>`. GET `https://live.euronext.com/en/ajax/AwlHistoricalPrice/getFullDownloadAjax/{ISIN}-{MIC}?format=csv&decimal_separator=.&date_form=d/m/Y&op=&adjusted=Y&base100=&startdate=YYYY-MM-DD&enddate=YYYY-MM-DD`. The response has 3 preamble lines, `;`-separated, `dd/mm/yyyy` dates, and an unlabeled trailing vwap column. Defensive parsing; an empty result is not an error.
- `ft.ts`: `fetchFtFundHistory(isin, currency, from, to, fetchImpl?)`. Fallback for funds Euronext has no quotes for (unlisted funds that trade at NAV). GET `https://markets.ft.com/data/funds/tearsheet/historical?s={ISIN}:{CUR}` and parse the HTML table of the last ~30 days; stored with price source `ft`.
- `positions.ts`: `listPositions(db, accountId?)`, `upsertPosition(db, input)`, `updatePosition`, `deletePosition`, `setManualPrice(db, isin, date, price)`, `applyTrades(db, accountId, trades: ParsedTrade[], importId)` (stores `investment_trades`, recomputes positions from buy/sell quantities when trades cover the history), `refreshPrices(ctx): Promise<{updated, errors}>` (fetches the last 10 days for each euronext security, then writes a `computed` snapshot per investment account = Σ quantity × price, with `percent_of_nominal` = nominal × price / 100).
- `marketcaps.ts`: `fetchMarketWeights(fetchImpl?, now?): Promise<MarketWeights>` and the pure `parseMarketCaps(html)`. One plain GET of `https://www.marketcaps.site/`, which derives its numbers from the monthly MSCI factsheets. Reads the market capitalisation column of two tables: `#portfolio-msci` (the plain indices) and `#portfolio-nt` (the same, less what the Northern Trust funds exclude), for the segments `world`, `emerging_markets` and `world_small_cap`. Stores capitalisations, not percentages, so the weights can be taken over whichever segments are held. An unexpected layout or an implausible ratio is an error, never a guessed target.
- `allocation.ts`: the target allocation. Two settings, no tables: `investment_allocation` (`mode` market or manual, `basis` nt or msci, own percentages, and the segment per ISIN where it differs from the built-in list) and `market_weights` (the last fetched weights, when they were checked, and the last error). `getAllocation(db)`, `updateAllocation(db, patch)`, `refreshMarketWeights(ctx, { maxAgeMs? })` (never throws; a failed fetch keeps the previous weights and records the error). `KNOWN_FUND_SEGMENTS` maps the Northern Trust index funds to their segment.

The math lives in `shared/allocation.ts` (pure, used by the web app): `buildAllocation` groups positions per segment with current and target weight, `planBuys` splits a purchase by "water-filling" on value ÷ target (the fund that lags most is bought first, an overweight fund never, whole cents that add up to the amount), `fullRebalanceCents` is the smallest purchase that puts every fund exactly on target without selling.

## HTTP API

Defined in `shared/types.ts` (comments list every route). All JSON, camelCase. Errors: `{ error: string }` with a Dutch message and a proper status code.

## Frontend (web/)

Hash routes: `#/` dashboard, `#/budget?month=YYYY-MM[&cat=<id>][&view=…]`, `#/transactions`, `#/reports`, `#/accounts`, `#/accounts/:id`, `#/import`, `#/settings` (+ `#/settings/categories`, `#/settings/rules`, `#/settings/bank`, `#/settings/data`). Bottom tab bar on mobile (Overzicht, Budget, Transacties, Rapporten, Meer), sidebar on wide screens (Overzicht, Budget, Transacties, Rapporten, Rekeningen). Light and dark theme follow the system.

## Envelope budgeting

YNAB-style envelope budget: see [BUDGET.md](BUDGET.md) for the rules, data model and module map (`server/budget/*`, `server/api/budget.ts`, `web/src/views/Budget.tsx`).
