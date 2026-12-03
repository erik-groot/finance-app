#!/bin/bash
# Installs (or reinstalls) the Finance App as a per-user LaunchAgent on macOS, so it starts at login
# and is restarted when it stops. Safe to run repeatedly: every run rebuilds the PWA, re-renders the
# plist and restarts the service.
#
#   scripts/install-launchd.sh               build + install + start + health check
#   scripts/install-launchd.sh --print-plist  only print the rendered plist (changes nothing)
#
# Environment overrides: NODE_BIN (path to node), PORT (health check port; default from .env or 4500).
set -euo pipefail
shopt -u patsub_replacement 2>/dev/null || true # bash 5.2+: '&' in ${var//x/y} must stay literal

LABEL="nl.finance-app"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
TEMPLATE="$SCRIPT_DIR/launchd/$LABEL.plist.template"
AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST="$AGENTS_DIR/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/finance-app"
DOMAIN="gui/$(id -u)"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mLet op:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31mFout:\033[0m %s\n' "$*" >&2; exit 1; }

# Value of KEY from .env (last occurrence, quotes and CR stripped). Empty when absent.
env_value() {
  local key="$1" file="$APP_DIR/.env" line
  [ -f "$file" ] || return 0
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$file" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line%\"}"; line="${line#\"}"
  line="${line%\'}"; line="${line#\'}"
  printf '%s' "$line"
}

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  printf '%s' "$s"
}

render_plist() {
  local content
  content="$(cat "$TEMPLATE")"
  content="${content//__APP_DIR__/$(xml_escape "$APP_DIR")}"
  content="${content//__NODE__/$(xml_escape "$NODE")}"
  content="${content//__LOG_DIR__/$(xml_escape "$LOG_DIR")}"
  printf '%s\n' "$content"
}

[ "$(uname -s)" = "Darwin" ] || die "Dit script is voor macOS (launchd)."
[ -f "$TEMPLATE" ] || die "Template niet gevonden: $TEMPLATE"

# ---------- node ----------
NODE="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE" ] && [ -x /opt/homebrew/bin/node ]; then NODE=/opt/homebrew/bin/node; fi
[ -n "$NODE" ] && [ -x "$NODE" ] || die "Node.js niet gevonden. Installeer het met: brew install node"
case "$NODE" in
  /*) ;;
  *) NODE="$(cd "$(dirname "$NODE")" && pwd -P)/$(basename "$NODE")" ;;
esac
case "$NODE" in
  *fnm_multishells*|/private/var/folders/*|/var/folders/*)
    warn "Node staat op een tijdelijk pad ($NODE). Gebruik liever /opt/homebrew/bin/node (NODE_BIN=/opt/homebrew/bin/node)." ;;
esac
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)' \
  || die "Node 26 of nieuwer is nodig (gevonden: $("$NODE" --version)). Update met: brew upgrade node"

if [ "${1:-}" = "--print-plist" ]; then
  render_plist
  exit 0
fi

NPM="$(dirname "$NODE")/npm"
[ -x "$NPM" ] || NPM="$(command -v npm || true)"
[ -n "$NPM" ] || die "npm niet gevonden (hoort bij Node.js)."

# ---------- guard: don't silently move the live service ----------
if [ -f "$PLIST" ] && [ "${FORCE:-0}" != "1" ]; then
  CURRENT_DIR="$(plutil -extract WorkingDirectory raw "$PLIST" 2>/dev/null || true)"
  if [ -n "$CURRENT_DIR" ] && [ "$CURRENT_DIR" != "$APP_DIR" ]; then
    die "De service draait nu vanuit $CURRENT_DIR (daar staan data/ en .env). Gebruik scripts/deploy.sh vanuit de checkout, of FORCE=1 om bewust te wisselen."
  fi
fi

# ---------- configuration checks ----------
# macOS privacy protection (TCC): a background LaunchAgent may not read from Desktop, Documents, Downloads
# or iCloud Drive without explicit permission, and fails with "Operation not permitted".
PROTECTED_DIR=0
case "$APP_DIR/" in
  "$HOME/Desktop/"*|"$HOME/Documents/"*|"$HOME/Downloads/"*|"$HOME/Library/Mobile Documents/"*)
    PROTECTED_DIR=1
    [ "${FORCE:-0}" = "1" ] || die "De app staat in een door macOS beschermde map ($APP_DIR); een LaunchAgent mag daar niet lezen. Gebruik scripts/deploy.sh: dat kopieert de app naar ~/Services/finance-app en installeert de service daar."
    warn "De app staat in een door macOS beschermde map: $APP_DIR (FORCE=1). Geef node Volledige schijftoegang, anders start de service niet."
    ;;
esac
if [ ! -f "$APP_DIR/.env" ]; then
  warn "Geen .env gevonden. De app start met standaardinstellingen. Maak er een met: cp .env.example .env"
else
  if [ "$(env_value DEV_NO_AUTH)" = "1" ]; then
    warn "DEV_NO_AUTH=1 staat aan in .env. Zet dit op 0: dan zijn alleen verzoeken via Tailscale (met identiteit) toegestaan."
  fi
  if [ -z "$(env_value PUBLIC_URL)" ]; then
    warn "PUBLIC_URL is nog leeg in .env (nodig voor de bankkoppeling). Zie scripts/serve-tailscale.sh."
  fi
fi

# ---------- build ----------
cd "$APP_DIR"
# A run folder made by deploy.sh has no web/ sources: dist/ is already built there.
[ -d "$APP_DIR/web" ] || SKIP_BUILD=1
if [ "${SKIP_BUILD:-0}" = "1" ]; then
  # Used by scripts/deploy.sh: dist/ was built in the source checkout and copied here (no node_modules needed at runtime).
  [ -f "$APP_DIR/dist/index.html" ] || die "SKIP_BUILD=1 maar dist/index.html ontbreekt."
else
  if [ ! -d node_modules ]; then
    say "Afhankelijkheden installeren (npm install)"
    PATH="$(dirname "$NODE"):$PATH" "$NPM" install --no-audit --no-fund
  fi
  say "PWA bouwen (npm run build)"
  PATH="$(dirname "$NODE"):$PATH" "$NPM" run build
fi

# ---------- plist ----------
mkdir -p "$AGENTS_DIR" "$LOG_DIR" "$APP_DIR/data"
TMP_PLIST="$(mktemp "${TMPDIR:-/tmp}/$LABEL.XXXXXX")"
trap 'rm -f "$TMP_PLIST"' EXIT
render_plist > "$TMP_PLIST"
plutil -lint "$TMP_PLIST" >/dev/null || die "De gegenereerde plist is ongeldig ($TMP_PLIST)."
mv "$TMP_PLIST" "$PLIST"
chmod 644 "$PLIST"
say "LaunchAgent geschreven: $PLIST"

# ---------- (re)start ----------
say "Service herstarten ($DOMAIN/$LABEL)"
launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
# bootout returns before the job is fully gone; bootstrap fails (error 5) while it still exists.
for _ in $(seq 1 20); do
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl enable "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "$DOMAIN" "$PLIST" || die "launchctl bootstrap is mislukt. Kijk in: launchctl print $DOMAIN/$LABEL"
launchctl kickstart -k "$DOMAIN/$LABEL"

# ---------- health check ----------
PORT="${PORT:-$(env_value PORT)}"
PORT="${PORT:-4500}"
say "Wachten tot de app reageert op http://127.0.0.1:$PORT/api/health"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    say "De app draait. Logs: $LOG_DIR"
    echo "    Openen via Tailscale: zie scripts/serve-tailscale.sh (eenmalig instellen)."
    exit 0
  fi
  sleep 1
done

warn "De app reageert niet na 30 seconden. Laatste regels uit het foutlog:"
tail -n 30 "$LOG_DIR/finance-app.err.log" 2>/dev/null >&2 || true
if grep -qE 'Operation not permitted|EPERM' "$LOG_DIR/finance-app.err.log" 2>/dev/null || [ "$PROTECTED_DIR" = "1" ]; then
  warn "Waarschijnlijk blokkeert macOS de toegang tot de map (zie de melding hierboven over beschermde mappen)."
fi
exit 1
