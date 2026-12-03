# Bankkoppeling met Enable Banking instellen

Met deze koppeling haalt de app automatisch de transacties en het saldo van je Rabobank-betaalrekening op. Hij loopt via [Enable Banking](https://enablebanking.com), een erkende partij voor PSD2-bankkoppelingen. Voor persoonlijk gebruik is die gratis ("restricted mode": je kunt alleen je eigen, vooraf gekoppelde rekeningen gebruiken).

Reken op ongeveer een kwartier. Je hebt nodig:

- de app draaiend en bereikbaar via Tailscale (zie [SETUP.md](SETUP.md));
- je app-adres, bijvoorbeeld `https://mac-mini.tail1234.ts.net:8445`. Dit staat als `PUBLIC_URL` in `~/Services/finance-app/.env`. Weet je het niet meer? Draai `scripts/serve-tailscale.sh`, dan wordt het getoond;
- je telefoon met de Rabo App, om in te loggen en te bevestigen.

## 1. Account aanmaken

1. Ga naar [enablebanking.com](https://enablebanking.com) en kies **Sign up** (of **Control Panel**).
2. Vul je e-mailadres in. Je krijgt een inloglink per mail; er is geen wachtwoord.
3. Je komt in het **Control Panel**.

## 2. Applicatie registreren

1. Ga naar **API applications** en kies **Add application**.
2. Vul in:
   - **Environment**: `Production` (niet Sandbox; dat is alleen voor testbanken).
   - **Application name**: `Finance App`
   - **Description**: bijvoorbeeld `Persoonlijke financiën-app voor eigen gebruik`.
   - **Privacy policy URL** en **Terms of service URL**: je app-adres (`PUBLIC_URL`). In restricted mode wordt dit niet gecontroleerd.
   - **Data protection email**: je eigen e-mailadres.
   - **Allowed redirect URLs**: je app-adres met `/eb/callback` erachter, **precies** zo, inclusief `https://` en het poortnummer. Bijvoorbeeld:
     ```
     https://mac-mini.tail1234.ts.net:8445/eb/callback
     ```
3. Kies ervoor de sleutel **in de browser te genereren**. Je browser downloadt een `.pem`-bestand: dat is je privésleutel. Enable Banking bewaart hem niet, dus raak hem niet kwijt.
4. Zet de sleutel in de run-map van de app (niet in de checkout) en beveilig hem:
   ```sh
   mv ~/Downloads/<gedownload-bestand>.pem ~/Services/finance-app/data/enablebanking.pem
   chmod 600 ~/Services/finance-app/data/enablebanking.pem
   ```
   Doe deze stap op de Mac mini (of AirDrop het bestand ernaartoe als je de sleutel op je iPhone of MacBook hebt gegenereerd). De sleutel komt zo nooit in git.
5. Noteer de **Application ID** (een lange code met streepjes) die bij je applicatie staat.

## 3. Applicatie activeren door je rekening te koppelen

In restricted mode werkt de applicatie alleen voor rekeningen die je zelf in het Control Panel hebt gekoppeld.

1. Kies bij je applicatie **Activate by linking accounts**.
2. Kies **Nederland** en **Rabobank**.
3. Je gaat naar de Rabobank. Log in en bevestig met de Rabo App.
4. Selecteer je betaalrekening(en) en geef toestemming.

Daarna staat de applicatie op actief.

## 4. De app instellen

1. Zet de Application ID in `~/Services/finance-app/.env`:
   ```sh
   ENABLE_BANKING_APP_ID=<jouw application id>
   ENABLE_BANKING_KEY_PATH=./data/enablebanking.pem
   PUBLIC_URL=https://mac-mini.tail1234.ts.net:8445
   ```
2. Herstart de app:
   ```sh
   launchctl kickstart -k gui/$(id -u)/nl.finance-app
   ```
3. Kijk in de app bij **Instellingen** > **Bankkoppeling** of alles klopt. Daar staat ook de redirect-URL die de app verwacht. Die moet exact gelijk zijn aan wat je bij stap 2 invulde.

## 5. Rabobank koppelen in de app

Doe dit in **Safari** (op je iPhone of je MacBook), met Tailscale aan, en **niet in de op het beginscherm geïnstalleerde app**. Na het inloggen stuurt de bank je terug naar een webadres. Dat opent in Safari, niet in de geïnstalleerde app, waardoor de koppeling daar niet afgerond wordt.

1. Open je app-adres in Safari en ga naar **Instellingen** > **Bankkoppeling**.
2. Tik op **Koppel Rabobank**.
3. Log in bij de Rabobank en bevestig met de Rabo App. Kies je betaalrekening(en).
4. Je komt terug in de app met de melding dat de koppeling gelukt is. De app haalt meteen je beschikbare geschiedenis op. Dat kan even duren.

Eerder CSV-bestanden van dezelfde rekening geïmporteerd? Geen probleem: transacties die al bestaan worden herkend en niet dubbel opgeslagen.

## Elke 180 dagen vernieuwen

De toestemming bij de bank verloopt na ongeveer 180 dagen. Dat is een regel van PSD2. Twee weken van tevoren toont de app een waarschuwing op het overzicht. Vernieuwen gaat net als koppelen: **Instellingen** > **Bankkoppeling** > **Koppel Rabobank**, in Safari.

## Wat je moet weten

- **Hoe vaak**: automatisch drie keer per dag (standaard om 07:15, 13:15 en 19:15; aan te passen met `SYNC_TIMES` in `.env`). De Rabobank staat maximaal vier automatische opvragingen per dag toe. Daarnaast kun je in de app altijd op **Nu verversen** tikken. Omdat jij er dan zelf bij bent, telt dat niet mee voor die limiet.
- **Alleen de betaalrekening**: spaarrekeningen, creditcards en beleggingen zijn bij de Rabobank niet beschikbaar via PSD2. Die importeer je als CSV (zie de [README](../README.md#gegevens-importeren-rabobank)).
- **Alleen voor persoonlijk gebruik**: de gratis restricted mode is bedoeld voor je eigen rekeningen, niet voor anderen.
- **Ondersteuning**: Enable Banking helpt via een AI-assistent op hun website.

## Koppeling intrekken

Je kunt de toestemming op drie plekken intrekken:

- in de app: **Instellingen** > **Bankkoppeling** > **Ontkoppelen**;
- in de Rabo App: **Instellingen** > **Toegang, veiligheid en privacy** > **Koppelingen en machtigingen**;
- bij Enable Banking: [enablebanking.com/data-sharing-consents](https://enablebanking.com/data-sharing-consents).

Je opgehaalde transacties blijven in de app staan.

## Problemen oplossen

| Melding | Oplossing |
|---|---|
| "De bankkoppeling is nog niet ingesteld" | `ENABLE_BANKING_APP_ID` ontbreekt in `~/Services/finance-app/.env`, of de app is daarna niet herstart. |
| "De privésleutel van Enable Banking is niet gevonden" | Zet het `.pem`-bestand op `~/Services/finance-app/data/enablebanking.pem` (of pas `ENABLE_BANKING_KEY_PATH` aan) en controleer met `ls -l ~/Services/finance-app/data/`. |
| "PUBLIC_URL is niet ingesteld" | Zet `PUBLIC_URL` in `~/Services/finance-app/.env` (zie `scripts/serve-tailscale.sh`) en herstart. |
| De bank meldt dat de redirect-URL niet klopt | De URL in het Control Panel moet precies `PUBLIC_URL` + `/eb/callback` zijn, inclusief `https://` en `:8445`. |
| "Geen toegang" na het inloggen bij de bank | Tailscale stond uit op het apparaat waarmee je koppelde. Zet Tailscale aan en koppel opnieuw. |
| Terug in de app met een foutmelding | Start de koppeling opnieuw vanuit de app. Een koppelpoging is maar kort geldig. |
| "De bank accepteert tijdelijk geen verzoeken meer" | De daglimiet is bereikt. Morgen gaat het vanzelf weer. |
