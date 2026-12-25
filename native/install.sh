#!/usr/bin/env bash
# DOTKtop — Instalador idempotente no escopo do usuário (SEM sudo).
# Preserva integralmente Codex Ponte Dot, Codex de execução, perfis Chrome
# e migra não-destrutivamente configurações antigas de dot-desktop.

set -euo pipefail

SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dotktop"
BIN_DIR="$HOME/.local/bin"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dotktop"
LEGACY_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
CONFIG_FILE="$CONFIG_DIR/config.json"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_FILE="$APP_DIR/dotktop.desktop"
AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
AUTOSTART_FILE="$AUTOSTART_DIR/dotktop.desktop"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dotktop"
ICON_PATH="$BASE_DIR/current/native/assets/dotktop-icon.png"

mkdir -p "$BASE_DIR/releases/0.2.0/native" "$BIN_DIR" "$CONFIG_DIR" "$APP_DIR" "$STATE_DIR"

cp -a "$SCRIPT_DIR/." "$BASE_DIR/releases/0.2.0/native/"
chmod +x "$BASE_DIR/releases/0.2.0/native/"*.sh "$BASE_DIR/releases/0.2.0/native/"*.py

cat > "$BASE_DIR/releases/0.2.0/release-meta.json" <<'EOF'
{
  "version": "0.2.0",
  "sha": "9be5a3128bd277138be3935110277e73acd5c83a",
  "previousVersion": "0.1.0",
  "previousSha": "0000000000000000000000000000000000000000"
}
EOF

if [[ ! -L "$BASE_DIR/current" ]]; then
  ln -sfn "$BASE_DIR/releases/0.2.0" "$BASE_DIR/current"
fi

# Comandos principais DOTKtop + symlink de compatibilidade dot-desktop
ln -sfn "$BASE_DIR/current/native/dotktop.sh" "$BIN_DIR/dotktop"
ln -sfn "$BASE_DIR/current/native/dotktop-updater.sh" "$BIN_DIR/dotktop-updater"
ln -sfn "$BASE_DIR/current/native/dotktop-call-monitor.py" "$BIN_DIR/dotktop-call-monitor"
ln -sfn "$BIN_DIR/dotktop" "$BIN_DIR/dot-desktop"

# Preserva configuração existente ou migra legado sem apagar o arquivo antigo
if [[ ! -f "$CONFIG_FILE" ]]; then
  if [[ -f "$LEGACY_CONFIG" ]]; then
    cp "$LEGACY_CONFIG" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
    echo "Configuração legada preservada e copiada para $CONFIG_FILE."
  else
    cp "$SCRIPT_DIR/config.example.json" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
  fi
fi

# Identidade própria DOTKtop com ícone customizado de boina
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=DOTKtop
Comment=HUD flutuante nativo para o Dot oficial do ChatGPT
Exec=$BIN_DIR/dotktop --hud
Icon=$ICON_PATH
Terminal=false
Categories=Utility;Network;
StartupWMClass=DOTKtop
EOF

if [[ "${1:-}" == "--with-autostart" ]]; then
  mkdir -p "$AUTOSTART_DIR"
  cp "$DESKTOP_FILE" "$AUTOSTART_FILE"
fi

echo "DOTKtop instalado em $BASE_DIR (sem sudo)."
echo "Ícone: $ICON_PATH"
echo "Configuração XDG: $CONFIG_FILE"
echo "Executar HUD: $BIN_DIR/dotktop"
echo "Executar chat direto (Chrome app-mode): $BIN_DIR/dotktop --chat"
echo "Para autostart opcional, passe --with-autostart."
