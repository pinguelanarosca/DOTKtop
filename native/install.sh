#!/usr/bin/env bash
# DOTKtop — Instalador idempotente no escopo do usuário (SEM sudo).
# Preserva integralmente Codex Ponte Dot, Codex de execução, perfis Chrome
# e migra não-destrutivamente configurações antigas de dot-desktop.

set -euo pipefail

APP_VERSION="0.3.0"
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

WITH_AUTOSTART="false"
WITH_EXTENSION_HOST="false"
HOST_FLAGS=()

for arg in "$@"; do
  case "$arg" in
    --with-autostart) WITH_AUTOSTART="true" ;;
    --with-extension-host) WITH_EXTENSION_HOST="true" ;;
    --chrome|--chromium|--brave|--all|--force) HOST_FLAGS+=("$arg") ;;
    -h|--help)
      cat <<'EOF'
Uso: install.sh [--with-autostart] [--with-extension-host [--chrome|--chromium|--brave|--all]]
- Sem --with-extension-host, o host Native Messaging NÃO é registrado automaticamente (opt-in explícito).
EOF
      exit 0
      ;;
  esac
done

RELEASE_DIR="$BASE_DIR/releases/$APP_VERSION"
mkdir -p "$RELEASE_DIR/native" "$BIN_DIR" "$CONFIG_DIR" "$APP_DIR" "$STATE_DIR"

cp -a "$SCRIPT_DIR/." "$RELEASE_DIR/native/"
chmod +x "$RELEASE_DIR/native/"*.sh "$RELEASE_DIR/native/"*.py

cat > "$RELEASE_DIR/release-meta.json" <<EOF
{
  "version": "$APP_VERSION",
  "sha": "0000000000000000000000000000000000000000",
  "previousVersion": "0.2.0",
  "previousSha": "9be5a3128bd277138be3935110277e73acd5c83a"
}
EOF

ln -sfn "$RELEASE_DIR" "$BASE_DIR/current.tmp"
mv -Tf "$BASE_DIR/current.tmp" "$BASE_DIR/current"

# Comandos principais DOTKtop + wrapper Native Messaging + symlink de compatibilidade dot-desktop
ln -sfn "$BASE_DIR/current/native/dotktop.sh" "$BIN_DIR/dotktop"
ln -sfn "$BASE_DIR/current/native/dotktop-updater.sh" "$BIN_DIR/dotktop-updater"
ln -sfn "$BASE_DIR/current/native/dotktop-call-monitor.py" "$BIN_DIR/dotktop-call-monitor"
ln -sfn "$BASE_DIR/current/native/dotktop-call-monitor-host.sh" "$BIN_DIR/dotktop-call-monitor-host"
ln -sfn "$BASE_DIR/current/native/register-native-host.sh" "$BIN_DIR/dotktop-register-host"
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

if [[ "$WITH_AUTOSTART" == "true" ]]; then
  mkdir -p "$AUTOSTART_DIR"
  cp "$DESKTOP_FILE" "$AUTOSTART_FILE"
fi

if [[ "$WITH_EXTENSION_HOST" == "true" ]]; then
  "$BASE_DIR/current/native/register-native-host.sh" "${HOST_FLAGS[@]}"
else
  echo "Host Native Messaging NÃO registrado automaticamente (instalação opt-in)."
  echo "Para habilitar observação da chamada via extensão Chrome/Chromium, execute:"
  echo "  $BIN_DIR/dotktop-register-host"
fi

echo "DOTKtop v$APP_VERSION instalado em $BASE_DIR (sem sudo)."
echo "Ícone: $ICON_PATH"
echo "Configuração XDG: $CONFIG_FILE"
echo "Executar HUD: $BIN_DIR/dotktop"
echo "Executar chat direto (Chrome app-mode): $BIN_DIR/dotktop --chat"
