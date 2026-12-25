# DOTKtop — Ubuntu GNOME Wayland

HUD flutuante nativo e dedicado ao seu **Dot oficial do ChatGPT** (`https://chatgpt.com/dots`), preservando integralmente perfis do Chrome/Chromium, **Codex Ponte Dot** e o Codex de execução.

## Fluxo ponta a ponta da Implementação 03 (Alertas Reais de Chamada)
```
content.js (https://chatgpt.com/*, read-only)
  -> background.js (isolamento por tabId + sessionId)
  -> org.dotktop.call_monitor (dotktop-call-monitor-host.sh -> dotktop-call-monitor.py --native-messaging)
  -> ~/.local/state/dotktop/call-state.json (estado atômico)
     ~/.local/state/dotktop/active-call.lock (lock em ativa/conectando/reconectando/desconhecido)
     ~/.local/state/dotktop/call-monitor.sock (broadcast em tempo real)
  -> dotktop-hud.py (banner persistente + Reconhecer + Reabrir chamada + win.present())
     dotktop-audio.py (volume dinâmico de ~/.config/dotktop/config.json)
     notify-send --urgency=critical (fallback GNOME Wayland com ação Reabrir chamada)
```

- **7 estados distintos**: `inativa`, `conectando`, `ativa`, `reconectando`, `desconectada`, `encerramento_intencional`, `desconhecido`.
- **Zero falsos positivos por silêncio**: `silence_or_pause`, `processing_delay`, `no_response_timeout` e `page_unloading` (reload/navegação) nunca simulam queda confirmada.
- **Volume `0` e desabilitação respeitados**: `dotktop-call-monitor.py` lê `~/.config/dotktop/config.json` dinamicamente; com `audio.volume = 0` ou `audio.enabled = false`, nenhum processo de áudio é disparado.

## Instalação (escopo do usuário, sem sudo)
```bash
chmod +x native/*.sh native/*.py
./native/install.sh
```
Para incluir registro opt-in do host Native Messaging no mesmo passo:
```bash
./native/install.sh --with-extension-host
```
Guia detalhado da extensão MV3 (ID fixo `fcackdgeooilpgnicbdoghhcfgpigbmg`): veja `native/browser-extension/README.md`.

## Uso e Diagnóstico
- HUD nativo estilizado: `dotktop`
- Chat oficial direto (Chrome/Chromium app-mode): `dotktop --chat`
- Consultar estado persistido e lock atual: `dotktop-call-monitor --status`
- Reconhecer alerta persistente via CLI: `dotktop-call-monitor --acknowledge`
- Limpar lock órfão manualmente se necessário: `dotktop-call-monitor --reset-stale`
- Verificar host Native Messaging registrado: `./native/register-native-host.sh --verify`
- Verificar / atualizar / reverter:
  ```bash
  dotktop-updater --check
  dotktop-updater --update
  dotktop-updater --rollback
  ```
- Auto-testes locais (sem GUI):
  ```bash
  python3 native/dotktop-call-monitor.py --self-test
  python3 native/dotktop-hud.py --self-check
  python3 native/tests/test_call_monitor_e2e.py
  ```

## Limitações reais no GNOME Wayland e Homologação
1. Clientes Wayland padrão não podem forçar posição absoluta (`x, y`) nem `keep-above` sem extensão do compositor.
2. Em desconexão confirmada (`bringToFrontOnDisconnect: true`), o HUD solicita foco via `win.present()`, mas o compositor GNOME pode apenas marcar janela pronta; por isso a notificação crítica persistente (`notify-send --urgency=critical --expire-time=0`) + alerta sonoro atuam em conjunto.
3. **Homologação local do usuário**: a detecção automática de `call_connecting` / `call_active` / `call_reconnecting` no cliente real `https://chatgpt.com/dots` depende de testar os seletores DOM de `content.js` na sessão autenticada do usuário no Ubuntu, pois este ambiente isolado não possui acesso à sua conta ChatGPT nem sessão gráfica GNOME ativa.
