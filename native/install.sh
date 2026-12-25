#!/usr/bin/env bash
# DOTKtop — Instalador atômico e completo no escopo do usuário (SEM sudo) — Correção 05A.
#
# - Realiza staging isolado em releases/.staging-<pid> ANTES de tocar current ou previous.
# - Instala e valida automaticamente o runtime Electron fixado via `npm ci` (lockfile)
#   usando native/embedded-shell/install-runtime.sh.
# - Jamais reutiliza node_modules de outro release.
# - Em caso de falha na instalação do runtime ou validação, aborta e preserva integralmente
#   o release ativo e o perfil isolado do usuário (~/.local/share/dotktop/embedded-profile).

set -euo pipefail

SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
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

APP_VERSION="$(python3 - "$REPO_ROOT/package.json" "$SCRIPT_DIR/config.example.json" <<'PY'
import json, sys
for p, k in [(sys.argv[1], "version"), (sys.argv[2], "appVersion")]:
    try:
        v = str(json.load(open(p, "r", encoding="utf-8")).get(k, "")).strip()
        if v:
            print(v)
            sys.exit(0)
    except Exception:
        pass
print("0.5.0")
PY
)"

INSTALLED_SHA=""
SHA_SOURCE="artifact"
if command -v git >/dev/null 2>&1 && git -C "$REPO_ROOT" rev-parse --verify HEAD >/dev/null 2>&1; then
  INSTALLED_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  SHA_SOURCE="git"
fi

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
- Instala automaticamente o runtime Electron fixado (npm ci + validação) em staging antes de trocar current.
- Sem --with-extension-host, o host Native Messaging Chrome NÃO é registrado automaticamente (opt-in).
EOF
      exit 0
      ;;
  esac
done

REL_KEY="$APP_VERSION"
if [[ -n "$INSTALLED_SHA" ]]; then
  REL_KEY="${APP_VERSION}-${INSTALLED_SHA:0:7}"
fi
RELEASES_DIR="$BASE_DIR/releases"
RELEASE_DIR="$RELEASES_DIR/$REL_KEY"
STAGE_DIR="$RELEASES_DIR/.staging-$$-$(date +%s)"

mkdir -p "$RELEASES_DIR" "$BIN_DIR" "$CONFIG_DIR" "$APP_DIR" "$STATE_DIR"

cleanup_stage() {
  if [[ -n "${STAGE_DIR:-}" && -d "$STAGE_DIR" ]]; then
    rm -rf "$STAGE_DIR"
  fi
}
trap cleanup_stage EXIT

# 1. Prepara staging isolado (exclui node_modules local para garantir npm ci limpo)
mkdir -p "$STAGE_DIR/native"
cp -a "$SCRIPT_DIR/." "$STAGE_DIR/native/"
rm -rf "$STAGE_DIR/native/embedded-shell/node_modules"
chmod +x "$STAGE_DIR/native/"*.sh "$STAGE_DIR/native/"*.py "$STAGE_DIR/native/embedded-shell/"*.sh 2>/dev/null || true

# 2. Instala e valida runtime Electron fixado DENTRO do staging (antes de trocar current)
EMBEDDED_RUNTIME_JSON='{"engine":"electron","ok":false}'
RUNTIME_SCRIPT="$STAGE_DIR/native/embedded-shell/install-runtime.sh"
if [[ ! -f "$RUNTIME_SCRIPT" ]]; then
  echo "DOTKtop: install-runtime.sh ausente em $RUNTIME_SCRIPT. Instalação abortada sem alterar release ativo." >&2
  exit 18
fi

echo "Instalando e validando runtime Electron em staging ($STAGE_DIR)..."
if ! EMBEDDED_RUNTIME_JSON="$(bash "$RUNTIME_SCRIPT" "$STAGE_DIR/native/embedded-shell")"; then
  echo "DOTKtop: falha ao instalar/validar o runtime incorporado. Release ativo preservado intacto." >&2
  exit 19
fi

PREV_TARGET=""
if [[ -L "$BASE_DIR/current" && -d "$BASE_DIR/current" ]]; then
  PREV_TARGET="$(readlink -f "$BASE_DIR/current")"
fi

PREV_VERSION=""
PREV_SHA=""
if [[ -n "$PREV_TARGET" && -f "$PREV_TARGET/release-meta.json" ]]; then
  PREV_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("version",""))' "$PREV_TARGET/release-meta.json" 2>/dev/null || true)"
  PREV_SHA="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha",""))' "$PREV_TARGET/release-meta.json" 2>/dev/null || true)"
fi

python3 - "$STAGE_DIR/release-meta.json" "$APP_VERSION" "$INSTALLED_SHA" "$SHA_SOURCE" "$PREV_VERSION" "$PREV_SHA" "$EMBEDDED_RUNTIME_JSON" <<'PY'
import json, sys
out, ver, sha, src, pver, psha, emb_raw = sys.argv[1:]
try:
    emb = json.loads(emb_raw)
except Exception:
    emb = {"engine": "electron", "ok": False}
with open(out, "w", encoding="utf-8") as fh:
    json.dump(
        {
            "version": ver,
            "sha": sha,
            "shaSource": src,
            "previousVersion": pver,
            "previousSha": psha,
            "embeddedRuntime": emb,
        },
        fh,
        indent=2,
        ensure_ascii=False,
    )
    fh.write("\n")
PY

# 3. Move staging validado para o diretório final (preserva release anterior em caso de rollback)
if [[ -n "$PREV_TARGET" && "$PREV_TARGET" == "$(readlink -f "$RELEASE_DIR" 2>/dev/null || echo '')" ]]; then
  REL_KEY="${REL_KEY}-$(date +%s)"
  RELEASE_DIR="$RELEASES_DIR/$REL_KEY"
fi
rm -rf "$RELEASE_DIR"
mv "$STAGE_DIR" "$RELEASE_DIR"
STAGE_DIR=""

if [[ -n "$PREV_TARGET" && "$PREV_TARGET" != "$(readlink -f "$RELEASE_DIR")" ]]; then
  ln -sfn "$PREV_TARGET" "$BASE_DIR/previous.tmp"
  mv -Tf "$BASE_DIR/previous.tmp" "$BASE_DIR/previous"
fi

ln -sfn "$RELEASE_DIR" "$BASE_DIR/current.tmp"
mv -Tf "$BASE_DIR/current.tmp" "$BASE_DIR/current"

# Comandos principais DOTKtop + symlink de compatibilidade dot-desktop
ln -sfn "$BASE_DIR/current/native/dotktop.sh" "$BIN_DIR/dotktop"
ln -sfn "$BASE_DIR/current/native/dotktop-updater.sh" "$BIN_DIR/dotktop-updater"
ln -sfn "$BASE_DIR/current/native/dotktop-call-monitor.py" "$BIN_DIR/dotktop-call-monitor"
ln -sfn "$BASE_DIR/current/native/dotktop-call-monitor-host.sh" "$BIN_DIR/dotktop-call-monitor-host"
ln -sfn "$BASE_DIR/current/native/register-native-host.sh" "$BIN_DIR/dotktop-register-host"
ln -sfn "$BASE_DIR/current/native/dotktop-poc-check.py" "$BIN_DIR/dotktop-poc-check"
ln -sfn "$BIN_DIR/dotktop" "$BIN_DIR/dot-desktop"

# Preserva configuração existente ou migra legado sem apagar o arquivo antigo
if [[ ! -f "$CONFIG_FILE" ]]; then
  if [[ -f "$LEGACY_CONFIG" ]]; then
    cp "$LEGACY_CONFIG" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
    echo "Configuração legada preservada e copiada para $CONFIG_FILE."
  else
    cp "$BASE_DIR/current/native/config.example.json" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
  fi
fi

# Sincroniza versão e SHA reais instalados preservando preferências e perfil isolado
python3 - "$CONFIG_FILE" "$APP_VERSION" "$INSTALLED_SHA" <<'PY'
import json, sys
p, ver, sha = sys.argv[1:]
data = json.load(open(p, "r", encoding="utf-8"))
data["appVersion"] = ver
if sha:
    data["installedSha"] = sha
with open(p, "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
PY

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=DOTKtop
Comment=Aplicativo autônomo para o Dot oficial do ChatGPT
Exec=$BIN_DIR/dotktop --embedded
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
  echo "Para habilitar observação opcional via extensão Chrome/Chromium, execute:"
  echo "  $BIN_DIR/dotktop-register-host"
fi

ELECTRON_EFF="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("installedVersion","?"))' "$EMBEDDED_RUNTIME_JSON" 2>/dev/null || echo "?")"
echo "DOTKtop v$APP_VERSION instalado em $RELEASE_DIR (shaSource=$SHA_SOURCE, sha=${INSTALLED_SHA:-indisponivel}, electron=$ELECTRON_EFF)."
echo "Ícone: $ICON_PATH"
echo "Configuração XDG: $CONFIG_FILE"
echo "Executar modo autônomo: $BIN_DIR/dotktop --embedded"
echo "Diagnóstico efetivo: $BIN_DIR/dotktop-poc-check"
