#!/usr/bin/env bash
# Wrapper de compatibilidade para instalações antigas (dot-desktop -> dotktop).
set -euo pipefail
REAL_DIR="$(dirname "$(readlink -f "$0")")"
exec "$REAL_DIR/dotktop.sh" "$@"
