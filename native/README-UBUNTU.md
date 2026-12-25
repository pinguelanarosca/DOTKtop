# DOTKtop — Ubuntu GNOME Wayland (v0.5.0)

Aplicativo autônomo dedicado ao seu **Dot oficial do ChatGPT** (`https://chatgpt.com/dots`), preservando integralmente perfis do Chrome/Chromium, **Codex Ponte Dot** e o Codex de execução.

## Implementação 05 — Aplicativo autônomo com superfície incorporada
- **Modo principal recomendado (`native/embedded-shell/`)**: shell Chromium incorporado (**Electron `BrowserWindow` + `WebContentsView`**) que apresenta o HUD de 4 estados (`Recolhido`, `Chat`, `Chamada`, `Ajustes`) e o `https://chatgpt.com/dots` oficial na **mesma janela Ubuntu**, sem depender de aba ou janela separada do Chrome nem da extensão MV3.
  - Perfil isolado em `~/.local/share/dotktop/embedded-profile` (`persist:dotktop-official`); nunca lê ou copia cookies/tokens do Chrome ou Codex.
  - Popups de autenticação oficial/SSO (`auth.openai.com`, `accounts.google.com`, `login.microsoftonline.com`, `appleid.apple.com`, etc.) abrem em modal controlado compartilhando a partição oficial isolada.
  - Permissão de microfone **explícita e revogável** (`permissions.microphone: "prompt"` por padrão); câmera, geolocalização e demais permissões permanecem negadas por padrão.
  - Sensor read-only embarcado via `preload-observer.js` (gerado de `native/browser-extension/content.js` por `scripts/sync-observer.mjs`) conectado diretamente ao monitor v0.4.0 (`dotktop-call-monitor.py`) via `monitor-bridge.js`, respeitando `fcntl.flock` (`exit 24`).
- **Backend alternativo (`native/dotktop-webkit.py`)**: GTK 4 + WebKitGTK 6.0 (fallback GTK 3 + WebKit2 4.1) com perfil isolado e confirmação explícita de microfone. Ressalva: passkeys/SSO/Turnstile e cancelamento de eco WebRTC sob PipeWire costumam ter menor paridade que Chromium.
- **Modo compatível opcional (`--chrome-compat`)**: mantém o HUD GTK4 + Chrome `--app=` + extensão MV3 (`fcackdgeooilpgnicbdoghhcfgpigbmg`) como alternativa opt-in.

## Instalação e prova de conceito no Ubuntu (sem sudo)
```bash
chmod +x native/*.sh native/*.py
./native/install.sh
dotktop-poc-check
```
Para ativar o shell autônomo Chromium incorporado no Ubuntu:
```bash
npm --prefix ~/.local/share/dotktop/current/native/embedded-shell install
dotktop
```
Para consultar/atualizar/reverter (preservando `active-call.lock`, checagens `.sh`/`.py`/`.js` e rollback automático):
- `dotktop --probe` / `dotktop-poc-check --json`
- `dotktop --embedded | --webkit | --chrome-compat | --chat`
- `dotktop-updater --check | --update | --rollback`
- `dotktop-call-monitor --status | --acknowledge | --reopen | --cancel-recovery`

## Testes e homologação pendente
- `node --test native/tests/test_embedded_shell.mjs`
- `python3 native/tests/test_call_monitor_e2e.py`
- **Pendente no Ubuntu real**: instalação do binário `electron` (ou `WebKitGTK`), login humano oficial em `https://chatgpt.com/dots` (incluindo SSO/2FA), concessão real de microfone no PipeWire, chamada WebRTC com entrada/saída de áudio e conferência visual dos 4 modos sob GNOME Wayland.
