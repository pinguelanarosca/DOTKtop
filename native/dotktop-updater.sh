#!/usr/bin/env bash
# DOTKtop — Atualizador Git/Release integrado (escopo do usuário, SEM sudo).
# Implementação 04:
# - run_health_check valida CADA script .sh e .py individualmente (corrige glob bash -n).
# - Revalida active-call.lock imediatamente antes da troca de symlink E antes do reinício do HUD.
# - Nunca atualiza/reinicia quando chamada está ativa, conectando, reconectando ou desconhecida.
# - restart_hud_only verifica que o novo processo HUD realmente permanece vivo; se falhar,
#   faz rollback automático consistente de symlink + appVersion/installedSha + HUD anterior.
# - Nunca encerra Chrome, Chromium, chamada ativa ou Codex Ponte Dot.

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
EMBEDDED_PID_FILE="$STATE_DIR/dotktop-embedded.pid"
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
try:
    data = json.load(open(path, 'r', encoding='utf-8'))
except Exception:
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
import json, os, sys, tempfile
cfg_path, new_sha, new_ver = sys.argv[1], sys.argv[2], sys.argv[3]
with open(cfg_path, 'r', encoding='utf-8') as f:
    data = json.load(f)
data['installedSha'] = new_sha
data['appVersion'] = new_ver
fd, tmp = tempfile.mkstemp(prefix='.cfg.', dir=os.path.dirname(cfg_path))
with os.fdopen(fd, 'w', encoding='utf-8') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write('\n')
os.replace(tmp, cfg_path)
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

check_call_lock() {
  if [[ ! -f "$CALL_LOCK" ]]; then
    echo "NONE"
    return 0
  fi
  python3 - "$CALL_LOCK" <<'PY'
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
}

ensure_no_active_call_or_defer() {
  local context_label="$1"
  local lock_status
  lock_status="$(check_call_lock)"
  if [[ "$lock_status" == "NONE" ]]; then
    return 0
  fi
  if [[ "$lock_status" == "STALE" ]]; then
    log "WARN" "Lock órfão recuperado ($CALL_LOCK) em $context_label; prosseguindo."
    rm -f "$CALL_LOCK"
    return 0
  fi
  log "WARN" "Operação adiada em $context_label ($lock_status)."
  return 21
}

run_health_check() {
  local rel_dir="$1"
  local native_dir="$rel_dir/native"
  [[ -d "$native_dir" ]] || return 1
  local script
  local sh_count=0
  for script in "$native_dir/"*.sh; do
    [[ -f "$script" ]] || continue
    chmod +x "$script" 2>/dev/null || true
    bash -n "$script" >>"$LOG_FILE" 2>&1 || return 1
    sh_count=$((sh_count + 1))
  done
  [[ $sh_count -gt 0 ]] || return 1

  local py_file
  for py_file in "$native_dir/"*.py; do
    [[ -f "$py_file" ]] || continue
    chmod +x "$py_file" 2>/dev/null || true
    python3 -m py_compile "$py_file" >>"$LOG_FILE" 2>&1 || return 1
  done

  if [[ -f "$native_dir/dotktop-hud.py" ]]; then
    python3 "$native_dir/dotktop-hud.py" --self-check >>"$LOG_FILE" 2>&1 || return 1
  fi
  if [[ -f "$native_dir/dotktop-call-monitor.py" ]]; then
    python3 "$native_dir/dotktop-call-monitor.py" --self-test >>"$LOG_FILE" 2>&1 || return 1
  fi
  if [[ -f "$native_dir/dotktop-webkit.py" ]]; then
    python3 "$native_dir/dotktop-webkit.py" --self-check >>"$LOG_FILE" 2>&1 || return 1
  fi
  if [[ -d "$native_dir/embedded-shell" ]] && command -v node >/dev/null 2>&1; then
    local js_file
    for js_file in "$native_dir/embedded-shell/"*.js "$native_dir/embedded-shell/ui/"*.js; do
      [[ -f "$js_file" ]] || continue
      node --check "$js_file" >>"$LOG_FILE" 2>&1 || return 1
    done
    if [[ -f "$native_dir/embedded-shell/scripts/sync-observer.mjs" ]]; then
      node "$native_dir/embedded-shell/scripts/sync-observer.mjs" --check >>"$LOG_FILE" 2>&1 || return 1
    fi
    if [[ -f "$native_dir/embedded-shell/main.js" ]]; then
      node "$native_dir/embedded-shell/main.js" --self-check >>"$LOG_FILE" 2>&1 || return 1
    fi
  fi
  return 0
}

restart_active_dotktop_processes() {
  # Revalida lock imediatamente antes de encerrar qualquer processo DOTKtop
  local lock_now
  lock_now="$(check_call_lock)"
  if [[ "$lock_now" == ACTIVE:* ]]; then
    log "WARN" "Reinício cancelado no último instante ($lock_now)."
    return 21
  fi

  local restarted_any=0

  # 1. Reinicia processo autônomo incorporado (Electron + WebContentsView), se ativo
  if [[ -f "$EMBEDDED_PID_FILE" ]]; then
    local old_emb_pid
    old_emb_pid="$(cat "$EMBEDDED_PID_FILE" 2>/dev/null || true)"
    if [[ -n "$old_emb_pid" && "$old_emb_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_emb_pid" 2>/dev/null; then
      local emb_cmd
      emb_cmd="$(tr '\0' ' ' < "/proc/$old_emb_pid/cmdline" 2>/dev/null || true)"
      if [[ "$emb_cmd" == *"embedded-shell"* || "$emb_cmd" == *"dotktop-embedded"* ]]; then
        local launcher_sh="$CURRENT_LINK/native/dotktop.sh"
        local electron_bin="$CURRENT_LINK/native/embedded-shell/node_modules/.bin/electron"
        if [[ ! -f "$launcher_sh" || ! -x "$electron_bin" ]]; then
          log "ERROR" "Launcher ou runtime Electron ausente em $CURRENT_LINK."
          return 1
        fi
        log "INFO" "Reiniciando exclusivamente DOTKtop autônomo (PID $old_emb_pid)..."
        kill "$old_emb_pid" 2>/dev/null || true
        sleep 0.4
        if kill -0 "$old_emb_pid" 2>/dev/null; then
          kill -TERM "$old_emb_pid" 2>/dev/null || true
          sleep 0.3
        fi
        nohup bash "$launcher_sh" --embedded >>"$LOG_FILE" 2>&1 &
        local new_emb_pid=$!
        echo "$new_emb_pid" > "$EMBEDDED_PID_FILE"
        sleep 0.6
        if ! kill -0 "$new_emb_pid" 2>/dev/null; then
          log "ERROR" "Novo processo DOTKtop autônomo (PID $new_emb_pid) encerrou prematuramente."
          return 1
        fi
        restarted_any=1
      fi
    fi
  fi

  # 2. Reinicia processo HUD GTK4 compatível, se ativo
  if [[ -f "$HUD_PID_FILE" ]]; then
    local old_pid
    old_pid="$(cat "$HUD_PID_FILE" 2>/dev/null || true)"
    if [[ -n "$old_pid" && "$old_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_pid" 2>/dev/null; then
      local cmdline
      cmdline="$(tr '\0' ' ' < "/proc/$old_pid/cmdline" 2>/dev/null || true)"
      if [[ "$cmdline" == *"dotktop-hud.py"* ]]; then
        local hud_script="$CURRENT_LINK/native/dotktop-hud.py"
        if [[ ! -f "$hud_script" ]]; then
          log "ERROR" "Script do HUD ausente em $hud_script."
          return 1
        fi
        log "INFO" "Reiniciando exclusivamente processo DOTKtop HUD (PID $old_pid)..."
        kill "$old_pid" 2>/dev/null || true
        sleep 0.4
        if kill -0 "$old_pid" 2>/dev/null; then
          kill -TERM "$old_pid" 2>/dev/null || true
          sleep 0.3
        fi
        nohup python3 "$hud_script" >>"$LOG_FILE" 2>&1 &
        local new_pid=$!
        echo "$new_pid" > "$HUD_PID_FILE"
        sleep 0.6
        if ! kill -0 "$new_pid" 2>/dev/null; then
          log "ERROR" "Novo HUD (PID $new_pid) encerrou prematuramente."
          return 1
        fi
        restarted_any=1
      fi
    fi
  fi

  return 0
}

rollback_to_target() {
  local target_dir="$1"
  local fallback_sha="$2"
  local fallback_ver="$3"
  if [[ -n "$target_dir" && -d "$target_dir" ]]; then
    ln -sfn "$target_dir" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    local r_sha r_ver
    r_sha="$(read_release_meta "$target_dir" sha "$fallback_sha")"
    r_ver="$(read_release_meta "$target_dir" version "$fallback_ver")"
    write_version_meta "$r_sha" "$r_ver"
    restart_active_dotktop_processes || true
    log "WARN" "Rollback concluído para $target_dir (v$r_ver · ${r_sha:0:7}). Perfil isolado e runtime compatível preservados."
    return 0
  fi
  return 1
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
INSTALLED_SHA="$(read_cfg installedSha '')"
INSTALLED_VER="$(read_cfg appVersion '0.5.0')"

if [[ "$MODE" == "--rollback" ]]; then
  if [[ -L "$PREVIOUS_LINK" && -d "$PREVIOUS_LINK" ]]; then
    ensure_no_active_call_or_defer "rollback" || exit 21
    PREV_TARGET="$(readlink -f "$PREVIOUS_LINK")"
    rollback_to_target "$PREV_TARGET" "$INSTALLED_SHA" "$INSTALLED_VER"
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

if [[ -n "$INSTALLED_SHA" && "$INSTALLED_SHA" == "$REMOTE_SHA" ]]; then
  log "INFO" "Atualizado: SHA local e remoto coincidem (${INSTALLED_SHA:0:7}). Nenhum download necessário."
  exit 0
fi

if [[ "$MODE" == "--check" ]]; then
  log "INFO" "Atualização disponível: ${INSTALLED_SHA:-indisponivel} -> ${REMOTE_SHA:0:7}"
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

# Instala e valida o runtime Electron isolado no staging ANTES de promover o release
EMBEDDED_RUNTIME_JSON='{"engine":"electron","ok":false}'
STAGE_SHELL="$TMP_STAGE/repo/native/embedded-shell"
if [[ -d "$STAGE_SHELL" ]]; then
  if [[ ! -f "$STAGE_SHELL/install-runtime.sh" ]]; then
    log "ERROR" "install-runtime.sh ausente em $STAGE_SHELL. Versão atual preservada."
    exit 19
  fi
  log "INFO" "Instalando e validando runtime Electron via npm ci no staging..."
  rm -rf "$STAGE_SHELL/node_modules"
  set +e
  EMBEDDED_RUNTIME_JSON="$(bash "$STAGE_SHELL/install-runtime.sh" "$STAGE_SHELL" 2>>"$LOG_FILE")"
  RT_RC=$?
  set -e
  if [[ $RT_RC -ne 0 ]]; then
    log "ERROR" "Instalação/validação do runtime incorporado falhou no staging (exit $RT_RC). Release ativo preservado."
    exit 19
  fi
fi

# Valida saúde do novo pacote ANTES de promover o release ou trocar o symlink ativo
if ! run_health_check "$TMP_STAGE/repo"; then
  log "ERROR" "Checagem de saúde falhou no staging. Versão atual preservada."
  exit 19
fi

NEW_VER="$(python3 - "$TMP_STAGE/repo/package.json" "$INSTALLED_VER" <<'PY'
import json, sys
try:
    print(json.load(open(sys.argv[1], 'r', encoding='utf-8')).get('version', sys.argv[2]))
except Exception:
    print(sys.argv[2])
PY
)"

python3 - "$TMP_STAGE/repo/release-meta.json" "$NEW_VER" "$REMOTE_SHA" "$INSTALLED_VER" "$INSTALLED_SHA" "$EMBEDDED_RUNTIME_JSON" <<'PY'
import json, sys
out, ver, sha, pver, psha, emb_raw = sys.argv[1:]
try:
    emb = json.loads(emb_raw)
except Exception:
    emb = {"engine": "electron", "ok": False}
with open(out, "w", encoding="utf-8") as fh:
    json.dump(
        {
            "version": ver,
            "sha": sha,
            "shaSource": "git",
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

CURRENT_REAL=""
if [[ -L "$CURRENT_LINK" ]]; then
  CURRENT_REAL="$(readlink -f "$CURRENT_LINK")"
fi
NEW_RELEASE="$RELEASES_DIR/$TARGET_SHORT"
if [[ -n "$CURRENT_REAL" && "$CURRENT_REAL" == "$NEW_RELEASE" ]]; then
  log "ERROR" "Destino $NEW_RELEASE é o diretório ativo atual. Operação abortada por segurança."
  exit 23
fi

# Revalida lock imediatamente antes da troca atômica (evita janela de corrida)
ensure_no_active_call_or_defer "pré-troca ($TARGET_SHORT)" || exit 21

rm -rf "$NEW_RELEASE"
mv "$TMP_STAGE/repo" "$NEW_RELEASE"
chmod +x "$NEW_RELEASE/native/"*.sh "$NEW_RELEASE/native/"*.py "$NEW_RELEASE/native/embedded-shell/"*.sh 2>/dev/null || true

printf '%s' "$REPO_URL" > "$ORIGIN_LOCK"

OLD_TARGET="$CURRENT_REAL"
if [[ -n "$OLD_TARGET" && -d "$OLD_TARGET" ]]; then
  ln -sfn "$OLD_TARGET" "$PREVIOUS_LINK.tmp"
  mv -Tf "$PREVIOUS_LINK.tmp" "$PREVIOUS_LINK"
fi

ln -sfn "$NEW_RELEASE" "$CURRENT_LINK.tmp"
mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"

write_version_meta "$REMOTE_SHA" "$NEW_VER"

set +e
restart_active_dotktop_processes
RESTART_RC=$?
set -e

if [[ $RESTART_RC -eq 21 ]]; then
  log "WARN" "Chamada iniciou durante cutover; rollback de symlink para manter consistência com HUD ativo."
  if [[ -n "$OLD_TARGET" && -d "$OLD_TARGET" ]]; then
    ln -sfn "$OLD_TARGET" "$CURRENT_LINK.tmp"
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    write_version_meta "$INSTALLED_SHA" "$INSTALLED_VER"
  fi
  exit 21
fi

if [[ $RESTART_RC -ne 0 ]]; then
  log "ERROR" "Novo HUD falhou ao iniciar após troca. Executando rollback automático..."
  rollback_to_target "$OLD_TARGET" "$INSTALLED_SHA" "$INSTALLED_VER" || true
  exit 19
fi

log "INFO" "Atualização concluída atomicamente: v$NEW_VER (${TARGET_SHORT}). Preferências e sessão oficial preservadas."
exit 0
