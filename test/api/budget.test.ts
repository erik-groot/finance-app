// End-to-end tests of the budget API: a real app (router, auth, all modules) on an in-memory database, listening
// on an ephemeral port, DEV_NO_AUTH. Data is synthetic and dated relative to today's month, so the tests do not
// depend on the calendar.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { openMemoryDb, type Db } from '../../server/db/db.ts';
import { addDays, addMonths, firstDayOfMonth, monthOf, todayLocal } from '../../shared/dates.ts';
import type {
  Account, AccountSummary, AutoAssignResponse, BudgetCategoryRow, BudgetImportResponse, BudgetMonthResponse, BudgetMove,
  BudgetMutationResponse, BudgetSummary, CategoriesResponse, Category, CategoryGroup, Target, TargetSuggestion,
  TransactionListResponse,
} from '../../shared/types.ts';

// ---------- harness ----------

interface TestApp { base: string; server: Server; db: Db; close(): Promise<void> }

async function startApp(): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'finance-budget-api-'));
  const config = loadConfig({
    ...process.env, DATA_DIR: dataDir, PUBLIC_URL: '', ENABLE_BANKING_APP_ID: '', ENABLE_BANKING_KEY_PATH: '', ALLOWED_LOGINS: '',
    TZ: 'Europe/Amsterdam', DEV_NO_AUTH: '1',
  });
  const db = openMemoryDb();
  const { server } = createApp({ db, config });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    db,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface Res<T> { status: number; body: T; text: string }

async function call<T = any>(app: TestApp, method: string, path: string, opts: { json?: unknown; raw?: string | Uint8Array; headers?: Record<string, string> } = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { ...opts.headers };
  let body: string | Uint8Array | undefined;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers['Content-Type'] = 'application/json';
  } else if (opts.raw !== undefined) {
    body = opts.raw;
  }
  const res = await fetch(app.base + path, { method, headers, body: body as BodyInit | undefined });
  const text = await res.text();
  const parsed = (res.headers.get('content-type') ?? '').includes('application/json') && text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed as T, text };
}

const today = todayLocal('Europe/Amsterdam');
const cur = monthOf(today);
const prev = addMonths(cur, -1);
const next = addMonths(cur, 1);

function ok<T>(res: Res<T>): T {
  assert.ok(res.status === 200, `expected 200, got ${res.status}: ${res.text}`);
  return res.body;
}

function expectError(res: Res<unknown>, status: number, re?: RegExp): void {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text}`);
  const err = (res.body as { error?: unknown } | null)?.error;
  assert.equal(typeof err, 'string');
  if (re) assert.match(err as string, re);
}

function row(m: BudgetMonthResponse, id: number): BudgetCategoryRow {
  for (const g of m.groups) for (const c of g.categories) if (c.id === id) return c;
  throw new Error(`no row ${id} in ${m.month}`);
}

describe('budget API', () => {
  let app: TestApp;
  const get = <T = any>(p: string) => call<T>(app, 'GET', p);
  const post = <T = any>(p: string, json: unknown = {}) => call<T>(app, 'POST', p, { json });
  const put = <T = any>(p: string, json: unknown) => call<T>(app, 'PUT', p, { json });
  const patch = <T = any>(p: string, json: unknown) => call<T>(app, 'PATCH', p, { json });
  const del = <T = any>(p: string) => call<T>(app, 'DELETE', p);
  const month = async (m: string) => ok(await get<BudgetMonthResponse>(`/api/budget/${m}`));

  const ids = { checking: 0, savings: 0, invest: 0, salaris: 0, huur: 0, netflix: 0, boodschappen: 0, uitEten: 0 };

  before(async () => {
    app = await startApp();
    const acc = async (body: object) => ok(await post<Account>('/api/accounts', body));
    const checking = await acc({ name: 'Betaal', type: 'checking' });
    const savings = await acc({ name: 'Spaar', type: 'savings', onBudget: false });
    const invest = await acc({ name: 'Beleggen', type: 'investment' });
    assert.equal(checking.onBudget, true);
    assert.equal(savings.onBudget, false);
    assert.equal(invest.onBudget, false, 'investment accounts default to tracking');
    ids.checking = checking.id;
    ids.savings = savings.id;
    ids.invest = invest.id;

    const grp = async (name: string, kind: string) => ok(await post<CategoryGroup>('/api/category-groups', { name, kind })).id;
    const cat = async (groupId: number, name: string) => ok(await post<Category>('/api/categories', { groupId, name })).id;
    const inc = await grp('Inkomsten', 'income');
    const vast = await grp('Vaste lasten', 'expense');
    const daily = await grp('Dagelijks', 'expense');
    ids.salaris = await cat(inc, 'Salaris');
    ids.huur = await cat(vast, 'Huur');
    ids.netflix = await cat(vast, '📺Netflix (27e)');
    ids.boodschappen = await cat(daily, '🛒Boodschappen');
    ids.uitEten = await cat(daily, 'Uit eten');

    // Opening balance € 1.000 on the day before the previous month, then activity in both months.
    ok(await post(`/api/accounts/${ids.checking}/snapshots`, { date: addDays(firstDayOfMonth(prev), -1), balanceCents: 100_000 }));
    const t = async (accountId: number, bookingDate: string, amountCents: number, categoryId: number | null, description: string) =>
      ok(await post('/api/transactions', { accountId, bookingDate, amountCents, categoryId, description }));
    await t(ids.checking, `${prev}-01`, -120_000, ids.huur, 'Huur');
    await t(ids.checking, `${prev}-15`, -30_000, ids.boodschappen, 'Supermarkt');
    await t(ids.checking, `${prev}-25`, 300_000, ids.salaris, 'Salaris');
    await t(ids.checking, `${prev}-27`, -1_299, ids.netflix, 'Streaming');
    await t(ids.checking, `${cur}-01`, -25_000, ids.boodschappen, 'Supermarkt');
    await t(ids.checking, `${cur}-01`, -5_000, ids.uitEten, 'Pizzeria');
    await t(ids.savings, `${cur}-01`, 50_000, null, 'Rente');
    await t(ids.invest, `${cur}-01`, -99_999, null, 'Aankoop fonds');
  });

  after(async () => { await app.close(); });

  it('before the start: summary says not started and writes are refused', async () => {
    const s = ok(await get<BudgetSummary>('/api/budget/summary'));
    assert.equal(s.started, false);
    assert.equal(s.month, cur);
    const m = await month(cur);
    assert.equal(m.readyToAssignCents, 0);
    expectError(await put(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 100 }), 409, /startmaand/);
  });

  it('POST /api/budget/start validates and sets the start month', async () => {
    expectError(await post('/api/budget/start', {}), 400, /Startmaand is verplicht/);
    expectError(await post('/api/budget/start', { month: '2026-13' }), 400, /ongeldig/);
    expectError(await post('/api/budget/start', { month: addMonths(cur, 2) }), 400, /niet later/);
    assert.deepEqual(ok(await post('/api/budget/start', { month: prev })), { ok: true });
    const s = ok(await get<BudgetSummary>('/api/budget/summary'));
    assert.equal(s.started, true);
    const p = await month(prev);
    assert.equal(p.startMonth, prev);
    assert.equal(p.rta.startingBalanceCents, 100_000);
    assert.equal(p.rta.incomeCents, 400_000);
  });

  it('imports an earlier budget (raw CSV body) and refuses a start month after the earliest allocation', async () => {
    const file = [
      '"Year","Month","Category Group","Category","Assigned","Activity","Available"',
      `"${prev.slice(0, 4)}","${Number(prev.slice(5))}","Vaste lasten","Huur","€1.200,00","-€1.200,00","€0,00"`,
      `"${prev.slice(0, 4)}","${Number(prev.slice(5))}","Vaste lasten","📺Netflix (27e)","€12,99","-€12,99","€0,00"`,
      `"${prev.slice(0, 4)}","${Number(prev.slice(5))}","🛒 Dagelijks","🛒Boodschappen","€300,00","-€300,00","€0,00"`,
      `"${prev.slice(0, 4)}","${Number(prev.slice(5))}","🎁 Jaarlijks","Cadeaus","€50,00","€0,00","€50,00"`,
    ].join('\n');
    const res = ok(await call<BudgetImportResponse>(app, 'POST', '/api/budget/import', {
      raw: new TextEncoder().encode(file), headers: { 'Content-Type': 'text/csv', 'X-Filename': encodeURIComponent('budget export.csv') },
    }));
    assert.deepEqual(res, { months: 1, categoriesMatched: 3, categoriesCreated: 1, allocations: 4, startMonth: prev, warnings: [] });
    const p = await month(prev);
    assert.equal(row(p, ids.huur).assignedCents, 120_000);
    assert.equal(row(p, ids.boodschappen).availableCents, 0);
    expectError(await post('/api/budget/start', { month: cur }), 409, /Kies die maand of een eerdere maand/);

    const badFile = await call(app, 'POST', '/api/budget/import', { raw: 'Datum,Bedrag\n2026-01-01,5', headers: { 'X-Filename': 'x.csv' } });
    expectError(badFile, 400, /Onbekend formaat/);
  });

  it('PUT assigned, move money and cover overspending; every mutation returns the fresh month', async () => {
    const before = await month(cur);
    const res = ok(await put<BudgetMutationResponse>(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 120_000 }));
    assert.ok(res.groupId);
    assert.equal(res.canUndo, true);
    assert.equal(res.canRedo, false);
    assert.equal(res.month.month, cur);
    assert.equal(row(res.month, ids.huur).assignedCents, 120_000);
    assert.equal(res.month.readyToAssignCents, before.readyToAssignCents - 120_000);

    // Boodschappen is overspent this month (carry 0, spent € 250): cover it from Huur.
    assert.equal(row(res.month, ids.boodschappen).state, 'overspent');
    assert.equal(row(res.month, ids.boodschappen).availableCents, -25_000);
    const cover = ok(await post<BudgetMutationResponse>(`/api/budget/${cur}/move`, { fromCategoryId: ids.huur, toCategoryId: ids.boodschappen, amountCents: 25_000 }));
    assert.equal(row(cover.month, ids.boodschappen).availableCents, 0);
    assert.notEqual(row(cover.month, ids.boodschappen).state, 'overspent');
    assert.equal(row(cover.month, ids.huur).assignedCents, 95_000);
    assert.equal(cover.month.readyToAssignCents, res.month.readyToAssignCents, 'a move between categories leaves RTA alone');

    // From Klaar om toe te wijzen (null) into Uit eten.
    const fromRta = ok(await post<BudgetMutationResponse>(`/api/budget/${cur}/move`, { fromCategoryId: null, toCategoryId: ids.uitEten, amountCents: 5_000 }));
    assert.equal(row(fromRta.month, ids.uitEten).availableCents, 0);
    assert.equal(fromRta.month.readyToAssignCents, cover.month.readyToAssignCents - 5_000);
  });

  it('validates budget writes with Dutch messages', async () => {
    expectError(await put(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 1.5 }), 400, /geheel getal/);
    expectError(await put(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 10_000_000_001 }), 400);
    expectError(await put(`/api/budget/${cur}/categories/${ids.huur}`, {}), 400, /Toegewezen is verplicht/);
    expectError(await put(`/api/budget/${cur}/categories/999999`, { assignedCents: 100 }), 404);
    expectError(await put(`/api/budget/${cur}/categories/${ids.salaris}`, { assignedCents: 100 }), 400, /uitgavencategorie/);
    expectError(await put(`/api/budget/2026-13/categories/${ids.huur}`, { assignedCents: 100 }), 400, /Ongeldige maand/);
    expectError(await put(`/api/budget/${addMonths(prev, -1)}/categories/${ids.huur}`, { assignedCents: 100 }), 400, /voor de startmaand/);
    expectError(await put(`/api/budget/${addMonths(cur, 121)}/categories/${ids.huur}`, { assignedCents: 100 }), 400, /te ver/);
    expectError(await post(`/api/budget/${cur}/move`, { fromCategoryId: ids.huur, toCategoryId: ids.huur, amountCents: 100 }), 400, /verschillende/);
    expectError(await post(`/api/budget/${cur}/move`, { fromCategoryId: null, toCategoryId: null, amountCents: 100 }), 400);
    expectError(await post(`/api/budget/${cur}/move`, { fromCategoryId: ids.huur, toCategoryId: ids.uitEten, amountCents: 0 }), 400);
    expectError(await post(`/api/budget/${cur}/move`, { fromCategoryId: 999999, toCategoryId: ids.uitEten, amountCents: 10 }), 400, /bestaat niet/);
    expectError(await post(`/api/budget/${cur}/move`, { fromCategoryId: 'huur', toCategoryId: ids.uitEten, amountCents: 10 }), 400);
    expectError(await post(`/api/budget/${cur}/auto`, { strategy: 'everything' }), 400, /ongeldige waarde/);
    expectError(await post(`/api/budget/${cur}/auto`, { strategy: 'underfunded', categoryIds: ['x'] }), 400, /ongeldig id/);
    expectError(await post(`/api/budget/${cur}/auto`, { strategy: 'underfunded', categoryIds: [ids.salaris] }), 400, /uitgavencategorie/);
    expectError(await post(`/api/budget/${next}/auto`, { strategy: 'reset_available', dryRun: true }), 400, /toekomstige maand/);
    expectError(await get('/api/budget/2026-13'), 400);
    expectError(await get('/api/budget/abc'), 400);
    expectError(await get('/api/budget/moves?days=0'), 400);
  });

  it('earlier months are read-only unless forced', async () => {
    expectError(await put(`/api/budget/${prev}/categories/${ids.huur}`, { assignedCents: 110_000 }), 409, /alleen-lezen/);
    const forced = ok(await put<BudgetMutationResponse>(`/api/budget/${prev}/categories/${ids.huur}`, { assignedCents: 110_000, force: true }));
    assert.equal(forced.month.month, prev);
    assert.equal(row(forced.month, ids.huur).assignedCents, 110_000);
    ok(await post('/api/budget/undo'));
    assert.equal(row(await month(prev), ids.huur).assignedCents, 120_000);
  });

  it('targets: PUT creates, GET month shows progress, snooze for this month, DELETE removes', async () => {
    const t = ok(await put<Target>(`/api/categories/${ids.netflix}/target`, { type: 'need', amountCents: 1_299, day: 27 }));
    assert.deepEqual(t, {
      categoryId: ids.netflix, type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', amountCents: 1_299, day: 27,
      dueDate: null, repeat: true, createdMonth: cur,
    });
    const m = await month(cur);
    const r = row(m, ids.netflix);
    assert.deepEqual(r.target, t);
    assert.equal(r.progress?.underfundedCents, 1_299);
    assert.equal(r.state, 'underfunded');
    assert.match(r.hint ?? '', /^€ 12,99 nodig voor \d+ \w+/);
    const cats = ok(await get<CategoriesResponse>('/api/categories'));
    assert.equal(cats.categories.find((c) => c.id === ids.netflix)?.hasTarget, true);
    assert.equal(cats.categories.find((c) => c.id === ids.huur)?.hasTarget, false);

    expectError(await put(`/api/categories/${ids.netflix}/target`, { type: 'need', amountCents: 0 }), 400, /groter dan 0/);
    expectError(await put(`/api/categories/${ids.netflix}/target`, { type: 'need', cadence: 'yearly', amountCents: 100 }), 400, /datum/);
    expectError(await put(`/api/categories/${ids.salaris}/target`, { type: 'need', amountCents: 100 }), 400, /uitgavengroep/);
    expectError(await put('/api/categories/999999/target', { type: 'need', amountCents: 100 }), 404);

    expectError(await post(`/api/categories/${ids.netflix}/snooze`, { month: next, snoozed: true }), 400, /huidige maand/);
    expectError(await post(`/api/categories/${ids.huur}/snooze`, { month: cur, snoozed: true }), 400, /geen doel/);
    expectError(await post(`/api/categories/${ids.netflix}/snooze`, { month: cur }), 400, /Overslaan/);
    assert.deepEqual(ok(await post(`/api/categories/${ids.netflix}/snooze`, { month: cur, snoozed: true })), { ok: true });
    const snoozed = await month(cur);
    assert.equal(row(snoozed, ids.netflix).progress?.snoozed, true);
    assert.equal(snoozed.counts.snoozed, 1);
    assert.equal(row(snoozed, ids.netflix).hint, 'Deze maand overgeslagen');
    ok(await post(`/api/categories/${ids.netflix}/snooze`, { month: cur, snoozed: false }));
    assert.equal(row(await month(cur), ids.netflix).progress?.snoozed, false);
  });

  it('auto-assign: dry run previews without writing, apply writes one undoable group', async () => {
    const before = await month(cur);
    const preview = ok(await post<AutoAssignResponse>(`/api/budget/${cur}/auto`, { strategy: 'underfunded', dryRun: true }));
    assert.equal(preview.applied, false);
    assert.equal(preview.groupId, null);
    assert.equal(preview.month, null);
    assert.deepEqual(preview.changes, [{ categoryId: ids.netflix, name: '📺Netflix (27e)', fromCents: 0, toCents: 1_299 }]);
    assert.equal(preview.totalCents, 1_299);
    assert.deepEqual(await month(cur), before, 'dry run wrote nothing');

    const applied = ok(await post<AutoAssignResponse>(`/api/budget/${cur}/auto`, { strategy: 'underfunded' }));
    assert.equal(applied.applied, true);
    assert.ok(applied.groupId);
    assert.equal(row(applied.month!, ids.netflix).assignedCents, 1_299);
    assert.equal(row(applied.month!, ids.netflix).state, 'funded');
    assert.equal(applied.month!.readyToAssignCents, before.readyToAssignCents - 1_299);

    // Nothing left to do: applied, but no group.
    const again = ok(await post<AutoAssignResponse>(`/api/budget/${cur}/auto`, { strategy: 'underfunded' }));
    assert.deepEqual([again.applied, again.groupId, again.changes.length], [true, null, 0]);

    // Explicit selection with another strategy.
    const reset = ok(await post<AutoAssignResponse>(`/api/budget/${cur}/auto`, { strategy: 'reset_assigned', categoryIds: [ids.uitEten], dryRun: true }));
    assert.deepEqual(reset.changes, [{ categoryId: ids.uitEten, name: 'Uit eten', fromCents: 5_000, toCents: 0 }]);
    assert.equal(reset.totalCents, -5_000);

    const moves = ok(await get<BudgetMove[]>('/api/budget/moves'));
    assert.equal(moves[0].groupId, applied.groupId);
    assert.equal(moves[0].kind, 'auto:underfunded');
    assert.equal(moves[0].totalCents, 1_299);
    assert.deepEqual(moves[0].lines, [{ fromCategoryId: null, fromName: 'Klaar om toe te wijzen', toCategoryId: ids.netflix, toName: '📺Netflix (27e)', amountCents: 1_299 }]);
    assert.ok(moves.some((m) => m.kind === 'import'));
    assert.ok(moves.some((m) => m.kind === 'move'));
  });

  it('undo and redo: newest group first, redo only right after undo', async () => {
    const last = ok(await get<BudgetMove[]>('/api/budget/moves'))[0];
    const u = ok(await post<BudgetMutationResponse>('/api/budget/undo'));
    assert.equal(u.groupId, last.groupId);
    assert.equal(u.month.month, cur);
    assert.equal(row(u.month, ids.netflix).assignedCents, 0);
    assert.deepEqual([u.canUndo, u.canRedo], [true, true]);

    const r = ok(await post<BudgetMutationResponse>('/api/budget/redo', { month: prev }));
    assert.equal(r.groupId, last.groupId);
    assert.equal(r.month.month, prev, 'the month on screen is returned when given');
    assert.equal(r.canRedo, false);
    assert.equal(row(await month(cur), ids.netflix).assignedCents, 1_299);

    const none = ok(await post<BudgetMutationResponse>('/api/budget/redo'));
    assert.equal(none.groupId, null);

    ok(await post('/api/budget/undo'));
    const fresh = ok(await put<BudgetMutationResponse>(`/api/budget/${cur}/categories/${ids.uitEten}`, { assignedCents: 6_000 }));
    assert.equal(fresh.canRedo, false, 'a new action clears redo');
    assert.equal(ok(await post<BudgetMutationResponse>('/api/budget/redo')).groupId, null);
    const listed = ok(await get<BudgetMove[]>('/api/budget/moves?days=34'));
    assert.equal(listed.find((m) => m.groupId === last.groupId)?.undone, true);
    expectError(await post('/api/budget/undo', { month: 'gisteren' }), 400);
  });

  it('target suggestions and the dashboard summary', async () => {
    ok(await del(`/api/categories/${ids.netflix}/target`));
    assert.equal(ok(await get<CategoriesResponse>('/api/categories')).categories.find((c) => c.id === ids.netflix)?.hasTarget, false);
    const sugg = ok(await get<TargetSuggestion[]>('/api/budget/target-suggestions'));
    const netflix = sugg.find((s) => s.categoryId === ids.netflix);
    assert.ok(netflix, JSON.stringify(sugg));
    assert.equal(netflix.suggested.day, 27);
    assert.equal(netflix.suggested.amountCents, 1_300);
    assert.match(netflix.reason, /vervaldag 27e uit de naam/);
    const boodschappen = sugg.find((s) => s.categoryId === ids.boodschappen);
    assert.equal(boodschappen?.suggested.amountCents, 30_000);
    // Applying a suggestion is a plain PUT of the target.
    ok(await put(`/api/categories/${ids.netflix}/target`, netflix.suggested));
    assert.equal(ok(await get<TargetSuggestion[]>('/api/budget/target-suggestions')).some((s) => s.categoryId === ids.netflix), false);

    const summary = ok(await get<BudgetSummary>('/api/budget/summary'));
    const m = await month(cur);
    assert.equal(summary.started, true);
    assert.equal(summary.month, cur);
    assert.equal(summary.readyToAssignCents, m.readyToAssignCents);
    assert.equal(summary.overspentCount, m.counts.overspent);
    assert.equal(summary.underfundedTotalCents, m.underfundedTotalCents);
  });

  it('the current month adds up to the balances of the budget accounts; onBudget changes recompute it', async () => {
    const check = async () => {
      const m = await month(cur);
      const accounts = ok(await get<AccountSummary[]>('/api/accounts'));
      const balances = accounts.filter((a) => a.onBudget).reduce((s, a) => s + a.balanceCents, 0);
      const x = m.readyToAssignCents + m.rta.assignedInFutureCents;
      assert.equal(x + m.totals.availableCents + m.uncategorized.availableCents, balances);
      return m;
    };
    const before = await check();
    assert.equal(before.uncategorized.activityCents, 0, 'savings is off-budget, investments are tracking');

    const acc = ok(await patch<Account>(`/api/accounts/${ids.savings}`, { onBudget: true }));
    assert.equal(acc.onBudget, true);
    const afterOn = await check();
    assert.equal(afterOn.uncategorized.activityCents, 50_000);
    assert.equal(afterOn.uncategorized.count, 1);

    ok(await patch(`/api/accounts/${ids.savings}`, { onBudget: false }));
    assert.equal((await check()).uncategorized.activityCents, 0);
    expectError(await patch(`/api/accounts/${ids.savings}`, { onBudget: 'ja' }), 400);

    // Loans and other accounts are tracking accounts by default; the type alone never flips the flag later.
    const loan = ok(await post<Account>('/api/accounts', { name: 'Hypotheek', type: 'loan' }));
    const other = ok(await post<Account>('/api/accounts', { name: 'Overig', type: 'other', onBudget: true }));
    assert.deepEqual([loan.onBudget, other.onBudget], [false, true]);
    assert.equal(ok(await patch<Account>(`/api/accounts/${loan.id}`, { type: 'checking' })).onBudget, false);
  });

  it('category notes, and DELETE with ?reassignTo moves transactions, allocations, rules and the target', async () => {
    const daily = ok(await get<CategoriesResponse>('/api/categories')).categories.find((c) => c.id === ids.uitEten)!.groupId;
    const tmp = ok(await post<Category>('/api/categories', { groupId: daily, name: 'Snacks', note: '  Ook koffie  ' }));
    assert.equal(tmp.note, 'Ook koffie');
    assert.equal(ok(await patch<Category>(`/api/categories/${tmp.id}`, { note: '' })).note, null);
    expectError(await patch(`/api/categories/${tmp.id}`, { note: 'x'.repeat(2001) }), 400, /Notitie/);
    ok(await patch(`/api/categories/${tmp.id}`, { note: 'Ook koffie' }));

    ok(await post('/api/transactions', { accountId: ids.checking, bookingDate: `${cur}-01`, amountCents: -450, categoryId: tmp.id, description: 'Koffie' }));
    ok(await put(`/api/budget/${cur}/categories/${tmp.id}`, { assignedCents: 1_000 }));
    ok(await post('/api/rules', { field: 'description', operator: 'contains', value: 'koffie', categoryId: tmp.id }));
    ok(await put(`/api/categories/${tmp.id}/target`, { type: 'need', amountCents: 1_000 }));
    const uitEtenBefore = row(await month(cur), ids.uitEten).assignedCents;
    const rtaBefore = (await month(cur)).readyToAssignCents;

    expectError(await del(`/api/categories/${tmp.id}`), 409, /verplaatsen/);
    expectError(await del(`/api/categories/${tmp.id}?reassignTo=abc`), 400);
    expectError(await del(`/api/categories/${tmp.id}?reassignTo=${tmp.id}`), 400);
    expectError(await del(`/api/categories/${tmp.id}?reassignTo=${ids.salaris}`), 400, /ander soort/);
    assert.deepEqual(ok(await del(`/api/categories/${tmp.id}?reassignTo=${ids.uitEten}`)), { ok: true });
    expectError(await del(`/api/categories/${tmp.id}`), 404);

    const txs = ok(await get<TransactionListResponse>(`/api/transactions?categoryId=${ids.uitEten}`));
    assert.ok(txs.items.some((t) => t.description === 'Koffie'));
    const m = await month(cur);
    assert.equal(row(m, ids.uitEten).assignedCents, uitEtenBefore + 1_000);
    assert.equal(m.readyToAssignCents, rtaBefore, 'no money leaves the plan');
    assert.equal(row(m, ids.uitEten).target?.amountCents, 1_000);
    const rules = ok(await get<Array<{ value: string; categoryId: number | null }>>('/api/rules'));
    assert.equal(rules.find((r) => r.value === 'koffie')?.categoryId, ids.uitEten);

    // Without history: deleted straight away.
    const empty = ok(await post<Category>('/api/categories', { groupId: daily, name: 'Leeg' }));
    assert.deepEqual(ok(await del(`/api/categories/${empty.id}`)), { ok: true });
  });
});
