#!/usr/bin/env bash
# DOTKtop — Instalador e validador isolado do runtime Electron (Correção 05A).
#
# Regras rígidas:
# - Exige package.json com versão exata fixada e package-lock.json válido.
# - Executa `npm ci --no-audit --no-fund` EXCLUSIVAMENTE no diretório informado.
# - Jamais copia, cria symlink ou reutiliza node_modules de outro release.
# - Valida binário executável, versão instalada == versão fixada, sync do sensor
#   e `node main.js --self-check`.
# - Não desativa sandbox, contextIsolation ou validação TLS.

set -euo pipefail

SHELL_DIR="${1:-}"
if [[ -z "$SHELL_DIR" || ! -d "$SHELL_DIR" ]]; then
  echo "Uso: install-runtime.sh <caminho-do-diretorio-embedded-shell>" >&2
  exit 2
fi

SHELL_DIR="$(readlink -f "$SHELL_DIR")"
PKG_JSON="$SHELL_DIR/package.json"
LOCK_JSON="$SHELL_DIR/package-lock.json"

if [[ ! -f "$PKG_JSON" ]]; then
  echo "DOTKtop runtime: package.json ausente em $SHELL_DIR" >&2
  exit 3
fi

if [[ ! -f "$LOCK_JSON" ]]; then
  echo "DOTKtop runtime: package-lock.json ausente em $SHELL_DIR (npm ci exige lockfile)" >&2
  exit 4
fi

if ! command -v node >/dev/null 2>&1; then
  echo "DOTKtop runtime: Node.js não encontrado no PATH (exigido >= 22.12.0)." >&2
  exit 5
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "DOTKtop runtime: npm não encontrado no PATH." >&2
  exit 6
fi

# Valida Node >= 22.12.0 e versão exata fixada de Electron em package.json
DECLARED_VER="$(node - "$PKG_JSON" <<'NODE'
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 12)) {
  console.error(`DOTKtop runtime: Node ${process.versions.node} incompatível com Electron 45 (exigido >= 22.12.0).`);
  process.exit(7);
}
const ver = String((pkg.devDependencies && pkg.devDependencies.electron) || '').trim();
if (!/^\d+\.\d+\.\d+$/.test(ver)) {
  console.error(`DOTKtop runtime: versão de electron não está fixada em package.json (${ver}).`);
  process.exit(8);
}
console.log(ver);
NODE
)"

# Instalação limpa e reproduzível somente neste release (sem reuso de outro diretório)
(
  cd "$SHELL_DIR"
  npm ci --no-audit --no-fund
) >&2

ELECTRON_BIN="$SHELL_DIR/node_modules/.bin/electron"
ELECTRON_PKG="$SHELL_DIR/node_modules/electron/package.json"

if [[ ! -x "$ELECTRON_BIN" ]]; then
  echo "DOTKtop runtime: binário executável ausente ou sem permissão em $ELECTRON_BIN" >&2
  exit 9
fi

if [[ ! -f "$ELECTRON_PKG" ]]; then
  echo "DOTKtop runtime: package.json de node_modules/electron ausente." >&2
  exit 10
fi

INSTALLED_VER="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version||'')" "$ELECTRON_PKG")"
if [[ "$INSTALLED_VER" != "$DECLARED_VER" ]]; then
  echo "DOTKtop runtime: divergência de versão (esperado $DECLARED_VER, instalado $INSTALLED_VER)." >&2
  exit 11
fi

# Verifica execução básica do binário (sem desativar sandbox/TLS)
BIN_REPORTED_VER=""
set +e
BIN_OUT="$(timeout 10 "$ELECTRON_BIN" --version 2>&1)"
BIN_RC=$?
set -e
if [[ $BIN_RC -ne 0 ]]; then
  echo "DOTKtop runtime: falha ao executar $ELECTRON_BIN --version (exit $BIN_RC): $BIN_OUT" >&2
  exit 12
fi
BIN_REPORTED_VER="$(printf '%s' "$BIN_OUT" | tr -d '[:space:]' | sed 's/^v//')"
if [[ -n "$BIN_REPORTED_VER" && "$BIN_REPORTED_VER" != "$DECLARED_VER" ]]; then
  echo "DOTKtop runtime: binário reportou versão $BIN_REPORTED_VER (esperado $DECLARED_VER)." >&2
  exit 13
fi

if [[ -f "$SHELL_DIR/scripts/sync-observer.mjs" ]]; then
  node "$SHELL_DIR/scripts/sync-observer.mjs" --check >&2
fi

node "$SHELL_DIR/main.js" --self-check >&2

# Emite resumo JSON estruturado em stdout para release-meta.json e diagnóstico
node - "$DECLARED_VER" "$INSTALLED_VER" "$ELECTRON_BIN" <<'NODE'
const [declared, installed, binary] = process.argv.slice(2);
console.log(JSON.stringify({
  engine: 'electron',
  declaredVersion: declared,
  installedVersion: installed,
  binary,
  ok: true,
}));
NODE
