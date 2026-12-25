#!/usr/bin/env bash
# Dot Desktop v0.1 — Registro seguro e opt-in de atalho global no GNOME.
# Verifica atalhos existentes antes de criar; NUNCA sobrescreve atalhos do usuário.

set -euo pipefail

SHORTCUT="${1:-<Super><Alt>d}"
SLOT="/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/dot-desktop/"
EXEC_CMD="$HOME/.local/bin/dot-desktop"

if ! command -v gsettings >/dev/null 2>&1; then
  echo "gsettings indisponível neste ambiente." >&2
  exit 1
fi

EXISTING_LIST="$(gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings)"

# Verifica se algum custom-keybinding existente já usa a mesma combinação
python3 - "$EXISTING_LIST" "$SHORTCUT" <<'PY'
import ast, subprocess, sys
raw_list, target = sys.argv[1], sys.argv[2].lower()
paths = ast.literal_eval(raw_list) if raw_list not in ('@as []', '[]') else []
for p in paths:
    if p.endswith('/dot-desktop/'):
        continue
    out = subprocess.check_output(
        ['gsettings', 'get', f'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:{p}', 'binding'],
        text=True,
    ).strip().strip("'").lower()
    if out == target:
        print(f"Conflito detectado: {p} já usa {target}. Nenhum atalho foi sobrescrito.", file=sys.stderr)
        sys.exit(2)
PY

# Adiciona somente o slot próprio sem remover outros atalhos
NEW_LIST="$(python3 - "$EXISTING_LIST" "$SLOT" <<'PY'
import ast, sys
raw_list, slot = sys.argv[1], sys.argv[2]
paths = ast.literal_eval(raw_list) if raw_list not in ('@as []', '[]') else []
if slot not in paths:
    paths.append(slot)
print(str(paths))
PY
)"

gsettings set org.gnome.settings-daemon.plugins.media-keys custom-keybindings "$NEW_LIST"
gsettings set "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:${SLOT}" name "Dot Desktop"
gsettings set "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:${SLOT}" command "$EXEC_CMD"
gsettings set "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:${SLOT}" binding "$SHORTCUT"

echo "Atalho $SHORTCUT registrado exclusivamente no slot dot-desktop."
