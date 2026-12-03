// Saving a split from the editor (web/src/components/split/save.ts), with fake API functions. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Rule, SplitInput, Transaction, TransactionPatchResponse } from '../../shared/types.ts';
import { saveSplit, savedMessage, type SplitSaveDeps } from '../../web/src/components/split/save.ts';

class FakeApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TX = { id: 6, amountCents: -350 } as Transaction;
const LINES: SplitInput = { lines: [{ categoryId: 1, amountCents: -200 }, { categoryId: 2, amountCents: -150 }] };

function fakeApi(opts: { put?: () => unknown; get?: () => unknown }) {
  const calls: string[] = [];
  let version = 0;
  const deps: SplitSaveDeps = {
    async mutate<T>(method: 'PUT', path: string): Promise<T> {
      calls.push(`${method} ${path}`);
      const r = opts.put?.();
      version++; // like api.ts mutate: every mounted query (the Transactions list and its totals) reloads
      return r as T;
    },
    async request<T>(path: string): Promise<T> {
      calls.push(`GET ${path}`);
      return opts.get?.() as T;
    },
    invalidate() { version++; },
    errorMessage: (err) => (err instanceof Error ? err.message : 'Er ging iets mis'),
  };
  return { deps, calls, version: () => version };
}

const res = (p: Partial<TransactionPatchResponse> = {}): TransactionPatchResponse => ({ transaction: TX, rule: null, updatedSimilar: 0, ruleSkipped: null, ...p });

test('a saved or removed split goes through mutate, so lists reload their rows and In/Uit totals', async () => {
  const api = fakeApi({ put: () => res() });
  const r = await saveSplit(api.deps, TX, LINES, 'Fictief Energie');
  assert.ok(r.ok);
  assert.deepEqual(api.calls, ['PUT /api/transactions/6/splits']);
  assert.equal(api.version(), 1, 'dataVersion was bumped');
  const off = await saveSplit(api.deps, TX, { lines: [] }, 'Fictief Energie');
  assert.ok(off.ok && off.message === 'Splitsing opgeheven');
  assert.equal(api.version(), 2);
});

test('the toast after "remember" names the real reason', () => {
  const remember = { ...LINES, remember: true };
  assert.equal(savedMessage(res({ rule: { id: 1 } as Rule }), remember, 'Fictief Energie').message, 'Transactie gesplitst en onthouden voor Fictief Energie');
  assert.match(savedMessage(res({ ruleSkipped: 'no-identifier' }), remember, 'X').message, /geen herkenbare tegenpartij/);
  const invalid = savedMessage(res({ ruleSkipped: 'invalid-template' }), remember, 'X');
  assert.doesNotMatch(invalid.message, /tegenpartij/, 'a mixed-sign split is not blamed on the counterparty');
  assert.equal(invalid.tone, 'info');
  assert.equal(savedMessage(res(), LINES, 'X').message, 'Transactie gesplitst');
});

test('a refused save fetches the transaction again, so the editor can follow a changed amount', async () => {
  const booked = { ...TX, amountCents: -400, status: 'booked' } as Transaction;
  const api = fakeApi({
    put: () => { throw new FakeApiError(400, 'De regels tellen op tot € -3,50, maar de transactie is € -4,00'); },
    get: () => booked,
  });
  const r = await saveSplit(api.deps, TX, LINES, 'X');
  assert.ok(!r.ok);
  assert.match(r.error, /€ -4,00/);
  assert.equal(r.fresh, booked);
  assert.equal(r.gone, false);
  assert.deepEqual(api.calls, ['PUT /api/transactions/6/splits', 'GET /api/transactions/6']);
});

test('a transaction that no longer exists closes the editor and refreshes the lists', async () => {
  const api = fakeApi({
    put: () => { throw new FakeApiError(404, 'Transactie niet gevonden'); },
    get: () => { throw new FakeApiError(404, 'Niet gevonden'); },
  });
  const r = await saveSplit(api.deps, TX, LINES, 'X');
  assert.ok(!r.ok && r.gone);
  assert.equal(api.version(), 1, 'invalidated');
  // Other failures (offline, 500) keep the editor as it is, without a refetch.
  const offline = fakeApi({ put: () => { throw new FakeApiError(0, 'Geen verbinding'); } });
  const o = await saveSplit(offline.deps, TX, LINES, 'X');
  assert.ok(!o.ok && !o.gone && o.fresh === null);
  assert.deepEqual(offline.calls, ['PUT /api/transactions/6/splits']);
});
