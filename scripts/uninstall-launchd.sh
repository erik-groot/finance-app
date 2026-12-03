#!/bin/bash
# Stops the Finance App LaunchAgent and removes its plist. Data (data/), backups, .env and logs are kept.
set -euo pipefail

LABEL="nl.finance-app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }

[ "$(uname -s)" = "Darwin" ] || { echo "Dit script is voor macOS (launchd)." >&2; exit 1; }

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  say "Service stoppen ($DOMAIN/$LABEL)"
  launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
else
  say "Service was niet geladen"
fi

if [ -f "$PLIST" ]; then
  rm -f "$PLIST"
  say "Verwijderd: $PLIST"
fi

echo
echo "De app is gestopt en start niet meer automatisch."
echo "Je gegevens (data/, inclusief backups), .env en de logs in ~/Library/Logs/finance-app zijn bewaard."
echo "De Tailscale-doorverwijzing staat nog aan. Uitzetten (alleen deze poort, andere apps blijven werken):"
echo "    tailscale serve --https=\${HTTPS_PORT:-8445} off"
