// Pure helpers behind Rekeningen and the Meer status line (web/src/lib/accounts.ts). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountSummary, BankConnection, BankStatus, ImportRecord } from '../../shared/types.ts';
import {
  accountGlyph, accountMeta, bankValue, changeSince, fmtMoment, groupAccounts, lastDigits, monthEndCloses, netWorthOf,
  sparkGeometry, splitAccountName, statusLine, trimLeadingZeros,
} from '../../web/src/lib/accounts.ts';

let seq = 0;
function acc(p: Partial<AccountSummary>): AccountSummary {
  seq++;
  return {
    id: seq, name: `Rekening ${seq}`, type: 'checking', institution: 'Rabobank', iban: null, cardLast4: null, portfolioNumber: null,
    currency: 'EUR', color: null, includeInNetWorth: true, isHousing: false, isArchived: false, sortOrder: 0, bankLinked: false, onBudget: true,
    balanceCents: 0, balanceDate: null, balanceSource: null, balanceEstimated: false, lastTransactionDate: null,
    transactionCount: 0, staleDays: null, ...p,
    countsInNetWorth: p.countsInNetWorth ?? p.includeInNetWorth ?? true,
  };
}

test('groupAccounts orders sections by type and only gives a subtotal with two or more accounts', () => {
  const pay = acc({ type: 'checking', balanceCents: 474921 });
  const save1 = acc({ type: 'savings', balanceCents: 1000, sortOrder: 2 });
  const save2 = acc({ type: 'savings', balanceCents: 2500, sortOrder: 1 });
  const save3 = acc({ type: 'savings', balanceCents: 99, includeInNetWorth: false, sortOrder: 3 });
  const card = acc({ type: 'credit_card', balanceCents: -13765 });
  const cash = acc({ type: 'cash', balanceCents: 500 });
  const groups = groupAccounts([card, cash, save1, pay, save2, save3]);
  assert.deepEqual(groups.map((g) => g.key), ['pay', 'save', 'card', 'other']);
  assert.deepEqual(groups.map((g) => g.title), ['Betalen', 'Sparen', 'Creditcard', 'Overig']);
  assert.equal(groups[0].subtotalCents, null);
  // stored order inside a section; the account outside net worth is listed but not added up
  assert.deepEqual(groups[1].items.map((a) => a.id), [save2.id, save1.id, save3.id]);
  assert.equal(groups[1].subtotalCents, 3500);
  assert.equal(groups[2].subtotalCents, null);
});

test('groupAccounts uses the plural for two credit cards', () => {
  const groups = groupAccounts([acc({ type: 'credit_card', balanceCents: -100 }), acc({ type: 'credit_card', balanceCents: -50 })]);
  assert.equal(groups[0].title, 'Creditcards');
  assert.equal(groups[0].subtotalCents, -150);
});

test('netWorthOf adds every account that counts towards net worth, archived ones too', () => {
  assert.equal(netWorthOf([
    acc({ balanceCents: 100 }), acc({ balanceCents: -40 }), acc({ balanceCents: 7, isArchived: true }), acc({ balanceCents: 1000, includeInNetWorth: false }),
  ]), 67);
});

test('accountGlyph gives a neutral line glyph per type', () => {
  assert.equal(accountGlyph('checking'), 'wallet');
  assert.equal(accountGlyph('savings'), 'piggyBank');
  assert.equal(accountGlyph('credit_card'), 'card');
  assert.equal(accountGlyph('investment'), 'trend');
});

test('lastDigits reads the IBAN, the card or the portfolio number', () => {
  assert.equal(lastDigits({ iban: 'NL00RABO0123456789', cardLast4: null, portfolioNumber: null }), '6789');
  assert.equal(lastDigits({ iban: null, cardLast4: '9876', portfolioNumber: null }), '9876');
  assert.equal(lastDigits({ iban: null, cardLast4: null, portfolioNumber: '12.34.567' }), '4567');
  assert.equal(lastDigits({ iban: null, cardLast4: null, portfolioNumber: null }), null);
});

test('splitAccountName moves only a trailing masked number out of the stored name', () => {
  assert.deepEqual(splitAccountName('Rabo Spaarrekening ...5264'), { label: 'Rabo Spaarrekening', digits: '5264' });
  assert.deepEqual(splitAccountName('Rabobank …6789'), { label: 'Rabobank', digits: '6789' });
  assert.deepEqual(splitAccountName('GoldCard **9876'), { label: 'GoldCard', digits: '9876' });
  // untouched: no token, a token in the middle, a plain number, or nothing left before the token
  assert.deepEqual(splitAccountName('Betaalrekening'), { label: 'Betaalrekening', digits: null });
  assert.deepEqual(splitAccountName('Rekening ...1234 oud'), { label: 'Rekening ...1234 oud', digits: null });
  assert.deepEqual(splitAccountName('Spaarpot 2026'), { label: 'Spaarpot 2026', digits: null });
  assert.deepEqual(splitAccountName('...5264'), { label: '...5264', digits: null });
});

test('accountMeta keeps the mask as its own token and never repeats the stored name', () => {
  // mockup case: a renamed account
  assert.deepEqual(accountMeta({ name: 'Betaalrekening', type: 'checking', institution: 'Rabobank', iban: 'NL00RABO0123456789', cardLast4: null, portfolioNumber: null }), { title: 'Betaalrekening', lead: 'Rabobank', mask: '··6789' });
  // names as created by an import: the trailing number becomes the mask token, the bank is not said twice
  assert.deepEqual(accountMeta({ name: 'Rabobank ...6789', type: 'checking', institution: 'Rabobank', iban: 'NL00RABO0123456789', cardLast4: null, portfolioNumber: null }), { title: 'Rabobank', lead: 'Betaalrekening', mask: '··6789' });
  assert.deepEqual(accountMeta({ name: 'Rabo Spaarrekening ...5264', type: 'savings', institution: 'Rabobank', iban: 'NL02RABO0300065264', cardLast4: null, portfolioNumber: null }), { title: 'Rabo Spaarrekening', lead: 'Rabobank', mask: '··5264' });
  assert.deepEqual(accountMeta({ name: 'Rabo GoldCard Mastercard ...9876', type: 'credit_card', institution: 'Rabobank', iban: null, cardLast4: '9876', portfolioNumber: null }), { title: 'Rabo GoldCard Mastercard', lead: 'Creditcard', mask: '··9876' });
  // digits kept in the name (not a trailing mask): no second mask
  assert.deepEqual(accountMeta({ name: 'Kaart 9876 zakelijk', type: 'credit_card', institution: 'Rabobank', iban: null, cardLast4: '9876', portfolioNumber: null }), { title: 'Kaart 9876 zakelijk', lead: 'Rabobank', mask: null });
  assert.deepEqual(accountMeta({ name: 'Portemonnee', type: 'cash', institution: '', iban: null, cardLast4: null, portfolioNumber: null }), { title: 'Portemonnee', lead: 'Contant', mask: null });
});

test('monthEndCloses keeps the last point of each month and the final point', () => {
  const pts = [
    { date: '2026-10-30', cents: 1 }, { date: '2026-10-31', cents: 2 },
    { date: '2026-11-01', cents: 3 }, { date: '2026-11-30', cents: 4 },
    { date: '2026-12-01', cents: 5 }, { date: '2026-12-04', cents: 6 },
  ];
  assert.deepEqual(monthEndCloses(pts).map((p) => p.cents), [2, 4, 6]);
  assert.deepEqual(monthEndCloses([]), []);
});

test('trimLeadingZeros drops the days before the first data', () => {
  assert.deepEqual(trimLeadingZeros([{ date: 'a', cents: 0 }, { date: 'b', cents: 0 }, { date: 'c', cents: 5 }, { date: 'd', cents: 0 }]).map((p) => p.date), ['c', 'd']);
  assert.deepEqual(trimLeadingZeros([{ date: 'a', cents: 0 }]).map((p) => p.date), ['a']);
});

test('changeSince measures from the point on or before the date', () => {
  const pts = [{ date: '2026-11-01', cents: 100 }, { date: '2026-11-04', cents: 150 }, { date: '2026-12-04', cents: 400 }];
  assert.equal(changeSince(pts, '2026-11-04'), 250);
  assert.equal(changeSince(pts, '2026-11-10'), 250);
  assert.equal(changeSince(pts, '2026-11-02'), 300);
  assert.equal(changeSince(pts, '2026-10-01'), null);
  assert.equal(changeSince([], '2026-10-01'), null);
});

test('sparkGeometry maps values into the box, highest value at the top', () => {
  const g = sparkGeometry([0, 50, 100], 104, 44, 2)!;
  assert.equal(g.line, 'M2 42 L52 22 L102 2');
  assert.equal(g.area, 'M2 42 L52 22 L102 2 L102 44 L2 44 Z');
  assert.deepEqual(g.last, [102, 2]);
  assert.equal(sparkGeometry([5], 100, 40), null);
  // flat series: centred, negative values work
  assert.equal(sparkGeometry([-3, -3], 10, 20, 0)!.line, 'M0 10 L10 10');
});

/** ISO timestamp for a local wall-clock time (tests run in any time zone). */
const localIso = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString();

test('fmtMoment says vandaag/gisteren and adds the year only when it differs', () => {
  assert.equal(fmtMoment(localIso(2026, 12, 4, 7, 15), '2026-12-04'), 'vandaag 07:15');
  assert.equal(fmtMoment(localIso(2026, 12, 3, 19, 5), '2026-12-04'), 'gisteren 19:05');
  assert.equal(fmtMoment(localIso(2026, 11, 28, 13, 15), '2026-12-04'), '28 nov 13:15');
  assert.equal(fmtMoment(localIso(2025, 12, 31, 23, 59), '2026-01-02'), '31 dec 2025 23:59');
  assert.equal(fmtMoment(localIso(2026, 12, 31, 8, 0), '2027-01-01'), 'gisteren 08:00');
});

function conn(p: Partial<BankConnection>): BankConnection {
  return { id: 1, aspspName: 'Rabobank', status: 'active', validUntil: null, daysLeft: 90, lastSyncAt: null, lastError: null, accounts: [], ...p };
}
function bank(connections: BankConnection[], configured = true): BankStatus {
  return { configured, appId: 'x', redirectUrl: null, keyPresent: true, connections, recentRuns: [], nextScheduledSync: null, scheduledTimes: [] };
}
function imp(createdAt: string): ImportRecord {
  return { id: 1, filename: 'a.csv', format: 'rabobank_account_csv', rowsTotal: 1, rowsNew: 1, rowsDuplicate: 0, warnings: [], createdAt } as ImportRecord;
}

test('statusLine uses the newest bank sync, then the newest import', () => {
  const t = '2026-12-04';
  const b = bank([conn({ id: 1, lastSyncAt: localIso(2026, 12, 3, 19, 15) }), conn({ id: 2, lastSyncAt: localIso(2026, 12, 4, 7, 15) })]);
  assert.deepEqual(statusLine(b, [], t), { text: 'Laatst bijgewerkt vandaag 07:15 · Rabobank', tone: 'ok' });
  assert.equal(statusLine(bank([conn({ lastSyncAt: localIso(2026, 12, 4, 7, 15), lastError: 'Fout' })]), [], t)?.tone, 'warn');
  assert.equal(statusLine(bank([conn({ lastSyncAt: localIso(2026, 12, 4, 7, 15), status: 'expired' })]), [], t)?.tone, 'warn');
  // revoked connections and connections that never synced do not count
  const imports = [imp(localIso(2026, 12, 2, 10, 3)), imp(localIso(2026, 12, 3, 9, 3))];
  assert.deepEqual(statusLine(bank([conn({ status: 'revoked', lastSyncAt: localIso(2026, 12, 4, 7, 15) }), conn({})]), imports, t), { text: 'Laatste import gisteren 09:03', tone: 'ok' });
  assert.equal(statusLine(undefined, undefined, t), null);
  assert.equal(statusLine(bank([], false), [], t), null);
});

test('bankValue names the bank only when a connection is active', () => {
  assert.equal(bankValue(undefined), null);
  assert.equal(bankValue(bank([], false)), 'Niet ingesteld');
  assert.equal(bankValue(bank([])), 'Niet gekoppeld');
  assert.equal(bankValue(bank([conn({ status: 'expired' })])), 'Verlopen');
  assert.equal(bankValue(bank([conn({ status: 'revoked' }), conn({ status: 'active', aspspName: 'Rabobank' })])), 'Rabobank');
});

test('netWorthOf leaves out woning/hypotheek accounts the server marks as not counting', () => {
  const pay = acc({ balanceCents: 10_000 });
  const house = acc({ type: 'other', isHousing: true, balanceCents: 40_000_000, countsInNetWorth: false });
  const mortgage = acc({ type: 'loan', isHousing: true, balanceCents: -30_000_000, countsInNetWorth: false });
  assert.equal(netWorthOf([pay, house, mortgage]), 10_000);
  assert.equal(netWorthOf([pay, { ...house, countsInNetWorth: true }, { ...mortgage, countsInNetWorth: true }]), 10_010_000);
});

test('groupAccounts gives no subtotal when nothing in a section counts towards net worth', () => {
  const house = acc({ type: 'other', isHousing: true, balanceCents: 40_000_000, countsInNetWorth: false });
  const mortgage = acc({ type: 'loan', isHousing: true, balanceCents: -30_000_000, countsInNetWorth: false });
  assert.equal(groupAccounts([house, mortgage])[0].subtotalCents, null);
});
