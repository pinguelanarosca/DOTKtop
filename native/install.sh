#!/usr/bin/env bash
# Dot Desktop v0.1 — Instalador idempotente no escopo do usuário (SEM sudo).
# Preserva integralmente Codex Ponte Dot, Codex de execução e perfis do navegador.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dot-desktop"
BIN_DIR="$HOME/.local/bin"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop"
CONFIG_FILE="$CONFIG_DIR/config.json"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_FILE="$APP_DIR/dot-desktop.desktop"
AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
AUTOSTART_FILE="$AUTOSTART_DIR/dot-desktop.desktop"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dot-desktop"

mkdir -p "$BASE_DIR/releases/0.1.0/native" "$BIN_DIR" "$CONFIG_DIR" "$APP_DIR" "$STATE_DIR"

cp -a "$SCRIPT_DIR/." "$BASE_DIR/releases/0.1.0/native/"
chmod +x "$BASE_DIR/releases/0.1.0/native/"*.sh "$BASE_DIR/releases/0.1.0/native/"*.py

if [[ ! -L "$BASE_DIR/current" ]]; then
  ln -sfn "$BASE_DIR/releases/0.1.0" "$BASE_DIR/current"
fi

ln -sfn "$BASE_DIR/current/native/dot-desktop.sh" "$BIN_DIR/dot-desktop"
ln -sfn "$BASE_DIR/current/native/dot-desktop-updater.sh" "$BIN_DIR/dot-desktop-updater"

# Preserva configuração existente em reinstalações (idempotente)
if [[ ! -f "$CONFIG_FILE" ]]; then
  cp "$SCRIPT_DIR/config.example.json" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
fi

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Dot Desktop
Comment=Janela dedicada e HUD flutuante para o Dot oficial do ChatGPT
Exec=$BIN_DIR/dot-desktop
Icon=applications-internet
Terminal=false
Categories=Utility;Network;
StartupWMClass=DotDesktop
EOF

# Autostart é opt-in explícito: somente cria se passar --with-autostart
if [[ "${1:-}" == "--with-autostart" ]]; then
  mkdir -p "$AUTOSTART_DIR"
  cp "$DESKTOP_FILE" "$AUTOSTART_FILE"
fi

echo "Dot Desktop v0.1 instalado em $BASE_DIR (sem sudo)."
echo "Configuração XDG: $CONFIG_FILE"
echo "Atalho de terminal: $BIN_DIR/dot-desktop"
echo "Para autostart opcional, execute com --with-autostart."
