#!/usr/bin/env bash
set -euo pipefail

PRODUCT="Aether"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="${AETHER_HOME:-$HOME/aether}"
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"

say() { printf '%s\n' "$*"; }

need_termux() {
  if [ ! -d "/data/data/com.termux/files/usr" ]; then
    say "Aether installs on Android with Termux."
    say "1. Install Termux from F-Droid: https://f-droid.org/packages/com.termux/"
    say "2. Copy this folder into Termux home"
    say "3. Run: bash install.sh"
    exit 1
  fi
  export PREFIX="/data/data/com.termux/files/usr"
  export PATH="$PREFIX/bin:$PATH"
}

install_packages() {
  say "Installing required packages..."
  pkg install -y nodejs-lts openssh procps iproute2 net-tools termux-api curl
}

copy_files() {
  mkdir -p "$INSTALL_DIR/public" "$INSTALL_DIR/logs" "$INSTALL_DIR/bin"
  if [ "$SOURCE_DIR" != "$INSTALL_DIR" ]; then
    cp "$SOURCE_DIR/server.js" "$INSTALL_DIR/server.js"
    cp "$SOURCE_DIR/config.json" "$INSTALL_DIR/config.json"
    cp "$SOURCE_DIR/package.json" "$INSTALL_DIR/package.json"
    cp "$SOURCE_DIR/README.md" "$INSTALL_DIR/README.md"
    cp "$SOURCE_DIR/LICENSE" "$INSTALL_DIR/LICENSE"
    cp "$SOURCE_DIR/install.sh" "$INSTALL_DIR/install.sh"
    cp "$SOURCE_DIR/start.sh" "$INSTALL_DIR/start.sh"
    cp "$SOURCE_DIR/stop.sh" "$INSTALL_DIR/stop.sh"
    cp "$SOURCE_DIR/uninstall.sh" "$INSTALL_DIR/uninstall.sh"
    cp "$SOURCE_DIR/monitor.sh" "$INSTALL_DIR/monitor.sh"
    cp "$SOURCE_DIR/bin/aether" "$INSTALL_DIR/bin/aether"
    cp "$SOURCE_DIR/public/index.html" "$INSTALL_DIR/public/index.html"
    cp "$SOURCE_DIR/public/app.js" "$INSTALL_DIR/public/app.js"
    cp "$SOURCE_DIR/public/styles.css" "$INSTALL_DIR/public/styles.css"
    cp "$SOURCE_DIR/public/icon.svg" "$INSTALL_DIR/public/icon.svg"
    cp "$SOURCE_DIR/public/manifest.webmanifest" "$INSTALL_DIR/public/manifest.webmanifest"
    if [ -f "$SOURCE_DIR/projects.json" ] && [ ! -f "$INSTALL_DIR/projects.json" ]; then
      cp "$SOURCE_DIR/projects.json" "$INSTALL_DIR/projects.json"
    fi
  fi
  chmod +x "$INSTALL_DIR/install.sh" "$INSTALL_DIR/start.sh" "$INSTALL_DIR/stop.sh" \
    "$INSTALL_DIR/uninstall.sh" "$INSTALL_DIR/monitor.sh" "$INSTALL_DIR/bin/aether"
}

link_commands() {
  mkdir -p "$PREFIX/bin"
  ln -sf "$INSTALL_DIR/bin/aether" "$PREFIX/bin/aether"
  ln -sf "$INSTALL_DIR/monitor.sh" "$PREFIX/bin/monitor"
}

enable_boot() {
  mkdir -p "$HOME/.termux/boot"
  cat > "$HOME/.termux/boot/aether" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock >/dev/null 2>&1 || true
pgrep -x sshd >/dev/null 2>&1 || sshd
"$INSTALL_DIR/bin/aether" start >/dev/null 2>&1 || true
EOF
  chmod +x "$HOME/.termux/boot/aether"
}

start_services() {
  if ! pgrep -x sshd >/dev/null 2>&1; then
    sshd || true
  fi
  "$INSTALL_DIR/bin/aether" start
}

need_termux
say "Installing $PRODUCT..."
install_packages
copy_files
link_commands
enable_boot
start_services

say ""
say "$PRODUCT is ready. Open the web URL above. No login is required."
say "Later commands: aether status | aether restart | aether stop | monitor"
say "Optional: install Termux:Boot and Termux:API from F-Droid for auto-start and battery stats."
