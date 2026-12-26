#!/usr/bin/env bash
set -euo pipefail

export COPYFILE_DISABLE=1
ROOT="$(cd "$(dirname "$0")" && pwd)"
VERSION="$(node -e "process.stdout.write(require('$ROOT/package.json').version)")"
NAME="aether-$VERSION"
DIST="$ROOT/dist"
STAGE="$DIST/$NAME"

rm -rf "$STAGE" "$DIST/$NAME.zip"
mkdir -p "$STAGE/public" "$STAGE/bin" "$STAGE/docs/screenshots"

cp "$ROOT/server.js" "$ROOT/config.json" "$ROOT/package.json" "$ROOT/README.md" "$ROOT/LICENSE" \
  "$ROOT/install.sh" "$ROOT/start.sh" "$ROOT/stop.sh" "$ROOT/uninstall.sh" "$ROOT/monitor.sh" "$STAGE/"
cp "$ROOT/bin/aether" "$STAGE/bin/aether"
cp "$ROOT/public/index.html" "$ROOT/public/app.js" "$ROOT/public/styles.css" \
  "$ROOT/public/icon.svg" "$ROOT/public/manifest.webmanifest" "$STAGE/public/"
cp "$ROOT/docs/screenshots/"*.png "$STAGE/docs/screenshots/"

chmod +x "$STAGE/install.sh" "$STAGE/start.sh" "$STAGE/stop.sh" "$STAGE/uninstall.sh" \
  "$STAGE/monitor.sh" "$STAGE/bin/aether"

(
  cd "$DIST"
  zip -qr "$NAME.zip" "$NAME"
)

echo "Created $DIST/$NAME.zip"
