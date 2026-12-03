import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMerchantName, displayName, isPspKey, isPspName, normalizeMerchant } from '../../server/categorize/normalize.ts';

interface Case {
  name: string;
  cp?: string | null;
  desc?: string;
  bankCode?: string | null;
  key: string | null;
  payee?: string;
}

const CASES: Case[] = [
  // Examples from the spec
  { name: 'EB card payment line (BEA, Apple Pay, pas/terminal, date, city)', desc: 'BEA, Apple Pay ALBERT HEIJN 1234,PAS123 NR:ABC123 01.10.26/12:34 UTRECHT', key: 'albert heijn', payee: 'Albert Heijn' },
  { name: 'store number and city after it', cp: 'AH to go 5678 Amsterdam', key: 'ah to go', payee: 'AH to go' },
  { name: 'CCV terminal prefix', cp: 'CCV*BAKKERIJ DE ZON', key: 'bakkerij de zon', payee: 'Bakkerij de Zon' },
  { name: 'SumUp prefix', cp: 'SumUp *Koffiebar X', key: 'koffiebar x', payee: 'Koffiebar X' },
  { name: 'Zettle prefix with underscore', cp: 'ZETTLE_*Markt Kraam', key: 'markt kraam', payee: 'Markt Kraam' },
  { name: 'Mollie: shop from the description', cp: 'Stichting Mollie Payments', desc: 'Bestelling 123 Coolblue', key: 'coolblue', payee: 'Coolblue' },
  { name: 'PayPal: shop from the description', cp: 'PayPal Europe S.a.r.l. et Cie S.C.A', desc: '1045432123456 PAYPAL Spotify AB', key: 'spotify', payee: 'Spotify' },
  { name: '"IZ" (in zake) names the merchant after it', cp: 'NS GROEP IZ NS REIZIGERS', key: 'ns', payee: 'NS' },
  { name: 'trailing city and district', cp: 'Jumbo Utrecht Centrum', key: 'jumbo', payee: 'Jumbo' },
  { name: 'credit card fixed-width merchant column', cp: 'VOORBEELD SUPERMARKT 012', key: 'voorbeeld supermarkt', payee: 'Voorbeeld Supermarkt' },

  // Card and terminal variants
  { name: 'credit card line without parsed merchant', desc: 'VOORBEELD SUPERMARKT 012 UTRECHT      NLD Apple Pay', key: 'voorbeeld supermarkt' },
  { name: 'ATM withdrawal line', desc: 'GEA, Betaalpas Geldmaat Utrecht,PAS123 NR:XYZ789 01.11.26/10:00', key: 'geldmaat', payee: 'Geldmaat' },
  { name: 'Google Pay wallet marker', cp: 'Google Pay Lidl 0123 Den Haag', key: 'lidl', payee: 'Lidl' },
  { name: 'Square prefix', cp: 'SQ *KAASHANDEL VOORBEELD', key: 'kaashandel voorbeeld', payee: 'Kaashandel Voorbeeld' },
  { name: 'PAYPAL *shop in the counterparty', cp: 'PAYPAL *NETFLIX', key: 'netflix', payee: 'Netflix' },
  { name: 'provider prefix with only a reference code falls back to the prefix', cp: 'MSFT * E0300ABCD', key: 'microsoft', payee: 'Microsoft' },
  { name: 'glued store number', cp: 'ALBERT HEIJN1234 UTRECHT', key: 'albert heijn' },
  { name: '"AH" alone is Albert Heijn', cp: 'AH 1234 UTRECHT', key: 'albert heijn', payee: 'Albert Heijn' },
  { name: 'multi-word city at the end', cp: 'Hornbach Den Haag', key: 'hornbach' },
  { name: 'store number then two-word city', cp: 'PLUS 4321 Alphen aan den Rijn', key: 'plus', payee: 'PLUS' },

  // Legal suffixes and brand casing
  { name: 'B.V. suffix', cp: 'Coolblue B.V.', key: 'coolblue' },
  { name: 'BV suffix and "Services"', cp: 'Ziggo Services BV', key: 'ziggo', payee: 'Ziggo' },
  { name: 'bol.com keeps its lowercase brand', cp: 'bol.com b.v.', key: 'bol.com', payee: 'bol.com' },
  { name: 'N.V. suffix', cp: 'KPN B.V.', key: 'kpn', payee: 'KPN' },
  { name: 'Netherlands qualifier', cp: 'T-Mobile Netherlands B.V.', key: 't-mobile', payee: 'T-Mobile' },
  { name: 'ANWB Verzekeringen is its own merchant', cp: 'ANWB Verzekeringen', key: 'anwb verzekeringen', payee: 'ANWB Verzekeringen' },
  { name: 'accents are removed from the key', cp: 'Univé Verzekeringen', key: 'unive', payee: 'Univé' },
  { name: 'apostrophe brand', cp: "McDonald's Utrecht CS", key: 'mcdonalds', payee: "McDonald's" },
  { name: 'Stichting prefix is dropped', cp: 'Stichting Voorbeeld Goede Doel', key: 'voorbeeld goede doel', payee: 'Voorbeeld Goede Doel' },
  { name: 'slash-separated name', cp: 'Belastingdienst/Toeslagen', key: 'belastingdienst', payee: 'Belastingdienst' },
  { name: 'longer brand phrase wins', cp: 'VodafoneZiggo Netherlands B.V.', key: 'vodafone ziggo', payee: 'Ziggo' },
  { name: 'Coolblue Energie is not Coolblue', cp: 'Coolblue Energie B.V.', key: 'coolblue energie' },

  // City handling must not eat real names
  { name: 'city kept after "Gemeente"', cp: 'Gemeente Utrecht', key: 'gemeente utrecht', payee: 'Gemeente Utrecht' },
  { name: 'city kept after a particle', cp: 'Bakkerij van Amsterdam', key: 'bakkerij van amsterdam' },
  { name: 'single word that is a city stays', cp: 'Utrecht', key: 'utrecht' },
  { name: 'digit-led shop name survives', cp: '123inkt.nl', key: '123inkt.nl', payee: '123inkt.nl' },
  { name: 'person name with initials', cp: 'J. DE VRIES', key: 'j. de vries', payee: 'J. de Vries' },

  // Payment intermediaries
  { name: 'Mollie: shop named before "via"', cp: 'Voorbeeldwinkel B.V. via Stichting Mollie Payments', desc: 'M100 2000', key: 'voorbeeldwinkel', payee: 'Voorbeeldwinkel' },
  { name: 'Mollie: unknown shop from leftover words', cp: 'Stichting Mollie Payments', desc: 'M1000 20001 Bestelling 5555 Fietsenwinkel Jansen', key: 'fietsenwinkel jansen', payee: 'Fietsenwinkel Jansen' },
  { name: 'Mollie: no shop found -> the provider', cp: 'Stichting Mollie Payments', desc: 'M1234567 0012345678901234', key: 'mollie', payee: 'Mollie' },
  { name: 'Adyen with a known brand in the description', cp: 'Adyen N.V.', desc: 'Uber BV 12345 ritje', key: 'uber', payee: 'Uber' },
  { name: 'Buckaroo third-party account', cp: 'Stichting Derdengelden Buckaroo', desc: 'Bestelling 9988 Zalando', key: 'zalando' },
  { name: 'Tikkie', cp: 'AAB INZ TIKKIE', desc: 'Tikkie ID 000123, Pizza, Van J Jansen', key: 'tikkie', payee: 'Tikkie' },

  // No merchant
  { name: 'interest has no merchant', desc: 'Rente', key: null, payee: 'Rente' },
  { name: 'bank costs have no merchant', desc: 'Kosten Rabo DirectPakket', key: null, payee: 'Kosten Rabo DirectPakket' },
  { name: 'card settlement line has no merchant', desc: 'Verrekening vorig overzicht', key: null },
  { name: 'ATM bank code without counterparty', desc: '', bankCode: 'ga', key: 'geldopname', payee: 'Geldopname' },
  { name: 'placeholder counterparty is ignored', cp: 'NOTPROVIDED', desc: 'Overboeking', key: null, payee: 'Overboeking' },
];

describe('normalizeMerchant', () => {
  for (const c of CASES) {
    it(c.name, () => {
      const r = normalizeMerchant({ description: c.desc ?? '', counterpartyName: c.cp ?? null, bankCode: c.bankCode ?? null });
      assert.equal(r.merchantKey, c.key);
      if (c.payee !== undefined) assert.equal(r.payee, c.payee);
    });
  }

  it('gives the same key for the same merchant across sources', () => {
    const csv = normalizeMerchant({ description: 'Apple Pay', counterpartyName: 'Albert Heijn 1234' });
    const bank = normalizeMerchant({ description: 'BEA, Apple Pay ALBERT HEIJN 1234,PAS123 NR:XY12 01.12.26/08:15 UTRECHT' });
    const card = normalizeMerchant({ description: 'ALBERT HEIJN 1234        UTRECHT      NLD', counterpartyName: 'ALBERT HEIJN 1234' });
    assert.equal(csv.merchantKey, 'albert heijn');
    assert.equal(bank.merchantKey, csv.merchantKey);
    assert.equal(card.merchantKey, csv.merchantKey);
  });

  it('is deterministic and never throws on odd input', () => {
    for (const s of ['', ' ', '*', '***', 'CCV*', '12345', 'BEA,', ',PAS12', 'a'.repeat(500), '€ 3,50', '\u0000x']) {
      const a = normalizeMerchant({ description: s, counterpartyName: s });
      const b = normalizeMerchant({ description: s, counterpartyName: s });
      assert.deepEqual(a, b);
      assert.equal(typeof a.payee, 'string');
    }
  });
});

describe('helpers', () => {
  it('cleanMerchantName strips noise but keeps casing', () => {
    assert.equal(cleanMerchantName('Albert Heijn 1234 UTRECHT'), 'Albert Heijn');
    assert.equal(cleanMerchantName('Voorbeeld Werkgever Nederland B.V.'), 'Voorbeeld Werkgever');
    assert.equal(cleanMerchantName('CCV*'), '');
  });

  it('displayName title-cases all-caps text with Dutch particles and acronyms', () => {
    assert.equal(displayName('BAKKERIJ VAN DE HOEK'), 'Bakkerij van de Hoek');
    assert.equal(displayName('ANWB WEGENWACHT'), 'ANWB Wegenwacht');
    assert.equal(displayName('basic-fit'), 'Basic-Fit');
    assert.equal(displayName('Koffiebar X'), 'Koffiebar X');
  });

  it('recognises payment intermediaries', () => {
    assert.equal(isPspName('Stichting Mollie Payments'), true);
    assert.equal(isPspName('PayPal Europe S.a.r.l. et Cie S.C.A'), true);
    assert.equal(isPspName('PAYPAL *SPOTIFY'), false);
    assert.equal(isPspName('Albert Heijn'), false);
    assert.equal(isPspKey('mollie'), true);
    assert.equal(isPspKey('tikkie'), true);
    assert.equal(isPspKey('coolblue'), false);
  });
});

import { test as reviewTest } from 'node:test';
reviewTest('Rabo Betaalverzoek uses the person from the description, not the bank', () => {
  const r = normalizeMerchant({ description: 'NL71RABO0169333035:C. Voorbeeld-de Test:Lamp', counterpartyName: 'Rabo Betaalverzoek' });
  assert.equal(r.merchantKey, 'c. voorbeeld-de test');
  assert.equal(r.payee, 'C. Voorbeeld-de Test');
});
