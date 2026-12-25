#!/usr/bin/env bash
# DOTKtop — Desinstalador restrito exclusivamente aos arquivos do projeto.
# Nunca altera perfis do Chrome/Chromium, Codex Ponte Dot ou pacotes do sistema.

set -euo pipefail

SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dotktop"
BIN_DIR="$HOME/.local/bin"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dotktop"
APP_FILE="${XDG_DATA_HOME:-$HOME/.local/share}/applications/dotktop.desktop"
AUTOSTART_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/dotktop.desktop"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dotktop"

# Para apenas os PIDs próprios do DOTKtop se ativos
for pid_spec in "dotktop-hud.pid:dotktop-hud.py" "dotktop-embedded.pid:embedded-shell" "dotktop-webkit.pid:dotktop-webkit.py"; do
  pid_name="${pid_spec%%:*}"
  pid_match="${pid_spec#*:}"
  if [[ -f "$STATE_DIR/$pid_name" ]]; then
    PID="$(cat "$STATE_DIR/$pid_name" 2>/dev/null || true)"
    if [[ -n "$PID" && "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" 2>/dev/null; then
      CMD="$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null || true)"
      if [[ "$CMD" == *"$pid_match"* ]]; then
        kill "$PID" 2>/dev/null || true
      fi
    fi
  fi
done

# Remove apenas manifests Native Messaging pertencentes ao DOTKtop (preserva alheios)
if [[ -x "$BASE_DIR/current/native/register-native-host.sh" ]]; then
  "$BASE_DIR/current/native/register-native-host.sh" --unregister || true
elif [[ -x "$SCRIPT_DIR/register-native-host.sh" ]]; then
  "$SCRIPT_DIR/register-native-host.sh" --unregister || true
fi

rm -f \
  "$BIN_DIR/dotktop" \
  "$BIN_DIR/dotktop-updater" \
  "$BIN_DIR/dotktop-call-monitor" \
  "$BIN_DIR/dotktop-call-monitor-host" \
  "$BIN_DIR/dotktop-register-host" \
  "$BIN_DIR/dotktop-poc-check" \
  "$BIN_DIR/dot-desktop"
rm -f "$APP_FILE" "$AUTOSTART_FILE"
rm -rf "$BASE_DIR" "$STATE_DIR"

if [[ "${1:-}" == "--purge-config" ]]; then
  rm -rf "$CONFIG_DIR"
  echo "DOTKtop e configuração local removidos."
else
  echo "DOTKtop removido. Preferências preservadas em $CONFIG_DIR (use --purge-config para remover)."
fi
