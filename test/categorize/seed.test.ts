import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SEED_GROUPS, SEED_RULES, TRANSFER_CATEGORY_CARD, TRANSFER_CATEGORY_OWN, seedIfEmpty } from '../../server/categorize/seed.ts';
import { normalizeMerchant } from '../../server/categorize/normalize.ts';
import { categorizeTransactions, compileRegex } from '../../server/categorize/rules.ts';
import { get, run, type Db } from '../../server/db/db.ts';
import { addAccount, testDb } from '../helpers.ts';

function counts(db: Db): { groups: number; categories: number; rules: number } {
  const n = (sql: string) => Number(get<{ n: number }>(db, sql)!.n);
  return {
    groups: n('SELECT COUNT(*) AS n FROM category_groups'),
    categories: n('SELECT COUNT(*) AS n FROM categories'),
    rules: n('SELECT COUNT(*) AS n FROM rules'),
  };
}

describe('seedIfEmpty', () => {
  it('seeds the taxonomy and rules once', () => {
    const db = testDb();
    seedIfEmpty(db);
    const first = counts(db);
    assert.equal(first.groups, SEED_GROUPS.length);
    assert.equal(first.categories, SEED_GROUPS.reduce((s, g) => s + g.categories.length, 0));
    assert.equal(first.rules, SEED_RULES.reduce((s, r) => s + r.values.length, 0));
    seedIfEmpty(db);
    assert.deepEqual(counts(db), first);
  });

  it('leaves a database alone that already has category groups', () => {
    const db = testDb();
    run(db, `INSERT INTO category_groups (name, kind) VALUES ('Eigen indeling', 'expense')`);
    seedIfEmpty(db);
    assert.deepEqual(counts(db), { groups: 1, categories: 0, rules: 0 });
  });

  it('does not re-seed after the user deleted all categories but kept a group', () => {
    const db = testDb();
    seedIfEmpty(db);
    run(db, 'DELETE FROM categories');
    seedIfEmpty(db);
    assert.equal(counts(db).categories, 0);
  });

  it('has the transfer categories that transfer detection uses, in a transfer group', () => {
    const db = testDb();
    seedIfEmpty(db);
    for (const name of [TRANSFER_CATEGORY_OWN, TRANSFER_CATEGORY_CARD]) {
      const row = get<{ kind: string }>(db, 'SELECT g.kind FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.name = ?', name);
      assert.equal(row?.kind, 'transfer', name);
    }
    const income = get<{ kind: string }>(db, `SELECT kind FROM category_groups WHERE name = 'Inkomsten'`);
    assert.equal(income?.kind, 'income');
  });
});

describe('seed data', () => {
  it('gives every category a distinct hex colour and a unique name', () => {
    const cats = SEED_GROUPS.flatMap((g) => g.categories);
    for (const c of cats) assert.match(c.color, /^#[0-9a-f]{6}$/, c.name);
    assert.equal(new Set(cats.map((c) => c.color)).size, cats.length, 'colours are distinct');
    assert.equal(new Set(cats.map((c) => c.name)).size, cats.length, 'names are unique');
  });

  it('only refers to existing categories and valid regexes', () => {
    const names = new Set(SEED_GROUPS.flatMap((g) => g.categories.map((c) => c.name)));
    for (const r of SEED_RULES) {
      assert.ok(names.has(r.category), r.category);
      if (r.operator === 'regex') for (const v of r.values) assert.ok(compileRegex(v), v);
    }
  });

  it('uses merchant keys the normaliser actually produces', () => {
    // A seed value that the normaliser can never output would be a dead rule.
    for (const r of SEED_RULES) {
      if (r.field !== 'merchant_key' || r.operator !== 'equals') continue;
      for (const v of r.values) {
        assert.equal(normalizeMerchant({ description: '', counterpartyName: v }).merchantKey, v, `seed value '${v}'`);
      }
    }
  });
});

describe('seed rules categorise typical Dutch transactions', () => {
  const db = testDb();
  seedIfEmpty(db);
  const acc = addAccount(db, { iban: 'NL00RABO0123456789' });

  function categorise(t: { cp?: string; desc?: string; cents: number; code?: string }): string | null {
    const m = normalizeMerchant({ description: t.desc ?? '', counterpartyName: t.cp ?? null, bankCode: t.code ?? null });
    const id = run(
      db,
      `INSERT INTO transactions (account_id, source, booking_date, amount_cents, description, counterparty_name, merchant_key, payee)
       VALUES (?, 'csv', '2026-11-15', ?, ?, ?, ?, ?)`,
      acc, t.cents, t.desc ?? '', t.cp ?? null, m.merchantKey, m.payee,
    ).lastInsertRowid;
    categorizeTransactions(db, [id]);
    return get<{ name: string | null }>(db, 'SELECT c.name FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.id = ?', id)!.name;
  }

  const cases: Array<[string, Parameters<typeof categorise>[0], string | null]> = [
    ['supermarket via counterparty', { cp: 'Albert Heijn 1234 Utrecht', desc: 'Apple Pay', cents: -2345 }, 'Boodschappen'],
    ['supermarket via card line', { desc: 'BEA, Apple Pay JUMBO UTRECHT CENTRUM,PAS123 NR:AB12 01.11.26/18:01', cents: -1999 }, 'Boodschappen'],
    ['AH to go', { cp: 'AH to go 5678 Amsterdam', cents: -450 }, 'Boodschappen'],
    ['drugstore', { cp: 'Kruidvat 7766 Zeist', cents: -899 }, 'Drogist'],
    ['train', { cp: 'NS GROEP IZ NS REIZIGERS', desc: 'Reizen op saldo', cents: -2450 }, 'Openbaar vervoer'],
    ['fuel', { cp: 'Shell Utrecht', cents: -6500 }, 'Brandstof & laden'],
    ['parking app', { cp: 'Yellowbrick', cents: -320 }, 'Parkeren'],
    ['food delivery', { cp: 'Thuisbezorgd.nl', cents: -2795 }, 'Uit eten & horeca'],
    ['PSP with shop in description', { cp: 'Stichting Mollie Payments', desc: 'Bestelling 123 Coolblue', cents: -12900 }, 'Online winkels'],
    ['PayPal subscription', { cp: 'PayPal Europe S.a.r.l. et Cie S.C.A', desc: '1045 PAYPAL Spotify AB', cents: -1199 }, 'Streaming & software'],
    ['telecom', { cp: 'KPN B.V.', cents: -4500 }, 'Telefoon'],
    ['internet', { cp: 'Ziggo Services BV', cents: -5995 }, 'Internet & TV'],
    ['energy', { cp: 'Eneco Consumenten B.V.', cents: -11200 }, 'Energie'],
    ['water', { cp: 'Vitens N.V.', cents: -1850 }, 'Water'],
    ['municipal tax', { cp: 'Gemeente Utrecht', desc: 'Aanslag 2026', cents: -9500 }, 'Gemeentelijke belastingen'],
    ['tax office, out', { cp: 'Belastingdienst', desc: 'Aanslag inkomstenbelasting', cents: -45000 }, 'Belastingen'],
    ['tax office, in', { cp: 'Belastingdienst', desc: 'Teruggaaf', cents: 32100 }, 'Toeslagen & teruggave'],
    ['health insurance', { cp: 'Zilveren Kruis Zorgverzekeringen N.V.', cents: -15600 }, 'Zorgverzekering'],
    ['other insurance', { cp: 'Centraal Beheer', cents: -2300 }, 'Overige verzekeringen'],
    ['gym', { cp: 'Basic-Fit Nederland B.V.', cents: -2999 }, 'Sport & lidmaatschappen'],
    ['DIY store', { cp: 'Gamma 123 Houten', cents: -4599 }, 'Inrichting & onderhoud'],
    ['salary', { cp: 'Voorbeeld Werkgever BV', desc: 'Salaris november 2026', cents: 245000 }, 'Salaris'],
    ['interest', { desc: 'Rente', cents: 123 }, 'Rente & dividend'],
    ['bank package costs', { desc: 'Kosten Rabo BasisPakket', cents: -495 }, 'Bankkosten'],
    ['unknown shop stays uncategorised', { cp: 'Fictieve Winkel Zonder Regel', cents: -1000 }, null],
  ];

  for (const [name, input, expected] of cases) {
    it(name, () => assert.equal(categorise(input), expected));
  }
});
