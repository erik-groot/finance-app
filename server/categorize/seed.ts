// Default Dutch category taxonomy and seed rules for well-known Dutch merchants and creditors.
// Seeded once, on an empty database (no category groups). Users can edit or delete everything afterwards.
import type { CategoryKind, RuleField, RuleOperator } from '../../shared/types.ts';
import { get, run, transaction, type Db } from '../db/db.ts';

export interface SeedGroup {
  name: string;
  kind: CategoryKind;
  categories: Array<{ name: string; color: string }>;
}

/** Group -> categories, in display order. Every category has its own colour. */
export const SEED_GROUPS: SeedGroup[] = [
  {
    name: 'Inkomsten', kind: 'income', categories: [
      { name: 'Salaris', color: '#16a34a' },
      { name: 'Toeslagen & teruggave', color: '#4ade80' },
      { name: 'Rente & dividend', color: '#059669' },
      { name: 'Overige inkomsten', color: '#65a30d' },
    ],
  },
  {
    name: 'Wonen', kind: 'expense', categories: [
      { name: 'Huur/Hypotheek', color: '#2563eb' },
      { name: 'Energie', color: '#f59e0b' },
      { name: 'Water', color: '#0ea5e9' },
      { name: 'Gemeentelijke belastingen', color: '#475569' },
      { name: 'Internet & TV', color: '#7c3aed' },
      { name: 'Inrichting & onderhoud', color: '#a16207' },
    ],
  },
  {
    name: 'Dagelijks', kind: 'expense', categories: [
      { name: 'Boodschappen', color: '#f97316' },
      { name: 'Drogist', color: '#ec4899' },
      { name: 'Huisdieren', color: '#b45309' },
    ],
  },
  {
    name: 'Vervoer', kind: 'expense', categories: [
      { name: 'Openbaar vervoer', color: '#eab308' },
      { name: 'Brandstof & laden', color: '#dc2626' },
      { name: 'Parkeren', color: '#64748b' },
      { name: 'Auto', color: '#9f1239' },
      { name: 'Fiets', color: '#84cc16' },
      { name: 'Taxi & deelvervoer', color: '#fb7185' },
    ],
  },
  {
    name: 'Verzekeringen & zorg', kind: 'expense', categories: [
      { name: 'Zorgverzekering', color: '#0d9488' },
      { name: 'Zorgkosten', color: '#2dd4bf' },
      { name: 'Overige verzekeringen', color: '#0f766e' },
    ],
  },
  {
    name: 'Abonnementen', kind: 'expense', categories: [
      { name: 'Telefoon', color: '#6366f1' },
      { name: 'Streaming & software', color: '#c026d3' },
      { name: 'Sport & lidmaatschappen', color: '#06b6d4' },
    ],
  },
  {
    name: 'Vrije tijd', kind: 'expense', categories: [
      { name: 'Uit eten & horeca', color: '#ea580c' },
      { name: 'Uitjes & cultuur', color: '#a855f7' },
      { name: 'Vakantie', color: '#0284c7' },
      { name: "Hobby's", color: '#d946ef' },
      { name: 'Cadeaus & goede doelen', color: '#e11d48' },
    ],
  },
  {
    name: 'Shopping', kind: 'expense', categories: [
      { name: 'Kleding', color: '#f472b6' },
      { name: 'Elektronica', color: '#4f46e5' },
      { name: 'Online winkels', color: '#8b5cf6' },
    ],
  },
  {
    name: 'Financieel', kind: 'expense', categories: [
      { name: 'Belastingen', color: '#991b1b' },
      { name: 'Bankkosten', color: '#78716c' },
      { name: 'Aflossingen', color: '#57534e' },
      // Money moved to external investment platforms (DEGIRO, Meesman, ...). Own accounts use 'Eigen rekeningen'.
      { name: 'Sparen & beleggen', color: '#10b981' },
    ],
  },
  {
    name: 'Overboekingen', kind: 'transfer', categories: [
      { name: 'Eigen rekeningen', color: '#94a3b8' },
      { name: 'Creditcard aflossing', color: '#a8a29e' },
    ],
  },
];

/** Category names used by server/ledger/transfers.ts. */
export const TRANSFER_CATEGORY_OWN = 'Eigen rekeningen';
export const TRANSFER_CATEGORY_CARD = 'Creditcard aflossing';

export interface SeedRule {
  category: string;
  field: RuleField;
  operator: RuleOperator;
  values: string[];
  direction?: 'in' | 'out';
  priority?: number;
}

// merchant_key values must match what server/categorize/normalize.ts produces (see test/categorize/seed.test.ts).
// Short or ambiguous keys use 'equals'; distinctive prefixes use 'starts_with'.
export const SEED_RULES: SeedRule[] = [
  // Inkomsten
  { category: 'Salaris', field: 'description', operator: 'regex', values: ['\\b(salaris|loon|vakantiegeld|vakantietoeslag|eindejaarsuitkering)\\b'], direction: 'in' },
  { category: 'Toeslagen & teruggave', field: 'merchant_key', operator: 'equals', values: ['belastingdienst', 'svb'], direction: 'in' },
  { category: 'Toeslagen & teruggave', field: 'description', operator: 'regex', values: ['(toeslag|kinderbijslag|teruggaaf|teruggave)'], direction: 'in' },
  { category: 'Rente & dividend', field: 'description', operator: 'regex', values: ['^(credit)?rente\\b', '\\bdividend\\b'], direction: 'in' },

  // Wonen
  { category: 'Huur/Hypotheek', field: 'description', operator: 'regex', values: ['\\b(huur|huurpenningen|kale huur)\\b'], direction: 'out' },
  { category: 'Huur/Hypotheek', field: 'description', operator: 'contains', values: ['hypotheek'], direction: 'out', priority: 10 },
  { category: 'Energie', field: 'merchant_key', operator: 'equals', values: ['eneco', 'vattenfall', 'essent', 'greenchoice', 'budget energie', 'energiedirect', 'oxxio', 'vandebron', 'frank energie', 'coolblue energie'] },
  { category: 'Energie', field: 'merchant_key', operator: 'starts_with', values: ['engie', 'pure energie', 'innova energie', 'zonneplan', 'tibber', 'energiek'] },
  { category: 'Water', field: 'merchant_key', operator: 'equals', values: ['waternet', 'vitens', 'evides', 'brabant water', 'pwn', 'dunea', 'wmd', 'oasen', 'wml'] },
  { category: 'Water', field: 'merchant_key', operator: 'starts_with', values: ['waterbedrijf'] },
  { category: 'Gemeentelijke belastingen', field: 'merchant_key', operator: 'starts_with', values: ['gemeente', 'waterschap', 'hoogheemraadschap', 'belastingsamenwerking'] },
  { category: 'Gemeentelijke belastingen', field: 'merchant_key', operator: 'equals', values: ['bsgw', 'gbt', 'svhw', 'bghu', 'cocensus'] },
  { category: 'Gemeentelijke belastingen', field: 'description', operator: 'contains', values: ['gemeentelijke belastingen', 'waterschapsbelasting'] },
  { category: 'Internet & TV', field: 'merchant_key', operator: 'equals', values: ['ziggo', 'vodafone ziggo'] },
  { category: 'Internet & TV', field: 'merchant_key', operator: 'starts_with', values: ['delta fiber', 'caiway', 'freedom internet', 'canal digitaal'] },
  { category: 'Inrichting & onderhoud', field: 'merchant_key', operator: 'equals', values: ['ikea', 'praxis', 'gamma', 'karwei', 'hornbach', 'action', 'hema', 'blokker'] },
  { category: 'Inrichting & onderhoud', field: 'merchant_key', operator: 'starts_with', values: ['leen bakker', 'kwantum', 'jysk', 'xenos', 'intratuin', 'tuincentrum', 'bouwmaat', 'hubo', 'fonq'] },

  // Dagelijks
  { category: 'Boodschappen', field: 'merchant_key', operator: 'equals', values: ['albert heijn', 'ah to go', 'jumbo', 'lidl', 'aldi', 'plus', 'dirk', 'vomar', 'hoogvliet', 'spar', 'coop', 'deen', 'dekamarkt', 'poiesz', 'jan linders', 'ekoplaza', 'picnic', 'hellofresh'] },
  { category: 'Drogist', field: 'merchant_key', operator: 'equals', values: ['kruidvat', 'etos', 'trekpleister'] },
  { category: 'Drogist', field: 'merchant_key', operator: 'starts_with', values: ['da drogist', 'holland & barrett'] },
  { category: 'Huisdieren', field: 'merchant_key', operator: 'starts_with', values: ['pets place', 'zooplus', 'dierenarts', 'dierenkliniek', 'dierenziekenhuis', 'dierenspeciaalzaak'] },

  // Vervoer
  { category: 'Openbaar vervoer', field: 'merchant_key', operator: 'equals', values: ['ns', 'ov-chipkaart', 'ovpay', 'gvb', 'ret', 'htm', 'ebs', 'arriva', 'qbuzz', 'connexxion', 'keolis'] },
  { category: 'Openbaar vervoer', field: 'merchant_key', operator: 'starts_with', values: ['u-ov', 'breng', 'syntus', 'allgo'] },
  { category: 'Brandstof & laden', field: 'merchant_key', operator: 'equals', values: ['shell', 'bp', 'esso', 'tango', 'tinq', 'texaco', 'totalenergies', 'fastned', 'allego', 'vattenfall incharge', 'q8', 'avia', 'argos', 'gulf'] },
  { category: 'Brandstof & laden', field: 'merchant_key', operator: 'starts_with', values: ['firezone', 'ionity'] },
  { category: 'Parkeren', field: 'merchant_key', operator: 'equals', values: ['q-park', 'parkmobile', 'yellowbrick', 'easypark'] },
  { category: 'Parkeren', field: 'merchant_key', operator: 'starts_with', values: ['parkbee', 'interparking', 'apcoa', 'parkeergarage'] },
  { category: 'Auto', field: 'merchant_key', operator: 'equals', values: ['anwb', 'rdw'] },
  { category: 'Auto', field: 'merchant_key', operator: 'starts_with', values: ['kwik-fit', 'kwik fit', 'profile tyrecenter', 'euromaster', 'carglass', 'autobedrijf', 'autogarage'] },
  { category: 'Auto', field: 'description', operator: 'contains', values: ['motorrijtuigenbelasting'] },
  { category: 'Fiets', field: 'merchant_key', operator: 'starts_with', values: ['swapfiets', 'fietsenwinkel', 'fietsenmaker', 'halfords', 'bike totaal', 'vanmoof'] },
  { category: 'Taxi & deelvervoer', field: 'merchant_key', operator: 'equals', values: ['uber', 'bolt', 'tier', 'lime', 'check'] },
  { category: 'Taxi & deelvervoer', field: 'merchant_key', operator: 'starts_with', values: ['bolt.eu', 'felyx', 'greenwheels', 'mywheels', 'snappcar', 'go sharing', 'donkey republic', 'taxi'] },

  // Verzekeringen & zorg
  { category: 'Zorgverzekering', field: 'merchant_key', operator: 'equals', values: ['zilveren kruis', 'cz', 'vgz', 'menzis', 'dsw', 'fbto'] },
  { category: 'Zorgverzekering', field: 'merchant_key', operator: 'starts_with', values: ['onvz', 'zorg en zekerheid', 'ditzo'] },
  { category: 'Zorgverzekering', field: 'description', operator: 'contains', values: ['zorgverzekering'] },
  { category: 'Overige verzekeringen', field: 'merchant_key', operator: 'equals', values: ['ohra', 'interpolis', 'a.s.r.', 'anwb verzekeringen', 'centraal beheer', 'unive'] },
  { category: 'Overige verzekeringen', field: 'merchant_key', operator: 'starts_with', values: ['nationale-nederlanden', 'nationale nederlanden', 'allianz', 'aegon', 'inshared', 'reaal', 'dela', 'klaverblad'] },
  { category: 'Zorgkosten', field: 'merchant_key', operator: 'starts_with', values: ['apotheek', 'tandarts', 'fysiotherapie', 'fysio', 'huisarts', 'mondzorg', 'orthodont', 'specsavers', 'pearle', 'hans anders'] },

  // Abonnementen
  { category: 'Telefoon', field: 'merchant_key', operator: 'equals', values: ['kpn', 'vodafone', 'odido', 't-mobile', 'tele2', 'ben', 'simyo', 'lebara', 'youfone', 'hollandsnieuwe'] },
  { category: 'Telefoon', field: 'merchant_key', operator: 'starts_with', values: ['lycamobile', 'budget mobiel'] },
  { category: 'Streaming & software', field: 'merchant_key', operator: 'equals', values: ['netflix', 'spotify', 'disney+', 'videoland', 'apple.com/bill', 'google', 'youtube', 'microsoft', 'adobe'] },
  { category: 'Streaming & software', field: 'merchant_key', operator: 'starts_with', values: ['hbo max', 'nlziet', 'viaplay', 'skyshowtime', 'dropbox', 'npo plus', 'prime video', 'openai', 'chatgpt'] },
  { category: 'Sport & lidmaatschappen', field: 'merchant_key', operator: 'equals', values: ['basic-fit', 'sportcity', 'anytime fitness'] },
  { category: 'Sport & lidmaatschappen', field: 'merchant_key', operator: 'starts_with', values: ['trainmore', 'fit for free', 'sportschool', 'onefit', 'urban sports club'] },

  // Vrije tijd
  { category: 'Uit eten & horeca', field: 'merchant_key', operator: 'equals', values: ['thuisbezorgd', 'uber eats', 'deliveroo', 'mcdonalds', 'starbucks', 'burger king', 'kfc', 'dominos', 'new york pizza', 'febo'] },
  { category: 'Uit eten & horeca', field: 'merchant_key', operator: 'starts_with', values: ['subway', 'la place', 'happy italy', 'vapiano'] },
  { category: 'Uitjes & cultuur', field: 'merchant_key', operator: 'equals', values: ['ticketmaster', 'vue'] },
  { category: 'Uitjes & cultuur', field: 'merchant_key', operator: 'starts_with', values: ['pathe', 'kinepolis', 'eventbrite', 'efteling', 'rijksmuseum', 'museumkaart', 'artis'] },
  { category: 'Vakantie', field: 'merchant_key', operator: 'equals', values: ['booking.com', 'airbnb', 'tui', 'klm'] },
  { category: 'Vakantie', field: 'merchant_key', operator: 'starts_with', values: ['klm royal', 'transavia', 'easyjet', 'ryanair', 'corendon', 'sunweb', 'center parcs', 'landal', 'vrbo', 'expedia', 'hotels.com', 'eurostar', 'flixbus'] },
  { category: "Hobby's", field: 'merchant_key', operator: 'equals', values: ['steam'] },
  { category: "Hobby's", field: 'merchant_key', operator: 'starts_with', values: ['playstation', 'nintendo', 'xbox', 'bruna', 'intertoys', 'boekhandel', 'the read shop'] },
  { category: 'Cadeaus & goede doelen', field: 'merchant_key', operator: 'starts_with', values: ['kwf', 'unicef', 'rode kruis', 'greenpeace', 'artsen zonder grenzen', 'wwf', 'amnesty', 'kika', 'natuurmonumenten', 'hartstichting', 'longfonds'] },

  // Shopping
  { category: 'Kleding', field: 'merchant_key', operator: 'equals', values: ['primark', 'zeeman', 'c&a', 'h&m'] },
  { category: 'Kleding', field: 'merchant_key', operator: 'starts_with', values: ['zara', 'uniqlo', 'we fashion', 'van haren', 'scapino'] },
  { category: 'Elektronica', field: 'merchant_key', operator: 'equals', values: ['mediamarkt', 'bcc'] },
  { category: 'Elektronica', field: 'merchant_key', operator: 'starts_with', values: ['apple store', 'belsimpel', 'alternate'] },
  { category: 'Online winkels', field: 'merchant_key', operator: 'equals', values: ['bol.com', 'coolblue', 'amazon', 'zalando', 'wehkamp', 'temu', 'aliexpress', 'vinted'] },

  // Financieel
  { category: 'Belastingen', field: 'merchant_key', operator: 'equals', values: ['belastingdienst'], direction: 'out' },
  { category: 'Bankkosten', field: 'description', operator: 'contains', values: ['basispakket', 'totaalpakket', 'directpakket', 'pakketkosten', 'kosten rabo', 'kosten gebruik betaalrekening', 'kosten betaalrekening', 'kosten creditcard', 'jaarkosten creditcard'], direction: 'out' },
  { category: 'Aflossingen', field: 'merchant_key', operator: 'equals', values: ['duo'], direction: 'out' },
  { category: 'Aflossingen', field: 'merchant_key', operator: 'starts_with', values: ['dienst uitvoering onderwijs'], direction: 'out' },
  { category: 'Aflossingen', field: 'description', operator: 'contains', values: ['aflossing'], direction: 'out' },
  { category: 'Sparen & beleggen', field: 'merchant_key', operator: 'equals', values: ['bux', 'lynx', 'peaks', 'saxo'], direction: 'out' },
  { category: 'Sparen & beleggen', field: 'merchant_key', operator: 'starts_with', values: ['degiro', 'flatex', 'meesman', 'brand new day', 'trading 212', 'bitvavo', 'saxo bank'], direction: 'out' },
];

/**
 * Seed categories and rules when there are no category groups yet. Idempotent: a database that already has
 * groups (seeded before, or set up by the user) is left untouched.
 */
export function seedIfEmpty(db: Db): void {
  const existing = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM category_groups');
  if (Number(existing?.n ?? 0) > 0) return;

  transaction(db, () => {
    // Re-check inside the write lock in case another connection seeded in the meantime.
    if (Number(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM category_groups')?.n ?? 0) > 0) return;
    const categoryIds = new Map<string, number>();
    SEED_GROUPS.forEach((g, gi) => {
      const groupId = run(db, 'INSERT INTO category_groups (name, kind, sort_order) VALUES (?, ?, ?)', g.name, g.kind, gi).lastInsertRowid;
      g.categories.forEach((c, ci) => {
        const id = run(
          db,
          'INSERT INTO categories (group_id, name, color, sort_order) VALUES (?, ?, ?, ?)',
          groupId, c.name, c.color, ci,
        ).lastInsertRowid;
        categoryIds.set(c.name, id);
      });
    });

    for (const r of SEED_RULES) {
      const categoryId = categoryIds.get(r.category);
      if (categoryId === undefined) throw new Error(`Seed rule refers to unknown category '${r.category}'`);
      for (const value of r.values) {
        run(
          db,
          `INSERT INTO rules (field, operator, value, direction, category_id, origin, priority, enabled)
           VALUES (?, ?, ?, ?, ?, 'seed', ?, 1)`,
          r.field, r.operator, value, r.direction ?? null, categoryId, r.priority ?? 0,
        );
      }
    }
  });
}
