import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHash, intQuery, parentLabel, parentOf, parseHash, tabFor } from '../../web/src/lib/route.ts';

test('parseHash: top-level routes and the empty hash', () => {
  assert.equal(parseHash('').name, 'dashboard');
  assert.equal(parseHash('#').name, 'dashboard');
  assert.equal(parseHash('#/').name, 'dashboard');
  assert.equal(parseHash('#/transactions').name, 'transactions');
  assert.equal(parseHash('#/reports').name, 'reports');
  assert.equal(parseHash('#/import').name, 'import');
  assert.equal(parseHash('#/settings').name, 'more');
  assert.equal(parseHash('#/settings/categories').name, 'categories');
  assert.equal(parseHash('#/settings/rules').name, 'rules');
  assert.equal(parseHash('#/settings/bank').name, 'bank');
  assert.equal(parseHash('#/settings/data').name, 'data');
});

test('parseHash: params, trailing slashes and missing leading slash', () => {
  const r = parseHash('#/accounts/42/');
  assert.equal(r.name, 'account');
  assert.equal(r.path, '/accounts/42');
  assert.deepEqual(r.params, { id: '42' });
  assert.equal(parseHash('#accounts').name, 'accounts');
  assert.equal(parseHash('#//transactions').name, 'transactions');
});

test('parseHash: non-numeric ids and unknown paths are not found', () => {
  assert.equal(parseHash('#/accounts/abc').name, 'notfound');
  assert.equal(parseHash('#/nope').name, 'notfound');
  assert.equal(parseHash('#/settings/bank/extra').name, 'notfound');
});

test('parseHash: query strings inside the hash (bank callback redirect)', () => {
  const r = parseHash('#/settings/bank?linked=1');
  assert.equal(r.name, 'bank');
  assert.deepEqual(r.query, { linked: '1' });

  const e = parseHash('#/settings/bank?error=Toestemming%20geweigerd');
  assert.equal(e.query.error, 'Toestemming geweigerd');

  const t = parseHash('#/transactions?uncategorized=1&q=albert+heijn');
  assert.equal(t.query.uncategorized, '1');
  assert.equal(t.query.q, 'albert heijn');
});

test('buildHash: omits empty values and round-trips through parseHash', () => {
  assert.equal(buildHash('/transactions'), '#/transactions');
  assert.equal(buildHash('transactions', { q: '', accountId: null, uncategorized: true, kind: undefined }), '#/transactions?uncategorized=1');
  const h = buildHash('/transactions', { q: 'café & co', categoryId: 7, from: '2026-11-01' });
  const r = parseHash(h);
  assert.equal(r.name, 'transactions');
  assert.equal(r.query.q, 'café & co');
  assert.equal(intQuery(r.query, 'categoryId'), 7);
  assert.equal(r.query.from, '2026-11-01');
});

test('intQuery rejects non-integers', () => {
  assert.equal(intQuery({ a: '12' }, 'a'), 12);
  assert.equal(intQuery({ a: '-3' }, 'a'), -3);
  assert.equal(intQuery({ a: '1.5' }, 'a'), undefined);
  assert.equal(intQuery({ a: 'x' }, 'a'), undefined);
  assert.equal(intQuery({}, 'a'), undefined);
});

test('tabFor / parentOf map nested pages to their section', () => {
  assert.equal(tabFor('account'), 'accounts');
  assert.equal(tabFor('import'), 'more');
  assert.equal(tabFor('rules'), 'more');
  assert.equal(tabFor('dashboard'), 'overview');
  assert.equal(parentOf(parseHash('#/accounts/3')), '#/accounts');
  assert.equal(parentOf(parseHash('#/settings/rules')), '#/settings');
  assert.equal(parentOf(parseHash('#/transactions')), null);
});

test('pushed pages under Meer get a back link, including Rekeningen, Importeren and Weergave', () => {
  assert.equal(parseHash('#/settings/weergave').name, 'appearance');
  assert.equal(tabFor('appearance'), 'more');
  assert.equal(parentOf(parseHash('#/accounts')), '#/settings');
  assert.equal(parentOf(parseHash('#/import')), '#/settings');
  assert.equal(parentOf(parseHash('#/settings/weergave')), '#/settings');
  assert.equal(parentOf(parseHash('#/settings')), null);
  assert.equal(parentLabel('#/settings'), 'Meer');
  assert.equal(parentLabel('#/accounts'), 'Rekeningen');
});
