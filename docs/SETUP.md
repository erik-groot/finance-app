# Technische installatie

Hoe de app op de Mac mini draait, en waarom zo. Voor de korte versie: zie de [README](../README.md#snel-starten).

```
iPhone / MacBook ──(Tailscale, HTTPS :8445)──> tailscale serve ──> Node (127.0.0.1:4500) ──> data/finance.db
```

- **Node** draait de server direct vanuit TypeScript (type stripping). Er zijn geen runtime-dependencies; alleen de PWA wordt gebouwd (`npm run build` → `dist/`).
- **launchd** houdt de server draaiend als LaunchAgent van je gebruiker (`nl.finance-app`).
- **tailscale serve** regelt HTTPS met een geldig certificaat en zet de Tailscale-identiteit van de gebruiker in de request headers. De server luistert alleen op `127.0.0.1`, dus is van buitenaf niet bereikbaar.

## Benodigdheden

- macOS op Apple silicon.
- Node.js 26 of nieuwer via Homebrew: `brew install node`. Het installatiescript gebruikt `/opt/homebrew/bin/node`, of de `node` die in je `PATH` staat. Een ander pad geef je mee met `NODE_BIN=...`.
- De Tailscale-app, ingelogd. In de [admin console](https://login.tailscale.com/admin/dns) moeten **MagicDNS** en **HTTPS Certificates** aan staan.
- Zet in de Tailscale-app **Launch at login** aan.

## Checkout en run-map

macOS beschermt de mappen Bureaublad, Documenten, Downloads en iCloud Drive (privacybescherming, "TCC"). Een achtergrondproces van launchd mag daar zonder toestemming niet lezen. Daarom zijn er twee mappen:

- **De checkout** (bijvoorbeeld op je Bureaublad): hier staat de broncode, hier doe je `git pull` en hier bouw je.
- **De run-map `~/Services/finance-app`**: `scripts/deploy.sh` kopieert daar `server/`, `shared/`, `dist/`, `scripts/` en `package.json` naartoe en installeert de LaunchAgent vanuit die map. Hier staan ook `.env` en `data/` (database, backups, `enablebanking.pem`). Die worden bij een deploy nooit overschreven. Een andere run-map kies je met `DEPLOY_DIR=...`.

`scripts/install-launchd.sh` weigert te draaien vanuit een beschermde map, of als de service al vanuit een andere map draait (met `FORCE=1` kan het toch). Gebruik dus altijd `scripts/deploy.sh` vanuit de checkout.

## Configuratie (`.env`)

Kopieer `.env.example` naar `.env`. Dit bestand staat in `.gitignore`: de repository is openbaar, dus commit het nooit.

| Variabele | Standaard | Betekenis |
|---|---|---|
| `HOST` | `127.0.0.1` | Laat dit op loopback staan. De authenticatie gaat ervan uit dat alleen `tailscale serve` de server bereikt. |
| `PORT` | `4500` | Lokale poort van de server. |
| `PUBLIC_URL` | leeg | Adres van de app op je tailnet, bijvoorbeeld `https://mac-mini.tail1234.ts.net:8445`. Nodig voor de bankkoppeling (redirect-URL = `PUBLIC_URL/eb/callback`). |
| `ALLOWED_LOGINS` | leeg | Kommagescheiden Tailscale-logins die de app mogen gebruiken. Leeg = iedere gebruiker op je tailnet. |
| `DATA_DIR` | `./data` | Database (`finance.db`) en backups (`backups/`). |
| `ENABLE_BANKING_APP_ID` | leeg | Application ID van Enable Banking ([ENABLE-BANKING.md](ENABLE-BANKING.md)). |
| `ENABLE_BANKING_KEY_PATH` | `./data/enablebanking.pem` | Privésleutel (`chmod 600`). |
| `TZ` | `Europe/Amsterdam` | Tijdzone voor "vandaag", maandgrenzen, sync- en backuptijden. De LaunchAgent zet deze ook. |
| `SYNC_TIMES` | `07:15,13:15,19:15` | Tijden voor automatische banksync (maximaal 4 per dag). |
| `DEV_NO_AUTH` | `0` | `1` = verzoeken zonder Tailscale-identiteit toestaan. Alleen voor lokaal ontwikkelen. |

De app leest `~/Services/finance-app/.env` (niet de `.env` in de checkout). Na een wijziging: `launchctl kickstart -k gui/$(id -u)/nl.finance-app`.

## LaunchAgent

`scripts/install-launchd.sh` doet het volgende, en kan veilig opnieuw gedraaid worden:

1. Node zoeken en controleren of het versie 26 of nieuwer is.
2. `npm install` (alleen als `node_modules` ontbreekt) en `npm run build`.
3. `scripts/launchd/nl.finance-app.plist.template` invullen naar `~/Library/LaunchAgents/nl.finance-app.plist` en controleren met `plutil -lint`.
4. De oude service stoppen (`launchctl bootout`), de nieuwe laden (`launchctl bootstrap gui/<uid>`) en starten (`launchctl kickstart -k`).
5. Wachten tot `http://127.0.0.1:$PORT/api/health` antwoordt.

De service start `node --env-file-if-exists=.env server/server.ts` in de app-map, met `RunAtLoad` en `KeepAlive`: hij start bij het inloggen en wordt na een crash binnen 10 seconden herstart.

Handige commando's:

```sh
launchctl print gui/$(id -u)/nl.finance-app          # status, PID, laatste exitcode
launchctl kickstart -k gui/$(id -u)/nl.finance-app   # herstarten
tail -f ~/Library/Logs/finance-app/finance-app.log   # log
tail -f ~/Library/Logs/finance-app/finance-app.err.log
scripts/uninstall-launchd.sh                         # stoppen en verwijderen (data blijft bewaard)
```

De logbestanden worden niet automatisch kleiner. Ze groeien langzaam; leeg ze zo nodig met `: > ~/Library/Logs/finance-app/finance-app.log`.

## Na een herstart: inloggen, FileVault en automatisch inloggen

Een LaunchAgent draait alleen als je gebruiker is ingelogd. Na een stroomstoring of update draait de app pas weer zodra iemand inlogt op de Mac mini. De Tailscale-app start ook pas na het inloggen.

FileVault staat op deze Mac mini uit. Daardoor kan **automatisch inloggen** aan: **Systeeminstellingen** > **Gebruikers en groepen** > **Log automatisch in als**. Met FileVault aan kan dat niet: dan moet na elke herstart iemand het wachtwoord invoeren.

Weeg dit bewust af:

- **Automatisch inloggen, FileVault uit** (huidige situatie): de app komt na elke herstart vanzelf terug. Maar iemand met fysieke toegang tot de Mac mini kan de schijf uitlezen, inclusief `data/finance.db` en de bank-sleutel. Zorg dan voor een veilige plek, en laat het scherm na het inloggen vergrendelen (**Systeeminstellingen** > **Vergrendelscherm**).
- **FileVault aan**: de gegevens zijn versleuteld als de Mac uit staat. Na een herstart moet je zelf inloggen (op afstand kan dat via Schermdeling). Voor een geplande herstart kun je `sudo fdesetup authrestart` gebruiken.

Zet verder aan:

- **Systeeminstellingen** > **Energie** > **Start automatisch op na een stroomstoring**;
- **Voorkom dat de Mac automatisch in de sluimerstand gaat wanneer het beeldscherm uit staat**, zodat de geplande syncs (07:15, 13:15, 19:15) en de backup (03:30) draaien.

## Tailscale serve op poort 8445

```sh
scripts/serve-tailscale.sh
```

Dit draait `tailscale serve --bg --https=8445 http://127.0.0.1:4500` en toont het resulterende adres. De instelling blijft bewaard na een herstart.

**Waarom 8445 en niet 443?** Op deze Mac mini gebruiken andere apps al poort 443 (met Funnel), 8443 en 8444. Een serve-handler is per poort. Het script voegt alleen de handler voor 8445 toe en weigert een poort die al voor iets anders in gebruik is (`FORCE=1` om dat bewust te overschrijven). Kies een andere poort met `HTTPS_PORT=8446 scripts/serve-tailscale.sh`, en pas dan ook `PUBLIC_URL` en de redirect-URL bij Enable Banking aan.

- Bekijken: `tailscale serve status`
- Alleen deze app uitzetten: `tailscale serve --https=8445 off`
- **Nooit** `tailscale serve reset`: dat wist ook de configuratie van de andere apps.
- **Nooit** Funnel aanzetten voor deze poort. De app hoort alleen op je tailnet. Verzoeken via Funnel hebben geen Tailscale-identiteit en worden geweigerd, maar zet de deur niet open.

De eerste keer kan het een paar seconden duren voordat het HTTPS-certificaat is aangevraagd.

## Beveiliging in het kort

- De server luistert alleen op `127.0.0.1` en accepteert alleen verbindingen vanaf loopback.
- `tailscale serve` zet `Tailscale-User-Login` en `Tailscale-User-Name` in elke request en verwijdert headers met die namen die een client zelf meestuurt. Zonder login-header weigert de app het verzoek (`403 Geen toegang`), tenzij `DEV_NO_AUTH=1`. Apparaten met een tag (zonder gebruiker) en Funnel-verkeer hebben geen login-header.
- Met `ALLOWED_LOGINS` beperk je de toegang tot specifieke accounts.
- Verzoeken die iets wijzigen (POST, PATCH, DELETE) worden geweigerd als de browser aangeeft dat ze van een andere website komen. Dat beschermt tegen CSRF: Tailscale voegt je identiteit namelijk ook toe aan verzoeken die een kwaadaardige website op de achtergrond doet.
- Het `.pem`-bestand van Enable Banking hoort `chmod 600` te hebben.

## Backups

- Elke dag om 03:30 (en bij het opstarten als de backup van vandaag ontbreekt) maakt de app een online backup naar `data/backups/finance-JJJJ-MM-DD.db`. De nieuwste 14 worden bewaard. Een backup die tijdens een herstart wordt onderbroken, laat geen half bestand achter.
- Handmatig: **Instellingen** > **Gegevens** > backup maken (of `POST /api/backup`).
- Neem `~/Services/finance-app/data/` mee in Time Machine, of kopieer de backups regelmatig naar een andere schijf. Een backup op dezelfde schijf beschermt niet tegen een kapotte schijf.

**Terugzetten:**

```sh
launchctl bootout gui/$(id -u)/nl.finance-app
cd ~/Services/finance-app
mv data/finance.db data/finance.db.kapot
rm -f data/finance.db-wal data/finance.db-shm
cp data/backups/finance-2026-12-01.db data/finance.db
scripts/install-launchd.sh        # in de run-map: bouwt niet, laadt en start de service weer
```

## Updaten

```sh
cd <checkout>
git pull && npm install && scripts/deploy.sh
```

`deploy.sh` bouwt, kopieert naar `~/Services/finance-app` en herstart. Database-migraties worden bij het opstarten automatisch uitgevoerd. Maak voor de zekerheid eerst een backup (Instellingen > Gegevens).

## Problemen oplossen

| Probleem | Oorzaak en oplossing |
|---|---|
| `Geen toegang` (403) | Je opent de app niet via `tailscale serve`, maar bijvoorbeeld via `http://127.0.0.1:4500` of het Tailscale-IP. Gebruik het `https://...ts.net:8445`-adres. Of je login staat niet in `ALLOWED_LOGINS`. |
| De app start niet, `Operation not permitted` in het foutlog | De service draait vanuit een beschermde map. Draai `scripts/deploy.sh` vanuit de checkout (zie [Checkout en run-map](#checkout-en-run-map)). |
| `EADDRINUSE` in het foutlog | Poort 4500 is bezet. Kies een andere `PORT` in `~/Services/finance-app/.env`, en draai daar `scripts/install-launchd.sh` en `scripts/serve-tailscale.sh` opnieuw. |
| De health check van het installatiescript faalt | Bekijk `~/Library/Logs/finance-app/finance-app.err.log` en `launchctl print gui/$(id -u)/nl.finance-app`. |
| Het adres werkt niet op de iPhone | Staat Tailscale aan op de iPhone? Zijn MagicDNS en HTTPS Certificates aan in de admin console? Bekijk `tailscale serve status`. |
| Fout na terugkomen van de bank | Zie [ENABLE-BANKING.md](ENABLE-BANKING.md#problemen-oplossen). |
