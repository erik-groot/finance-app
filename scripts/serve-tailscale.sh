#!/bin/bash
# Publishes the Finance App on your tailnet over HTTPS with `tailscale serve`:
#   https://<this-mac>.<tailnet>.ts.net:$HTTPS_PORT  ->  http://127.0.0.1:$PORT
#
# Only the handler for $HTTPS_PORT is added or replaced. Other serve/funnel configuration on this machine
# (for example other apps on 443, 8443 and 8444) is left alone: this script never runs `tailscale serve reset`.
#
# Environment: PORT (default: from .env, else 4500), HTTPS_PORT (default 8445), TAILSCALE (path to the CLI),
# FORCE=1 to replace a different existing handler on $HTTPS_PORT.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mLet op:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31mFout:\033[0m %s\n' "$*" >&2; exit 1; }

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

PORT="${PORT:-$(env_value PORT)}"
PORT="${PORT:-4500}"
HTTPS_PORT="${HTTPS_PORT:-8445}"
TARGET="http://127.0.0.1:$PORT"

[[ "$PORT" =~ ^[0-9]+$ ]] || die "Ongeldige PORT: $PORT"
[[ "$HTTPS_PORT" =~ ^[0-9]+$ ]] || die "Ongeldige HTTPS_PORT: $HTTPS_PORT"

# ---------- tailscale CLI ----------
TS="${TAILSCALE:-$(command -v tailscale || true)}"
if [ -z "$TS" ] && [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
  TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
fi
[ -n "$TS" ] || die "Tailscale CLI niet gevonden. Installeer de Tailscale-app, of zet de CLI aan via Tailscale > Settings > Install CLI."

"$TS" status >/dev/null 2>&1 || die "Tailscale is niet verbonden. Start de Tailscale-app en log in."

# ---------- check the port is ours (or free) ----------
# Parse `tailscale serve status --json` with node when available: the Web keys contain dots and colons.
NODE="$(command -v node || true)"
if [ -z "$NODE" ] && [ -x /opt/homebrew/bin/node ]; then NODE=/opt/homebrew/bin/node; fi
if [ -n "$NODE" ]; then
  EXISTING="$("$TS" serve status --json 2>/dev/null | HTTPS_PORT="$HTTPS_PORT" "$NODE" -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let cfg = {};
      try { cfg = JSON.parse(s || "{}"); } catch { process.exit(0); }
      const port = process.env.HTTPS_PORT;
      const out = [];
      for (const [hostPort, web] of Object.entries(cfg.Web || {})) {
        if (!hostPort.endsWith(":" + port)) continue;
        for (const [path, h] of Object.entries((web && web.Handlers) || {})) out.push(path + " -> " + (h.Proxy || h.Path || h.Text || "?"));
      }
      if (out.length === 0 && cfg.TCP && cfg.TCP[port]) out.push("(TCP-doorverwijzing)");
      process.stdout.write(out.join("\n"));
    });' || true)"
  if [ -n "$EXISTING" ]; then
    if [ "$EXISTING" = "/ -> $TARGET" ]; then
      say "Poort $HTTPS_PORT verwijst al naar $TARGET"
    elif [ "${FORCE:-0}" = "1" ]; then
      warn "Bestaande configuratie op poort $HTTPS_PORT wordt vervangen (FORCE=1):"
      printf '    %s\n' "$EXISTING" >&2
    else
      warn "Poort $HTTPS_PORT is al in gebruik door een andere serve-configuratie:"
      printf '    %s\n' "$EXISTING" >&2
      die "Kies een andere poort (HTTPS_PORT=8446 $0) of vervang hem bewust met FORCE=1."
    fi
  fi
else
  warn "node niet gevonden: kan niet controleren of poort $HTTPS_PORT al in gebruik is."
fi

# ---------- serve ----------
say "tailscale serve --bg --https=$HTTPS_PORT $TARGET"
"$TS" serve --bg --https="$HTTPS_PORT" "$TARGET"

# ---------- resulting URL ----------
DNS_NAME="$("$TS" status --json 2>/dev/null | plutil -extract Self.DNSName raw -o - - 2>/dev/null || true)"
DNS_NAME="${DNS_NAME%.}"
if [ -z "$DNS_NAME" ]; then
  warn "Kon de DNS-naam van deze Mac niet bepalen. Bekijk de URL met: $TS serve status"
  exit 0
fi
URL="https://$DNS_NAME:$HTTPS_PORT"

echo
say "De app is bereikbaar op je tailnet: $URL"
echo
CURRENT="$(env_value PUBLIC_URL)"
if [ "$CURRENT" = "$URL" ]; then
  echo "PUBLIC_URL in .env klopt al."
else
  echo "Zet deze regel in .env (nodig voor de bankkoppeling) en herstart de app:"
  echo
  echo "    PUBLIC_URL=$URL"
  echo
  echo "    launchctl kickstart -k gui/\$(id -u)/nl.finance-app"
fi
echo
echo "Redirect-URL voor Enable Banking (exact zo invullen in het Control Panel):"
echo "    $URL/eb/callback"
echo
echo "Bekijk alle serve-instellingen met: $TS serve status"
