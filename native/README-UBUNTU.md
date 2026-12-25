# DOTKtop — Ubuntu GNOME Wayland

HUD flutuante nativo e dedicado ao seu **Dot oficial do ChatGPT** (`https://chatgpt.com/dots`), preservando integralmente perfis do Chrome/Chromium, **Codex Ponte Dot** e o Codex de execução.

## Implementação 04 — Confiabilidade, IPC único e recuperação opcional
- **Classificador DOM (`native/browser-extension/content.js`)**:
  - Prioridade estrita: erros bloqueantes (`auth_error`, `rate_limit`, `service_unavailable`) → `call_disconnected` → `call_reconnecting` → `call_connecting` → `call_active` (regex com fronteira de palavra: `"disconnected"` nunca casa com `"connect"`).
  - Botão de desligar sozinho nunca confirma `call_active` se houver estado explícito de queda ou transição.
  - Clique em encerrar marca intenção pendente; `user_hangup` só é emitido quando a interface confirma término/desaparecimento (clique abortado mantém a chamada ativa).
  - Observação restrita de `characterData` apenas em nós de status dentro do painel de chamada (jamais lê mensagens do chat).
  - Escopo SPA dinâmico (`/dots` vs `/other` + `conversationKey`) e `reconfirm_state` automático após reconexão do Native Messaging.
- **Isolamento (`native/browser-extension/background.js`)**: posse restrita ao escopo `/dots`; outras abas não assumem chamada nem contaminam eventos globais de rede/mic sem `explicitHandover: true`.
- **Monitor de único proprietário (`native/dotktop-call-monitor.py`)**:
  - `fcntl.flock` exclusivo em `call-monitor-host.lock` — host secundário é recusado (`exit 24`) sem destruir `call-monitor.sock` vivo.
  - Socket Unix não-bloqueante com framing por bytes (UTF-8 fragmentado, múltiplas mensagens, limites rígidos e backpressure contra cliente lento).
  - Watchdog ativo mesmo com host vivo: expiração de heartbeat leva a `desconhecido` mantendo `active-call.lock`.
  - `network_restored`/`mic_restored` atualizam apenas disponibilidade; som/notificação `reconnected` ocorre exclusivamente em `call_active` confirmado.
  - Nova queda real após recuperação alerta imediatamente (mesma ou outra causa).
  - `Reabrir chamada` não reseta o estado de chamada; aguarda confirmação real.
  - Recuperação automática **opcional** (`recovery.enabled: false` por padrão; `maxAttempts: 3`, `backoffSeconds: [3, 10, 30]`): atua apenas em queda involuntária na mesma conversa usando controles oficiais disponíveis, cancelável a qualquer momento no HUD ou `--cancel-recovery`, e bloqueada em encerramento manual, troca de conversa, erro de autenticação, limite de uso ou serviço indisponível.
- **Instalador e Atualizador (`native/install.sh`, `native/dotktop-updater.sh`)**:
  - Versão lida de `package.json` (`0.4.0`); SHA lido do Git real quando presente (senão `shaSource: "artifact"` e `sha: ""`, sem SHA fictício).
  - `run_health_check` valida cada script `.sh` e `.py` individualmente.
  - Revalidação de `active-call.lock` imediatamente antes da troca de symlink e do reinício do HUD.
  - Verificação real de sobrevivência do novo HUD com rollback automático consistente se falhar.

## Instalação e diagnóstico (sem sudo)
```bash
chmod +x native/*.sh native/*.py
./native/install.sh --with-extension-host
./native/register-native-host.sh --verify
```
Comandos úteis:
- `dotktop` (HUD nativo) / `dotktop --chat` (janela Chrome oficial)
- `dotktop-call-monitor --status`
- `dotktop-call-monitor --acknowledge`
- `dotktop-call-monitor --reopen`
- `dotktop-call-monitor --cancel-recovery`
- `dotktop-updater --check | --update | --rollback`
- `python3 native/tests/test_call_monitor_e2e.py`

## Limitações honestas e homologação pendente
- **Pendente no Ubuntu real**: carga unpacked da extensão MV3 (`fcackdgeooilpgnicbdoghhcfgpigbmg`), conferência dos seletores DOM oficiais em `https://chatgpt.com/dots` autenticado, validação do controle real de retomada automática e teste visual GTK 4 / `win.present()` sob GNOME Wayland.
- Clientes Wayland padrão não forçam posição absoluta nem `keep-above` sem extensão do compositor; notificação crítica persistente + som atuam como alternativa suportada.
