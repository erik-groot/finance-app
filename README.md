# Finance App

Een persoonlijke financiën-app die thuis op je eigen Mac mini draait. Al je Rabobank-rekeningen op één plek: wat je hebt, wat er binnenkomt, waar het naartoe gaat en hoe je vermogen zich ontwikkelt. Je opent hem als app op je iPhone of in de browser op je MacBook, alleen via je eigen Tailscale-netwerk. Je gegevens gaan niet naar een cloud.

## Wat kan het?

- **Overzicht**: je vermogen en het verloop daarvan, inkomsten en uitgaven deze maand, uitgaven per categorie, de laatste transacties en waarschuwingen (bijvoorbeeld: bankkoppeling verloopt bijna, creditcard-export is oud).
- **Transacties**: zoeken, filteren en categoriseren. Zet je "Onthoud" aan, dan maakt de app een regel voor nieuwe transacties van die tegenpartij; met "Ook vergelijkbare" zie je eerst welke bestaande transacties mee veranderen en vink je per stuk aan wat klopt. Eigen regels zijn ook mogelijk.
- **Rapporten**: per maand, per categorie, vermogen in de tijd, grootste ontvangers en vaste lasten en abonnementen (inclusief prijsstijgingen).
- **Budget** (envelopbudget, zoals YNAB): geef elke euro een bestemming in je eigen categorieën. Met doelen per categorie, automatisch toewijzen, geld tussen enveloppen verschuiven (met ongedaan maken), suggesties voor doelen en de leeftijd van je geld. Werking en rekenregels: [docs/BUDGET.md](docs/BUDGET.md).
- **Gesplitste transacties**: verdeel één afschrijving over meerdere categorieën, en laat de app die verdeling onthouden voor de volgende keer. Zie [docs/SPLITS.md](docs/SPLITS.md).
- **Rekeningen**: betaalrekening, spaarrekening, creditcard, beleggingsrekening, contant geld en leningen. Saldi worden berekend of handmatig ingevuld.
- **Automatische bankkoppeling** voor je Rabobank-betaalrekening via Enable Banking (PSD2): drie keer per dag, plus een knop "Nu verversen".
- **Importeren** van Rabobank-exports (betaal- en spaarrekening, creditcard, beleggen) en CAMT.053. Hetzelfde bestand twee keer importeren is geen probleem: dubbele transacties worden herkend.
- **Beleggingen**: posities per fonds, dagelijkse koersen (Euronext, en voor niet-genoteerde fondsen de dagwaarde via FT Markets) en handmatige waarderingen. Heb je wereldwijde indexfondsen (wereld, opkomende markten, small caps), dan zie je je verdeling naast het marktgewicht en rekent de app uit hoeveel je van elk fonds bijkoopt om weer op koers te komen, zonder te verkopen.
- **Backups**: elke nacht automatisch, plus een export van al je transacties als CSV (opent in Excel en Numbers).

## Snel starten

Je hebt nodig: een Mac (Apple silicon), [Node.js 26 of nieuwer](https://nodejs.org) (`brew install node`) en de [Tailscale-app](https://tailscale.com/download).

```sh
git clone <deze repository> finance-app
cd finance-app
npm install
cp .env.example .env      # pas aan, zie hieronder
npm run build
npm start                 # draait nu op http://127.0.0.1:4500
```

Lokaal in de browser testen zonder Tailscale? Zet dan tijdelijk `DEV_NO_AUTH=1` in `.env`. Zet het daarna weer op `0`.

**Blijvend laten draaien** (start automatisch na inloggen, herstart bij een crash):

```sh
scripts/deploy.sh              # bouwt, kopieert naar ~/Services/finance-app en installeert de LaunchAgent daar
scripts/serve-tailscale.sh     # maakt de app bereikbaar op https://<jouw-mac>.<tailnet>.ts.net:8445
```

**Waar de app draait:** deze map (de checkout) is alleen de broncode. `scripts/deploy.sh` kopieert de app naar `~/Services/finance-app`, buiten Bureaublad/Documenten (daar mag een achtergrondservice van macOS niet lezen). De instellingen (`~/Services/finance-app/.env`), de database, backups en de bank-sleutel (`~/Services/finance-app/data/`) staan alleen daar. Updaten = opnieuw `scripts/deploy.sh` draaien; je gegevens blijven staan.

Het tweede script toont het adres van je app. Zet dat adres als `PUBLIC_URL` in `~/Services/finance-app/.env` en herstart de app (`launchctl kickstart -k gui/$(id -u)/nl.finance-app`). Alle technische details staan in [docs/SETUP.md](docs/SETUP.md).

## Op je iPhone zetten

1. Installeer de Tailscale-app op je iPhone en log in op hetzelfde tailnet. Zet de VPN aan.
2. Open je app-adres (`https://<jouw-mac>.<tailnet>.ts.net:8445`) in **Safari**.
3. Tik op **Deel** en kies **Zet op beginscherm**.

De app opent nu schermvullend, net als een gewone app. Tailscale moet aan staan om hem te gebruiken. Tip: zet in de Tailscale-app **VPN On Demand** aan, dan staat de verbinding vanzelf aan zodra je de app opent.

## Gegevens importeren (Rabobank)

Ga in de app naar **Importeren** en kies het bestand. De app herkent zelf om welk soort export het gaat en bij welke rekening die hoort. Een nieuwe rekening wordt automatisch aangemaakt.

> De menunamen in Rabo Internetbankieren veranderen af en toe. Heet iets net anders, zoek dan naar "downloaden", "exporteren" of "transactieoverzicht".

### Betaal- en spaarrekening

1. Log in op Rabo Internetbankieren op een computer.
2. Ga naar **Betaalrekeningen** > **Transacties downloaden** (of **Transactieoverzicht op maat**).
3. Kies de rekening(en), het formaat **CSV** en de periode. Je kunt tot 8 jaar terug.
4. Importeer het bestand (`CSV_A_...csv`) in de app.

Je betaalrekening wordt ook automatisch bijgewerkt via de bankkoppeling. Importeer je geschiedenis toch één keer als CSV: zo heb je alles vanaf het begin. Je spaarrekening kan niet via de bankkoppeling. Importeer die af en toe, of vul het saldo handmatig in. Tussendoor schat de app het saldo op basis van je overboekingen.

### Creditcard

Dit kan alleen op een computer:

1. Ga in Rabo Internetbankieren naar **Instellingen** > **Betaalrekeningen** > **Transactieoverzicht** > **Creditcard(s)**.
2. Kies je kaart, het formaat **CSV** en de periode (maximaal 15 maanden).
3. Klik op **Bestand downloaden** en importeer het bestand in de app.

Advies: doe dit één keer per maand. De app waarschuwt als je laatste creditcard-gegevens ouder zijn dan 35 dagen.

De export bevat geen saldo. Leg na de eerste import één keer het **openstaande bedrag** vast bij de creditcardrekening (van je laatste overzicht of uit de Rabo-app); daarna rekent de app zelf door.

### Beleggen

1. Ga in Rabo Internetbankieren naar je **Effectenrekening** > **Rapporten** > **Mutaties en Nota's** > **Mutaties**.
2. Kies als periode **Max** en klik op **Exporteren als .csv**.
3. Importeer het bestand in de app.

Vul daarnaast in de app je posities in (fonds en aantal), of vul de waarde van je beleggingsrekening af en toe handmatig in. De app haalt elke werkdag de koers op: de slotkoers van Euronext, en voor fondsen zonder beursnotering (zoals indexfondsen die je via de bank tegen dagwaarde koopt) de dagwaarde via FT Markets.

### Verdeling en bijkopen

Heeft een beleggingsrekening twee of meer posities, dan staat onder de posities het blok **Verdeling**. Daar zie je per fonds welk deel van je portefeuille het nu is en welk deel het volgens de markt zou moeten zijn. Vul een bedrag in en de app verdeelt het over je fondsen: eerst naar het fonds dat het verst onder zijn doel zit, en nooit naar een fonds dat al te zwaar weegt. Je hoeft dus niets te verkopen. De knop **Precies op doel** vult het kleinste bedrag in waarmee alle fondsen weer exact op hun doel uitkomen.

De marktgewichten komen van [marketcaps.site](https://www.marketcaps.site/), dat ze elke maand afleidt uit de marktkapitalisatie in de factsheets van MSCI. De app haalt ze één keer per werkdag op. Via **Instellen** kies je of je de gewichten van de Northern Trust-fondsen volgt (gecorrigeerd voor de bedrijven die deze fondsen uitsluiten) of die van de kale MSCI-indices, of vul je je eigen percentages in. Daar geef je ook per fonds aan bij welk deel van de markt het hoort. De bekende Northern Trust-fondsen herkent de app zelf.

## Bankkoppeling

De betaalrekening wordt automatisch bijgewerkt via [Enable Banking](https://enablebanking.com), gratis voor persoonlijk gebruik. Eenmalig instellen kost ongeveer een kwartier. Daarna haalt de app drie keer per dag je nieuwe transacties en saldo op, en kun je zelf op **Nu verversen** tikken. Elke 180 dagen vraagt de bank je de koppeling te vernieuwen. De app waarschuwt je twee weken van tevoren.

Stap voor stap: [docs/ENABLE-BANKING.md](docs/ENABLE-BANKING.md).

## Backups

- Elke nacht om 03:30 maakt de app een backup in `data/backups/` (`finance-JJJJ-MM-DD.db`). De laatste 14 worden bewaard.
- Via **Instellingen** > **Gegevens** maak je direct een backup of download je al je transacties als CSV.
- Zet de map `data/` ook in je Time Machine-backup, of kopieer de backups af en toe naar een andere schijf.

Terugzetten staat in [docs/SETUP.md](docs/SETUP.md#backups).

## Privacy

- Al je gegevens staan in één bestand op je Mac mini (`data/finance.db`). Er is geen account, geen cloud en geen tracking.
- De app is alleen bereikbaar via je eigen Tailscale-netwerk. Wie de app gebruikt, wordt herkend aan zijn Tailscale-login. Met `ALLOWED_LOGINS` in `.env` beperk je de toegang tot specifieke accounts.
- De app praat alleen met Enable Banking (om je banktransacties op te halen), met Euronext en FT Markets (om koersen op te halen; daarbij gaan alleen fondscodes mee) en met marketcaps.site (om de marktgewichten op te halen; de app leest alleen de openbare pagina en stuurt niets van jou mee).
- **Deze repository is openbaar.** Zet nooit `.env`, de map `data/` of je `.pem`-sleutel in git. Ze staan in `.gitignore`. Controleer dat zo blijft voordat je iets commit.

## Ontwikkelen

```sh
npm run dev          # server met automatisch herstarten
npm run build:watch  # PWA opnieuw bouwen bij wijzigingen
npm test             # tests (node:test)
npm run check        # typecheck + tests + build
```

Bij elke push naar `main` en bij elke pull request draait GitHub Actions dezelfde controle (typecheck, tests en build op Node 26). Zie [.github/workflows/check.yml](.github/workflows/check.yml).

De opbouw van de code staat in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
