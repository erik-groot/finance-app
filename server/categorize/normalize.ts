// Merchant normalisation for Dutch bank, card and payment-provider strings. Pure (no DB).
//
// Input comes from three places:
//   - Rabobank account CSV: 'Naam tegenpartij' ('Albert Heijn 1234', 'CCV*BAKKERIJ DE ZON') + Omschrijving-1..3.
//   - Enable Banking: creditor/debtor name (often absent for card payments) + remittance information
//     ('BEA, Apple Pay ALBERT HEIJN 1234,PAS123 NR:ABC123 01.10.26/12:34 UTRECHT').
//   - Rabobank credit card CSV: the 25-character merchant column ('VOORBEELD SUPERMARKT 012').
//
// Output: `merchantKey` (lowercase, accent-free, stable across sources, e.g. 'albert heijn') and `payee`
// (display name, e.g. 'Albert Heijn'). merchantKey is null when there is no merchant to speak of
// (interest, bank costs, free-text descriptions without a counterparty).

export interface MerchantInput {
  description: string;
  counterpartyName?: string | null;
  bankCode?: string | null;
}

export interface MerchantResult {
  merchantKey: string | null;
  payee: string;
}

// ---------- brands ----------

interface Brand {
  key: string;
  display: string;
  /** Phrases in match form (see matchForm). A name equal to a phrase, or starting with phrase + ' ', is this brand. */
  phrases: string[];
  /** Only an exact match counts (for short or ambiguous names such as 'ben' or 'ret'). */
  exact?: boolean;
  /** Distinctive enough to be found inside a payment provider's description ('Bestelling 123 Coolblue'). */
  searchable?: boolean;
}

const S = { searchable: true } as const;
const X = { exact: true } as const;

function brand(key: string, display: string, phrases: string[], opts: { exact?: boolean; searchable?: boolean } = {}): Brand {
  return { key, display, phrases, ...opts };
}

/** Well-known Dutch merchants. Keys here are what the seed rules match on. */
const BRANDS: Brand[] = [
  // Supermarkets
  brand('albert heijn', 'Albert Heijn', ['albert heijn', 'albertheijn', 'ah', 'ah.nl', 'ah xl'], S),
  brand('ah to go', 'AH to go', ['ah to go', 'ah togo']),
  brand('jumbo', 'Jumbo', ['jumbo', 'jumbo supermarkten', 'jumbo.com']),
  brand('lidl', 'Lidl', ['lidl']),
  brand('aldi', 'Aldi', ['aldi']),
  brand('plus', 'PLUS', ['plus', 'plus supermarkt']),
  brand('dirk', 'Dirk', ['dirk', 'dirk van den broek']),
  brand('vomar', 'Vomar', ['vomar', 'vomar voordeelmarkt']),
  brand('hoogvliet', 'Hoogvliet', ['hoogvliet']),
  brand('spar', 'Spar', ['spar', 'spar city', 'spar express']),
  brand('coop', 'Coop', ['coop', 'coop supermarkt', 'coop supermarkten']),
  brand('deen', 'Deen', ['deen', 'deen supermarkten']),
  brand('dekamarkt', 'DekaMarkt', ['dekamarkt', 'deka markt']),
  brand('poiesz', 'Poiesz', ['poiesz']),
  brand('jan linders', 'Jan Linders', ['jan linders']),
  brand('ekoplaza', 'Ekoplaza', ['ekoplaza']),
  brand('picnic', 'Picnic', ['picnic'], S),
  brand('hellofresh', 'HelloFresh', ['hellofresh', 'hello fresh'], S),
  // Drugstores
  brand('kruidvat', 'Kruidvat', ['kruidvat'], S),
  brand('etos', 'Etos', ['etos']),
  brand('trekpleister', 'Trekpleister', ['trekpleister']),
  // Department, DIY and clothing stores
  brand('hema', 'HEMA', ['hema']),
  brand('action', 'Action', ['action']),
  brand('blokker', 'Blokker', ['blokker']),
  brand('ikea', 'IKEA', ['ikea'], S),
  brand('gamma', 'Gamma', ['gamma']),
  brand('praxis', 'Praxis', ['praxis']),
  brand('karwei', 'Karwei', ['karwei']),
  brand('hornbach', 'Hornbach', ['hornbach']),
  brand('primark', 'Primark', ['primark']),
  brand('zeeman', 'Zeeman', ['zeeman']),
  brand('c&a', 'C&A', ['c&a', 'c & a']),
  brand('h&m', 'H&M', ['h&m', 'h & m']),
  brand('mediamarkt', 'MediaMarkt', ['mediamarkt', 'media markt'], S),
  // Public transport
  brand('ns', 'NS', ['ns', 'ns groep', 'ns reizigers', 'ns-reizigers', 'nederlandse spoorwegen', 'ns international']),
  brand('ov-chipkaart', 'OV-chipkaart', ['ov-chipkaart', 'ov chipkaart', 'ovchipkaart', 'translink', 'trans link systems']),
  brand('ovpay', 'OVpay', ['ovpay', 'ov pay']),
  brand('gvb', 'GVB', ['gvb']),
  brand('ret', 'RET', ['ret'], X),
  brand('htm', 'HTM', ['htm']),
  brand('ebs', 'EBS', ['ebs'], X),
  brand('arriva', 'Arriva', ['arriva']),
  brand('qbuzz', 'Qbuzz', ['qbuzz']),
  brand('connexxion', 'Connexxion', ['connexxion']),
  brand('keolis', 'Keolis', ['keolis']),
  // Fuel and charging
  brand('shell', 'Shell', ['shell']),
  brand('bp', 'BP', ['bp']),
  brand('esso', 'Esso', ['esso']),
  brand('tango', 'Tango', ['tango']),
  brand('tinq', 'TinQ', ['tinq']),
  brand('texaco', 'Texaco', ['texaco']),
  brand('totalenergies', 'TotalEnergies', ['total', 'totalenergies', 'total energies']),
  brand('fastned', 'Fastned', ['fastned'], S),
  brand('allego', 'Allego', ['allego']),
  brand('vattenfall incharge', 'Vattenfall InCharge', ['vattenfall incharge', 'incharge']),
  // Parking
  brand('q-park', 'Q-Park', ['q-park', 'q park', 'qpark']),
  brand('parkmobile', 'Parkmobile', ['parkmobile'], S),
  brand('yellowbrick', 'Yellowbrick', ['yellowbrick'], S),
  brand('easypark', 'EasyPark', ['easypark'], S),
  // Food and drinks
  brand('thuisbezorgd', 'Thuisbezorgd.nl', ['thuisbezorgd', 'thuisbezorgd.nl', 'takeaway.com', 'takeaway'], S),
  brand('uber eats', 'Uber Eats', ['uber eats', 'ubereats'], S),
  brand('uber', 'Uber', ['uber', 'uber bv'], S),
  brand('deliveroo', 'Deliveroo', ['deliveroo'], S),
  brand('mcdonalds', "McDonald's", ['mcdonalds', 'mc donalds', 'mcdonald s']),
  brand('starbucks', 'Starbucks', ['starbucks']),
  brand('burger king', 'Burger King', ['burger king']),
  brand('kfc', 'KFC', ['kfc']),
  brand('dominos', "Domino's", ['dominos', 'dominos pizza']),
  brand('new york pizza', 'New York Pizza', ['new york pizza']),
  brand('febo', 'FEBO', ['febo']),
  // Online shops and travel
  brand('bol.com', 'bol.com', ['bol.com', 'bolcom', 'bol com'], S),
  brand('coolblue energie', 'Coolblue Energie', ['coolblue energie']),
  brand('coolblue', 'Coolblue', ['coolblue'], S),
  brand('amazon', 'Amazon', ['amazon', 'amazon.nl', 'amazon.de', 'amazon.com', 'amzn', 'amzn mktp', 'amazon mktplace', 'amazon eu', 'amazon payments'], S),
  brand('zalando', 'Zalando', ['zalando'], S),
  brand('wehkamp', 'Wehkamp', ['wehkamp'], S),
  brand('temu', 'Temu', ['temu'], S),
  brand('aliexpress', 'AliExpress', ['aliexpress'], S),
  brand('vinted', 'Vinted', ['vinted'], S),
  brand('marktplaats', 'Marktplaats', ['marktplaats'], S),
  brand('booking.com', 'Booking.com', ['booking.com', 'bookingcom'], S),
  brand('airbnb', 'Airbnb', ['airbnb'], S),
  brand('ticketmaster', 'Ticketmaster', ['ticketmaster'], S),
  // Streaming and software
  brand('netflix', 'Netflix', ['netflix', 'netflix.com'], S),
  brand('spotify', 'Spotify', ['spotify'], S),
  brand('disney+', 'Disney+', ['disney', 'disney+', 'disney plus', 'disneyplus'], S),
  brand('videoland', 'Videoland', ['videoland'], S),
  brand('apple.com/bill', 'Apple', ['apple.com bill', 'itunes.com bill', 'itunes', 'apple.com'], S),
  brand('google', 'Google', ['google', 'google payment'], S),
  brand('youtube', 'YouTube', ['youtube', 'youtube premium', 'youtubepremium'], S),
  brand('microsoft', 'Microsoft', ['microsoft', 'msft'], S),
  brand('adobe', 'Adobe', ['adobe'], S),
  brand('steam', 'Steam', ['steam', 'steam games', 'steampowered', 'valve'], S),
  // Telecom
  brand('kpn', 'KPN', ['kpn'], S),
  brand('vodafone ziggo', 'Ziggo', ['vodafone ziggo', 'vodafoneziggo'], S),
  brand('ziggo', 'Ziggo', ['ziggo'], S),
  brand('vodafone', 'Vodafone', ['vodafone', 'vodafone libertel'], S),
  brand('odido', 'Odido', ['odido'], S),
  brand('t-mobile', 'T-Mobile', ['t-mobile', 't mobile', 'tmobile']),
  brand('tele2', 'Tele2', ['tele2']),
  brand('ben', 'Ben', ['ben', 'ben nederland'], X),
  brand('simyo', 'Simyo', ['simyo']),
  brand('lebara', 'Lebara', ['lebara']),
  brand('youfone', 'Youfone', ['youfone']),
  brand('hollandsnieuwe', 'hollandsnieuwe', ['hollandsnieuwe']),
  // Energy
  brand('eneco', 'Eneco', ['eneco'], S),
  brand('vattenfall', 'Vattenfall', ['vattenfall', 'nuon'], S),
  brand('essent', 'Essent', ['essent'], S),
  brand('greenchoice', 'Greenchoice', ['greenchoice'], S),
  brand('budget energie', 'Budget Energie', ['budget energie']),
  brand('energiedirect', 'Energiedirect.nl', ['energiedirect', 'energiedirect.nl']),
  brand('oxxio', 'Oxxio', ['oxxio']),
  brand('vandebron', 'Vandebron', ['vandebron']),
  brand('frank energie', 'Frank Energie', ['frank energie']),
  // Water
  brand('waternet', 'Waternet', ['waternet']),
  brand('vitens', 'Vitens', ['vitens']),
  brand('evides', 'Evides', ['evides']),
  brand('brabant water', 'Brabant Water', ['brabant water']),
  brand('pwn', 'PWN', ['pwn']),
  brand('dunea', 'Dunea', ['dunea']),
  brand('wmd', 'WMD', ['wmd']),
  brand('oasen', 'Oasen', ['oasen']),
  // Government
  brand('belastingdienst', 'Belastingdienst', ['belastingdienst']),
  // Insurance
  brand('zilveren kruis', 'Zilveren Kruis', ['zilveren kruis']),
  brand('cz', 'CZ', ['cz', 'cz groep', 'cz zorgverzekeringen']),
  brand('vgz', 'VGZ', ['vgz', 'cooperatie vgz']),
  brand('menzis', 'Menzis', ['menzis']),
  brand('dsw', 'DSW', ['dsw']),
  brand('ohra', 'OHRA', ['ohra']),
  brand('fbto', 'FBTO', ['fbto']),
  brand('interpolis', 'Interpolis', ['interpolis']),
  brand('a.s.r.', 'a.s.r.', ['a.s.r.', 'a.s.r', 'asr', 'asr verzekeringen']),
  brand('anwb verzekeringen', 'ANWB Verzekeringen', ['anwb verzekeringen', 'anwb verzekeren']),
  brand('anwb', 'ANWB', ['anwb']),
  brand('centraal beheer', 'Centraal Beheer', ['centraal beheer']),
  brand('unive', 'Univé', ['unive']),
  // Sport
  brand('basic-fit', 'Basic-Fit', ['basic-fit', 'basic fit', 'basicfit'], S),
  brand('sportcity', 'SportCity', ['sportcity', 'sport city']),
  brand('anytime fitness', 'Anytime Fitness', ['anytime fitness']),
  // Banks and payments
  brand('rabobank', 'Rabobank', ['rabobank', 'rabobank nederland', 'rabo']),
  brand('tikkie', 'Tikkie', ['tikkie', 'aab inz tikkie']),
  brand('geldmaat', 'Geldmaat', ['geldmaat']),
];

interface PhraseEntry { phrase: string; brand: Brand }

/** All phrases, longest first, so 'ah to go' wins over 'ah' and 'vodafone ziggo' over 'vodafone'. */
const PHRASES: PhraseEntry[] = BRANDS
  .flatMap((b) => b.phrases.map((phrase) => ({ phrase, brand: b })))
  .sort((a, b) => b.phrase.length - a.phrase.length || (a.phrase < b.phrase ? -1 : 1));

const SEARCH_PHRASES: Array<PhraseEntry & { re: RegExp }> = PHRASES
  .filter((p) => p.brand.searchable && p.phrase.length >= 4)
  .map((p) => ({ ...p, re: new RegExp(`(?:^|[^a-z0-9])${escapeRegex(p.phrase)}(?:[^a-z0-9]|$)`) }));

const BRAND_BY_KEY = new Map(BRANDS.map((b) => [b.key, b]));

// ---------- payment service providers ----------

interface Psp { key: string; display: string; re: RegExp }

/** Intermediaries that collect payments for many shops. The real shop is usually in the description. */
const PSPS: Psp[] = [
  { key: 'mollie', display: 'Mollie', re: /\bmollie\b/ },
  { key: 'adyen', display: 'Adyen', re: /\badyen\b/ },
  { key: 'buckaroo', display: 'Buckaroo', re: /\bbuckaroo\b/ },
  { key: 'paypal', display: 'PayPal', re: /\bpaypal\b/ },
  { key: 'stripe', display: 'Stripe', re: /\bstripe\b/ },
  { key: 'pay.nl', display: 'Pay.nl', re: /\bpay\.?nl\b/ },
  { key: 'multisafepay', display: 'MultiSafepay', re: /\bmulti ?safe ?pay\b/ },
  { key: 'cm.com', display: 'CM.com', re: /\bcm(?:\.com| payments)\b/ },
  { key: 'klarna', display: 'Klarna', re: /\bklarna\b/ },
  { key: 'riverty', display: 'Riverty', re: /\b(?:riverty|afterpay)\b/ },
  { key: 'worldline', display: 'Worldline', re: /\b(?:worldline|ingenico|ogone)\b/ },
  { key: 'online payment platform', display: 'Online Payment Platform', re: /\bonline payment platform\b/ },
  { key: 'icepay', display: 'ICEPAY', re: /\bicepay\b/ },
  { key: 'sisow', display: 'Sisow', re: /\bsisow\b/ },
  { key: 'payvision', display: 'Payvision', re: /\bpayvision\b/ },
  { key: 'digiwallet', display: 'Digiwallet', re: /\b(?:digiwallet|targetpay)\b/ },
  // Card terminal providers appear on their own when the shop name is missing.
  { key: 'ccv', display: 'CCV', re: /^ccv$/ },
  { key: 'sumup', display: 'SumUp', re: /^sumup$/ },
  { key: 'zettle', display: 'Zettle', re: /^i?zettle$/ },
];

/** Merchant keys of intermediaries: Tikkie requests also all share one IBAN and name. */
const PSP_KEYS = new Set([...PSPS.map((p) => p.key), 'tikkie']);

/** Words that make up PSP legal names and generic order texts; never part of a shop name. */
const PSP_NOISE = new Set([
  'stichting', 'derdengelden', 'payments', 'payment', 'europe', 'et', 'cie', 'via', 'mollie', 'adyen', 'buckaroo',
  'paypal', 'stripe', 'pay.nl', 'paynl', 'multisafepay', 'klarna', 'riverty', 'afterpay', 'worldline', 'ingenico', 'ogone',
  'bestelling', 'bestelnummer', 'bestelnr', 'order', 'ordernr', 'ordernummer', 'betaling', 'betaal', 'betaalverzoek',
  'aankoop', 'factuur', 'factuurnummer', 'factuurnr', 'invoice', 'ref', 'referentie', 'reference', 'kenmerk',
  'klantnummer', 'klantnr', 'klant', 'transactie', 'transaction', 'id', 'nr', 'no', 'nummer', 'voor', 'bij', 'van',
  'aan', 'met', 'de', 'het', 'een', 'en', 'uw', 'your', 'purchase', 'webshop', 'online', 'www', 'http', 'https',
  'terugbetaling', 'retour', 'refund', 'termijn', 'incasso', 'eur', 'euro', 'nl', 'datum', 'date', 'omschrijving',
  'description', 'ideal', 'sepa', 'europa', 'pp', 'ecom', 'webwinkel', 'winkel', 'shop',
]);

// ---------- cleanup vocabularies ----------

const LEGAL_SUFFIXES = new Set([
  'b.v.', 'b.v', 'bv', 'n.v.', 'n.v', 'nv', 'v.o.f.', 'v.o.f', 'vof', 'c.v.', 'cv', 'ltd', 'ltd.', 'limited', 'gmbh',
  's.a.', 's.a', 'sa', 's.a.r.l.', 's.a.r.l', 'sarl', 's.c.a.', 's.c.a', 'sca', 'cie', 'inc', 'inc.', 'llc', 'ab', 'plc',
  'se', 'oy', 'aps', 'a/s', 'bvba', 'sprl', 'srl', 'spa', 's.p.a.', 'ag', 'kg', 'corp', 'corp.', 'co', 'co.',
]);

/** Trailing words that describe the company or the branch rather than name it. */
const TRAILING_NOISE = new Set([
  'centrum', 'cs', 'centraal', 'station', 'noord', 'zuid', 'oost', 'west', 'zuidoost', 'noordoost', 'zuidwest',
  'noordwest', 'binnenstad', 'airport', 'nederland', 'netherlands', 'holland', 'benelux',
  'europe', 'international', 'holding', 'group', 'groep', 'nl', 'nld', 'bel', 'deu', 'fra', 'gbr', 'usa', 'irl',
  'lux', 'esp', 'ita', 'aut', 'che', 'dnk', 'swe', 'nor', 'prt', 'pol', 'grc', 'cze', 'hun', 'hrv', 'tur',
]);

/** Common Dutch (and a few nearby foreign) place names, in match form. */
const CITIES = new Set([
  'amsterdam', 'rotterdam', 'den haag', 's-gravenhage', 'gravenhage', 'utrecht', 'eindhoven', 'groningen', 'tilburg',
  'almere', 'breda', 'nijmegen', 'apeldoorn', 'haarlem', 'arnhem', 'enschede', 'amersfoort', 'zaanstad', 'zaandam',
  'den bosch', 's-hertogenbosch', 'hertogenbosch', 'hoofddorp', 'zwolle', 'zoetermeer', 'leiden', 'maastricht',
  'dordrecht', 'ede', 'alphen aan den rijn', 'alphen a d rijn', 'alkmaar', 'emmen', 'delft', 'venlo', 'deventer',
  'sittard', 'helmond', 'oss', 'hilversum', 'heerlen', 'amstelveen', 'spijkenisse', 'hengelo', 'purmerend',
  'roosendaal', 'schiedam', 'lelystad', 'leeuwarden', 'vlaardingen', 'gouda', 'almelo', 'hoorn', 'ijmuiden', 'assen',
  'capelle aan den ijssel', 'capelle a d ijssel', 'veenendaal', 'katwijk', 'zeist', 'nieuwegein', 'houten', 'woerden',
  'bussum', 'huizen', 'weert', 'roermond', 'kampen', 'harderwijk', 'barneveld', 'doetinchem', 'zutphen', 'middelburg',
  'vlissingen', 'goes', 'terneuzen', 'bergen op zoom', 'den helder', 'heerhugowaard', 'hellevoetsluis', 'rijswijk',
  'voorburg', 'leidschendam', 'wassenaar', 'noordwijk', 'lisse', 'hillegom', 'uithoorn', 'diemen', 'badhoevedorp',
  'schiphol', 'ijsselstein', 'maarssen', 'bilthoven', 'de bilt', 'soest', 'baarn', 'naarden', 'weesp', 'bunnik',
  'wijk bij duurstede', 'culemborg', 'tiel', 'veghel', 'uden', 'boxtel', 'waalwijk', 'oosterhout', 'etten-leur',
  'veldhoven', 'valkenswaard', 'geldrop', 'nuenen', 'sneek', 'drachten', 'heerenveen', 'harlingen', 'meppel',
  'hoogeveen', 'coevorden', 'steenwijk', 'winterswijk', 'wageningen', 'oosterbeek', 'zevenaar', 'duiven', 'wijchen',
  'cuijk', 'boxmeer', 'venray', 'kerkrade', 'landgraaf', 'brunssum', 'geleen', 'valkenburg', 'zaltbommel',
  'gorinchem', 'papendrecht', 'sliedrecht', 'zwijndrecht', 'ridderkerk', 'barendrecht', 'krimpen aan den ijssel',
  'maassluis', 'naaldwijk', 'monster', 'pijnacker', 'nootdorp', 'berkel en rodenrijs', 'bleiswijk', 'waddinxveen',
  'bodegraven', 'nieuwkoop', 'aalsmeer', 'heemstede', 'bloemendaal', 'zandvoort', 'beverwijk', 'heemskerk',
  'castricum', 'heiloo', 'bergen', 'schagen', 'enkhuizen', 'medemblik', 'volendam', 'edam', 'monnickendam',
  'krommenie', 'wormerveer', 'oostzaan', 'landsmeer', 'abcoude', 'mijdrecht', 'vinkeveen', 'breukelen', 'loenen',
  'vianen', 'leerdam', 'oudewater', 'montfoort', 'de meern', 'vleuten', 'driebergen', 'doorn', 'leusden', 'nijkerk',
  'putten', 'ermelo', 'elburg', 'epe', 'heerde', 'hattem', 'dronten', 'emmeloord', 'urk', 'hardenberg', 'ommen',
  'raalte', 'rijssen', 'holten', 'nijverdal', 'oldenzaal', 'haaksbergen', 'losser', 'borne', 'delden', 'goor',
  'lochem', 'borculo', 'eibergen', 'groenlo', 'aalten', 'ulft', 'didam', 'velp', 'rheden', 'dieren', 'elst',
  'bemmel', 'huissen', 'malden', 'groesbeek', 'druten', 'beuningen', 'gennep', 'horst', 'panningen', 'tegelen',
  'reuver', 'echt', 'stein', 'meerssen', 'gulpen', 'vaals', 'eijsden', 'hoensbroek', 'nuth', 'beek', 'best',
  'son', 'oirschot', 'eersel', 'bergeijk', 'budel', 'someren', 'asten', 'deurne', 'gemert', 'boekel', 'schijndel',
  'rosmalen', 'vught', 'drunen', 'heusden', 'kaatsheuvel', 'dongen', 'gilze', 'rijen', 'made', 'zevenbergen',
  'halsteren', 'steenbergen', 'tholen', 'zierikzee', 'hulst', 'oostburg', 'domburg', 'zoutelande', 'kapelle',
  'dokkum', 'franeker', 'bolsward', 'joure', 'lemmer', 'wolvega', 'gorredijk', 'stadskanaal', 'veendam',
  'winschoten', 'hoogezand', 'delfzijl', 'appingedam', 'haren', 'roden', 'leek', 'zuidhorn', 'beilen', 'zuidlaren',
  'brussel', 'bruxelles', 'antwerpen', 'gent', 'brugge', 'leuven', 'luik', 'liege', 'keulen', 'koln', 'dusseldorf',
  'aachen', 'berlin', 'london', 'paris', 'dublin', 'luxembourg',
]);

/** Words that, right before a city, mean the city is part of the name ('Gemeente Utrecht', 'Hotel Amsterdam'). */
const CITY_KEEPERS = new Set([
  'gemeente', 'gem', 'gem.', 'waterschap', 'provincie', 'universiteit', 'hogeschool', 'ziekenhuis', 'stadsdeel',
  'bibliotheek', 'museum', 'theater', 'schouwburg', 'stadsschouwburg', 'dierentuin', 'zoo', 'hotel', 'camping',
  'kerk', 'parochie', 'fc', 'vv', 'sv', 'hc', 'mhc', 'tennisclub', 'hockeyclub', 'voetbalclub', 'sportclub',
  'golfclub', 'waterbedrijf', 'stadsbank', 'parkeerbedrijf', 'hoogheemraadschap', 'veiligheidsregio', 'omgevingsdienst',
  'belastingen', 'studentenvereniging', 'rotary', 'lions', 'avans', 'politie', 'brandweer', 'ggd', 'sportfondsenbad',
]);

const PARTICLES = new Set(['van', 'de', 'den', 'der', 'het', 't', "'t", 'aan', 'op', 'in', 'te', 'ten', 'ter', 'bij', 'uit', 'voor', 'en', 'a', 'd']);

const LOWER_IN_TITLE = new Set(['de', 'van', 'der', 'den', 'het', 'en', 'op', 'aan', 'in', 'te', 'ten', 'ter', "'t", 'bij', 'tot', 'uit', 'voor', 'of']);

/** Always written in capitals in a display name. */
const ACRONYMS = new Set([
  'ah', 'ns', 'kpn', 'anwb', 'hema', 'ikea', 'bp', 'gvb', 'ret', 'htm', 'ebs', 'cz', 'vgz', 'dsw', 'ohra', 'fbto', 'pwn',
  'wmd', 'wml', 'kfc', 'abn', 'amro', 'ing', 'asn', 'sns', 'uwv', 'svb', 'duo', 'cjib', 'rdw', 'cbr', 'klm', 'tui', 'bsgw',
  'gbt', 'svhw', 'bghu', 'mkb', 'knvb', 'nos', 'vpro', 'ggd', 'vvv', 'febo', 'ccv', 'xl',
]);

/** Kept in lower case ('bol.com'). */
const LOWER_WORDS = new Set(['bol.com', 'hollandsnieuwe']);

const GENERIC_COUNTERPARTIES = new Set(['notprovided', 'not provided', 'onbekend', 'unknown', 'n/a', 'na', 'nvt', 'n.v.t.', '-', 'none']);

// ---------- helpers ----------

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Canonical comparison form: lowercase, accents removed, apostrophes dropped, separators turned into spaces.
 * Keeps '&', '.', '-' and '+' because they are part of names ('h&m', 'bol.com', 't-mobile', 'disney+').
 */
export function matchForm(s: string): string {
  return stripAccents(s)
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9&.\-+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.\-&+]+|[\s.\-&+]+$/g, '')
    .trim();
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function brandForForm(form: string): Brand | null {
  if (!form) return null;
  for (const { phrase, brand: b } of PHRASES) {
    if (form === phrase) return b;
    if (!b.exact && form.startsWith(phrase + ' ')) return b;
  }
  return null;
}

function pspForForm(form: string): Psp | null {
  for (const p of PSPS) if (p.re.test(form)) return p;
  return null;
}

/** True when a merchant key belongs to a payment provider (shop unknown). Learning must not use such keys. */
export function isPspKey(key: string | null | undefined): boolean {
  return !!key && PSP_KEYS.has(key);
}

/** True when a counterparty name is a payment intermediary (its IBAN and creditor id are shared by many shops). */
export function isPspName(name: string | null | undefined): boolean {
  if (!name) return false;
  const star = /^\s*([a-z][a-z0-9.]{0,14})\s*_?\s*\*/i.exec(name);
  if (star) return false; // 'PAYPAL *SPOTIFY' names the shop
  return pspForForm(matchForm(name)) !== null;
}

// ---------- name cleanup ----------

/** Rabobank card payment markers and similar 'this came from a payment terminal' noise. */
const CARD_PREFIX = /^(?:bea|gea|betaalautomaat|geldautomaat|bet\.? ?automaat)\b[\s,:.]*/i;
const WALLETS = /\b(?:apple|google|samsung|garmin|fitbit|swatch)\s*pay\b|\b(?:betaalpas|contactloos|nfc)\b/gi;
/** Everything from the card/terminal number on: ',PAS123 NR:ABC123 ...', ' TERM 12345', ' pasnr. 012'. */
const CARD_TAIL = /(?:,|\s)\s*(?:pas\s?\d{2,}|pasnr\.?|nr[:.]|term(?:inal)?\b[:.\s]*[a-z]*\d+|transactie[:\s]).*$/i;
const STAR_PREFIX = /^([a-z][a-z0-9.]{0,14})\s*_?\s*\*\s*(.*)$/i;
const DATE_RE = /\b\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}\b/g;
const TIME_RE = /\/?\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
/** Terminal providers whose prefix never names the shop. */
const TERMINAL_PREFIXES = new Set(['ccv', 'sumup', 'zettle', 'izettle', 'iz', 'sq', 'square', 'mypos', 'pay.nl', 'paynl', 'msp']);

interface Token { orig: string; form: string }

function tokens(s: string): Token[] {
  return s.split(' ').filter(Boolean).map((orig) => ({ orig, form: matchForm(orig) })).filter((t) => t.form !== '' || t.orig === '&');
}

/** A store/branch number: '1234', '012', '#123', 'nr.123', 'filiaal 12' is handled by the caller. */
function isStoreNumber(form: string): boolean {
  return /^(?:#|nr\.?|no\.?|fil\.?)?\d{2,}$/.test(form);
}

/**
 * A reference/code-like token such as 'E0300ABCD', '1Z23AB45' or 'P123456' (but not '123inkt' or 'tele2'):
 * all digits, three or more letter/digit runs, or a letter run followed by 4+ digits.
 */
function isCodeLike(form: string): boolean {
  const f = form.replace(/[.\-]/g, '');
  if (/^\d+$/.test(f)) return true;
  if (!/^[a-z0-9]+$/.test(f)) return false;
  const runs = f.match(/[a-z]+|\d+/g) ?? [];
  return runs.length >= 3 || (runs.length === 2 && /^[a-z]+\d{4,}$/.test(f));
}

/**
 * Strips terminal noise, store numbers, dates/times, trailing cities, branch words and legal suffixes.
 * Returns the cleaned name in its original casing ('' when nothing meaningful remains).
 */
export function cleanMerchantName(input: string): string {
  let s = collapse(input.normalize('NFKC'));
  if (!s) return '';

  // 'NS GROEP IZ NS REIZIGERS': the party after 'in zake' is the actual merchant.
  const iz = /\s(?:iz|inz|i\.z\.|inzake)\s+/i.exec(s);
  if (iz && iz.index > 0 && s.length > iz.index + iz[0].length) s = s.slice(iz.index + iz[0].length);

  s = s.replace(CARD_PREFIX, '');
  s = collapse(s.replace(WALLETS, ' '));
  s = s.replace(/^[,.:;\s]+/, '');
  s = collapse(s.replace(CARD_TAIL, ''));

  // 'CCV*BAKKERIJ', 'SumUp *Koffiebar', 'ZETTLE_*Markt', 'PAYPAL *SPOTIFY', 'Google *YouTube'
  let prefix: string | null = null;
  const star = STAR_PREFIX.exec(s);
  if (star) {
    prefix = star[1];
    s = star[2];
  }

  s = s.replace(DATE_RE, ' ').replace(TIME_RE, ' ').replace(/\bet\s+cie\b/gi, ' ');
  // 'ALBERT HEIJN1234' -> 'ALBERT HEIJN 1234'
  s = collapse(s.replace(/([a-z])(\d{4,})(?=\s|$)/gi, '$1 $2'));

  let toks = tokens(s);
  // Leading 'Stichting' is an organisation form, not part of the name.
  if (toks.length > 1 && toks[0].form === 'stichting') toks = toks.slice(1);

  // Cut at the first store number; whatever follows is a branch city or terminal data.
  for (let i = 1; i < toks.length; i++) {
    const f = toks[i].form;
    if (isStoreNumber(f) || ((f === 'filiaal' || f === 'fil') && i + 1 < toks.length && /^\d+$/.test(toks[i + 1].form))) {
      toks = toks.slice(0, i);
      break;
    }
  }
  // A lone leading code ('E0300ABCD' after 'MSFT *') is not a name.
  if (toks.length > 0 && toks.every((t) => isCodeLike(t.form))) toks = [];

  // Peel trailing noise until nothing changes: legal suffixes, branch words, country codes, cities.
  let changed = true;
  while (changed && toks.length > 1) {
    changed = false;
    const last = toks[toks.length - 1].form;
    if (LEGAL_SUFFIXES.has(last) || TRAILING_NOISE.has(last) || last === '&' || last === '-' || /^[.\-/,]+$/.test(last)) {
      toks.pop();
      changed = true;
      continue;
    }
    for (let k = Math.min(4, toks.length - 1); k >= 1; k--) {
      const cand = toks.slice(toks.length - k).map((t) => t.form).join(' ');
      if (!CITIES.has(cand)) continue;
      const before = toks[toks.length - k - 1].form;
      if (PARTICLES.has(before) || CITY_KEEPERS.has(before)) break;
      toks = toks.slice(0, toks.length - k);
      changed = true;
      break;
    }
  }
  if (toks.length === 1 && LEGAL_SUFFIXES.has(toks[0].form)) toks = [];

  let out = toks.map((t) => t.orig).join(' ').replace(/^[\s,.;:*_\-/]+|[\s,;:*_\-/]+$/g, '');
  if (!matchForm(out) && prefix && !TERMINAL_PREFIXES.has(prefix.toLowerCase())) out = prefix;
  return matchForm(out) ? out : '';
}

/** Does the description itself look like a card / terminal payment line (no counterparty given)? */
function looksLikeCardPayment(desc: string): boolean {
  return (
    /^(?:bea|gea)\b/i.test(desc) ||
    /\b(?:apple|google|samsung) pay\b/i.test(desc) ||
    /,\s*pas\s?\d{2,}/i.test(desc) ||
    STAR_PREFIX.test(desc)
  );
}

/** Rabobank credit card fixed-width merchant line: name(25) city(13) country(3) [wallet]. */
function fixedWidthMerchant(desc: string): string | null {
  const s = desc.replace(/\s+$/, '');
  if (s.length < 41) return null;
  if (!/^[A-Z]{3}$/.test(s.slice(38, 41))) return null;
  const rest = s.slice(41);
  if (rest && !/^\s+\S/.test(rest)) return null;
  const name = s.slice(0, 25).trim();
  return name || null;
}

/** For a PSP payment: find the real shop in the description ('Bestelling 123 Coolblue' -> Coolblue). */
function shopFromDescription(desc: string, psp: Psp): { brand: Brand } | { name: string } | null {
  const form = matchForm(desc);
  if (!form) return null;
  let best: { brand: Brand; pos: number; len: number } | null = null;
  for (const p of SEARCH_PHRASES) {
    const m = p.re.exec(form);
    if (!m) continue;
    const pos = m.index;
    if (!best || p.phrase.length > best.len || (p.phrase.length === best.len && pos < best.pos)) {
      best = { brand: p.brand, pos, len: p.phrase.length };
    }
  }
  if (best) return { brand: best.brand };

  // Generic: drop ids, amounts and order words; what remains (1-4 words) is probably the shop.
  const pspWords = new Set(psp.key.split(/[ .]/));
  const words = desc
    .split(/[\s,;:|*()"/]+/)
    .filter(Boolean)
    .filter((w) => {
      const f = matchForm(w);
      if (!f || f.length < 2 || /\d/.test(f)) return false;
      if (PSP_NOISE.has(f) || pspWords.has(f) || LEGAL_SUFFIXES.has(f) || TRAILING_NOISE.has(f)) return false;
      return !pspForForm(f);
    });
  if (words.length === 0 || words.length > 4) return null;
  const name = cleanMerchantName(words.join(' '));
  return matchForm(name).length >= 3 ? { name } : null;
}

// ---------- display ----------

function capitalize(word: string): string {
  // 'basic-fit' -> 'Basic-Fit', "'s-hertogenbosch" -> "'s-Hertogenbosch"
  return word
    .split('-')
    .map((part) => {
      const i = part.search(/\p{L}/u);
      if (i < 0 || /^\d/.test(part)) return part.toLowerCase(); // '123inkt.nl'
      if (part.startsWith("'s")) return part;
      return part.slice(0, i) + part.charAt(i).toUpperCase() + part.slice(i + 1).toLowerCase();
    })
    .join('-');
}

/** Nice display name. Mixed-case input is kept as written; all-caps or all-lowercase input is title-cased. */
export function displayName(name: string): string {
  const s = collapse(name);
  if (!s) return '';
  const hasUpper = /\p{Lu}/u.test(s);
  const hasLower = /\p{Ll}/u.test(s);
  if (hasUpper && hasLower) return s.charAt(0).toUpperCase() + s.slice(1);
  return s
    .split(' ')
    .map((w, i) => {
      const f = w.toLowerCase();
      const plain = matchForm(w);
      if (LOWER_WORDS.has(plain)) return plain;
      if (ACRONYMS.has(plain)) return w.toUpperCase();
      if (i > 0 && LOWER_IN_TITLE.has(f)) return f;
      return capitalize(w);
    })
    .join(' ');
}

function fromBrand(b: Brand): MerchantResult {
  return { merchantKey: b.key, payee: b.display };
}

function fromName(name: string): MerchantResult | null {
  const form = matchForm(name);
  if (!form) return null;
  const b = brandForForm(form);
  if (b) return fromBrand(b);
  return { merchantKey: form, payee: displayName(name) };
}

/** 'Coolblue B.V. via Stichting Mollie Payments' -> 'Coolblue B.V.' (the shop named before the intermediary). */
function shopBeforeVia(cp: string): string | null {
  const m = /^(.+?)\s+via\s+(.+)$/i.exec(cp);
  if (!m || !pspForForm(matchForm(m[2])) || pspForForm(matchForm(m[1]))) return null;
  return m[1];
}

function fallbackPayee(cp: string, desc: string): string {
  const s = cp || desc;
  return s.length > 100 ? s.slice(0, 100).trim() : s;
}

// ---------- main ----------

/**
 * Normalise a transaction's merchant. Pure and deterministic.
 * Prefers the counterparty name; falls back to the description when it looks like a card payment.
 * For payment intermediaries (Mollie, PayPal, Adyen, ...) the shop is taken from the description when possible.
 */
/** Rabo Betaalverzoek / Tikkie rows carry the real person in the description: 'NL71RABO0123456789:J. Jansen:Etentje'. */
const PAYMENT_REQUEST_RE = /^(rabo betaalverzoek|tikkie|aab inz tikkie)$/i;
const PAYMENT_REQUEST_DESC = /^[A-Z]{2}\d{2}[A-Z0-9]{4,30}:([^:]{2,70}):/;

export function normalizeMerchant(input: MerchantInput): MerchantResult {
  const desc = collapse(input.description ?? '');
  let cp = collapse(input.counterpartyName ?? '');
  if (PAYMENT_REQUEST_RE.test(cp)) {
    const m = PAYMENT_REQUEST_DESC.exec(desc);
    if (m) {
      const person = collapse(m[1]);
      return { merchantKey: person.toLowerCase(), payee: person };
    }
  }
  if (GENERIC_COUNTERPARTIES.has(cp.toLowerCase())) cp = '';

  let source: string | null = null;
  if (cp) source = cp;
  else if (desc) source = fixedWidthMerchant(desc) ?? (looksLikeCardPayment(desc) ? desc : null);

  if (!source) {
    const code = (input.bankCode ?? '').toLowerCase();
    if (code === 'ga' || code === 'gb') return { merchantKey: 'geldopname', payee: 'Geldopname' };
    return { merchantKey: null, payee: fallbackPayee(cp, desc) };
  }

  // Payment intermediaries: the shop is named before 'via', or somewhere in the description.
  const via = shopBeforeVia(source);
  if (via) source = via;
  const psp = via ? null : pspForForm(matchForm(source));
  if (psp && !STAR_PREFIX.test(source)) {
    const shop = shopFromDescription(desc, psp);
    if (shop && 'brand' in shop) return fromBrand(shop.brand);
    if (shop) {
      const r = fromName(shop.name);
      if (r) return r;
    }
    return { merchantKey: psp.key, payee: psp.display };
  }

  const cleaned = cleanMerchantName(source);
  const cleanedForm = matchForm(cleaned);
  // The provider prefix in 'PAYPAL *SPOTIFY' is a PSP too; with an unusable remainder, fall back to it.
  if (!cleanedForm) {
    const star = STAR_PREFIX.exec(source);
    const p = star ? pspForForm(matchForm(star[1])) : null;
    if (p) return { merchantKey: p.key, payee: p.display };
    return { merchantKey: null, payee: fallbackPayee(cp, desc) };
  }
  return fromName(cleaned) ?? { merchantKey: null, payee: fallbackPayee(cp, desc) };
}

/** Display name for a known merchant key (used when a rule or report only has the key). */
export function brandDisplay(key: string): string | null {
  return BRAND_BY_KEY.get(key)?.display ?? null;
}
