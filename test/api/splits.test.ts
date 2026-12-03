// HTTP API for split transactions (docs/SPLITS.md): PUT /api/transactions/:id/splits, splits on every
// transaction response, category filters and totals, PATCH interplay, and split templates on rules.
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
import { openMemoryDb, run, type Db } from '../../server/db/db.ts';
import type {
  CategoryReport, DashboardResponse, Rule, Transaction, TransactionListResponse, TransactionPatchResponse,
} from '../../shared/types.ts';
import { addAccount, addCategory, addTx } from '../helpers.ts';

interface TestApp { base: string; server: Server; db: Db; dataDir: string; close(): Promise<void> }

async function startApp(): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'finance-splits-'));
  const config = loadConfig({
    ...process.env, DATA_DIR: dataDir, PUBLIC_URL: '', ENABLE_BANKING_APP_ID: '', ENABLE_BANKING_KEY_PATH: '', ALLOWED_LOGINS: '',
    TZ: 'Europe/Amsterdam', DEV_NO_AUTH: '1',
  });
  const db = openMemoryDb();
  const { server, router } = createApp({ db, config });
  // The route module registers PUT only when the route registry offers it (server/api/index.ts). Until every
  // module gets `put`, register the same handler directly so the HTTP behaviour is still tested end to end.
  const m = router.match('PUT', '/api/transactions/1/splits');
  if (m === null || m === 'method-not-allowed') router.put('/api/transactions/:id/splits', splitsHandler(db));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`, server, db, dataDir,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface Res<T> { status: number; body: T; text: string }

async function call<T = any>(app: TestApp, method: string, path: string, json?: unknown): Promise<Res<T>> {
  const res = await fetch(app.base + path, {
    method,
    headers: json !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  const body = (res.headers.get('content-type') ?? '').includes('application/json') && text ? JSON.parse(text) : null;
  return { status: res.status, body: body as T, text };
}

function expectError(res: Res<unknown>, status: number, pattern?: RegExp): void {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text}`);
  const err = (res.body as { error?: string } | null)?.error ?? '';
  assert.ok(err.length > 0, 'error body has a message');
  if (pattern) assert.match(err, pattern);
}

describe('split transactions API', () => {
  let app: TestApp;
  let acc: number;
  let auto: number;
  let woonhuis: number;
  let boodschappen: number;
  let salaris: number;
  let eigen: number;
  let premium: number;
  let other: number;
  let transfer: number;
  const LINES = () => [
    { categoryId: auto, amountCents: -1715, memo: 'auto' },
    { categoryId: woonhuis, amountCents: -5765 },
  ];

  before(async () => {
    app = await startApp();
    const db = app.db;
    acc = addAccount(db, { name: 'Betaal', iban: 'NL00TEST0000000001' });
    auto = addCategory(db, 'Auto', 'expense', 'Verzekeringen');
    woonhuis = addCategory(db, 'Woonhuis', 'expense', 'Verzekeringen');
    boodschappen = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
    salaris = addCategory(db, 'Salaris', 'income', 'Inkomsten');
    eigen = addCategory(db, 'Eigen rekeningen', 'transfer', 'Overboekingen');
    const today = new Date().toISOString().slice(0, 10);
    premium = addTx(db, { accountId: acc, date: today, cents: -7480, description: 'Alles in een Polis', counterpartyName: 'Voorbeeld Verzekeringen', creditorId: 'NL00ZZZ000000000001' });
    other = addTx(db, { accountId: acc, date: today, cents: -2000, categoryId: auto, description: 'Stalling' });
    transfer = addTx(db, { accountId: acc, date: today, cents: -10_000, description: 'Naar spaar', isTransfer: true });
  });
  after(async () => { await app.close(); });

  it('PUT /api/transactions/:id/splits splits a transaction', async () => {
    const r = await call<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premium}/splits`, { lines: LINES() });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.transaction.isSplit, true);
    assert.equal(r.body.transaction.categoryId, null);
    assert.equal(r.body.transaction.categorySource, 'manual');
    assert.deepEqual(r.body.transaction.splits.map((l) => [l.categoryId, l.categoryName, l.amountCents, l.memo, l.source]), [
      [auto, 'Auto', -1715, 'auto', 'manual'], [woonhuis, 'Woonhuis', -5765, null, 'manual'],
    ]);
    assert.equal(r.body.rule, null);
    assert.equal(r.body.updatedSimilar, 0);
  });

  it('every transaction response carries isSplit and splits', async () => {
    const one = await call<Transaction>(app, 'GET', `/api/transactions/${premium}`);
    assert.equal(one.body.isSplit, true);
    assert.equal(one.body.splits.length, 2);
    const list = await call<TransactionListResponse>(app, 'GET', '/api/transactions');
    const byId = new Map(list.body.items.map((t) => [t.id, t]));
    assert.equal(byId.get(premium)!.splits.length, 2);
    assert.deepEqual(byId.get(other)!.splits, []);
    assert.equal(byId.get(other)!.isSplit, false);
    const dash = await call<DashboardResponse>(app, 'GET', '/api/dashboard');
    assert.equal(dash.body.recentTransactions.find((t) => t.id === premium)!.splits.length, 2);
  });

  it('GET /api/transactions?categoryId= finds splits by line and totals only the matching lines', async () => {
    const r = await call<TransactionListResponse>(app, 'GET', `/api/transactions?categoryId=${auto}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items.map((t) => t.id).sort(), [premium, other].sort());
    assert.equal(r.body.total, 2);
    assert.equal(r.body.expenseCents, 1715 + 2000);
    const w = await call<TransactionListResponse>(app, 'GET', `/api/transactions?categoryId=${woonhuis}`);
    assert.deepEqual(w.body.items.map((t) => t.id), [premium]);
    assert.equal(w.body.expenseCents, 5765);
  });

  it('reports use the lines', async () => {
    const r = await call<CategoryReport>(app, 'GET', '/api/reports/categories?kind=expense');
    const by = new Map(r.body.rows.map((x) => [x.name, x.cents]));
    assert.equal(by.get('Auto'), 1715 + 2000);
    assert.equal(by.get('Woonhuis'), 5765);
  });

  it('export has one row per line', async () => {
    const res = await fetch(`${app.base}/api/export/transactions.csv`);
    const lines = (await res.text()).replace(/^﻿/, '').trim().split('\r\n');
    const header = lines[0].split(';');
    const rows = lines.slice(1).map((l) => l.split(';')).filter((r) => r[header.indexOf('ID')] === String(premium));
    assert.deepEqual(rows.map((r) => [r[header.indexOf('Bedrag')], r[header.indexOf('Gesplitst')]]), [['-17,15', 'ja'], ['-57,65', 'ja']]);
  });

  it('validation: 400 with a Dutch message, 404 for unknown ids', async () => {
    const put = (id: number, body: unknown) => call(app, 'PUT', `/api/transactions/${id}/splits`, body);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -6000 }, { categoryId: woonhuis, amountCents: -600 }] }), 400, /tellen op tot/);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -7480 }] }), 400, /minstens 2 regels/);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -7480 }, { categoryId: woonhuis, amountCents: 0 }] }), 400);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -7480.5 }, { categoryId: woonhuis, amountCents: 0.5 }] }), 400);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -6000 }, { categoryId: 99999, amountCents: -1480 }] }), 400);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -6000 }, { categoryId: eigen, amountCents: -1480 }] }), 400);
    expectError(await put(premium, { lines: [{ categoryId: auto, amountCents: -6000, memo: 'x'.repeat(201) }, { categoryId: woonhuis, amountCents: -1480 }] }), 400);
    expectError(await put(premium, { lines: 'nee' }), 400);
    expectError(await put(premium, {}), 400);
    expectError(await put(premium, { lines: LINES(), remember: 'ja' }), 400);
    expectError(await put(99999, { lines: LINES() }), 404);
    // Nothing changed by the refused requests.
    const t = await call<Transaction>(app, 'GET', `/api/transactions/${premium}`);
    assert.deepEqual(t.body.splits.map((l) => l.amountCents), [-1715, -5765]);
  });

  it('refuses to split a transfer', async () => {
    expectError(await call(app, 'PUT', `/api/transactions/${transfer}/splits`, { lines: [{ categoryId: auto, amountCents: -5000 }, { categoryId: woonhuis, amountCents: -5000 }] }), 400, /overboeking/i);
    const t = await call<Transaction>(app, 'GET', `/api/transactions/${transfer}`);
    assert.equal(t.body.isSplit, false);
    assert.equal(t.body.isTransfer, true);
  });

  it('PATCH with a single category removes the split; lines: [] unsplits', async () => {
    const p = await call<TransactionPatchResponse>(app, 'PATCH', `/api/transactions/${premium}`, { categoryId: woonhuis, learn: false });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.transaction.isSplit, false);
    assert.equal(p.body.transaction.categoryId, woonhuis);
    assert.deepEqual(p.body.transaction.splits, []);

    await call(app, 'PUT', `/api/transactions/${premium}/splits`, { lines: LINES() });
    const off = await call<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premium}/splits`, { lines: [] });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.body.transaction.isSplit, false);
    assert.equal(off.body.transaction.categoryId, null);
    const unc = await call<TransactionListResponse>(app, 'GET', '/api/transactions?uncategorized=1');
    assert.ok(unc.body.items.some((t) => t.id === premium));
  });

  it('remember creates a learned split rule, visible in GET /api/rules', async () => {
    const r = await call<TransactionPatchResponse>(app, 'PUT', `/api/transactions/${premium}/splits`, { lines: LINES(), remember: true });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.rule);
    assert.equal(r.body.rule.origin, 'learned');
    assert.equal(r.body.rule.categoryId, null);
    assert.deepEqual(r.body.rule.split, [{ categoryId: auto, share: 229_278 }, { categoryId: woonhuis, share: 770_722 }]);
    const rules = await call<Rule[]>(app, 'GET', '/api/rules');
    assert.ok(rules.body.some((x) => x.id === r.body.rule!.id && x.split?.length === 2));
    // "Apply to similar" is not offered for splits.
    const sim = await call<{ count: number }>(app, 'GET', `/api/transactions/${premium}/similar`);
    assert.equal(sim.body.count, 0);
    run(app.db, 'DELETE FROM rules');
  });

  describe('rules with a split template', () => {
    const base = { field: 'counterparty_name', operator: 'equals', value: 'Voorbeeld Supermarkt' };
    let ruleId: number;
    let shop: number;

    before(() => {
      shop = addTx(app.db, { accountId: acc, date: new Date().toISOString().slice(0, 10), cents: -1000, counterpartyName: 'Voorbeeld Supermarkt', description: 'Boodschappen' });
    });

    it('POST validates the template', async () => {
      const post = (split: unknown, extra: Record<string, unknown> = {}) => call(app, 'POST', '/api/rules', { ...base, split, ...extra });
      expectError(await post([{ categoryId: boodschappen, share: 1_000_000 }]), 400);
      expectError(await post([{ categoryId: boodschappen, share: 600_000 }, { categoryId: auto, share: 300_000 }]), 400, /100%/);
      expectError(await post([{ categoryId: boodschappen, share: 0 }, { categoryId: auto, share: 1_000_000 }]), 400);
      expectError(await post([{ categoryId: boodschappen, share: 500_000.5 }, { categoryId: auto, share: 499_999.5 }]), 400);
      expectError(await post([{ categoryId: boodschappen, share: 500_000 }, { categoryId: 99999, share: 500_000 }]), 400);
      expectError(await post([{ categoryId: boodschappen, share: 500_000 }, { categoryId: eigen, share: 500_000 }]), 400);
      expectError(await post([{ categoryId: boodschappen, share: 500_000 }, { categoryId: auto, share: 500_000 }], { categoryId: auto }), 400);
      expectError(await post([{ categoryId: boodschappen, share: 500_000 }, { categoryId: auto, share: 500_000 }], { markTransfer: true }), 400);
      expectError(await post('half'), 400);
      expectError(await post([null, 1]), 400);
    });

    it('POST stores a splitting rule; reapply splits the matching transactions', async () => {
      const r = await call<Rule>(app, 'POST', '/api/rules', { ...base, split: [{ categoryId: boodschappen, share: 750_000 }, { categoryId: salaris, share: 250_000 }] });
      assert.equal(r.status, 200, r.text);
      ruleId = r.body.id;
      assert.equal(r.body.categoryId, null);
      assert.deepEqual(r.body.split, [{ categoryId: boodschappen, share: 750_000 }, { categoryId: salaris, share: 250_000 }]);
      const re = await call<{ updated: number }>(app, 'POST', '/api/rules/reapply');
      assert.equal(re.status, 200);
      assert.ok(re.body.updated >= 1);
      const t = await call<Transaction>(app, 'GET', `/api/transactions/${shop}`);
      assert.equal(t.body.isSplit, true);
      assert.equal(t.body.categorySource, 'rule');
      assert.equal(t.body.ruleId, ruleId);
      assert.deepEqual(t.body.splits.map((l) => [l.categoryId, l.amountCents, l.source]), [[boodschappen, -750, 'rule'], [salaris, -250, 'rule']]);
      // The manual split is untouched by the reapply.
      const m = await call<Transaction>(app, 'GET', `/api/transactions/${premium}`);
      assert.equal(m.body.categorySource, 'manual');
      assert.equal(m.body.splits.length, 2);
    });

    it('POST /api/rules/test previews with splits on the sample', async () => {
      const r = await call<{ count: number; sample: Transaction[] }>(app, 'POST', '/api/rules/test', { ...base, split: [{ categoryId: boodschappen, share: 500_000 }, { categoryId: auto, share: 500_000 }] });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.count, 1);
      assert.equal(r.body.sample[0].id, shop);
      assert.equal(r.body.sample[0].isSplit, true);
      assert.equal(r.body.sample[0].splits.length, 2);
      expectError(await call(app, 'POST', '/api/rules/test', { ...base, split: [{ categoryId: boodschappen, share: 1 }, { categoryId: auto, share: 1 }] }), 400);
    });

    it('PATCH switches between one category and a split', async () => {
      const toCat = await call<Rule>(app, 'PATCH', `/api/rules/${ruleId}`, { categoryId: boodschappen });
      assert.equal(toCat.status, 200, toCat.text);
      assert.equal(toCat.body.categoryId, boodschappen);
      assert.equal(toCat.body.split, null);
      await call(app, 'POST', '/api/rules/reapply');
      const t = await call<Transaction>(app, 'GET', `/api/transactions/${shop}`);
      assert.equal(t.body.isSplit, false);
      assert.equal(t.body.categoryId, boodschappen);

      const toSplit = await call<Rule>(app, 'PATCH', `/api/rules/${ruleId}`, { split: [{ categoryId: boodschappen, share: 500_000 }, { categoryId: auto, share: 500_000 }] });
      assert.equal(toSplit.status, 200, toSplit.text);
      assert.equal(toSplit.body.categoryId, null);
      assert.equal(toSplit.body.split!.length, 2);
      expectError(await call(app, 'PATCH', `/api/rules/${ruleId}`, { categoryId: auto, split: [{ categoryId: boodschappen, share: 500_000 }, { categoryId: auto, share: 500_000 }] }), 400);
      expectError(await call(app, 'PATCH', `/api/rules/${ruleId}`, { markTransfer: true }), 400);
      // Removing the split without another action leaves a rule that does nothing: refused.
      expectError(await call(app, 'PATCH', `/api/rules/${ruleId}`, { split: null }), 400);
    });

    it('deleting the rule unsplits its rule splits', async () => {
      await call(app, 'POST', '/api/rules/reapply');
      assert.equal((await call<Transaction>(app, 'GET', `/api/transactions/${shop}`)).body.isSplit, true);
      const d = await call<{ ok: boolean }>(app, 'DELETE', `/api/rules/${ruleId}`);
      assert.equal(d.status, 200);
      const t = await call<Transaction>(app, 'GET', `/api/transactions/${shop}`);
      assert.equal(t.body.isSplit, false);
      assert.equal(t.body.categoryId, null);
      assert.deepEqual(t.body.splits, []);
    });
  });
});

describe('deleting a category used in a rule split template', () => {
  let app: TestApp;
  let groupId: number;
  let woonhuis: number;
  let auto: number;
  let ruleId: number;

  before(async () => {
    app = await startApp();
    groupId = run(app.db, "INSERT INTO category_groups (name, kind) VALUES ('Verzekeringen', 'expense')").lastInsertRowid;
    woonhuis = (await call<{ id: number }>(app, 'POST', '/api/categories', { groupId, name: 'Woonhuis' })).body.id;
    auto = (await call<{ id: number }>(app, 'POST', '/api/categories', { groupId, name: 'Auto' })).body.id;
    const r = await call<Rule>(app, 'POST', '/api/rules', {
      field: 'counterparty_name', operator: 'equals', value: 'Voorbeeld Verzekeringen',
      split: [{ categoryId: woonhuis, share: 600_000 }, { categoryId: auto, share: 400_000 }],
    });
    assert.equal(r.status, 200, r.text);
    ruleId = r.body.id;
  });
  after(async () => { await app.close(); });

  it('without reassign it is refused (409): the template line would dangle', async () => {
    // Auto has no transactions or allocations; only the template uses it.
    expectError(await call(app, 'DELETE', `/api/categories/${auto}`), 409, /verdeling van een regel/);
    const rules = await call<Rule[]>(app, 'GET', '/api/rules');
    assert.deepEqual(rules.body.find((x) => x.id === ruleId)!.split, [{ categoryId: woonhuis, share: 600_000 }, { categoryId: auto, share: 400_000 }]);
  });

  it('a new category never gets a deleted id, and with reassign the template moves along', async () => {
    const vakantie = (await call<{ id: number }>(app, 'POST', '/api/categories', { groupId, name: 'Vakantie' })).body.id;
    assert.equal((await call(app, 'DELETE', `/api/categories/${vakantie}`)).status, 200, 'no history: deleted');
    const next = (await call<{ id: number }>(app, 'POST', '/api/categories', { groupId, name: 'Inboedel' })).body.id;
    assert.ok(next > vakantie, `id ${next} is new, not the deleted ${vakantie}`);

    const d = await call(app, 'DELETE', `/api/categories/${auto}?reassignTo=${next}`);
    assert.equal(d.status, 200, d.text);
    const rule = (await call<Rule[]>(app, 'GET', '/api/rules')).body.find((x) => x.id === ruleId)!;
    assert.deepEqual(rule.split, [{ categoryId: woonhuis, share: 600_000 }, { categoryId: next, share: 400_000 }]);

    // A new premium is split over existing categories only.
    const acc = addAccount(app.db, { name: 'Betaal', iban: 'NL00TEST0000000009' });
    const premium = addTx(app.db, { accountId: acc, date: '2026-11-25', cents: -10_000, counterpartyName: 'Voorbeeld Verzekeringen' });
    await call(app, 'POST', '/api/rules/reapply');
    const t = await call<Transaction>(app, 'GET', `/api/transactions/${premium}`);
    assert.deepEqual(t.body.splits.map((l) => [l.categoryId, l.amountCents]), [[woonhuis, -6000], [next, -4000]]);
  });

  it('a partial PATCH (priority, enabled) works on a rule whose stored template has a dead category id', async () => {
    // A template line left behind by a delete before migration 004 (no foreign key on split_json).
    run(app.db, 'UPDATE rules SET split_json = ? WHERE id = ?', JSON.stringify([{ categoryId: woonhuis, share: 600_000 }, { categoryId: 987_654, share: 400_000 }]), ruleId);
    const p = await call<Rule>(app, 'PATCH', `/api/rules/${ruleId}`, { priority: 3 });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.priority, 3);
    const off = await call<Rule>(app, 'PATCH', `/api/rules/${ruleId}`, { enabled: false });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.body.enabled, false);
    // Sending the template again still validates it.
    expectError(await call(app, 'PATCH', `/api/rules/${ruleId}`, { split: [{ categoryId: woonhuis, share: 600_000 }, { categoryId: 987_654, share: 400_000 }] }), 400, /bestaat niet/);
  });
});
