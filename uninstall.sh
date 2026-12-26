#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"

if [ -x "$INSTALL_DIR/bin/aether" ]; then
  "$INSTALL_DIR/bin/aether" stop || true
fi

rm -f "$PREFIX/bin/aether" "$PREFIX/bin/monitor"
rm -f "$HOME/.termux/boot/aether"

echo "Aether commands were removed."
echo "Dashboard files are still in $INSTALL_DIR"
echo "Delete that folder yourself if you want a full uninstall:"
echo "  rm -rf $INSTALL_DIR"
