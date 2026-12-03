// End-to-end regressions of the budget API around undo: undoing an import restores the start month (also the
// unset state), an import of only future months starts no later than next month, and after deleting a category
// the first undo undoes a real action. A real app on an in-memory database, DEV_NO_AUTH, synthetic data dated
// relative to today's month.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { getSetting, openMemoryDb, type Db } from '../../server/db/db.ts';
import { addMonths, monthOf, todayLocal } from '../../shared/dates.ts';
import type {
  BudgetCategoryRow, BudgetImportResponse, BudgetMonthResponse, BudgetMove, BudgetMutationResponse, BudgetSummary, Category, CategoryGroup,
} from '../../shared/types.ts';

interface TestApp { base: string; server: Server; db: Db; close(): Promise<void> }

async function startApp(): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'finance-budget-undo-'));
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

async function call<T = any>(app: TestApp, method: string, path: string, opts: { json?: unknown; raw?: Uint8Array; headers?: Record<string, string> } = {}): Promise<Res<T>> {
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

function ok<T>(res: Res<T>): T {
  assert.ok(res.status === 200, `expected 200, got ${res.status}: ${res.text}`);
  return res.body;
}

function row(m: BudgetMonthResponse, id: number): BudgetCategoryRow {
  for (const g of m.groups) for (const c of g.categories) if (c.id === id) return c;
  throw new Error(`no row ${id} in ${m.month}`);
}

const today = todayLocal('Europe/Amsterdam');
const cur = monthOf(today);
const prev = addMonths(cur, -1);
const next = addMonths(cur, 1);
const ym = (m: string) => `${m.slice(0, 4)},${Number(m.slice(5, 7))}`;

describe('budget API: undo restores the start month and skips net-zero history', () => {
  let app: TestApp;
  const get = <T = any>(p: string) => call<T>(app, 'GET', p);
  const post = <T = any>(p: string, json: unknown = {}) => call<T>(app, 'POST', p, { json });
  const put = <T = any>(p: string, json: unknown) => call<T>(app, 'PUT', p, { json });
  const del = <T = any>(p: string) => call<T>(app, 'DELETE', p);
  const importCsv = async (lines: string[]) => ok(await call<BudgetImportResponse>(app, 'POST', '/api/budget/import', {
    raw: new TextEncoder().encode(['Year,Month,Category Group,Category,Assigned', ...lines].join('\n')),
    headers: { 'Content-Type': 'text/csv', 'X-Filename': 'budget.csv' },
  }));
  const started = async () => ok(await get<BudgetSummary>('/api/budget/summary')).started;
  const ids = { vast: 0, huur: 0 };

  before(async () => {
    app = await startApp();
    ids.vast = ok(await post<CategoryGroup>('/api/category-groups', { name: 'Vaste lasten', kind: 'expense' })).id;
    ids.huur = ok(await post<Category>('/api/categories', { groupId: ids.vast, name: 'Huur' })).id;
  });

  after(async () => { await app.close(); });

  it('an import of only future months starts next month at the latest; undo makes the plan unstarted again', async () => {
    assert.equal(await started(), false);
    const res = await importCsv([`${ym(addMonths(cur, 6))},Vaste lasten,Huur,"1.200,00"`]);
    assert.equal(res.startMonth, next);
    assert.equal(await started(), true);
    assert.equal(ok(await get<BudgetMonthResponse>(`/api/budget/${next}`)).startMonth, next);

    const u = ok(await post<BudgetMutationResponse>('/api/budget/undo'));
    assert.ok(u.groupId);
    assert.equal(u.canRedo, true);
    assert.equal(await started(), false);
    assert.equal(getSetting(app.db, 'budget_start_month'), null);
  });

  it('undo and redo of an import move the start month back and forth', async () => {
    const res = await importCsv([`${ym(prev)},Vaste lasten,Huur,"1.200,00"`]);
    assert.equal(res.startMonth, prev);
    const u = ok(await post<BudgetMutationResponse>('/api/budget/undo'));
    assert.ok(u.groupId);
    assert.equal(await started(), false);
    const r = ok(await post<BudgetMutationResponse>('/api/budget/redo', { month: prev }));
    assert.equal(r.groupId, u.groupId);
    assert.equal(r.month.startMonth, prev);
    assert.equal(row(r.month, ids.huur).assignedCents, 120_000);
    assert.equal(await started(), true);
  });

  it('after deleting a category without history, the first undo undoes the action before it', async () => {
    const g1 = ok(await put<BudgetMutationResponse>(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 50_000 })).groupId;
    assert.ok(g1);
    const tmp = ok(await post<Category>('/api/categories', { groupId: ids.vast, name: 'Tijdelijk' }));
    ok(await put(`/api/budget/${cur}/categories/${tmp.id}`, { assignedCents: 10_000 }));
    ok(await put(`/api/budget/${cur}/categories/${tmp.id}`, { assignedCents: 0 }));
    assert.deepEqual(ok(await del(`/api/categories/${tmp.id}`)), { ok: true });

    const moves = ok(await get<BudgetMove[]>('/api/budget/moves'));
    for (const m of moves) for (const l of m.lines) assert.notEqual(l.fromName, l.toName, `history shows ${l.fromName} -> ${l.toName}`);
    assert.equal(moves[0].groupId, g1);

    const u = ok(await post<BudgetMutationResponse>('/api/budget/undo'));
    assert.equal(u.groupId, g1);
    assert.equal(row(u.month, ids.huur).assignedCents, 0);
  });

  it('an older toast\'s undo (with its groupId) is refused when a newer change is active', async () => {
    const extra = ok(await post<Category>('/api/categories', { groupId: ids.vast, name: 'Kleding' }));
    const g1 = ok(await put<BudgetMutationResponse>(`/api/budget/${cur}/categories/${ids.huur}`, { assignedCents: 10_000 })).groupId;
    const g2 = ok(await put<BudgetMutationResponse>(`/api/budget/${cur}/categories/${extra.id}`, { assignedCents: 20_000 })).groupId;
    assert.ok(g1 && g2);

    const stale = await post<{ error?: string }>('/api/budget/undo', { month: cur, groupId: g1 });
    assert.equal(stale.status, 409, stale.text);
    const m = ok(await get<BudgetMonthResponse>(`/api/budget/${cur}`));
    assert.equal(row(m, ids.huur).assignedCents, 10_000, 'nothing undone');
    assert.equal(row(m, extra.id).assignedCents, 20_000, 'nothing undone');

    const u2 = ok(await post<BudgetMutationResponse>('/api/budget/undo', { month: cur, groupId: g2 }));
    assert.equal(u2.groupId, g2);
    assert.equal(row(u2.month, extra.id).assignedCents, 0);
    const u1 = ok(await post<BudgetMutationResponse>('/api/budget/undo', { month: cur, groupId: g1 }));
    assert.equal(u1.groupId, g1);
    assert.equal(row(u1.month, ids.huur).assignedCents, 0);
    assert.equal((await post('/api/budget/undo', { month: cur, groupId: 42 })).status, 400, 'groupId must be a string');
  });
});
