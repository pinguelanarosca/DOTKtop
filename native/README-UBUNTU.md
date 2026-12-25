# DOTKtop — Ubuntu GNOME Wayland (v0.5.0 · 05A)

Aplicativo autônomo dedicado ao seu **Dot oficial do ChatGPT** (`https://chatgpt.com/dots`), preservando integralmente perfis do Chrome/Chromium, **Codex Ponte Dot** e o Codex de execução.

## Correção 05A — Runtime Electron suportado e atualização completa
- **Electron fixado e suportado**: `electron@45.8.2` (confirmado em `https://releases.electronjs.org/schedule` e `npm view electron dist-tags` em dez/2026) com `native/embedded-shell/package-lock.json` (`lockfileVersion: 3`, `integrity` verificada). Exige **Node.js `>= 22.12.0`**.
- **Wayland nativo (Electron 45)**: sem dependência da flag removida `ELECTRON_OZONE_PLATFORM_HINT`; override explícito opcional apenas via `DOTKTOP_OZONE_PLATFORM=x11|wayland`. `sandbox`, `contextIsolation`, `webSecurity` e validação TLS permanecem estritamente ativos.
- **Permissões (Electron 45)**: `display-capture` é tratada separadamente de `media` e permanece negada por padrão; apenas microfone em `https://chatgpt.com` é elegível mediante consentimento explícito do usuário.
- **Instalação e atualização atômicas (`native/embedded-shell/install-runtime.sh`, `native/install.sh`, `native/dotktop-updater.sh`)**:
  - Staging isolado antes de trocar `current`, executando `npm ci --no-audit --no-fund` no diretório do release (sem reutilizar `node_modules` de outro release).
  - Valida binário executável, versão instalada == fixada (`45.8.2`), `sync-observer.mjs --check`, `main.js --self-check` e todos os scripts `.sh`/`.py`/`.js`.
  - Em falha, preserva o release ativo e impede atualização parcial.
  - Reinício seguro cobre `dotktop-embedded.pid` e `dotktop-hud.pid` (nunca Chrome/Codex) mantendo bloqueio de chamada ativa (`active-call.lock`).
  - Rollback restaura `current` para o release anterior junto ao seu próprio `node_modules` compatível, preservando `~/.local/share/dotktop/embedded-profile`.

## Instalação e comandos (sem sudo)
```bash
chmod +x native/*.sh native/*.py native/embedded-shell/*.sh
./native/install.sh
dotktop-poc-check
dotktop --embedded
```
Outros comandos:
- `dotktop --probe | --webkit | --chrome-compat | --chat`
- `dotktop-updater --check | --update | --rollback`
- `dotktop-call-monitor --status | --acknowledge | --reopen | --cancel-recovery`

## Testes e homologação pendente
- `node --test native/tests/test_embedded_shell.mjs`
- `python3 native/tests/test_call_monitor_e2e.py`
- **Pendente no Ubuntu real**: instalação do binário Electron real com bibliotecas gráficas/WebRTC/PipeWire, login humano em `https://chatgpt.com/dots` (incluindo SSO/2FA), permissão real de microfone e conferência visual dos 4 modos sob GNOME Wayland.
