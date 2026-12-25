#!/usr/bin/env bash
# DOTKtop — Lançador nativo para Ubuntu GNOME Wayland.
# Resolve o caminho real via readlink -f antes de localizar scripts vizinhos
# (corrige bug de symlink quando chamado como ~/.local/bin/dotktop ou dot-desktop).
# Preserva integralmente perfis do navegador, Codex Ponte Dot e Codex de execução.

set -euo pipefail

# Resolve symlink de forma portátil para Linux/Ubuntu
SCRIPT_PATH="$(readlink -f "$0")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dotktop"
LEGACY_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
CONFIG_FILE="$CONFIG_DIR/config.json"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dotktop"
mkdir -p "$CONFIG_DIR" "$STATE_DIR"

# Migração não-destrutiva da configuração legada v0.1, se presente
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

MODE="${1:-hud}"

# Modo HUD nativo estilizado (padrão do lançador DOTKtop)
if [[ "$MODE" == "hud" || "$MODE" == "--hud" ]]; then
  shift || true
  HUD_SCRIPT="$SCRIPT_DIR/dotktop-hud.py"
  if [[ -f "$HUD_SCRIPT" ]] && python3 -c "import gi; gi.require_version('Gtk', '4.0')" >/dev/null 2>&1; then
    exec python3 "$HUD_SCRIPT" "$@"
  fi
  echo "DOTKtop: GTK4/PyGObject indisponível — abrindo janela oficial Chrome/Chromium em app-mode." >&2
  MODE="--chat"
fi

if [[ "$MODE" == "--chat" || "$MODE" == "--reopen-call" ]]; then
  shift || true
fi

URL="$(read_cfg officialUrl 'https://chatgpt.com/dots')"
BROWSER="$(read_cfg browserEngine 'google-chrome')"
PROFILE="$(read_cfg profileDirectory 'Default')"
WIDTH="$(read_cfg geometry.chatWidth '420')"
HEIGHT="$(read_cfg geometry.chatHeight '600')"

# Validação estrita: apenas HTTPS oficial chatgpt.com (sem proxy ou domínio terceiro)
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
