#!/usr/bin/env bash
# Dot Desktop v0.1 — Lançador dedicado para Ubuntu GNOME Wayland.
# Usa Chrome/Chromium em modo --app reutilizando o perfil selecionado pelo usuário.
# Nunca copia cookies/tokens, nunca usa proxy, nunca encerra o Codex Ponte Dot.

set -euo pipefail

CONFIG_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dot-desktop"
mkdir -p "$STATE_DIR"

if [[ ! -f "$CONFIG_FILE" ]]; then
  echo "Dot Desktop: configuração ausente em $CONFIG_FILE" >&2
  exit 1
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
  echo "Dot Desktop: nenhum navegador Chromium/Chrome encontrado no PATH." >&2
  exit 3
fi

# Sanitização simples do diretório de perfil (sem path traversal)
if [[ "$PROFILE" == *"/"* || "$PROFILE" == *".."* ]]; then
  echo "Dot Desktop: profileDirectory inválido." >&2
  exit 4
fi

# Se houver ação explícita de HUD, delega ao adaptador GTK4 leve
if [[ "${1:-}" == "--hud" ]]; then
  exec python3 "$(dirname "$0")/dot-desktop-hud.py"
fi

# No Wayland, prefere Ozone nativo quando suportado pelo navegador
EXTRA_FLAGS=()
if [[ "${XDG_SESSION_TYPE:-}" == "wayland" ]]; then
  EXTRA_FLAGS+=(--ozone-platform-hint=auto)
fi

exec "$BROWSER" \
  "${EXTRA_FLAGS[@]}" \
  --profile-directory="$PROFILE" \
  --app="$URL" \
  --class=DotDesktop \
  --window-size="${WIDTH},${HEIGHT}" \
  "$@"
