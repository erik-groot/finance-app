// End-to-end tests of the HTTP API: a real app (router, auth, all modules) on an in-memory database,
// listening on an ephemeral port. Fixtures are synthetic (fake names, test IBANs).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openMemoryDb } from '../../server/db/db.ts';
import { todayLocal } from '../../shared/dates.ts';
import type {
  Account, AccountSummary, BalanceSnapshot, BankStatus, CategoriesResponse, Category, CategoryGroup, CategoryReport,
  DashboardResponse, ImportRecord, ImportResponse, MeResponse, MonthlyReport, NetWorthReport, PayeeReport,
  RecurringReport, Rule, Settings, SimilarResponse, Transaction, TransactionListResponse, TransactionPatchResponse,
} from '../../shared/types.ts';

// ---------- harness ----------

interface TestApp {
  base: string;
  server: Server;
  dataDir: string;
  close(): Promise<void>;
}

async function startApp(env: Record<string, string>): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'finance-api-'));
  const config = loadConfig({
    ...process.env,
    DATA_DIR: dataDir,
    PUBLIC_URL: '',
    ENABLE_BANKING_APP_ID: '',
    ENABLE_BANKING_KEY_PATH: '',
    ALLOWED_LOGINS: '',
    TZ: 'Europe/Amsterdam',
    ...env,
  });
  const db = openMemoryDb();
  const { server } = createApp({ db, config });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    dataDir,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface Res<T> { status: number; body: T; text: string; headers: Headers }

async function call<T = any>(
  app: TestApp,
  method: string,
  path: string,
  opts: { json?: unknown; raw?: string | Uint8Array; headers?: Record<string, string> } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = { ...opts.headers };
  let body: string | Uint8Array | undefined;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers['Content-Type'] = 'application/json';
  } else if (opts.raw !== undefined) {
    body = opts.raw;
  }
  const res = await fetch(app.base + path, { method, headers, body: body as BodyInit | undefined, redirect: 'manual' });
  const text = await res.text();
  let parsed: unknown = null;
  if ((res.headers.get('content-type') ?? '').includes('application/json') && text) parsed = JSON.parse(text);
  return { status: res.status, body: parsed as T, text, headers: res.headers };
}

const get = <T = any>(app: TestApp, path: string, headers?: Record<string, string>) => call<T>(app, 'GET', path, { headers });
const post = <T = any>(app: TestApp, path: string, json?: unknown) => call<T>(app, 'POST', path, { json: json ?? {} });
const patch = <T = any>(app: TestApp, path: string, json: unknown) => call<T>(app, 'PATCH', path, { json });
const del = <T = any>(app: TestApp, path: string) => call<T>(app, 'DELETE', path);

function expectError(res: Res<unknown>, status: number): void {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text}`);
  const err = (res.body as { error?: unknown } | null)?.error;
  assert.equal(typeof err, 'string', 'error body has a message');
  assert.ok((err as string).length > 0);
}

// ---------- synthetic Rabobank export ----------

const OWN_IBAN = 'NL00RABO0123456789'; // synthetic, deliberately without a valid checksum
const EMPLOYER_IBAN = 'NL91ABNA0417164300';
const SAVINGS_IBAN = 'NL18RABO0123459876';

const HEADER = [
  'IBAN/BBAN', 'Munt', 'BIC', 'Volgnr', 'Datum', 'Rentedatum', 'Bedrag', 'Saldo na trn', 'Tegenrekening IBAN/BBAN',
  'Naam tegenpartij', 'Naam uiteindelijke partij', 'Naam initiërende partij', 'BIC tegenpartij', 'Code', 'Batch ID',
  'Transactiereferentie', 'Machtigingskenmerk', 'Incassant ID', 'Betalingskenmerk', 'Omschrijving-1', 'Omschrijving-2',
  'Omschrijving-3', 'Reden retour', 'Oorspr bedrag', 'Oorspr munt', 'Koers',
];

function raboRow(r: {
  seq: number; date: string; amount: string; balance: string; cpIban?: string; cpName: string; code: string;
  mandate?: string; creditor?: string; desc: string;
}): string {
  const fields = [
    OWN_IBAN, 'EUR', 'RABONL2U', String(r.seq).padStart(18, '0'), r.date, r.date, r.amount, r.balance, r.cpIban ?? '',
    r.cpName, '', '', '', r.code, '', '', r.mandate ?? '', r.creditor ?? '', '', r.desc, '', '', '', '', '', '',
  ];
  return fields.map((f) => `"${f}"`).join(',');
}

const RABO_CSV = [
  HEADER.map((h) => `"${h}"`).join(','),
  raboRow({ seq: 1, date: '2026-11-01', amount: '+2500,00', balance: '+3500,00', cpIban: EMPLOYER_IBAN, cpName: 'Voorbeeld Werkgever BV', code: 'cb', desc: 'Salaris november 2026' }),
  raboRow({ seq: 2, date: '2026-11-03', amount: '-45,12', balance: '+3454,88', cpName: 'Albert Heijn 1234', code: 'bc', desc: 'Apple Pay' }),
  raboRow({ seq: 3, date: '2026-11-05', amount: '-23,45', balance: '+3431,43', cpName: 'Albert Heijn 1234', code: 'bc', desc: 'Apple Pay' }),
  raboRow({ seq: 4, date: '2026-11-10', amount: '-12,99', balance: '+3418,44', cpName: 'Netflix International B.V.', code: 'ei', mandate: 'NFX-000123', creditor: 'NL12ZZZ123456780000', desc: 'Netflix abonnement november' }),
  raboRow({ seq: 5, date: '2026-11-15', amount: '-100,00', balance: '+3318,44', cpIban: 'NL02RABO0300065264', cpName: 'J. Testpersoon', code: 'tb', desc: 'Terugbetaling etentje' }),
].join('\r\n') + '\r\n';

const FILENAME = `CSV_A_${OWN_IBAN}_EUR_20261101_20261130.csv`;

async function importCsv(app: TestApp, csv: string | Uint8Array, filename = FILENAME) {
  return call<ImportResponse>(app, 'POST', '/api/import', {
    raw: csv,
    headers: { 'X-Filename': encodeURIComponent(filename), 'Content-Type': 'text/csv' },
  });
}

// ---------- auth ----------

describe('auth', () => {
  let app: TestApp;
  before(async () => { app = await startApp({ DEV_NO_AUTH: '0', ALLOWED_LOGINS: 'alice@example.com' }); });
  after(async () => { await app.close(); });

  it('health needs no identity', async () => {
    const r = await get<{ ok: boolean; version: string }>(app, '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(typeof r.body.version, 'string');
  });

  it('403 without Tailscale identity headers', async () => {
    expectError(await get(app, '/api/me'), 403);
    expectError(await get(app, '/api/accounts'), 403);
    const page = await get(app, '/');
    assert.equal(page.status, 403);
  });

  it('accepts an allowed login and rejects others', async () => {
    const ok = await get<MeResponse>(app, '/api/me', { 'Tailscale-User-Login': 'Alice@Example.com', 'Tailscale-User-Name': 'Alice Voorbeeld' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { login: 'Alice@Example.com', name: 'Alice Voorbeeld', devMode: false });
    expectError(await get(app, '/api/me', { 'Tailscale-User-Login': 'mallory@example.com' }), 403);
  });
});

// ---------- the API in dev mode ----------

describe('api', () => {
  let app: TestApp;
  let checkingId: number;
  let groupId: number;
  let groceriesId: number;
  let subscriptionsId: number;
  let txs: Transaction[] = [];

  before(async () => { app = await startApp({ DEV_NO_AUTH: '1' }); });
  after(async () => { await app.close(); });

  const byPayee = (name: string) => txs.filter((t) => `${t.payee} ${t.counterpartyName ?? ''}`.toLowerCase().includes(name.toLowerCase()));

  it('GET /api/me in dev mode', async () => {
    const r = await get<MeResponse>(app, '/api/me');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { login: null, name: null, devMode: true });
  });

  it('unknown API routes give a Dutch 404, wrong methods 405', async () => {
    expectError(await get(app, '/api/does-not-exist'), 404);
    expectError(await call(app, 'PUT', '/api/accounts'), 405);
  });

  it('refuses cross-site state-changing requests (CSRF)', async () => {
    const evil = await call(app, 'POST', '/api/accounts', {
      json: { name: 'Evil', type: 'cash' },
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    expectError(evil, 403);
    const accounts = await get<AccountSummary[]>(app, '/api/accounts');
    assert.equal(accounts.body.length, 0);
  });

  it('settings: defaults, patch, validation', async () => {
    const d = await get<Settings>(app, '/api/settings');
    assert.equal(d.status, 200);
    assert.deepEqual(d.body, { displayName: null, monthStartDay: 1, hideAmounts: false, includeHousing: true });
    const p = await patch<Settings>(app, '/api/settings', { hideAmounts: true, displayName: '  Sam  ' });
    assert.equal(p.status, 200);
    assert.deepEqual(p.body, { displayName: 'Sam', monthStartDay: 1, hideAmounts: true, includeHousing: true });
    expectError(await patch(app, '/api/settings', { monthStartDay: 31 }), 400);
    expectError(await patch(app, '/api/settings', { hideAmounts: 'ja' }), 400);
    expectError(await patch(app, '/api/settings', { includeHousing: 'nee' }), 400);
    expectError(await call(app, 'PATCH', '/api/settings', { raw: '{nope', headers: { 'Content-Type': 'application/json' } }), 400);
    expectError(await patch(app, '/api/settings', [1, 2]), 400);
    const again = await get<Settings>(app, '/api/settings');
    assert.deepEqual(again.body, { displayName: 'Sam', monthStartDay: 1, hideAmounts: true, includeHousing: true });
  });

  it('import rejects empty and unrecognised files with a Dutch 400', async () => {
    expectError(await importCsv(app, ''), 400);
    expectError(await importCsv(app, 'dit is geen bankbestand\nmaar gewoon tekst\n', 'notities.txt'), 400);
    const list = await get<ImportRecord[]>(app, '/api/imports');
    assert.deepEqual(list.body, []);
  });

  it('imports a Rabobank CSV, idempotently', async () => {
    const r = await importCsv(app, RABO_CSV);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.format, 'rabobank_account_csv');
    assert.equal(r.body.rowsTotal, 5);
    assert.equal(r.body.rowsNew, 5);
    assert.equal(r.body.rowsDuplicate, 0);
    assert.equal(r.body.accounts.length, 1);
    assert.equal(r.body.accounts[0].created, true);
    assert.equal(r.body.accounts[0].rowsNew, 5);
    assert.ok(Array.isArray(r.body.warnings));
    checkingId = r.body.accounts[0].accountId;

    // Same file again (also as Latin-1 bytes, the way Rabobank serves it): nothing new.
    const latin1 = Uint8Array.from(RABO_CSV, (c) => c.charCodeAt(0));
    const again = await importCsv(app, latin1);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.rowsNew, 0);
    assert.equal(again.body.rowsDuplicate, 5);
    assert.equal(again.body.accounts[0].accountId, checkingId);
    assert.equal(again.body.accounts[0].created, false);

    const list = await get<ImportRecord[]>(app, '/api/imports');
    assert.equal(list.body.length, 2);
    assert.equal(list.body[0].filename, FILENAME);
    assert.equal(list.body[0].rowsTotal, 5);
    assert.deepEqual(list.body.map((i) => i.rowsNew).sort(), [0, 5]);
  });

  it('GET /api/transactions lists, filters and totals', async () => {
    const r = await get<TransactionListResponse>(app, '/api/transactions');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 5);
    assert.equal(r.body.items.length, 5);
    assert.equal(r.body.incomeCents, 250000);
    assert.equal(r.body.expenseCents, 4512 + 2345 + 1299 + 10000);
    txs = r.body.items;
    for (const t of txs) {
      assert.equal(t.accountId, checkingId);
      assert.equal(t.source, 'csv');
      assert.match(t.bookingDate, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Number.isInteger(t.amountCents));
    }
    // Newest first.
    assert.deepEqual(txs.map((t) => t.bookingDate), [...txs.map((t) => t.bookingDate)].sort().reverse());

    const page = await get<TransactionListResponse>(app, '/api/transactions?limit=2&offset=1');
    assert.equal(page.body.items.length, 2);
    assert.equal(page.body.total, 5);
    assert.equal(page.body.incomeCents, 250000, 'totals cover the whole filtered set');

    const range = await get<TransactionListResponse>(app, '/api/transactions?from=2026-11-03&to=2026-11-05');
    assert.equal(range.body.total, 2);
    const income = await get<TransactionListResponse>(app, '/api/transactions?kind=income');
    assert.equal(income.body.total, 1);
    const search = await get<TransactionListResponse>(app, '/api/transactions?q=netflix');
    assert.equal(search.body.total, 1);
    const big = await get<TransactionListResponse>(app, `/api/transactions?minCents=5000&accountId=${checkingId}`);
    assert.equal(big.body.total, 2); // salary and the 100 euro transfer (absolute amounts)

    const one = await get<Transaction>(app, `/api/transactions/${txs[0].id}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.id, txs[0].id);

    expectError(await get(app, '/api/transactions?from=2026-13-01'), 400);
    expectError(await get(app, '/api/transactions?from=2026-11-30&to=2026-11-01'), 400);
    expectError(await get(app, '/api/transactions?limit=501'), 400);
    expectError(await get(app, '/api/transactions?kind=gift'), 400);
    expectError(await get(app, '/api/transactions?accountId=abc'), 400);
    expectError(await get(app, '/api/transactions/abc'), 400);
    expectError(await get(app, '/api/transactions/999999'), 404);
  });

  it('category groups and categories CRUD with validation', async () => {
    const g = await post<CategoryGroup>(app, '/api/category-groups', { name: 'Dagelijks', kind: 'expense' });
    assert.equal(g.status, 200, g.text);
    groupId = g.body.id;
    assert.equal(g.body.kind, 'expense');
    expectError(await post(app, '/api/category-groups', { name: 'dagelijks', kind: 'expense' }), 409);
    expectError(await post(app, '/api/category-groups', { name: 'X', kind: 'savings' }), 400);

    const c = await post<Category>(app, '/api/categories', { groupId, name: 'Boodschappen', color: '#22C55E' });
    assert.equal(c.status, 200, c.text);
    groceriesId = c.body.id;
    assert.equal(c.body.groupName, 'Dagelijks');
    assert.equal(c.body.color, '#22c55e');
    const s = await post<Category>(app, '/api/categories', { groupId, name: 'Abonnementen' });
    subscriptionsId = s.body.id;

    expectError(await post(app, '/api/categories', { groupId, name: 'Boodschappen' }), 409);
    expectError(await post(app, '/api/categories', { groupId, name: 'Kleur', color: 'groen' }), 400);
    expectError(await post(app, '/api/categories', { groupId: 99999, name: 'Wees' }), 400);
    expectError(await post(app, '/api/categories', { groupId, name: '' }), 400);

    const tmp = await post<Category>(app, '/api/categories', { groupId, name: 'Tijdelijk' });
    const renamed = await patch<Category>(app, `/api/categories/${tmp.body.id}`, { name: 'Tijdelijk 2', isHidden: true });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.name, 'Tijdelijk 2');
    assert.equal(renamed.body.isHidden, true);
    expectError(await patch(app, '/api/categories/99999', { name: 'x' }), 404);

    const list = await get<CategoriesResponse>(app, '/api/categories');
    assert.ok(list.body.groups.some((x) => x.id === groupId));
    assert.deepEqual(list.body.categories.map((x) => x.name).sort(), ['Abonnementen', 'Boodschappen', 'Tijdelijk 2']);

    expectError(await del(app, `/api/category-groups/${groupId}`), 409); // not empty
    assert.deepEqual((await del(app, `/api/categories/${tmp.body.id}`)).body, { ok: true });
    expectError(await del(app, `/api/categories/${tmp.body.id}`), 404);

    const empty = await post<CategoryGroup>(app, '/api/category-groups', { name: 'Leeg', kind: 'income' });
    const renamedGroup = await patch<CategoryGroup>(app, `/api/category-groups/${empty.body.id}`, { name: 'Inkomsten' });
    assert.equal(renamedGroup.body.name, 'Inkomsten');
    assert.deepEqual((await del(app, `/api/category-groups/${empty.body.id}`)).body, { ok: true });
  });

  it('PATCH a transaction category with learn + applyToSimilar', async () => {
    const ah = byPayee('albert heijn');
    assert.equal(ah.length, 2);
    const [first, second] = ah;

    const similar = await get<SimilarResponse>(app, `/api/transactions/${first.id}/similar`);
    assert.equal(similar.status, 200);
    assert.ok(similar.body.count >= 1, `similar: ${similar.text}`);

    // An edited condition (the review page) is POSTed and validated.
    const edited = await post<SimilarResponse>(app, `/api/transactions/${first.id}/similar`, {
      rule: { field: 'any_text', operator: 'contains', value: 'albert heijn', direction: null },
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.operator, 'contains');
    assert.ok(edited.body.items.some((t) => t.id === second.id));
    expectError(await post(app, `/api/transactions/${first.id}/similar`, { rule: { field: 'nope', operator: 'contains', value: 'x' } }), 400);
    expectError(await post(app, `/api/transactions/${first.id}/similar`, { rule: { field: 'description', operator: 'contains', value: '  ' } }), 400);
    expectError(await patch(app, `/api/transactions/${first.id}`, { categoryId: groceriesId, similarIds: ['x'] }), 400);

    expectError(await patch(app, `/api/transactions/${first.id}`, { categoryId: 99999 }), 400);
    expectError(await patch(app, `/api/transactions/${first.id}`, { categoryId: 'boodschappen' }), 400);
    expectError(await patch(app, '/api/transactions/999999', { categoryId: groceriesId }), 404);

    const r = await patch<TransactionPatchResponse>(app, `/api/transactions/${first.id}`, {
      categoryId: groceriesId, learn: true, applyToSimilar: true,
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.transaction.categoryId, groceriesId);
    assert.equal(r.body.transaction.categoryName, 'Boodschappen');
    assert.equal(r.body.transaction.categorySource, 'manual');
    assert.ok(r.body.rule, 'a learned rule is returned');
    assert.equal(r.body.rule!.origin, 'learned');
    assert.equal(r.body.rule!.categoryId, groceriesId);
    assert.ok(r.body.updatedSimilar >= 1);

    const other = await get<Transaction>(app, `/api/transactions/${second.id}`);
    assert.equal(other.body.categoryId, groceriesId, 'similar transaction re-categorised');

    const rules = await get<Rule[]>(app, '/api/rules');
    assert.ok(rules.body.some((x) => x.origin === 'learned' && x.categoryId === groceriesId));

    // Notes and payee edits.
    const n = await patch<TransactionPatchResponse>(app, `/api/transactions/${first.id}`, { notes: 'Weekboodschappen', payee: 'AH' });
    assert.equal(n.body.transaction.notes, 'Weekboodschappen');
    assert.equal(n.body.transaction.payee, 'AH');
    expectError(await patch(app, `/api/transactions/${first.id}`, { notes: 'x'.repeat(2001) }), 400);
  });

  it('rules CRUD, test and reapply', async () => {
    const spec = { field: 'counterparty_name', operator: 'contains', value: 'netflix', categoryId: subscriptionsId };
    const t = await post<{ count: number; sample: Transaction[] }>(app, '/api/rules/test', spec);
    assert.equal(t.status, 200, t.text);
    assert.equal(t.body.count, 1);
    assert.equal(t.body.sample.length, 1);

    const created = await post<Rule>(app, '/api/rules', spec);
    assert.equal(created.status, 200, created.text);
    assert.equal(created.body.origin, 'user');
    assert.equal(created.body.enabled, true);

    expectError(await post(app, '/api/rules', { ...spec, operator: 'regex', value: '([' }), 400);
    expectError(await post(app, '/api/rules', { field: 'description', operator: 'contains', value: 'x' }), 400); // no action
    expectError(await post(app, '/api/rules', { ...spec, field: 'iban' }), 400);
    expectError(await post(app, '/api/rules', { ...spec, categoryId: 99999 }), 400);
    expectError(await post(app, '/api/rules', { ...spec, value: '' }), 400);

    const p = await patch<Rule>(app, `/api/rules/${created.body.id}`, { priority: 5 });
    assert.equal(p.status, 200);
    assert.equal(p.body.priority, 5);
    assert.equal(p.body.value, 'netflix');
    expectError(await patch(app, '/api/rules/99999', { priority: 1 }), 404);

    const re = await post<{ updated: number }>(app, '/api/rules/reapply');
    assert.equal(re.status, 200);
    assert.ok(re.body.updated >= 1);
    const netflix = byPayee('netflix')[0];
    const after = await get<Transaction>(app, `/api/transactions/${netflix.id}`);
    assert.equal(after.body.categoryId, subscriptionsId);
    assert.equal(after.body.categorySource, 'rule');

    // Manual categories survive a re-apply.
    const ahFirst = await get<Transaction>(app, `/api/transactions/${byPayee('albert heijn')[0].id}`);
    assert.equal(ahFirst.body.categoryId, groceriesId);

    const tmpRule = await post<Rule>(app, '/api/rules', { field: 'description', operator: 'starts_with', value: 'Terugbetaling', markTransfer: true });
    assert.equal(tmpRule.status, 200, tmpRule.text);
    assert.deepEqual((await del(app, `/api/rules/${tmpRule.body.id}`)).body, { ok: true, updated: 0 });
    expectError(await del(app, `/api/rules/${tmpRule.body.id}`), 404);
  });

  it('accounts CRUD and validation', async () => {
    const list = await get<AccountSummary[]>(app, '/api/accounts');
    assert.equal(list.status, 200);
    const checking = list.body.find((a) => a.id === checkingId)!;
    assert.equal(checking.iban, OWN_IBAN);
    assert.equal(checking.type, 'checking');
    assert.equal(checking.transactionCount, 5);
    assert.equal(checking.balanceCents, 331844, 'balance from the last "Saldo na trn"');

    const created = await post<Account>(app, '/api/accounts', { name: 'Spaarrekening', type: 'savings', iban: 'nl18 rabo 0123 4598 76' });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.body.iban, SAVINGS_IBAN);
    assert.equal(created.body.includeInNetWorth, true);

    expectError(await post(app, '/api/accounts', { type: 'savings' }), 400); // name missing
    expectError(await post(app, '/api/accounts', { name: 'X', type: 'piggybank' }), 400);
    expectError(await post(app, '/api/accounts', { name: 'X', type: 'savings', iban: 'NL18RABO0123459877' }), 400); // checksum
    expectError(await post(app, '/api/accounts', { name: 'X', type: 'savings', iban: SAVINGS_IBAN }), 409); // duplicate
    expectError(await post(app, '/api/accounts', { name: 'X', type: 'credit_card', cardLast4: '12a4' }), 400);
    expectError(await post(app, '/api/accounts', { name: 'X', type: 'cash', color: 'rood' }), 400);
    expectError(await post(app, '/api/accounts', { name: 'x'.repeat(81), type: 'cash' }), 400);

    // The edit form sends the stored (synthetic) IBAN back unchanged: accepted.
    const renamed = await patch<Account>(app, `/api/accounts/${checkingId}`, { name: 'Rabo Betaal', iban: OWN_IBAN, color: '#3b82f6' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.name, 'Rabo Betaal');
    assert.equal(renamed.body.color, '#3b82f6');
    expectError(await patch(app, `/api/accounts/${checkingId}`, { iban: SAVINGS_IBAN }), 409);
    expectError(await patch(app, '/api/accounts/99999', { name: 'x' }), 404);
    expectError(await patch(app, '/api/accounts/abc', { name: 'x' }), 400);
    expectError(await patch(app, `/api/accounts/${checkingId}`, { isArchived: 'yes' }), 400);

    const cash = await post<Account>(app, '/api/accounts', { name: 'Portemonnee', type: 'cash', includeInNetWorth: false });
    assert.equal(cash.status, 200);
    assert.deepEqual((await del(app, `/api/accounts/${cash.body.id}`)).body, { ok: true });
    expectError(await del(app, `/api/accounts/${cash.body.id}`), 404);
    const after = await get<AccountSummary[]>(app, '/api/accounts');
    assert.equal(after.body.length, 2);
  });

  it('balance snapshots', async () => {
    const savings = (await get<AccountSummary[]>(app, '/api/accounts')).body.find((a) => a.type === 'savings')!;
    const s = await post<BalanceSnapshot>(app, `/api/accounts/${savings.id}/snapshots`, { date: '2026-11-30', balanceCents: 1_000_000, note: 'Stand volgens app' });
    assert.equal(s.status, 200, s.text);
    assert.equal(s.body.source, 'manual');
    assert.equal(s.body.balanceCents, 1_000_000);

    expectError(await post(app, `/api/accounts/${savings.id}/snapshots`, { date: '30-11-2026', balanceCents: 1 }), 400);
    expectError(await post(app, `/api/accounts/${savings.id}/snapshots`, { date: '2026-11-30', balanceCents: 12.5 }), 400);
    expectError(await post(app, `/api/accounts/${savings.id}/snapshots`, { date: '2999-01-01', balanceCents: 1 }), 400);
    expectError(await post(app, '/api/accounts/99999/snapshots', { date: '2026-11-30', balanceCents: 1 }), 404);

    const list = await get<BalanceSnapshot[]>(app, `/api/accounts/${savings.id}/snapshots`);
    assert.equal(list.body.length, 1);
    const summary = (await get<AccountSummary[]>(app, '/api/accounts')).body.find((a) => a.id === savings.id)!;
    assert.equal(summary.balanceCents, 1_000_000);

    assert.deepEqual((await del(app, `/api/snapshots/${s.body.id}`)).body, { ok: true });
    expectError(await del(app, `/api/snapshots/${s.body.id}`), 404);
  });

  it('manual transactions', async () => {
    const cash = await post<Account>(app, '/api/accounts', { name: 'Contant', type: 'cash' });
    const t = await post<Transaction>(app, '/api/transactions', {
      accountId: cash.body.id, bookingDate: '2026-11-20', amountCents: -850, description: 'Markt', categoryId: groceriesId,
    });
    assert.equal(t.status, 200, t.text);
    assert.equal(t.body.source, 'manual');
    assert.equal(t.body.amountCents, -850);
    assert.equal(t.body.categoryId, groceriesId);

    expectError(await post(app, '/api/transactions', { accountId: cash.body.id, bookingDate: '2026-11-20', amountCents: 0, description: 'Nul' }), 400);
    expectError(await post(app, '/api/transactions', { accountId: 99999, bookingDate: '2026-11-20', amountCents: 100, description: 'X' }), 400);
    expectError(await post(app, '/api/transactions', { accountId: cash.body.id, bookingDate: 'gisteren', amountCents: 100, description: 'X' }), 400);
    expectError(await del(app, `/api/transactions/${txs[0].id}`), 400); // imported rows cannot be deleted

    assert.deepEqual((await del(app, `/api/transactions/${t.body.id}`)).body, { ok: true });
    assert.deepEqual((await del(app, `/api/accounts/${cash.body.id}`)).body, { ok: true });
  });

  it('dashboard has the documented shape', async () => {
    const r = await get<DashboardResponse>(app, '/api/dashboard');
    assert.equal(r.status, 200, r.text);
    const d = r.body;
    assert.equal(d.asOf, todayLocal('Europe/Amsterdam'));
    for (const k of ['totalCents', 'assetsCents', 'liabilitiesCents', 'change30dCents', 'changeYtdCents'] as const) {
      assert.ok(Number.isInteger(d.netWorth[k]), k);
    }
    assert.ok(Array.isArray(d.netWorth.byType));
    assert.ok(Array.isArray(d.netWorthSeries) && d.netWorthSeries.length > 0);
    assert.equal(d.netWorthSeries.at(-1)!.date, d.asOf);
    assert.equal(d.lastMonths.length, 7);
    assert.equal(typeof d.currentMonth.month, 'string');
    assert.ok(Array.isArray(d.spendingByCategory));
    assert.ok(d.recentTransactions.length <= 8);
    assert.ok(Number.isInteger(d.uncategorizedCount));
    assert.ok(d.accounts.some((a) => a.id === checkingId));
    assert.ok(Array.isArray(d.alerts));
    for (const a of d.alerts) {
      assert.ok(['info', 'warning', 'error'].includes(a.level));
      assert.equal(typeof a.title, 'string');
    }
  });

  it('reports', async () => {
    const m = await get<MonthlyReport>(app, '/api/reports/monthly?months=120');
    assert.equal(m.status, 200, m.text);
    assert.equal(m.body.months.length, 120);
    const nov = m.body.months.find((x) => x.month === '2026-11');
    assert.ok(nov, 'November 2026 within the last 120 months');
    assert.equal(nov!.incomeCents, 250000);
    assert.equal(nov!.expenseCents, 4512 + 2345 + 1299 + 10000);
    assert.equal(nov!.netCents, nov!.incomeCents - nov!.expenseCents);
    expectError(await get(app, '/api/reports/monthly?months=0'), 400);

    const c = await get<CategoryReport>(app, '/api/reports/categories?from=2026-11-01&to=2026-11-30&kind=expense');
    assert.equal(c.status, 200, c.text);
    assert.deepEqual(c.body.months, ['2026-11']);
    assert.equal(c.body.totalCents, 4512 + 2345 + 1299 + 10000);
    const groceries = c.body.rows.find((x) => x.categoryId === groceriesId);
    assert.equal(groceries?.cents, 4512 + 2345);
    assert.deepEqual(groceries?.byMonth, [4512 + 2345]);
    expectError(await get(app, '/api/reports/categories?from=2026-11-30&to=2026-11-01'), 400);
    expectError(await get(app, '/api/reports/categories?kind=transfer'), 400);

    const nw = await get<NetWorthReport>(app, '/api/reports/networth?from=2026-11-01&to=2026-11-30&interval=week');
    assert.equal(nw.status, 200, nw.text);
    assert.ok(nw.body.accounts.some((a) => a.id === checkingId));
    assert.ok(nw.body.points.length >= 4);
    const last = nw.body.points.at(-1)!;
    assert.equal(last.date, '2026-11-30');
    assert.equal(last.byAccount[String(checkingId)], 331844);
    expectError(await get(app, '/api/reports/networth?interval=hour'), 400);

    const p = await get<PayeeReport>(app, '/api/reports/payees?from=2026-11-01&to=2026-11-30&limit=2');
    assert.equal(p.status, 200, p.text);
    assert.ok(p.body.rows.length <= 2);
    expectError(await get(app, '/api/reports/payees?limit=0'), 400);

    const rec = await get<RecurringReport>(app, '/api/reports/recurring');
    assert.equal(rec.status, 200, rec.text);
    assert.ok(Array.isArray(rec.body.items));
    assert.ok(Number.isInteger(rec.body.monthlyTotalCents));
  });

  it('investments: validation', async () => {
    const r = await get(app, '/api/investments/positions');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, []);
    expectError(await post(app, '/api/investments/positions', { accountId: checkingId, isin: 'NL0010273215', quantity: 1 }), 400); // not an investment account
    const inv = await post<Account>(app, '/api/accounts', { name: 'Beleggen', type: 'investment', portfolioNumber: '1234567' });
    assert.equal(inv.status, 200, inv.text);
    expectError(await post(app, '/api/investments/positions', { accountId: inv.body.id, isin: 'NL0010273216', quantity: 1 }), 400); // bad check digit
    expectError(await post(app, '/api/investments/positions', { accountId: inv.body.id, isin: 'NL0010273215', quantity: -1 }), 400);
    expectError(await post(app, '/api/investments/prices', { isin: 'NL0010273215', date: '2026-11-30', price: 0 }), 400);
    assert.deepEqual((await del(app, `/api/accounts/${inv.body.id}`)).body, { ok: true });
  });

  it('exports all transactions as a Dutch CSV download', async () => {
    const r = await get(app, '/api/export/transactions.csv');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /^text\/csv/);
    assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="transacties-\d{4}-\d{2}-\d{2}\.csv"$/);
    // fetch's text() strips the BOM, so check the raw bytes.
    const raw = new Uint8Array(await (await fetch(`${app.base}/api/export/transactions.csv`)).arrayBuffer());
    assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const lines = r.text.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lines.length, 1 + 5);
    assert.ok(lines[0].startsWith('Datum;'));
    assert.ok(lines.some((l) => l.includes(';2500,00;')));
    assert.ok(lines.some((l) => l.includes(';-45,12;')));
  });

  it('POST /api/backup writes a dated backup file', async () => {
    const r = await post<{ file: string; sizeBytes: number }>(app, '/api/backup');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.file.startsWith(join(app.dataDir, 'backups')));
    assert.match(r.body.file, /finance-\d{4}-\d{2}-\d{2}\.db$/);
    assert.ok(r.body.sizeBytes > 0);
    assert.ok(existsSync(r.body.file));
  });

  it('bank status and actions when Enable Banking is not configured', async () => {
    const s = await get<BankStatus>(app, '/api/bank/status');
    assert.equal(s.status, 200, s.text);
    assert.equal(s.body.configured, false);
    assert.equal(s.body.keyPresent, false);
    assert.deepEqual(s.body.connections, []);
    expectError(await post(app, '/api/bank/connect', {}), 400);
    expectError(await post(app, '/api/bank/sync'), 400);
    expectError(await del(app, '/api/bank/connections/99999'), 404);
    expectError(await patch(app, '/api/bank/connections/99999/accounts', { uid: 'x', accountId: checkingId }), 404);
  });

  it('/eb/callback redirects back into the app with an error', async () => {
    const bad = await get(app, '/eb/callback?code=abc&state=not-a-real-state');
    assert.equal(bad.status, 302);
    const loc = bad.headers.get('location') ?? '';
    assert.ok(loc.startsWith('/#/settings/bank?error='), loc);
    const msg = new URLSearchParams(loc.split('?')[1]).get('error');
    assert.ok(msg && msg.length > 0);

    const denied = await get(app, '/eb/callback?error=access_denied&state=x');
    assert.equal(denied.status, 302);
    assert.match(denied.headers.get('location') ?? '', /^\/#\/settings\/bank\?error=/);

    const missing = await get(app, '/eb/callback');
    assert.equal(missing.status, 302);
    assert.match(missing.headers.get('location') ?? '', /^\/#\/settings\/bank\?error=/);
  });
});

// Review finding: DNS rebinding. Requests addressed to a foreign host name are refused even from loopback.
import { test as plainTest } from 'node:test';
import { request as httpRequest } from 'node:http';

plainTest('requests with a foreign Host header are refused (DNS rebinding guard)', async () => {
  const config = loadConfig({ ...process.env, DEV_NO_AUTH: '0', PUBLIC_URL: 'https://finance.example.ts.net:8445', DATA_DIR: '/tmp/finance-host-test' });
  const { server } = createApp({ db: openMemoryDb(), config });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const status = (host: string) => new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/api/me', headers: { Host: host, 'Tailscale-User-Login': 'tester@example.test' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end();
  });
  try {
    assert.equal(await status('rebind.attacker.example:4500'), 403);
    assert.equal(await status('finance.example.ts.net:8445'), 200);
    assert.equal(await status(`127.0.0.1:${port}`), 200);
  } finally {
    server.close();
  }
});
