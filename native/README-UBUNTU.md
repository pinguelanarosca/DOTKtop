# DOTKtop — Ubuntu GNOME Wayland

HUD flutuante nativo e dedicado ao seu **Dot oficial do ChatGPT** (`https://chatgpt.com/dots`), preservando integralmente perfis do Chrome/Chromium, **Codex Ponte Dot** e o Codex de execução.

## Identidade e correções da Implementação 02
- Nome definitivo: **DOTKtop** (ícone próprio de boina em `native/assets/dotktop-icon.png`).
- **Correção de symlink**: `dotktop.sh` usa `readlink -f "$0"` antes de carregar `dotktop-hud.py` (corrige o bug em `~/.local/bin/dot-desktop`).
- **HUD nativo estilizado**: `dotktop-hud.py` usa GTK 4 + CSS grafite quase preto com avatar real de boina, 4 estados (`Recolhido`, `Chat`, `Chamada`, `Ajustes`) e botões ligados diretamente ao `dotktop-updater.sh`.
- **Atualizador real (`https://github.com/pinguelanarosca/DOTKtop.git`, branch `main`)**:
  - Mutex contra execução concorrente;
  - Nunca remove o diretório atualmente ativo;
  - Detecta lockfile real (`package-lock.json` → `npm ci`, `bun.lock` → `bun install --frozen-lockfile`, fallback `npm install`);
  - Checagem real de saúde (`bash -n`, `py_compile`, `dotktop-hud.py --self-check`, `dotktop-call-monitor.py --self-test`);
  - Reinício exclusivo do processo `dotktop-hud.py` (via PID file);
  - Persistência consistente de `appVersion` e `installedSha` na atualização e no rollback.

## Instalação (escopo do usuário, sem sudo)
```bash
chmod +x native/*.sh native/*.py
./native/install.sh
```
O instalador migra de forma não-destrutiva `~/.config/dot-desktop/config.json` para `~/.config/dotktop/config.json` (se existir) e mantém symlink de compatibilidade `dot-desktop -> dotktop`.

## Uso
- HUD nativo estilizado: `dotktop`
- Abrir diretamente a janela oficial Chrome/Chromium app-mode: `dotktop --chat`
- Verificar / atualizar / reverter:
  ```bash
  dotktop-updater --check
  dotktop-updater --update
  dotktop-updater --rollback
  ```
- Avisos sonoros discretos:
  ```bash
  python3 native/dotktop-audio.py disconnected 40
  python3 native/dotktop-audio.py reconnected 40
  python3 native/dotktop-audio.py unknown_warning 40
  ```
- Auto-teste local do monitor de chamada:
  ```bash
  python3 native/dotktop-call-monitor.py --self-test
  ```

## Extensão read-only opcional (Chrome Native Messaging)
A pasta `native/browser-extension/` contém uma extensão MV3 mínima restrita a `https://chatgpt.com/*` e `nativeMessaging` (`org.dotktop.call_monitor`). Ela não lê mensagens, tokens, cookies nem captura áudio.
- **Pendente de homologação no Ubuntu**: confirmar os seletores DOM reais de chamada ativa/desconectada na sua conta ChatGPT autenticada antes de depender da detecção automática da interface oficial.

## Limitações reais no GNOME Wayland
1. Clientes Wayland padrão não podem forçar posição absoluta (`x, y`) nem `keep-above` sem extensão do compositor.
2. Quando não for possível trazer o HUD para primeiro plano em perda confirmada de chamada, a alternativa suportada é a notificação crítica persistente (`notify-send --urgency=critical --expire-time=0`) com ação **Reabrir chamada** + sinal sonoro imediato.
