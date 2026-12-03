#!/bin/bash
# Deploys the app from this checkout to a run directory outside Desktop/Documents (macOS privacy
# protection stops a LaunchAgent from reading those folders), then (re)installs the LaunchAgent there.
#
#   scripts/deploy.sh            build, copy to $DEPLOY_DIR (default ~/Services/finance-app), restart
#
# What is copied: server/, shared/, dist/, scripts/, package.json. The server has no runtime npm
# dependencies, so node_modules is not needed in the run directory. data/ and .env in the run directory
# are never touched (first deploy: .env is copied from this checkout if present, else from .env.example).
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
DEPLOY_DIR="${DEPLOY_DIR:-$HOME/Services/finance-app}"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[31mFout:\033[0m %s\n' "$*" >&2; exit 1; }

case "$DEPLOY_DIR/" in
  "$HOME/Desktop/"*|"$HOME/Documents/"*|"$HOME/Downloads/"*) die "DEPLOY_DIR mag niet in Desktop/Documents/Downloads staan." ;;
esac

cd "$SRC_DIR"
say "Bouwen in $SRC_DIR"
[ -d node_modules ] || npm install --no-audit --no-fund
npm run build

say "Kopiëren naar $DEPLOY_DIR"
mkdir -p "$DEPLOY_DIR/data"
for d in server shared dist scripts; do
  rsync -a --delete --exclude '.DS_Store' "$SRC_DIR/$d/" "$DEPLOY_DIR/$d/"
done
cp "$SRC_DIR/package.json" "$DEPLOY_DIR/package.json"
if [ ! -f "$DEPLOY_DIR/.env" ]; then
  if [ -f "$SRC_DIR/.env" ]; then cp "$SRC_DIR/.env" "$DEPLOY_DIR/.env"; else cp "$SRC_DIR/.env.example" "$DEPLOY_DIR/.env"; fi
  chmod 600 "$DEPLOY_DIR/.env"
  say "Nieuwe .env aangemaakt in $DEPLOY_DIR (vul PUBLIC_URL / ALLOWED_LOGINS in)"
fi

if [ -f "$SRC_DIR/.env" ] && ! cmp -s "$SRC_DIR/.env" "$DEPLOY_DIR/.env"; then
  printf '\033[33mLet op:\033[0m %s\n' "De .env in de checkout wordt niet gebruikt; de app leest $DEPLOY_DIR/.env" >&2
fi
for pem in "$SRC_DIR"/data/*.pem; do
  [ -e "$pem" ] || continue
  if [ ! -f "$DEPLOY_DIR/data/enablebanking.pem" ]; then
    printf '\033[33mLet op:\033[0m %s\n' "Sleutel gevonden in de checkout. Verplaats hem: mv \"$pem\" \"$DEPLOY_DIR/data/enablebanking.pem\" && chmod 600 \"$DEPLOY_DIR/data/enablebanking.pem\"" >&2
  fi
done
if grep -qE '^[[:space:]]*DEV_NO_AUTH=1' "$DEPLOY_DIR/.env"; then
  die "DEV_NO_AUTH=1 staat in $DEPLOY_DIR/.env. Zet dit op 0 voor de draaiende app."
fi

say "LaunchAgent (her)installeren"
SKIP_BUILD=1 "$DEPLOY_DIR/scripts/install-launchd.sh"

say "Klaar. De app draait vanuit $DEPLOY_DIR (instellingen: $DEPLOY_DIR/.env, gegevens en sleutel: $DEPLOY_DIR/data/)."
