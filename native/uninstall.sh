#!/usr/bin/env bash
# Dot Desktop v0.1 — Desinstalador restrito aos arquivos do projeto.
# Nunca altera perfis do Chrome/Chromium, Codex Ponte Dot ou pacotes do sistema.

set -euo pipefail

BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dot-desktop"
BIN_DIR="$HOME/.local/bin"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop"
APP_FILE="${XDG_DATA_HOME:-$HOME/.local/share}/applications/dot-desktop.desktop"
AUTOSTART_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/dot-desktop.desktop"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dot-desktop"

rm -f "$BIN_DIR/dot-desktop" "$BIN_DIR/dot-desktop-updater"
rm -f "$APP_FILE" "$AUTOSTART_FILE"
rm -rf "$BASE_DIR" "$STATE_DIR"

if [[ "${1:-}" == "--purge-config" ]]; then
  rm -rf "$CONFIG_DIR"
  echo "Dot Desktop e configuração local removidos."
else
  echo "Dot Desktop removido. Preferências preservadas em $CONFIG_DIR (use --purge-config para remover)."
fi
