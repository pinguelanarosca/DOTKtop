#!/usr/bin/env bash
# DOTKtop — Lançador nativo autônomo para Ubuntu GNOME Wayland (Implementação 05).
#
# Ordem de preferência no modo padrão (auto):
# 1. Shell Chromium incorporado (Electron + WebContentsView) — janela única com Dot oficial,
#    WebRTC completo, login oficial/SSO isolado e sensor interno sem depender do Chrome.
# 2. Backend alternativo GTK + WebKitGTK (dotktop-webkit.py) — leve, com ressalvas SSO/WebRTC.
# 3. Fallback compatível v0.4.0 (HUD GTK4 + Chrome externo --app= + extensão MV3 opcional).
#
# Preserva integralmente perfis do navegador, Codex Ponte Dot e o Codex de execução.

set -euo pipefail

SCRIPT_PATH="$(readlink -f "$0")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dotktop"
LEGACY_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
CONFIG_FILE="$CONFIG_DIR/config.json"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dotktop"
mkdir -p "$CONFIG_DIR" "$STATE_DIR"

if [[ ! -f "$CONFIG_FILE" && -f "$LEGACY_CONFIG" ]]; then
  cp -n "$LEGACY_CONFIG" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
fi

if [[ ! -f "$CONFIG_FILE" ]]; then
  if [[ -f "$SCRIPT_DIR/config.example.json" ]]; then
    cp "$SCRIPT_DIR/config.example.json" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
  else
    echo "DOTKtop: configuração ausente em $CONFIG_FILE" >&2
    exit 1
  fi
fi

read_cfg() {
  python3 - "$CONFIG_FILE" "$1" "$2" <<'PY'
import json, sys
path, dotted, default = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, 'r', encoding='utf-8') as f:
    data = json.load(f)
cur = data
for part in dotted.split('.'):
    if isinstance(cur, dict) and part in cur:
        cur = cur[part]
    else:
        print(default)
        sys.exit(0)
print(cur)
PY
}

find_electron() {
  local local_bin="$SCRIPT_DIR/embedded-shell/node_modules/.bin/electron"
  if [[ -x "$local_bin" ]]; then
    echo "$local_bin"
    return 0
  fi
  return 1
}

MODE="${1:-auto}"
if [[ $# -gt 0 ]]; then
  shift || true
fi

if [[ "$MODE" == "--probe" || "$MODE" == "probe" ]]; then
  exec python3 "$SCRIPT_DIR/dotktop-poc-check.py" "$@"
fi

if [[ "$MODE" == "auto" || "$MODE" == "--auto" ]]; then
  CFG_SURFACE="$(read_cfg surfaceMode 'auto')"
  case "$CFG_SURFACE" in
    embedded|webkit|chrome-compat) MODE="--$CFG_SURFACE" ;;
    *) MODE="auto" ;;
  esac
fi

# 1. Shell autônomo Chromium incorporado (Electron + WebContentsView)
if [[ "$MODE" == "--embedded" || "$MODE" == "embedded" ]]; then
  ELECTRON_BIN="$(find_electron || true)"
  if [[ -z "$ELECTRON_BIN" ]]; then
    echo "DOTKtop: runtime Electron deste release não encontrado em $SCRIPT_DIR/embedded-shell/node_modules/.bin/electron." >&2
    echo "Execute ./native/install.sh (ou dotktop-updater --update) para instalar o runtime compatível." >&2
    exit 3
  fi
  exec "$ELECTRON_BIN" "$SCRIPT_DIR/embedded-shell" "$@"
fi

if [[ "$MODE" == "auto" ]]; then
  ELECTRON_BIN="$(find_electron || true)"
  if [[ -n "$ELECTRON_BIN" ]]; then
    exec "$ELECTRON_BIN" "$SCRIPT_DIR/embedded-shell" "$@"
  fi
  if [[ -f "$SCRIPT_DIR/dotktop-webkit.py" ]] && python3 "$SCRIPT_DIR/dotktop-webkit.py" --probe | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin).get('available') else 1)" >/dev/null 2>&1; then
    echo "DOTKtop: Electron indisponível — usando backend alternativo GTK/WebKitGTK." >&2
    exec python3 "$SCRIPT_DIR/dotktop-webkit.py" "$@"
  fi
  echo "DOTKtop: nenhum motor incorporado instalado (Electron/WebKitGTK). Usando modo compatível v0.4.0 (HUD + Chrome externo)." >&2
  MODE="--chrome-compat"
fi

# 2. Backend alternativo GTK + WebKitGTK
if [[ "$MODE" == "--webkit" || "$MODE" == "webkit" ]]; then
  exec python3 "$SCRIPT_DIR/dotktop-webkit.py" "$@"
fi

# 3. Modo compatível (HUD GTK4 + janela oficial Chrome/Chromium opcional)
if [[ "$MODE" == "--chrome-compat" || "$MODE" == "hud" || "$MODE" == "--hud" ]]; then
  HUD_SCRIPT="$SCRIPT_DIR/dotktop-hud.py"
  if [[ -f "$HUD_SCRIPT" ]] && python3 -c "import gi; gi.require_version('Gtk', '4.0')" >/dev/null 2>&1; then
    exec python3 "$HUD_SCRIPT" "$@"
  fi
  echo "DOTKtop: GTK4/PyGObject indisponível — abrindo janela oficial Chrome/Chromium em app-mode." >&2
  MODE="--chat"
fi

if [[ "$MODE" == "--chat" || "$MODE" == "--reopen-call" ]]; then
  : # argumentos restantes passados ao navegador
fi

URL="$(read_cfg officialUrl 'https://chatgpt.com/dots')"
BROWSER="$(read_cfg browserEngine 'google-chrome')"
PROFILE="$(read_cfg profileDirectory 'Default')"
WIDTH="$(read_cfg geometry.chatWidth '420')"
HEIGHT="$(read_cfg geometry.chatHeight '600')"

python3 - "$URL" <<'PY'
import sys
from urllib.parse import urlparse
u = urlparse(sys.argv[1])
host = (u.hostname or '').lower()
if u.scheme != 'https' or not (host == 'chatgpt.com' or host.endswith('.chatgpt.com')):
    print("URL bloqueada: use apenas endereço oficial https://chatgpt.com/...", file=sys.stderr)
    sys.exit(2)
if u.username or u.password:
    print("URL bloqueada: credenciais embutidas não são permitidas.", file=sys.stderr)
    sys.exit(2)
PY

if ! command -v "$BROWSER" >/dev/null 2>&1; then
  for candidate in google-chrome chromium chromium-browser brave-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      BROWSER="$candidate"
      break
    fi
  done
fi

if ! command -v "$BROWSER" >/dev/null 2>&1; then
  echo "DOTKtop: nenhum navegador Chrome/Chromium encontrado no PATH." >&2
  exit 3
fi

if [[ "$PROFILE" == *"/"* || "$PROFILE" == *".."* ]]; then
  echo "DOTKtop: profileDirectory inválido." >&2
  exit 4
fi

EXTRA_FLAGS=()
if [[ "${XDG_SESSION_TYPE:-}" == "wayland" ]]; then
  EXTRA_FLAGS+=(--ozone-platform-hint=auto)
fi

exec "$BROWSER" \
  "${EXTRA_FLAGS[@]}" \
  --profile-directory="$PROFILE" \
  --app="$URL" \
  --class=DOTKtop \
  --window-size="${WIDTH},${HEIGHT}" \
  "$@"
