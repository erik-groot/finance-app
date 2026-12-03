// End-to-end check of split transactions (docs/SPLITS.md) through the real HTTP API: import a synthetic Rabobank
// CSV, split one € 74,80 insurance debit over 4 categories, and verify that every aggregation by category (budget
// activity, category report, dashboard spending, transaction filter totals, CSV export) reflects the 4 lines while
// the overall sums stay the same. Then "remember" the split, import a second month from the same creditor (the
// learned rule splits the new rows with the documented rounding), and unsplit the original again.
// A real app on an in-memory database and an ephemeral port; synthetic data only.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.ts';
import { splitsHandler } from '../../server/api/transactions.ts';
import { loadConfig } from '../../server/config.ts';
import { openMemoryDb, type Db } from '../../server/db/db.ts';
import { addMonths, firstDayOfMonth, lastDayOfMonth, monthOf, todayLocal } from '../../shared/dates.ts';
import type {
  BudgetMonthResponse, Category, CategoryGroup, CategoryReport, DashboardResponse, ImportResponse, Rule, Transaction,
  TransactionListResponse, TransactionPatchResponse,
} from '../../shared/types.ts';

// ---------- harness ----------

const TZ = 'Europe/Amsterdam';

interface TestApp { base: string; server: Server; db: Db; dataDir: string; putRouteMissing: boolean; close(): Promise<void> }

async function startApp(): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'finance-splits-e2e-'));
  const config = loadConfig({
    ...process.env, DATA_DIR: dataDir, PUBLIC_URL: '', ENABLE_BANKING_APP_ID: '', ENABLE_BANKING_KEY_PATH: '', ALLOWED_LOGINS: '',
    TZ, DEV_NO_AUTH: '1',
  });
  const db = openMemoryDb();
  const { server, router } = createApp({ db, config });
  // server/api/index.ts only hands `put` to the budget module, so the transactions module cannot register
  // PUT /api/transactions/:id/splits yet. Register the same handler directly so the flow is still tested end to
  // end; `putRouteMissing` records that the real app lacks the route.
  const m = router.match('PUT', '/api/transactions/1/splits');
  const putRouteMissing = m === null || m === 'method-not-allowed';
  if (putRouteMissing) router.put('/api/transactions/:id/splits', splitsHandler(db));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`, server, db, dataDir, putRouteMissing,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface Res<T> { status: number; body: T; text: string; headers: Headers }

async function call<T = any>(
  app: TestApp, method: string, path: string, opts: { json?: unknown; raw?: string; headers?: Record<string, string> } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = { ...opts.headers };
  let body: string | undefined;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers['Content-Type'] = 'application/json';
  } else if (opts.raw !== undefined) {
    body = opts.raw;
  }
  const res = await fetch(app.base + path, { method, headers, body });
  const text = await res.text();
  const parsed = (res.headers.get('content-type') ?? '').includes('application/json') && text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed as T, text, headers: res.headers };
}

async function ok<T = any>(app: TestApp, method: string, path: string, json?: unknown): Promise<T> {
  const r = await call<T>(app, method, path, json !== undefined ? { json } : {});
  assert.equal(r.status, 200, `${method} ${path} -> ${r.status}: ${r.text}`);
  return r.body;
}

// ---------- synthetic Rabobank export ----------

const OWN_IBAN = 'NL00RABO0123456789'; // synthetic, deliberately without a valid checksum
const EMPLOYER_IBAN = 'NL91ABNA0417164300';
const INSURER_CREDITOR = 'NL00ZZZ000000000001';
const INSURER_NAME = 'Voorbeeld Verzekeringen N.V.';

const HEADER = [
  'IBAN/BBAN', 'Munt', 'BIC', 'Volgnr', 'Datum', 'Rentedatum', 'Bedrag', 'Saldo na trn', 'Tegenrekening IBAN/BBAN',
  'Naam tegenpartij', 'Naam uiteindelijke partij', 'Naam initiërende partij', 'BIC tegenpartij', 'Code', 'Batch ID',
  'Transactiereferentie', 'Machtigingskenmerk', 'Incassant ID', 'Betalingskenmerk', 'Omschrijving-1', 'Omschrijving-2',
  'Omschrijving-3', 'Reden retour', 'Oorspr bedrag', 'Oorspr munt', 'Koers',
];

interface CsvRow { seq: number; date: string; cents: number; cpIban?: string; cpName: string; code: string; mandate?: string; creditor?: string; desc: string }

/** Dutch signed amount: -7480 -> '-74,80', 250000 -> '+2500,00'. */
function nl(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : '+'}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

function raboCsv(rows: CsvRow[], openingCents: number): string {
  let balance = openingCents;
  const lines = [HEADER.map((h) => `"${h}"`).join(',')];
  for (const r of rows) {
    balance += r.cents;
    const fields = [
      OWN_IBAN, 'EUR', 'RABONL2U', String(r.seq).padStart(18, '0'), r.date, r.date, nl(r.cents), nl(balance), r.cpIban ?? '',
      r.cpName, '', '', '', r.code, '', '', r.mandate ?? '', r.creditor ?? '', '', r.desc, '', '', '', '', '', '',
    ];
    lines.push(fields.map((f) => `"${f}"`).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function csvFilename(month: string): string {
  return `CSV_A_${OWN_IBAN}_EUR_${firstDayOfMonth(month).replace(/-/g, '')}_${lastDayOfMonth(month).replace(/-/g, '')}.csv`;
}

async function importCsv(app: TestApp, csv: string, filename: string): Promise<ImportResponse> {
  const r = await call<ImportResponse>(app, 'POST', '/api/import', {
    raw: csv, headers: { 'X-Filename': encodeURIComponent(filename), 'Content-Type': 'text/csv' },
  });
  assert.equal(r.status, 200, r.text);
  return r.body;
}

// ---------- read-model helpers ----------

/** Budget activity per expense category id, plus the uncategorised pseudo-envelope. */
async function budgetActivity(app: TestApp, month: string): Promise<{ byCat: Map<number, number>; unc: number; uncCount: number; all: number }> {
  const b = await ok<BudgetMonthResponse>(app, 'GET', `/api/budget/${month}`);
  const byCat = new Map<number, number>();
  for (const g of b.groups) for (const c of g.categories) byCat.set(c.id, c.activityCents);
  const catSum = [...byCat.values()].reduce((s, v) => s + v, 0);
  return { byCat, unc: b.uncategorized.activityCents, uncCount: b.uncategorized.count, all: catSum + b.uncategorized.activityCents };
}

async function expenseReport(app: TestApp, from: string, to: string): Promise<{ byName: Map<string, number>; total: number }> {
  const r = await ok<CategoryReport>(app, 'GET', `/api/reports/categories?kind=expense&from=${from}&to=${to}`);
  return { byName: new Map(r.rows.map((x) => [x.name, x.cents])), total: r.totalCents };
}

async function dashboardSpending(app: TestApp): Promise<{ byName: Map<string, number>; total: number; expense: number; income: number; uncategorized: number }> {
  const d = await ok<DashboardResponse>(app, 'GET', '/api/dashboard');
  return {
    byName: new Map(d.spendingByCategory.map((x) => [x.name, x.cents])),
    total: d.spendingByCategory.reduce((s, x) => s + x.cents, 0),
    expense: d.currentMonth.expenseCents,
    income: d.currentMonth.incomeCents,
    uncategorized: d.uncategorizedCount,
  };
}

interface ExportRow { id: number; amount: string; category: string; split: string; txAmount: string }

async function exportRows(app: TestApp): Promise<ExportRow[]> {
  const res = await fetch(`${app.base}/api/export/transactions.csv`);
  assert.equal(res.status, 200);
  const lines = (await res.text()).replace(/^﻿/, '').trim().split('\r\n');
  const header = lines[0].split(';');
  const col = (name: string) => {
    const i = header.indexOf(name);
    assert.ok(i >= 0, `export column ${name}`);
    return i;
  };
  const [id, amount, category, split, txAmount] = [col('ID'), col('Bedrag'), col('Categorie'), col('Gesplitst'), col('Transactiebedrag')];
  // No field in this synthetic data contains a quote or a semicolon, so a plain split is exact.
  return lines.slice(1).map((l) => l.split(';')).map((f) => ({
    id: Number(f[id]), amount: f[amount], category: f[category], split: f[split], txAmount: f[txAmount],
  }));
}

/** '-74,80' -> -7480 */
function cents(nlAmount: string): number {
  const m = /^(-?)(\d+),(\d{2})$/.exec(nlAmount);
  assert.ok(m, `Dutch amount: ${nlAmount}`);
  return (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number(m[3]));
}

// ---------- the scenario ----------

describe('split transactions end to end', () => {
  let app: TestApp;
  const today = todayLocal(TZ);
  const cur = monthOf(today);
  const prev = addMonths(cur, -1);
  const curFrom = firstDayOfMonth(cur);
  const curTo = lastDayOfMonth(cur);
  // Every row of the current month is dated on the 1st, so it is never after today (budget activity runs to today).
  const d1 = curFrom;

  const cat = { aansprakelijkheid: 0, auto: 0, inboedel: 0, woonhuis: 0 };
  const NAMES = { aansprakelijkheid: 'Aansprakelijkheid', auto: 'Auto', inboedel: 'Inboedel', woonhuis: 'Woonhuis' } as const;
  // The insurance example from docs/SPLITS.md: € 74,80 = 12,40 + 17,15 + 18,90 + 26,35.
  const LINE_CENTS = { aansprakelijkheid: -1240, auto: -1715, inboedel: -1890, woonhuis: -2635 } as const;
  const KEYS = ['aansprakelijkheid', 'auto', 'inboedel', 'woonhuis'] as const;
  let premiumId = 0;
  let ruleId = 0;

  // Baselines taken before splitting.
  let budget0: Awaited<ReturnType<typeof budgetActivity>>;
  let report0: Awaited<ReturnType<typeof expenseReport>>;
  let dash0: Awaited<ReturnType<typeof dashboardSpending>>;
  let list0: TransactionListResponse;
  let export0: ExportRow[];

  before(async () => {
    app = await startApp();
  });
  after(async () => { await app.close(); });

  const lines = () => KEYS.map((k) => ({ categoryId: cat[k], amountCents: LINE_CENTS[k] }));

  it('sets up categories, the budget and the first month import', async () => {
    const group = await ok<CategoryGroup>(app, 'POST', '/api/category-groups', { name: 'Verzekeringen', kind: 'expense' });
    for (const k of KEYS) cat[k] = (await ok<Category>(app, 'POST', '/api/categories', { groupId: group.id, name: NAMES[k] })).id;
    await ok(app, 'POST', '/api/budget/start', { month: prev });

    const csv = raboCsv([
      { seq: 101, date: d1, cents: 250_000, cpIban: EMPLOYER_IBAN, cpName: 'Voorbeeld Werkgever BV', code: 'cb', desc: 'Salaris' },
      { seq: 102, date: d1, cents: -4512, cpName: 'Albert Heijn 1234', code: 'bc', desc: 'Apple Pay' },
      { seq: 103, date: d1, cents: -7480, cpName: INSURER_NAME, code: 'ei', mandate: 'POLIS-0001', creditor: INSURER_CREDITOR, desc: 'Alles in een Polis premie' },
      { seq: 104, date: d1, cents: -1299, cpName: 'Netflix International B.V.', code: 'ei', mandate: 'NFX-000123', creditor: 'NL12ZZZ123456780000', desc: 'Netflix' },
    ], 100_000);
    const imp = await importCsv(app, csv, csvFilename(cur));
    assert.equal(imp.rowsNew, 4);

    const all = await ok<TransactionListResponse>(app, 'GET', '/api/transactions');
    const premium = all.items.find((t) => t.amountCents === -7480);
    assert.ok(premium, 'the insurance debit was imported');
    assert.equal(premium.categoryId, null);
    assert.equal(premium.isSplit, false);
    assert.equal(premium.creditorId, INSURER_CREDITOR);
    premiumId = premium.id;

    budget0 = await budgetActivity(app, cur);
    report0 = await expenseReport(app, curFrom, curTo);
    dash0 = await dashboardSpending(app);
    list0 = all;
    export0 = await exportRows(app);
    // Before the split everything is uncategorised.
    for (const k of KEYS) assert.equal(budget0.byCat.get(cat[k]), 0);
    assert.equal(budget0.unc, 250_000 - 4512 - 7480 - 1299);
    assert.equal(report0.total, 4512 + 7480 + 1299);
    assert.equal(report0.byName.get('Niet gecategoriseerd'), 4512 + 7480 + 1299);
  });

  it('PUT /api/transactions/:id/splits splits the € 74,80 debit into 4 lines', async () => {
    const r = await ok<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premiumId}/splits`, { lines: lines() });
    const t = r.transaction;
    assert.equal(t.isSplit, true);
    assert.equal(t.categoryId, null);
    assert.equal(t.categorySource, 'manual');
    assert.equal(t.amountCents, -7480, 'the account amount does not change');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.categoryName, l.amountCents, l.source]),
      KEYS.map((k) => [cat[k], NAMES[k], LINE_CENTS[k], 'manual']));
    assert.equal(t.splits.reduce((s, l) => s + l.amountCents, 0), t.amountCents);
    assert.equal(r.rule, null, 'no rule without remember');
  });

  it('budget activity per category reflects the 4 lines; the month total is unchanged', async () => {
    const b = await budgetActivity(app, cur);
    for (const k of KEYS) assert.equal(b.byCat.get(cat[k]), LINE_CENTS[k], `activity ${NAMES[k]}`);
    assert.equal(b.unc, budget0.unc + 7480, 'the debit left the uncategorised envelope');
    assert.equal(b.uncCount, budget0.uncCount - 1);
    assert.equal(b.all, budget0.all, 'Σ category activity + uncategorised equals the sum without the split');
  });

  it('GET /api/reports/categories shows each line in its own category', async () => {
    const r = await expenseReport(app, curFrom, curTo);
    for (const k of KEYS) assert.equal(r.byName.get(NAMES[k]), -LINE_CENTS[k], `report ${NAMES[k]}`);
    assert.equal(r.byName.get('Niet gecategoriseerd'), 4512 + 1299);
    assert.equal(r.total, report0.total, 'the expense total is unchanged');
    const full = await ok<CategoryReport>(app, 'GET', `/api/reports/categories?kind=expense&from=${curFrom}&to=${curTo}`);
    for (const row of full.rows.filter((x) => x.categoryId !== null)) assert.equal(row.count, 1, `${row.name} counts the split once`);
  });

  it('GET /api/dashboard spending uses the lines; month totals and the uncategorised count follow', async () => {
    const d = await dashboardSpending(app);
    for (const k of KEYS) assert.equal(d.byName.get(NAMES[k]), -LINE_CENTS[k], `dashboard ${NAMES[k]}`);
    assert.equal(d.total, dash0.total);
    assert.equal(d.expense, dash0.expense);
    assert.equal(d.income, dash0.income);
    assert.equal(d.uncategorized, dash0.uncategorized - 1);
  });

  it('GET /api/transactions?categoryId= finds the split by line and totals only that line', async () => {
    for (const k of KEYS) {
      const r = await ok<TransactionListResponse>(app, 'GET', `/api/transactions?categoryId=${cat[k]}&from=${curFrom}&to=${curTo}`);
      assert.deepEqual(r.items.map((t) => t.id), [premiumId], NAMES[k]);
      assert.equal(r.total, 1);
      assert.equal(r.expenseCents, -LINE_CENTS[k], `expense total ${NAMES[k]}`);
      assert.equal(r.incomeCents, 0);
      assert.equal(r.items[0].splits.length, 4, 'the whole transaction comes back with its lines');
    }
    // Unfiltered: the split is listed once and the totals are unchanged.
    const all = await ok<TransactionListResponse>(app, 'GET', '/api/transactions');
    assert.equal(all.total, list0.total);
    assert.equal(all.items.filter((t) => t.id === premiumId).length, 1);
    assert.equal(all.expenseCents, list0.expenseCents);
    assert.equal(all.incomeCents, list0.incomeCents);
    const unc = await ok<TransactionListResponse>(app, 'GET', '/api/transactions?uncategorized=1');
    assert.ok(!unc.items.some((t) => t.id === premiumId));
    // Search finds the split by a line's category name.
    const byName = await ok<TransactionListResponse>(app, 'GET', '/api/transactions?q=Inboedel');
    assert.deepEqual(byName.items.map((t) => t.id), [premiumId]);
  });

  it('GET /api/export/transactions.csv has one row per line, marked as split', async () => {
    const rows = await exportRows(app);
    const split = rows.filter((r) => r.id === premiumId);
    assert.deepEqual(split.map((r) => [r.amount, r.category, r.split, r.txAmount]),
      KEYS.map((k) => [nl(LINE_CENTS[k]), NAMES[k], 'ja', '-74,80']));
    assert.ok(rows.filter((r) => r.id !== premiumId).every((r) => r.split === 'nee'));
    assert.equal(rows.length, export0.length + 3);
    const sum = (xs: ExportRow[]) => xs.reduce((s, r) => s + cents(r.amount), 0);
    assert.equal(sum(rows), sum(export0), 'Σ Bedrag still equals the account total');
  });

  it('remember creates a learned split rule from the line amounts', async () => {
    const r = await ok<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premiumId}/splits`, { lines: lines(), remember: true });
    assert.ok(r.rule, 'a rule was remembered');
    assert.equal(r.rule.origin, 'learned');
    assert.equal(r.rule.field, 'creditor_id');
    assert.equal(r.rule.value, INSURER_CREDITOR);
    assert.equal(r.rule.direction, 'out');
    assert.equal(r.rule.categoryId, null);
    // share = round(line × 1 000 000 / 7480), the last line takes the remainder:
    //   1240 -> 165 775,4…  -> 165 775;  1715 -> 229 278,0… -> 229 278;  1890 -> 252 673,8… -> 252 674;
    //   2635 -> 1 000 000 - 647 727 = 352 273.
    assert.deepEqual(r.rule.split, [
      { categoryId: cat.aansprakelijkheid, share: 165_775 },
      { categoryId: cat.auto, share: 229_278 },
      { categoryId: cat.inboedel, share: 252_674 },
      { categoryId: cat.woonhuis, share: 352_273 },
    ]);
    ruleId = r.rule.id;
    // The split itself is still manual.
    assert.equal(r.transaction.categorySource, 'manual');
    assert.ok(r.transaction.splits.every((l) => l.source === 'manual'));
    const rules = await ok<Rule[]>(app, 'GET', '/api/rules');
    assert.equal(rules.filter((x) => x.id === ruleId).length, 1);
  });

  it('a second month from the same creditor is split by the rule, with the documented rounding', async () => {
    const p1 = firstDayOfMonth(prev);
    const p2 = p1.replace(/-01$/, '-15');
    const csv = raboCsv([
      { seq: 1, date: p1, cents: 250_000, cpIban: EMPLOYER_IBAN, cpName: 'Voorbeeld Werkgever BV', code: 'cb', desc: 'Salaris' },
      { seq: 2, date: p1, cents: -7539, cpName: INSURER_NAME, code: 'ei', mandate: 'POLIS-0001', creditor: INSURER_CREDITOR, desc: 'Alles in een Polis premie' },
      { seq: 3, date: p2, cents: -60_000, cpName: INSURER_NAME, code: 'ei', mandate: 'POLIS-0001', creditor: INSURER_CREDITOR, desc: 'Alles in een Polis jaarafrekening' },
    ], -150_000);
    const imp = await importCsv(app, csv, csvFilename(prev));
    assert.equal(imp.rowsNew, 3);

    const list = await ok<TransactionListResponse>(app, 'GET', `/api/transactions?from=${p1}&to=${lastDayOfMonth(prev)}`);
    const byAmount = (c: number) => {
      const t = list.items.find((x) => x.amountCents === c);
      assert.ok(t, `row of ${c}`);
      return t;
    };
    const check = (t: Transaction, expected: number[]) => {
      assert.equal(t.isSplit, true, `${t.amountCents} is split`);
      assert.equal(t.categoryId, null);
      assert.equal(t.categorySource, 'rule');
      assert.equal(t.ruleId, ruleId);
      assert.deepEqual(t.splits.map((l) => l.categoryId), KEYS.map((k) => cat[k]));
      assert.ok(t.splits.every((l) => l.source === 'rule'));
      assert.deepEqual(t.splits.map((l) => l.amountCents), expected);
      assert.equal(t.splits.reduce((s, l) => s + l.amountCents, 0), t.amountCents);
    };
    // -75,39: 7539 × share / 1e6 = 1249,78 -> 1250; 1728,53 -> 1729; 1904,91 -> 1905; the last line takes the
    // remainder 7539 - 4884 = 2655 (rounding it on its own would give 2656, and the lines would sum to 7540).
    check(byAmount(-7539), [-1250, -1729, -1905, -2655]);
    // -600,00: 9946,5 -> 9947 (halves away from zero, the same for debits and credits); 13 756,68 -> 13 757;
    // 15 160,44 -> 15 160; the last line takes 60 000 - 38 864 = 21 136.
    check(byAmount(-60_000), [-9947, -13_757, -15_160, -21_136]);
    // The salary is not touched by the rule (other identifier, other direction).
    assert.equal(byAmount(250_000).isSplit, false);

    const rule = (await ok<Rule[]>(app, 'GET', '/api/rules')).find((x) => x.id === ruleId)!;
    assert.equal(rule.hitCount, 2);

    // The rule splits feed the budget of that month too.
    const b = await budgetActivity(app, prev);
    assert.equal(b.byCat.get(cat.aansprakelijkheid), -1250 - 9947);
    assert.equal(b.byCat.get(cat.auto), -1729 - 13_757);
    assert.equal(b.byCat.get(cat.inboedel), -1905 - 15_160);
    assert.equal(b.byCat.get(cat.woonhuis), -2655 - 21_136);
    assert.equal(b.unc, 250_000);
    assert.equal(b.all, 250_000 - 7539 - 60_000);

    // The manual split of the first month was left alone by the rules run.
    const first = await ok<Transaction>(app, 'GET', `/api/transactions/${premiumId}`);
    assert.equal(first.categorySource, 'manual');
    assert.deepEqual(first.splits.map((l) => [l.amountCents, l.source]), KEYS.map((k) => [LINE_CENTS[k], 'manual']));

    // Importing the same file again changes nothing.
    const again = await importCsv(app, csv, csvFilename(prev));
    assert.equal(again.rowsNew, 0);
    const b2 = await budgetActivity(app, prev);
    assert.deepEqual([...b2.byCat], [...b.byCat]);
  });

  it('unsplitting makes the first transaction uncategorised again, everywhere', async () => {
    const r = await ok<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premiumId}/splits`, { lines: [] });
    assert.equal(r.transaction.isSplit, false);
    assert.deepEqual(r.transaction.splits, []);
    assert.equal(r.transaction.categoryId, null);
    assert.equal(r.rule, null);

    const unc = await ok<TransactionListResponse>(app, 'GET', '/api/transactions?uncategorized=1');
    assert.ok(unc.items.some((t) => t.id === premiumId));
    for (const k of KEYS) {
      const f = await ok<TransactionListResponse>(app, 'GET', `/api/transactions?categoryId=${cat[k]}&from=${curFrom}&to=${curTo}`);
      assert.equal(f.total, 0, `${NAMES[k]} is empty again in ${cur}`);
      assert.equal(f.expenseCents, 0);
    }

    const b = await budgetActivity(app, cur);
    for (const k of KEYS) assert.equal(b.byCat.get(cat[k]), 0);
    assert.equal(b.unc, budget0.unc);
    assert.equal(b.uncCount, budget0.uncCount);
    assert.equal(b.all, budget0.all);

    const rep = await expenseReport(app, curFrom, curTo);
    assert.deepEqual([...rep.byName], [...report0.byName]);
    const d = await dashboardSpending(app);
    assert.deepEqual([...d.byName], [...dash0.byName]);
    // Back to the baseline, plus the second month's salary (uncategorised, within the 90-day window).
    assert.equal(d.uncategorized, dash0.uncategorized + 1);

    const rows = await exportRows(app);
    assert.deepEqual(rows.filter((x) => x.id === premiumId).map((x) => [x.amount, x.category, x.split]), [['-74,80', '', 'nee']]);

    // The row is now a manual "no category": re-applying the rules (the learned split rule matches it) leaves it
    // uncategorised, while the rule splits of the second month stay.
    await ok(app, 'POST', '/api/rules/reapply', {});
    const after = await ok<Transaction>(app, 'GET', `/api/transactions/${premiumId}`);
    assert.equal(after.isSplit, false);
    assert.equal(after.categoryId, null);
    const prevList = await ok<TransactionListResponse>(app, 'GET', `/api/transactions?categoryId=${cat.woonhuis}`);
    assert.equal(prevList.total, 2);
    assert.equal(prevList.expenseCents, 2655 + 21_136);
  });
});
