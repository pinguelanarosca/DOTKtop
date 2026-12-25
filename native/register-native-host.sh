#!/usr/bin/env bash
# DOTKtop — Registro opt-in, reversível e no escopo do usuário do host Native Messaging.
# Não exige sudo, não altera perfis de navegador e não sobrescreve manifests alheios.

set -euo pipefail

SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dotktop"
BIN_DIR="$HOME/.local/bin"
HOST_WRAPPER="$BIN_DIR/dotktop-call-monitor-host"
if [[ ! -x "$HOST_WRAPPER" ]]; then
  HOST_WRAPPER="$SCRIPT_DIR/dotktop-call-monitor-host.sh"
fi

HOST_NAME="org.dotktop.call_monitor"
EXTENSION_ID="fcackdgeooilpgnicbdoghhcfgpigbmg"
ALLOWED_ORIGIN="chrome-extension://${EXTENSION_ID}/"

CHROME_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/google-chrome/NativeMessagingHosts"
CHROMIUM_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/chromium/NativeMessagingHosts"
BRAVE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/BraveSoftware/Brave-Browser/NativeMessagingHosts"

ACTION="register"
TARGETS=()
FORCE="false"

for arg in "$@"; do
  case "$arg" in
    --chrome) TARGETS+=("$CHROME_DIR") ;;
    --chromium) TARGETS+=("$CHROMIUM_DIR") ;;
    --brave) TARGETS+=("$BRAVE_DIR") ;;
    --all) TARGETS=("$CHROME_DIR" "$CHROMIUM_DIR" "$BRAVE_DIR") ;;
    --unregister) ACTION="unregister" ;;
    --verify) ACTION="verify" ;;
    --force) FORCE="true" ;;
    -h|--help)
      cat <<'EOF'
Uso: register-native-host.sh [--chrome|--chromium|--brave|--all] [--unregister|--verify] [--force]
Sem flags de navegador, detecta navegadores já configurados no perfil do usuário (ou usa google-chrome/chromium).
EOF
      exit 0
      ;;
  esac
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  for d in "$CHROME_DIR" "$CHROMIUM_DIR" "$BRAVE_DIR"; do
    if [[ -d "$(dirname "$d")" ]]; then
      TARGETS+=("$d")
    fi
  done
  if [[ ${#TARGETS[@]} -eq 0 ]]; then
    TARGETS=("$CHROME_DIR" "$CHROMIUM_DIR")
  fi
fi

is_dotktop_manifest() {
  local file="$1"
  python3 - "$file" "$HOST_NAME" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], 'r', encoding='utf-8'))
    ok = (
        data.get("name") == sys.argv[2]
        and "dotktop-call-monitor-host" in str(data.get("path", ""))
    )
    sys.exit(0 if ok else 1)
except Exception:
    sys.exit(1)
PY
}

if [[ "$ACTION" == "unregister" ]]; then
  for dir in "$CHROME_DIR" "$CHROMIUM_DIR" "$BRAVE_DIR"; do
    file="$dir/${HOST_NAME}.json"
    if [[ -f "$file" ]]; then
      if is_dotktop_manifest "$file"; then
        rm -f "$file"
        echo "Removido manifest DOTKtop: $file"
      else
        echo "Preservado manifest não pertencente ao DOTKtop: $file" >&2
      fi
    fi
  done
  exit 0
fi

if [[ "$ACTION" == "verify" ]]; then
  found=0
  for dir in "${TARGETS[@]}"; do
    file="$dir/${HOST_NAME}.json"
    if [[ -f "$file" ]]; then
      python3 - "$file" "$ALLOWED_ORIGIN" <<'PY'
import json, os, sys
p, expected_origin = sys.argv[1], sys.argv[2]
data = json.load(open(p, 'r', encoding='utf-8'))
assert data.get("name") == "org.dotktop.call_monitor", "name inválido"
assert data.get("type") == "stdio", "type inválido"
assert data.get("allowed_origins") == [expected_origin], f"allowed_origins inesperado: {data.get('allowed_origins')}"
host_path = data.get("path", "")
assert os.path.isabs(host_path) and os.access(host_path, os.X_OK), f"path não executável: {host_path}"
print(f"OK: {p} -> {host_path} ({expected_origin})")
PY
      found=1
    fi
  done
  if [[ $found -eq 0 ]]; then
    echo "Nenhum manifest $HOST_NAME registrado ainda (instalação opt-in pendente)."
    exit 1
  fi
  exit 0
fi

# Registra apenas quando solicitado (opt-in) e sem sobrescrever manifest de terceiros
for dir in "${TARGETS[@]}"; do
  mkdir -p "$dir"
  file="$dir/${HOST_NAME}.json"
  if [[ -f "$file" ]] && ! is_dotktop_manifest "$file" && [[ "$FORCE" != "true" ]]; then
    echo "Aviso: $file pertence a outro aplicativo e não foi sobrescrito (use --force se desejar)." >&2
    continue
  fi
  python3 - "$file" "$HOST_NAME" "$HOST_WRAPPER" "$ALLOWED_ORIGIN" <<'PY'
import json, os, sys
out_file, name, path, origin = sys.argv[1], sys.argv[2], os.path.abspath(sys.argv[3]), sys.argv[4]
payload = {
    "name": name,
    "description": "DOTKtop Call Connection Monitor (read-only)",
    "path": path,
    "type": "stdio",
    "allowed_origins": [origin],
}
with open(out_file, 'w', encoding='utf-8') as fh:
    json.dump(payload, fh, indent=2)
    fh.write('\n')
os.chmod(out_file, 0o600)
PY
  echo "Host Native Messaging registrado: $file"
done

echo "Extensão ID estável: $EXTENSION_ID"
echo "Origem permitida: $ALLOWED_ORIGIN"
echo "Nota: a extensão em native/browser-extension/ precisa ser carregada manualmente pelo usuário em chrome://extensions (Modo desenvolvedor -> Carregar sem compactação)."
