#!/usr/bin/env bash
# DOTKtop — Wrapper executável do host Native Messaging (org.dotktop.call_monitor).
# Chamado diretamente pelo Chrome/Chromium/Brave usando caminho absoluto.
set -euo pipefail

SCRIPT_DIR="$(dirname "$(readlink -f "$0")")"
exec python3 "$SCRIPT_DIR/dotktop-call-monitor.py" --native-messaging "$@"
