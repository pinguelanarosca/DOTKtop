#!/usr/bin/env bash
# DOTKtop — Atualizador Git/Release integrado (escopo do usuário, SEM sudo).
# Correções da Implementação 02:
# - Lock de concorrência (evita duas atualizações simultâneas).
# - Nunca remove o diretório atualmente ativo.
# - Respeita lockfile real: package-lock.json (npm ci), bun.lock (bun install) ou fallback npm install.
# - Garante chmod +x em todos os scripts após atualização.
# - Checagem real de saúde pós-instalação (sintaxe bash/python + --self-check + --self-test).
# - Reinício exclusivo do DOTKtop via PID file (nunca encerra Chrome ou Codex Ponte Dot).
# - Persiste appVersion e installedSha consistentemente na atualização E no rollback.
# - Protege origem já configurada (exige --confirm-origin-change para trocar).

set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dotktop"
CONFIG_FILE="$CONFIG_DIR/config.json"
LEGACY_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/dot-desktop/config.json"
BASE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dotktop"
RELEASES_DIR="$BASE_DIR/releases"
STAGING_DIR="$BASE_DIR/staging"
CURRENT_LINK="$BASE_DIR/current"
PREVIOUS_LINK="$BASE_DIR/previous"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dotktop"
LOG_FILE="$STATE_DIR/updater.log"
ORIGIN_LOCK="$STATE_DIR/trusted-origin.url"
CALL_LOCK="$STATE_DIR/active-call.lock"
HUD_PID_FILE="$STATE_DIR/dotktop-hud.pid"
MUTEX_DIR="$STATE_DIR/updater.mutex"

mkdir -p "$CONFIG_DIR" "$RELEASES_DIR" "$STAGING_DIR" "$STATE_DIR"

if [[ ! -f "$CONFIG_FILE" && -f "$LEGACY_CONFIG" ]]; then
  cp -n "$LEGACY_CONFIG" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
fi

log() {
  local level="$1"
  shift
  printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$*" | tee -a "$LOG_FILE"
}

# Lock atômico contra execução concorrente
if ! mkdir "$MUTEX_DIR" 2>/dev/null; then
  log "ERROR" "Outra instância do atualizador DOTKtop já está em execução."
  exit 22
fi
release_mutex() {
  rmdir "$MUTEX_DIR" 2>/dev/null || true
}
trap release_mutex EXIT

read_cfg() {
  python3 - "$CONFIG_FILE" "$1" "$2" <<'PY'
import json, sys
path, dotted, default = sys.argv[1], sys.argv[2], sys.argv[3]
if not path:
    print(default); sys.exit(0)
try:
    with open(path, 'r', encoding='utf-8') as f:
        data = json.load(f)
except FileNotFoundError:
    print(default); sys.exit(0)
cur = data
for part in dotted.split('.'):
    if isinstance(cur, dict) and part in cur:
        cur = cur[part]
    else:
        print(default); sys.exit(0)
print(cur)
PY
}

write_version_meta() {
  local target_sha="$1"
  local target_version="$2"
  python3 - "$CONFIG_FILE" "$target_sha" "$target_version" <<'PY'
import json, sys
cfg_path, new_sha, new_ver = sys.argv[1], sys.argv[2], sys.argv[3]
with open(cfg_path, 'r', encoding='utf-8') as f:
    data = json.load(f)
data['installedSha'] = new_sha
data['appVersion'] = new_ver
with open(cfg_path, 'w', encoding='utf-8') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write('\n')
PY
}

read_release_meta() {
  local rel_dir="$1"
  local field="$2"
  local fallback="$3"
  python3 - "$rel_dir/release-meta.json" "$field" "$fallback" <<'PY'
import json, sys
p, field, fallback = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    data = json.load(open(p, 'r', encoding='utf-8'))
    print(data.get(field, fallback))
except Exception:
    print(fallback)
PY
}

run_health_check() {
  local rel_dir="$1"
  local native_dir="$rel_dir/native"
  [[ -d "$native_dir" ]] || return 1
  chmod +x "$native_dir/"*.sh "$native_dir/"*.py 2>/dev/null || true
  bash -n "$native_dir/"*.sh || return 1
  python3 -m py_compile "$native_dir/"*.py || return 1
  if [[ -f "$native_dir/dotktop-hud.py" ]]; then
    python3 "$native_dir/dotktop-hud.py" --self-check >>"$LOG_FILE" 2>&1 || return 1
  fi
  if [[ -f "$native_dir/dotktop-call-monitor.py" ]]; then
    python3 "$native_dir/dotktop-call-monitor.py" --self-test >>"$LOG_FILE" 2>&1 || return 1
  fi
  return 0
}

restart_hud_only() {
  if [[ -f "$HUD_PID_FILE" ]]; then
    local old_pid
    old_pid="$(cat "$HUD_PID_FILE" 2>/dev/null || true)"
    if [[ -n "$old_pid" && "$old_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_pid" 2>/dev/null; then
      local cmdline
      cmdline="$(tr '\0' ' ' < "/proc/$old_pid/cmdline" 2>/dev/null || true)"
      if [[ "$cmdline" == *"dotktop-hud.py"* ]]; then
        log "INFO" "Reiniciando exclusivamente processo DOTKtop HUD (PID $old_pid)..."
        kill "$old_pid" 2>/dev/null || true
        sleep 0.5
        if [[ -f "$CURRENT_LINK/native/dotktop-hud.py" ]]; then
          nohup python3 "$CURRENT_LINK/native/dotktop-hud.py" >/dev/null 2>&1 &
          echo $! > "$HUD_PID_FILE"
        fi
      fi
    fi
  fi
}

MODE="${1:---check}" # --check | --update | --rollback
CONFIRM_ORIGIN_CHANGE="false"
for arg in "$@"; do
  if [[ "$arg" == "--confirm-origin-change" ]]; then
    CONFIRM_ORIGIN_CHANGE="true"
  fi
done

REPO_URL="$(read_cfg updater.repoUrl '')"
BRANCH="$(read_cfg updater.branch 'main')"
INSTALLED_SHA="$(read_cfg installedSha '0000000000000000000000000000000000000000')"
INSTALLED_VER="$(read_cfg appVersion '0.2.0')"

if [[ "$MODE" == "--rollback" ]]; then
  if [[ -L "$PREVIOUS_LINK" && -d "$PREVIOUS_LINK" ]]; then
    PREV_TARGET="$(readlink -f "$PREVIOUS_LINK")"
    ln -sfn "$PREV_TARGET" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    PREV_SHA="$(read_release_meta "$PREV_TARGET" sha "$INSTALLED_SHA")"
    PREV_VER="$(read_release_meta "$PREV_TARGET" version "$INSTALLED_VER")"
    write_version_meta "$PREV_SHA" "$PREV_VER"
    restart_hud_only
    log "WARN" "Rollback concluído para $PREV_TARGET (v$PREV_VER · ${PREV_SHA:0:7})."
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

if [[ "$REPO_URL" != https://* && "$REPO_URL" != file://* && "$REPO_URL" != /* ]]; then
  log "ERROR" "Protocolo não permitido para REPO_URL: use HTTPS (ou file:// em teste local)."
  exit 11
fi

if [[ -f "$ORIGIN_LOCK" ]]; then
  PREV_ORIGIN="$(cat "$ORIGIN_LOCK")"
  if [[ -n "$PREV_ORIGIN" && "$PREV_ORIGIN" != "$REPO_URL" && "$CONFIRM_ORIGIN_CHANGE" != "true" ]]; then
    log "ERROR" "Origem alterada ($PREV_ORIGIN -> $REPO_URL). Use --confirm-origin-change após revisão manual."
    exit 12
  fi
fi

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

TARGET_SHORT="${REMOTE_SHA:0:7}"
TMP_STAGE="$(mktemp -d "$STAGING_DIR/${TARGET_SHORT}-XXXXXX")"
cleanup_stage() {
  rm -rf "$TMP_STAGE"
  release_mutex
}
trap cleanup_stage EXIT

log "INFO" "Baixando SHA fixado ${TARGET_SHORT} em staging isolado..."
git clone --single-branch --branch "$BRANCH" "$REPO_URL" "$TMP_STAGE/repo" >>"$LOG_FILE" 2>&1
git -C "$TMP_STAGE/repo" checkout --detach "$REMOTE_SHA" >>"$LOG_FILE" 2>&1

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

if [[ -f "$TMP_STAGE/repo/SHA256SUMS" ]]; then
  (cd "$TMP_STAGE/repo" && sha256sum -c SHA256SUMS >>"$LOG_FILE" 2>&1) || {
    log "ERROR" "Falha na verificação SHA256SUMS. Pacote descartado."
    exit 17
  }
fi

# Instala/valida build respeitando o lockfile realmente presente
if [[ -f "$TMP_STAGE/repo/package.json" ]]; then
  log "INFO" "Validando dependências e build no staging..."
  (
    cd "$TMP_STAGE/repo"
    if [[ -f package-lock.json ]] && command -v npm >/dev/null 2>&1; then
      npm ci --no-audit --no-fund >>"$LOG_FILE" 2>&1
      npm run build >>"$LOG_FILE" 2>&1
    elif [[ -f bun.lock ]] && command -v bun >/dev/null 2>&1; then
      bun install --frozen-lockfile >>"$LOG_FILE" 2>&1
      bun run build >>"$LOG_FILE" 2>&1
    elif command -v npm >/dev/null 2>&1; then
      npm install --no-audit --no-fund >>"$LOG_FILE" 2>&1
      npm run build >>"$LOG_FILE" 2>&1
    else
      log "WARN" "Sem npm/bun disponível; pulando build web no staging."
    fi
  ) || {
    log "ERROR" "Build falhou no staging. Versão instalada foi preservada intacta."
    exit 18
  }
fi

# Extrai versão do package.json quando existir
NEW_VER="$(python3 - "$TMP_STAGE/repo/package.json" "$INSTALLED_VER" <<'PY'
import json, sys
try:
    print(json.load(open(sys.argv[1], 'r', encoding='utf-8')).get('version', sys.argv[2]))
except Exception:
    print(sys.argv[2])
PY
)"

cat > "$TMP_STAGE/repo/release-meta.json" <<EOF
{
  "version": "$NEW_VER",
  "sha": "$REMOTE_SHA",
  "previousVersion": "$INSTALLED_VER",
  "previousSha": "$INSTALLED_SHA"
}
EOF

# Nunca remove o diretório atualmente ativo
CURRENT_REAL=""
if [[ -L "$CURRENT_LINK" ]]; then
  CURRENT_REAL="$(readlink -f "$CURRENT_LINK")"
fi
NEW_RELEASE="$RELEASES_DIR/$TARGET_SHORT"
if [[ -n "$CURRENT_REAL" && "$CURRENT_REAL" == "$NEW_RELEASE" ]]; then
  log "ERROR" "Destino $NEW_RELEASE é o diretório ativo atual. Operação abortada por segurança."
  exit 23
fi
rm -rf "$NEW_RELEASE"
mv "$TMP_STAGE/repo" "$NEW_RELEASE"
chmod +x "$NEW_RELEASE/native/"*.sh "$NEW_RELEASE/native/"*.py 2>/dev/null || true

printf '%s' "$REPO_URL" > "$ORIGIN_LOCK"

# Adia reinício se houver chamada ou trabalho ativo (recupera lock órfão de PID morto antigo)
if [[ -f "$CALL_LOCK" ]]; then
  LOCK_STATUS="$(python3 - "$CALL_LOCK" <<'PY'
import json, os, sys, time
p = sys.argv[1]
now = time.time()
try:
    data = json.load(open(p, 'r', encoding='utf-8'))
    pid = data.get('pid')
    state = data.get('state', 'desconhecido')
    updated = float(data.get('updatedAt', 0) or 0)
    alive = isinstance(pid, int) and pid > 0
    if alive:
        try:
            os.kill(pid, 0)
        except OSError:
            alive = False
    if not alive and (now - updated) >= 300:
        print("STALE")
    else:
        print(f"ACTIVE:{state}")
except Exception:
    try:
        age = now - os.stat(p).st_mtime
        print("STALE" if age >= 300 else "ACTIVE:desconhecido")
    except Exception:
        print("ACTIVE:desconhecido")
PY
)"
  if [[ "$LOCK_STATUS" == "STALE" ]]; then
    log "WARN" "Lock órfão recuperado ($CALL_LOCK); prosseguindo com a atualização."
    rm -f "$CALL_LOCK"
  else
    log "WARN" "Atualização ${TARGET_SHORT} (v$NEW_VER) validada em $NEW_RELEASE. Reinício adiado ($LOCK_STATUS)."
    exit 21
  fi
fi

OLD_TARGET="$CURRENT_REAL"
if [[ -n "$OLD_TARGET" && -d "$OLD_TARGET" ]]; then
  ln -sfn "$OLD_TARGET" "$PREVIOUS_LINK.tmp"
  mv -Tf "$PREVIOUS_LINK.tmp" "$PREVIOUS_LINK"
fi

# Troca atômica
ln -sfn "$NEW_RELEASE" "$CURRENT_LINK.tmp"
mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"

# Checagem real de saúde (sintaxe + self-check HUD + self-test monitor)
if ! run_health_check "$CURRENT_LINK"; then
  log "ERROR" "Checagem de saúde falhou após troca atômica. Executando rollback automático..."
  if [[ -n "$OLD_TARGET" && -d "$OLD_TARGET" ]]; then
    ln -sfn "$OLD_TARGET" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    PREV_SHA="$(read_release_meta "$OLD_TARGET" sha "$INSTALLED_SHA")"
    PREV_VER="$(read_release_meta "$OLD_TARGET" version "$INSTALLED_VER")"
    write_version_meta "$PREV_SHA" "$PREV_VER"
    log "WARN" "Rollback automático concluído para $OLD_TARGET (v$PREV_VER · ${PREV_SHA:0:7})."
  fi
  exit 19
fi

write_version_meta "$REMOTE_SHA" "$NEW_VER"
restart_hud_only
log "INFO" "Atualização concluída atomicamente: v$NEW_VER (${TARGET_SHORT}). Preferências e sessão oficial preservadas."
exit 0
