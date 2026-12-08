// Shared domain + HTTP API types. Used by the server (server/) and the PWA (web/src/).
// Conventions: money is integer cents (EUR), dates are 'YYYY-MM-DD' local dates,
// months are 'YYYY-MM', timestamps are ISO-8601 UTC strings. JSON keys are camelCase.

export type AccountType = 'checking' | 'savings' | 'credit_card' | 'investment' | 'cash' | 'loan' | 'other';
export type TxSource = 'csv' | 'bank' | 'manual';
export type TxStatus = 'booked' | 'pending';
export type CategorySource = 'none' | 'rule' | 'manual';
export type CategoryKind = 'expense' | 'income' | 'transfer';
export type SnapshotSource = 'bank' | 'csv' | 'manual' | 'computed';
export type ImportFormat = 'rabobank_account_csv' | 'rabobank_creditcard_csv' | 'rabobank_investment_csv' | 'camt053';
export type RuleField = 'creditor_id' | 'counterparty_iban' | 'merchant_key' | 'counterparty_name' | 'description' | 'any_text';
export type RuleOperator = 'equals' | 'contains' | 'starts_with' | 'regex';
export type RuleOrigin = 'user' | 'learned' | 'seed';

export interface Account {
  id: number;
  name: string;
  type: AccountType;
  institution: string;
  iban: string | null;
  cardLast4: string | null;
  portfolioNumber: string | null;
  currency: string;
  color: string | null;
  includeInNetWorth: boolean;
  isHousing: boolean;  // woning/hypotheek: left out of net worth together when Settings.includeHousing is off
  isArchived: boolean;
  sortOrder: number;
  bankLinked: boolean; // true when an active Enable Banking connection feeds this account
  onBudget: boolean;   // budget account (part of the envelope plan) vs tracking account
}

export interface AccountSummary extends Account {
  countsInNetWorth: boolean;       // includeInNetWorth, and not a woning/hypotheek account while those are switched off
  balanceCents: number;
  balanceDate: string | null;      // date the balance refers to
  balanceSource: SnapshotSource | 'derived' | null; // 'derived' = computed from transactions
  balanceEstimated: boolean;       // true when rolled forward from mirrored transfers / stale data
  lastTransactionDate: string | null;
  transactionCount: number;
  staleDays: number | null;        // days since the newest data point (null = no data)
}

export interface CategoryGroup {
  id: number;
  name: string;
  kind: CategoryKind;
  sortOrder: number;
}

export interface Category {
  id: number;
  groupId: number;
  groupName: string;
  kind: CategoryKind;
  name: string;
  color: string;
  icon: string | null;
  isHidden: boolean;
  sortOrder: number;
  note?: string | null;
  hasTarget?: boolean;
}

export interface Transaction {
  id: number;
  accountId: number;
  accountName: string;
  source: TxSource;
  status: TxStatus;
  bookingDate: string;
  valueDate: string | null;
  amountCents: number;             // negative = out of this account
  currency: string;
  originalAmountCents: number | null;
  originalCurrency: string | null;
  description: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  creditorId: string | null;
  mandateRef: string | null;
  paymentRef: string | null;
  bankCode: string | null;
  merchantKey: string | null;
  payee: string;                   // best display name (rule payee > normalised merchant > counterparty > description)
  balanceAfterCents: number | null;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  categorySource: CategorySource;
  ruleId: number | null;
  isTransfer: boolean;
  transferAccountId: number | null;
  notes: string | null;
  /** Split transaction: the category lines (categoryId/categoryName above are null). Empty when not split. */
  isSplit: boolean;
  splits: TransactionSplit[];
}

export interface TransactionSplit {
  id: number;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  amountCents: number;          // signed like the transaction; Σ = transaction amount
  memo: string | null;
  source: 'manual' | 'rule';
}

/** Split template on a rule: shares in parts per million (Σ = 1_000_000). */
export interface RuleSplitLine { categoryId: number; share: number }

// PUT /api/transactions/:id/splits  SplitInput -> TransactionPatchResponse
//   lines: [] removes the split (the transaction becomes uncategorised). Otherwise >= 2 lines, Σ amountCents = amount,
//   no zero lines, categories must exist. Transfers cannot be split.
//   remember: also create/update a learned rule with a split template (shares from these amounts) for this payee.
export interface SplitInput {
  lines: Array<{ categoryId: number | null; amountCents: number; memo?: string | null }>;
  remember?: boolean;
}

export interface Rule {
  id: number;
  field: RuleField;
  operator: RuleOperator;
  value: string;
  direction: 'in' | 'out' | null;
  accountId: number | null;
  categoryId: number | null;
  markTransfer: boolean;
  setPayee: string | null;
  origin: RuleOrigin;
  priority: number;
  hitCount: number;
  enabled: boolean;
  split: RuleSplitLine[] | null; // when set the rule splits instead of setting categoryId
}

export interface BalanceSnapshot {
  id: number;
  accountId: number;
  date: string;
  balanceCents: number;
  source: SnapshotSource;
  note: string | null;
}

export interface ImportRecord {
  id: number;
  filename: string;
  format: ImportFormat;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  warnings: string[];
  createdAt: string;
}

export interface Alert {
  id: string;                      // stable id, e.g. 'consent-expiring', 'stale-creditcard-12'
  level: 'info' | 'warning' | 'error';
  title: string;                   // Dutch UI text
  message: string;
  action?: { label: string; href: string }; // href is an in-app hash route, e.g. '#/import'
}

// ---------- API payloads ----------

export interface ApiError { error: string; details?: unknown }

export interface MeResponse { login: string | null; name: string | null; devMode: boolean }

export interface NetWorthPoint {
  date: string;
  totalCents: number;
  assetsCents: number;
  liabilitiesCents: number;        // negative or zero
  byType: Partial<Record<AccountType, number>>;
}

export interface CategoryAmount {
  categoryId: number | null;       // null = uncategorised
  name: string;
  color: string;
  groupName: string | null;
  cents: number;                   // positive magnitude
  count: number;
}

export interface MonthTotals {
  month: string;                   // 'YYYY-MM'
  incomeCents: number;             // positive
  expenseCents: number;            // positive magnitude
  netCents: number;                // income - expense
}

// GET /api/dashboard
export interface DashboardResponse {
  asOf: string;
  netWorth: {
    totalCents: number;
    assetsCents: number;
    liabilitiesCents: number;
    change30dCents: number;
    changeYtdCents: number;
    byType: Array<{ type: AccountType; cents: number }>;
    /** Oldest snapshot or booked transaction of a net-worth account (null = no data). The 30-day and year-to-date
     *  changes only mean something when the history reaches back that far. An account that is tracked from a
     *  later date adds nothing to a change before that date (see NetWorthReport). */
    firstDataDate: string | null;
  };
  netWorthSeries: NetWorthPoint[]; // daily, last 365 days (or since first data)
  currentMonth: MonthTotals & { savingsRate: number | null; expenseVsAvgPct: number | null };
  lastMonths: MonthTotals[];       // last 6 complete months + current, oldest first
  spendingByCategory: CategoryAmount[]; // current month, expenses only, desc
  recentTransactions: Transaction[];   // 8 newest
  uncategorizedCount: number;
  accounts: AccountSummary[];
  alerts: Alert[];
  pace: DashboardPace;
}

/** Overzicht month card: cumulative spending per day (pace chart, same classification as the monthly totals). */
export interface DashboardPace {
  month: string;                   // the current month 'YYYY-MM'
  daysInMonth: number;
  current: number[];               // cumulative expense (cents >= 0) at the end of day 1 … today's day
  previousMonth: string;
  /** Cumulative expense at the end of every day of the previous month; null when the history does not cover it. */
  previous: number[] | null;
  /** Largest income transaction of the current month (cents = its income lines, count = number of income
   *  transactions), or null. A refund in an expense category is not income, also when it is split. */
  topIncome: { payee: string; date: string; cents: number; count: number } | null;
}

// GET /api/accounts -> AccountSummary[]
// POST /api/accounts (AccountInput) -> Account ; PATCH /api/accounts/:id (Partial<AccountInput>) -> Account
export interface AccountInput {
  name: string;
  type: AccountType;
  institution?: string;
  iban?: string | null;
  cardLast4?: string | null;
  portfolioNumber?: string | null;
  color?: string | null;
  includeInNetWorth?: boolean;
  isHousing?: boolean;
  isArchived?: boolean;
  sortOrder?: number;
  onBudget?: boolean;
}
// DELETE /api/accounts/:id -> { ok: true } (cascades transactions)

// GET /api/accounts/:id/snapshots -> BalanceSnapshot[]
// POST /api/accounts/:id/snapshots (SnapshotInput) -> BalanceSnapshot (manual)
// DELETE /api/snapshots/:id -> { ok: true }
export interface SnapshotInput { date: string; balanceCents: number; note?: string | null }

// GET /api/transactions?<TransactionQuery> -> TransactionListResponse
export interface TransactionQuery {
  accountId?: number;
  categoryId?: number;             // filter on category
  uncategorized?: boolean;         // only category_id IS NULL and not transfer
  kind?: 'income' | 'expense' | 'transfer';
  q?: string;                      // search payee/description/counterparty/notes
  from?: string;
  to?: string;
  minCents?: number;               // on absolute amount
  maxCents?: number;
  limit?: number;                  // default 100, max 500
  offset?: number;
}
export interface TransactionListResponse {
  items: Transaction[];
  total: number;
  incomeCents: number;             // over the whole filtered set (not only the page), transfers excluded
  expenseCents: number;
}

// PATCH /api/transactions/:id
export interface TransactionPatch {
  categoryId?: number | null;
  isTransfer?: boolean;
  notes?: string | null;
  payee?: string | null;
  learn?: boolean;                 // default true when categoryId changes: create/update a learned rule
  applyToSimilar?: boolean;        // also re-categorise similar transactions (not manually categorised ones)
  /**
   * With applyToSimilar: only these of the similar transactions (the ones the user ticked in the review).
   * Ids that are not (or no longer) similar are ignored. Absent: all similar transactions.
   */
  similarIds?: number[];
  /**
   * The rule condition as the user edited it in the review. Used for "learn" (the learned rule gets this condition)
   * and for which transactions count as similar. Absent: the strongest identifier, 'equals', the row's direction.
   */
  rule?: RuleCondition;
}
/** The matching part of a rule (no action): what "Onthoud" learns and what "vergelijkbaar" means. */
export interface RuleCondition {
  field: RuleField;
  operator: RuleOperator;
  value: string;
  direction: 'in' | 'out' | null;
}
export interface TransactionPatchResponse {
  transaction: Transaction;
  rule: Rule | null;               // learned rule created/updated
  updatedSimilar: number;
  /**
   * PUT .../splits with remember: why no rule was made (null when one was, or remember was not asked).
   * 'invalid-template': a line without a category, a line the other way, or a line too small for a share;
   * 'no-identifier': no incassant id, IBAN or recognisable counterparty to key a rule on.
   */
  ruleSkipped?: 'invalid-template' | 'no-identifier' | null;
}
// GET /api/transactions/:id/similar (POST with { rule: RuleCondition } for an edited condition): the transactions "apply to similar" would change (newest first, at most
// 500 in items; count is the full number), and the condition a learned rule would get.
export interface SimilarResponse {
  count: number;
  field: RuleField | null;
  value: string | null;
  direction: 'in' | 'out' | null;
  operator: RuleOperator | null;   // 'equals' for the default condition
  items: Transaction[];
}

// POST /api/transactions (manual cash transaction) -> Transaction
export interface ManualTransactionInput {
  accountId: number;
  bookingDate: string;
  amountCents: number;
  description: string;
  categoryId?: number | null;
}
// DELETE /api/transactions/:id -> { ok: true } (only source = manual)

// GET /api/categories -> { groups: CategoryGroup[]; categories: Category[] }
export interface CategoriesResponse { groups: CategoryGroup[]; categories: Category[] }
// POST /api/categories (CategoryInput) -> Category ; PATCH /api/categories/:id -> Category ; DELETE -> { ok: true }
export interface CategoryInput { groupId: number; name: string; color?: string; icon?: string | null; isHidden?: boolean; sortOrder?: number }
// POST /api/category-groups ({ name, kind }) -> CategoryGroup ; PATCH /api/category-groups/:id ; DELETE (only when empty)

// GET /api/rules -> Rule[] ; POST /api/rules (RuleInput) -> Rule ; PATCH /api/rules/:id -> Rule ; DELETE -> { ok: true }
export interface RuleInput {
  field: RuleField;
  operator: RuleOperator;
  value: string;
  direction?: 'in' | 'out' | null;
  accountId?: number | null;
  categoryId?: number | null;
  markTransfer?: boolean;
  setPayee?: string | null;
  priority?: number;
  enabled?: boolean;
  split?: RuleSplitLine[] | null;
}
// POST /api/rules/reapply -> { updated: number }  (re-run rules over all non-manual transactions)
// POST /api/rules/test (RuleInput) -> { count: number; sample: Transaction[] }

// POST /api/import  body: raw file bytes, header 'X-Filename: <name>' -> ImportResponse
export interface ImportResponse {
  importId: number;
  format: ImportFormat;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  accounts: Array<{ accountId: number; name: string; created: boolean; rowsNew: number }>;
  warnings: string[];
}
// GET /api/imports -> ImportRecord[]

// GET /api/reports/monthly?months=12 -> { months: MonthTotals[] }
export interface MonthlyReport { months: MonthTotals[]; averageIncomeCents: number; averageExpenseCents: number }

// GET /api/reports/categories?from=YYYY-MM-DD&to=YYYY-MM-DD&kind=expense|income -> CategoryReport
export interface CategoryReport {
  from: string;
  to: string;
  months: string[];
  rows: Array<CategoryAmount & { byMonth: number[]; averageCents: number }>; // byMonth aligned with months
  totalCents: number;
}

// GET /api/reports/networth?from=&to=&interval=day|week|month -> NetWorthReport
// An investment account counts at its first snapshot value on dates before that snapshot (it is not yet tracked
// there, and must not look like growth when the tracking starts); `firstDate` says where its own data begins.
export interface NetWorthReport {
  /** `firstDate`: the account's oldest snapshot or booked transaction (investment: oldest snapshot); null = none. */
  accounts: Array<{ id: number; name: string; type: AccountType; color: string | null; firstDate: string | null }>;
  points: Array<NetWorthPoint & { byAccount: Record<string, number> }>;
}

// GET /api/reports/payees?from=&to=&limit=20 -> { rows: Array<{ payee: string; cents: number; count: number; categoryName: string | null }> }
// categoryName: the payee's main category, only when it covers at least half of the money paid to that payee
// (uncategorised payments included); otherwise null.
export interface PayeeReport { rows: Array<{ payee: string; cents: number; count: number; categoryName: string | null }> }

// GET /api/reports/recurring -> RecurringReport  (detected subscriptions / fixed costs)
export interface RecurringItem {
  key: string;                     // creditor id / iban / merchant key
  payee: string;
  categoryName: string | null;
  cadence: 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  averageCents: number;            // signed (negative = expense); mean of the charges in the window
  currentCents: number;            // signed; best estimate of the next charge (the new price after a change)
  lastDate: string;
  nextExpectedDate: string;
  occurrences: number;
  monthlyEquivalentCents: number;  // signed
  priceChangePct: number | null;   // last vs previous amount
}
export interface RecurringReport { items: RecurringItem[]; monthlyTotalCents: number }

// ---------- Bank connection (Enable Banking) ----------
export interface BankConnection {
  id: number;
  aspspName: string;
  status: 'pending' | 'active' | 'expired' | 'revoked' | 'error';
  validUntil: string | null;
  daysLeft: number | null;
  lastSyncAt: string | null;
  lastError: string | null;
  accounts: Array<{ uid: string; iban: string | null; name: string | null; accountId: number | null }>;
}
export interface SyncRunInfo {
  id: number;
  trigger: 'scheduled' | 'manual' | 'initial';
  status: 'running' | 'ok' | 'error' | 'rate_limited';
  startedAt: string;
  finishedAt: string | null;
  newTransactions: number;
  message: string | null;
}
// GET /api/bank/status -> BankStatus
export interface BankStatus {
  configured: boolean;             // app id + key present
  appId: string | null;
  redirectUrl: string | null;      // must be registered in the Enable Banking control panel
  keyPresent: boolean;
  connections: BankConnection[];
  recentRuns: SyncRunInfo[];
  nextScheduledSync: string | null;
  scheduledTimes: string[];
}
// POST /api/bank/connect ({ aspspName?: 'Rabobank' }) -> { url: string }   (open url in a real browser)
// GET  /eb/callback?code=&state=  (browser redirect, not JSON) -> 302 to '/#/settings/bank?linked=1' or '?error=...'
// POST /api/bank/sync -> SyncRunInfo[]   (user-present sync; forwards PSU headers)
// DELETE /api/bank/connections/:id -> { ok: true }  (revokes the session)
// PATCH /api/bank/connections/:id/accounts ({ uid, accountId }) -> BankConnection  (manual mapping)

// ---------- Investments ----------
export interface Position {
  id: number;
  accountId: number;
  isin: string;
  name: string | null;
  quantity: number;
  quoteKind: 'unit' | 'percent_of_nominal';
  priceSource: 'euronext' | 'manual';
  lastPrice: number | null;
  lastPriceDate: string | null;
  valueCents: number | null;
  asOf: string;
}
// GET /api/investments/positions?accountId= -> Position[]
// POST /api/investments/positions ({ accountId, isin, name?, quantity, quoteKind?, priceSource?, mic? }) -> Position
// PATCH /api/investments/positions/:id ({ quantity?, name? }) -> Position ; DELETE -> { ok: true }
// POST /api/investments/prices ({ isin, date, price }) -> { ok: true }   (manual price)
// POST /api/investments/refresh -> { updated: number; errors: string[] }  (fetch prices + write computed snapshots)

// Allocation: how an investment account is spread over the world equity market, against a target (shared/allocation.ts).
/** The part of the world equity market a fund covers. Funds in the same segment count together. */
export type MarketSegment = 'world' | 'emerging_markets' | 'world_small_cap';
/**
 * Which market capitalisations the market target follows: 'nt' = the Northern Trust screened index funds (index
 * minus the companies their ESG screens exclude), 'msci' = the plain MSCI indices.
 */
export type MarketBasis = 'nt' | 'msci';
export interface AllocationConfig {
  /** 'market' = follow the fetched market weights; 'manual' = the user's own percentages. */
  mode: 'market' | 'manual';
  basis: MarketBasis;
  /** Own target per segment in percent (mode 'manual'); null until the user entered them. */
  manual: Record<MarketSegment, number> | null;
}
/** Market capitalisations read from marketcaps.site (USD millions; only their ratios are used). */
export interface MarketWeights {
  sourceUrl: string;
  fetchedAt: string;                 // ISO timestamp of the successful fetch
  dataDate: string | null;           // date of the index data on the page ('YYYY-MM-DD')
  caps: Record<MarketBasis, Record<MarketSegment, number>>;
}
export interface AllocationResponse {
  config: AllocationConfig;
  /** Last successfully fetched market weights; null before the first successful fetch. */
  market: MarketWeights | null;
  /** Why the latest fetch failed (the previous weights stay in use); null when it succeeded. */
  marketError: string | null;
  /** Segment per ISIN: the user's choice, else the built-in list of known funds. ISINs without one are left out. */
  segments: Record<string, MarketSegment>;
}
// GET /api/investments/allocation -> AllocationResponse
// PATCH /api/investments/allocation ({ mode?, basis?, manual?, segments?: Record<isin, MarketSegment | null> }) -> AllocationResponse
// POST /api/investments/allocation/refresh -> AllocationResponse   (fetch the market weights now)

// ---------- Settings / maintenance ----------
// GET /api/settings -> Settings ; PATCH /api/settings (Partial<Settings>) -> Settings
export interface Settings {
  displayName: string | null;
  monthStartDay: number;           // 1 = calendar month (default). Salary-based months later.
  hideAmounts: boolean;            // privacy blur in UI
  includeHousing: boolean;         // count accounts marked as woning/hypotheek (Account.isHousing) in net worth
}
// POST /api/backup -> { file: string; sizeBytes: number }
// GET /api/export/transactions.csv -> text/csv
// GET /api/health -> { ok: true; version: string }

// ---------- Envelope budget (YNAB-style; rules in docs/BUDGET.md) ----------
// Months are 'YYYY-MM'. All amounts are integer cents. "RTA" = Klaar om toe te wijzen.

export type TargetType = 'need' | 'balance';
export type TargetCadence = 'weekly' | 'monthly' | 'yearly' | 'custom';
export type TargetBehavior = 'set_aside' | 'refill';
/** Pill state, in priority order: overspent (red) > underfunded (yellow) > funded (green) > zero (grey). */
export type EnvelopeState = 'overspent' | 'underfunded' | 'funded' | 'zero';

export interface TargetInput {
  type: TargetType;
  cadence?: TargetCadence | null;      // need only
  everyN?: number;                      // custom: every N months (default 1)
  behavior?: TargetBehavior | null;     // need only (default set_aside)
  amountCents: number;
  day?: number | null;                  // weekly 0..6 (0 = zondag) / monthly 1..31 (null = einde maand)
  dueDate?: string | null;              // YYYY-MM-DD: yearly/custom need (next due), balance (optional "bereiken voor")
  repeat?: boolean;                     // yearly/custom need repeats after the due date (default true)
}

export interface Target extends Required<Omit<TargetInput, 'cadence' | 'behavior' | 'day' | 'dueDate'>> {
  categoryId: number;
  cadence: TargetCadence | null;
  behavior: TargetBehavior | null;
  day: number | null;
  dueDate: string | null;
  createdMonth: string;
}

/** Target evaluation for one month. */
export interface TargetProgress {
  label: string;                        // Dutch summary, e.g. '€ 150 per maand op de 27e', '€ 600 per jaar (december)'
  requiredCents: number;                // what this month asks for (the "need" of the month)
  underfundedCents: number;             // still to assign this month (0 when snoozed or met)
  overfundedCents: number;              // assigned above the need
  overallLeftCents: number | null;      // for dated/balance targets: what is left to the full target
  pct: number;                          // 0..1 progress for the progress bar
  snoozed: boolean;
  dueDate: string | null;               // the date this month's need is due (for sorting / hints)
  /** One-off yearly/custom target viewed after its due month: asks nothing, is never "met"; pct = what its final period reached. */
  expired?: boolean;
}

export interface BudgetCategoryRow {
  id: number;
  groupId: number;
  name: string;
  color: string;
  note: string | null;
  hidden: boolean;
  carryCents: number;                   // max(0, previous month's available)
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  cashOverspentCents: number;           // > 0 when overspent (deducted from next month's RTA)
  state: EnvelopeState;
  target: Target | null;
  progress: TargetProgress | null;
  /** Hint line under the row (Dutch), e.g. '€ 90 nodig', 'Doel gehaald', '€ 40 te veel uitgegeven'. */
  hint: string | null;
}

export interface BudgetGroupRow {
  id: number;
  name: string;
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  categories: BudgetCategoryRow[];
}

/** RTA(m) = leftover + income + adjustment - cashOverspentPrev - assigned - assignedInFuture (docs/BUDGET.md §4). */
export interface RtaBreakdown {
  leftoverCents: number;                // "Over van <vorige maand>" = X(m-1)
  incomeCents: number;                  // inkomsten (incl. startsaldo in de startmaand; excl. saldocorrecties)
  startingBalanceCents: number;         // part of incomeCents: opening balance of budget accounts (start month only)
  /** Money in on budget accounts this month without a category (not transfers). NOT part of incomeCents: it only
   *  counts towards RTA once it gets an income category. Optional for older clients and hand-built fixtures. */
  uncategorizedIncomeCents?: number;
  /** "Saldocorrecties": change of the budget account balances not explained by counted rows (later balance
   *  snapshots, mirrored savings legs). Its own line: NOT part of incomeCents. Positive or negative.
   *  Always sent by the server (optional only for older clients and hand-built fixtures). */
  adjustmentCents?: number;
  cashOverspentPrevCents: number;       // overbesteed in de vorige maand (positive number, deducted)
  assignedCents: number;                // toegewezen deze maand
  assignedInFutureCents: number;        // vooruit toegewezen (deducted, clamped)
}

export interface BudgetMonthResponse {
  month: string;
  startMonth: string;                   // first budget month
  currentMonth: string;                 // month of today
  editable: boolean;                    // false for months before the current month (read-only unless forced) or before startMonth
  /** month < startMonth: nothing counts yet and every write is refused. Always sent by the server (optional only
   *  for older clients and hand-built fixtures). */
  beforeStart?: boolean;
  readyToAssignCents: number;
  rta: RtaBreakdown;
  totals: { carryCents: number; assignedCents: number; activityCents: number; availableCents: number };
  groups: BudgetGroupRow[];             // expense groups only (income/transfer groups feed RTA / are neutral)
  /** Pseudo-envelope for uncategorised activity on budget accounts (and transfers to accounts outside the budget without a category). */
  uncategorized: { activityCents: number; availableCents: number; count: number };
  counts: { overspent: number; underfunded: number; overfunded: number; snoozed: number; hidden: number };
  underfundedTotalCents: number;        // Σ need of non-hidden categories (what 'Nog nodig' would assign)
  costToBeMeCents: number;              // "Wat een maand kost": Σ required of this month's targets
  future: Array<{ month: string; assignedCents: number; readyToAssignCents: number }>; // months after `month` up to the furthest assigned month
  ageOfMoneyDays: number | null;
  months: string[];                     // navigable months: startMonth .. max(current, furthest assigned) + 1
}

// GET  /api/budget/:month                           -> BudgetMonthResponse
// GET  /api/budget/summary                          -> BudgetSummary (dashboard card)
export interface BudgetSummary {
  started: boolean;
  month: string;                        // the month described: max(current month, start month)
  readyToAssignCents: number;
  overspentCount: number;
  overspentCents: number;
  underfundedTotalCents: number;
  topUnderfunded: Array<{ categoryId: number; name: string; color: string; underfundedCents: number }>;
  nextMonthFundedPct: number | null;    // share of next month's required targets already assigned
  ageOfMoneyDays: number | null;
}

// PUT  /api/budget/:month/categories/:id   { assignedCents }                 -> BudgetMutationResponse
// POST /api/budget/:month/move             { fromCategoryId|null, toCategoryId|null, amountCents } -> BudgetMutationResponse
//        (null = Klaar om toe te wijzen; covering overspending = move into the overspent category)
// POST /api/budget/:month/auto             { strategy, categoryIds?: number[], dryRun?: boolean } -> AutoAssignResponse
// POST /api/budget/undo  / POST /api/budget/redo                                -> BudgetMutationResponse
// GET  /api/budget/moves?days=34                                                -> BudgetMove[]
// PUT  /api/categories/:id/target  TargetInput -> Target ; DELETE /api/categories/:id/target -> { ok: true }
// POST /api/categories/:id/snooze  { month, snoozed: boolean } -> { ok: true }   (current month only)
// GET  /api/budget/target-suggestions -> TargetSuggestion[]
// POST /api/budget/start  { month }     -> { ok: true }   (sets the first budget month; opening balance enters RTA)
// POST /api/budget/import  raw CSV body, header X-Filename -> BudgetImportResponse
// DELETE /api/categories/:id?reassignTo=<id> moves transactions, allocations, rules and target history first.
export interface BudgetMutationResponse {
  groupId: string | null;               // id of the logged action (for undo); null when nothing changed
  month: BudgetMonthResponse;           // fresh state of the affected month
  canUndo: boolean;
  canRedo: boolean;
}

export type AutoAssignStrategy =
  | 'underfunded' | 'assigned_last_month' | 'spent_last_month' | 'average_assigned' | 'average_spent'
  | 'reduce_overfunding' | 'reset_available' | 'reset_assigned';

export interface AutoAssignResponse {
  strategy: AutoAssignStrategy;
  totalCents: number;                   // net change of assigned (positive = taken from RTA)
  changes: Array<{ categoryId: number; name: string; fromCents: number; toCents: number }>;
  applied: boolean;                     // false for dryRun
  groupId: string | null;
  month: BudgetMonthResponse | null;    // only when applied
}

export interface BudgetMove {
  groupId: string;
  month: string;
  kind: string;
  createdAt: string;
  undone: boolean;
  totalCents: number;
  lines: Array<{ fromCategoryId: number | null; fromName: string; toCategoryId: number | null; toName: string; amountCents: number }>;
}

export interface TargetSuggestion {
  categoryId: number;
  categoryName: string;
  suggested: TargetInput;
  reason: string;                       // Dutch, e.g. 'Gemiddeld € 62 per maand toegewezen; vervaldag 27e uit de naam'
}

export interface BudgetImportResponse {
  months: number;
  categoriesMatched: number;
  categoriesCreated: number;
  allocations: number;
  startMonth: string;
  warnings: string[];
}
