#!/usr/bin/env bash
# Dot Desktop v0.1 — Atualizador Git/Release integrado (escopo do usuário, sem sudo).
# - Nunca consulta repositório vazio ou não configurado.
# - Compara SHAs antes de baixar qualquer coisa.
# - Bloqueia em divergência, branch inválida, histórico reescrito ou origem alterada.
# - Adia reinício se houver chamada ou trabalho ativo (.active-call.lock).
# - Faz troca atômica via symlink e rollback automático se a validação falhar.
# - Nunca executa git reset/pull destrutivo em dados do usuário, commit ou push.

set -euo pipefail

CONFIG_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dot-desktop"
RELEASES_DIR="$BASE_DIR/releases"
STAGING_DIR="$BASE_DIR/staging"
CURRENT_LINK="$BASE_DIR/current"
PREVIOUS_LINK="$BASE_DIR/previous"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dot-desktop"
LOG_FILE="$STATE_DIR/updater.log"
ORIGIN_LOCK="$STATE_DIR/trusted-origin.url"
CALL_LOCK="$STATE_DIR/active-call.lock"

mkdir -p "$RELEASES_DIR" "$STAGING_DIR" "$STATE_DIR"

log() {
  local level="$1"
  shift
  printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$*" | tee -a "$LOG_FILE"
}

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

MODE="${1:---check}" # --check | --update | --rollback
REPO_URL="$(read_cfg updater.repoUrl '')"
BRANCH="$(read_cfg updater.branch 'main')"
INSTALLED_SHA="$(read_cfg installedSha '0000000000000000000000000000000000000000')"

if [[ "$MODE" == "--rollback" ]]; then
  if [[ -L "$PREVIOUS_LINK" && -d "$PREVIOUS_LINK" ]]; then
    PREV_TARGET="$(readlink -f "$PREVIOUS_LINK")"
    ln -sfn "$PREV_TARGET" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    log "WARN" "Rollback manual concluído para $PREV_TARGET"
    exit 0
  else
    log "ERROR" "Nenhuma versão anterior disponível para rollback."
    exit 1
  fi
fi

if [[ -z "$REPO_URL" ]]; then
  log "INFO" "Configuração pendente: updater.repoUrl está vazio. Nenhuma consulta realizada."
  exit 10
fi

# Bloqueia protocolos inseguros (permite HTTPS ou file:// explícito para teste local)
if [[ "$REPO_URL" != https://* && "$REPO_URL" != file://* && "$REPO_URL" != /* ]]; then
  log "ERROR" "Protocolo não permitido para REPO_URL: use HTTPS (ou file:// em teste local)."
  exit 11
fi

# Bloqueia origem alterada sem revisão manual
if [[ -f "$ORIGIN_LOCK" ]]; then
  PREV_ORIGIN="$(cat "$ORIGIN_LOCK")"
  if [[ -n "$PREV_ORIGIN" && "$PREV_ORIGIN" != "$REPO_URL" ]]; then
    log "ERROR" "Origem alterada ($PREV_ORIGIN -> $REPO_URL). Interrompido sem sobrescrever dados."
    exit 12
  fi
fi

# Consulta remota leve sem baixar o repositório inteiro
set +e
REMOTE_LINE="$(git ls-remote --heads "$REPO_URL" "refs/heads/${BRANCH}" 2>&1)"
LS_EXIT=$?
set -e

if [[ $LS_EXIT -ne 0 ]]; then
  log "ERROR" "Falha de rede ao consultar origem configurada: $REMOTE_LINE"
  exit 13
fi

REMOTE_SHA="$(printf '%s\n' "$REMOTE_LINE" | awk '{print $1}' | head -n1)"
if [[ -z "$REMOTE_SHA" ]]; then
  log "ERROR" "Branch '${BRANCH}' não encontrada em $REPO_URL."
  exit 14
fi

if [[ "$INSTALLED_SHA" == "$REMOTE_SHA" ]]; then
  log "INFO" "Atualizado: SHA local e remoto coincidem (${INSTALLED_SHA:0:7}). Nenhum download necessário."
  exit 0
fi

if [[ "$MODE" == "--check" ]]; then
  log "INFO" "Atualização disponível: ${INSTALLED_SHA:0:7} -> ${REMOTE_SHA:0:7}"
  exit 20
fi

# Fluxo --update: baixa para diretório temporário isolado e valida ancestralidade
TARGET_SHORT="${REMOTE_SHA:0:7}"
TMP_STAGE="$(mktemp -d "$STAGING_DIR/${TARGET_SHORT}-XXXXXX")"
cleanup() {
  rm -rf "$TMP_STAGE"
}
trap cleanup EXIT

log "INFO" "Baixando SHA fixado ${TARGET_SHORT} para diretório isolado..."
git clone --single-branch --branch "$BRANCH" "$REPO_URL" "$TMP_STAGE/repo" >>"$LOG_FILE" 2>&1
git -C "$TMP_STAGE/repo" checkout --detach "$REMOTE_SHA" >>"$LOG_FILE" 2>&1

# Verifica divergência / reescrita se houver SHA anterior no histórico
if [[ -n "$INSTALLED_SHA" && ! "$INSTALLED_SHA" =~ ^0+$ ]]; then
  if ! git -C "$TMP_STAGE/repo" cat-file -e "${INSTALLED_SHA}^{commit}" 2>/dev/null; then
    log "ERROR" "Histórico reescrito ou SHA local ausente na origem (${INSTALLED_SHA:0:7}). Interrompido."
    exit 15
  fi
  if ! git -C "$TMP_STAGE/repo" merge-base --is-ancestor "$INSTALLED_SHA" "$REMOTE_SHA"; then
    log "ERROR" "Divergência detectada entre ${INSTALLED_SHA:0:7} e ${TARGET_SHORT}. Interrompido."
    exit 16
  fi
fi

# Se houver checksums publicados, verifica integridade
if [[ -f "$TMP_STAGE/repo/SHA256SUMS" ]]; then
  (cd "$TMP_STAGE/repo" && sha256sum -c SHA256SUMS >>"$LOG_FILE" 2>&1) || {
    log "ERROR" "Falha na verificação SHA256SUMS. Pacote descartado."
    exit 17
  }
fi

# Build e validação antes da troca atômica
if [[ -f "$TMP_STAGE/repo/package.json" ]] && command -v npm >/dev/null 2>&1; then
  log "INFO" "Validando dependências e build no staging..."
  (
    cd "$TMP_STAGE/repo"
    npm ci --no-audit --no-fund >>"$LOG_FILE" 2>&1
    npm run build >>"$LOG_FILE" 2>&1
  ) || {
    log "ERROR" "Build falhou no staging. Versão instalada foi preservada intacta."
    exit 18
  }
fi

NEW_RELEASE="$RELEASES_DIR/$TARGET_SHORT"
rm -rf "$NEW_RELEASE"
mv "$TMP_STAGE/repo" "$NEW_RELEASE"

# Registra origem confiável apenas após primeira validação bem-sucedida
printf '%s' "$REPO_URL" > "$ORIGIN_LOCK"

# Não interrompe chamada ou trabalho em curso
if [[ -f "$CALL_LOCK" ]]; then
  log "WARN" "Atualização ${TARGET_SHORT} preparada em $NEW_RELEASE. Reinício adiado (chamada/trabalho ativo)."
  exit 21
fi

OLD_TARGET=""
if [[ -L "$CURRENT_LINK" ]]; then
  OLD_TARGET="$(readlink -f "$CURRENT_LINK")"
  ln -sfn "$OLD_TARGET" "$PREVIOUS_LINK.tmp"
  mv -Tf "$PREVIOUS_LINK.tmp" "$PREVIOUS_LINK"
fi

# Troca atômica
ln -sfn "$NEW_RELEASE" "$CURRENT_LINK.tmp"
mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"

# Verificação mínima pós-instalação com rollback automático
if [[ ! -f "$CURRENT_LINK/native/dot-desktop.sh" ]]; then
  log "ERROR" "Validação pós-instalação falhou. Executando rollback automático..."
  if [[ -n "$OLD_TARGET" && -d "$OLD_TARGET" ]]; then
    ln -sfn "$OLD_TARGET" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    log "WARN" "Rollback concluído para $OLD_TARGET"
  fi
  exit 19
fi

# Atualiza installedSha preservando todas as demais preferências XDG
python3 - "$CONFIG_FILE" "$REMOTE_SHA" <<'PY'
import json, sys
cfg_path, new_sha = sys.argv[1], sys.argv[2]
with open(cfg_path, 'r', encoding='utf-8') as f:
    data = json.load(f)
data['installedSha'] = new_sha
with open(cfg_path, 'w', encoding='utf-8') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write('\n')
PY

log "INFO" "Atualização concluída atomicamente para ${TARGET_SHORT}. Sessão oficial e preferências preservadas."
exit 0
