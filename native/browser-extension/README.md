# Extensão DOTKtop (MV3 Read-Only) — Carga e Autorização

Esta extensão observa exclusivamente sinais visuais suportados da chamada na origem `https://chatgpt.com/*` e os envia via **Chrome Native Messaging** ao host local `org.dotktop.call_monitor`.

## Limites de segurança e privacidade
- Permissões declaradas: apenas `nativeMessaging` e `host_permissions` restrito a `https://chatgpt.com/*`.
- **ID determinístico estável**: `fcackdgeooilpgnicbdoghhcfgpigbmg` (derivado da chave pública fixa em `manifest.json`).
- Não lê conteúdo de mensagens, títulos, histórico, cookies, localStorage ou credenciais.
- Não chama `getUserMedia`, não captura microfone/áudio e não intercepta tráfego privado.

## Passo 1 — Registrar o host Native Messaging (opt-in, sem sudo)
No repositório DOTKtop (ou após `./native/install.sh`):
```bash
./native/register-native-host.sh
```
Ou para restringir a um navegador específico (`--chrome`, `--chromium` ou `--brave`):
```bash
./native/register-native-host.sh --chrome
./native/register-native-host.sh --verify
```
Para reverter sem afetar manifests de terceiros:
```bash
./native/register-native-host.sh --unregister
```

## Passo 2 — Carregar a extensão no Chrome / Chromium
1. Abra `chrome://extensions` (ou `chromium://extensions`).
2. Ative **Modo do desenvolvedor** (*Developer mode*) no canto superior direito.
3. Clique em **Carregar sem compactação** (*Load unpacked*) e selecione a pasta `native/browser-extension/`.
4. Confirme que o ID exibido no cartão da extensão é exatamente:
   `fcackdgeooilpgnicbdoghhcfgpigbmg`
5. Recarregue uma aba aberta em `https://chatgpt.com/dots` (se houver).

## Passo 3 — Verificar conexão ponta a ponta
Com o HUD aberto (`dotktop`) ou no terminal:
```bash
dotktop-call-monitor --status
```
O arquivo `~/.local/state/dotktop/call-state.json` exibirá `hostConnected: true` assim que a extensão abrir a porta Native Messaging.

> **Nota honesta de homologação**: os seletores visuais de chamada em `content.js` foram validados em fixture DOM controlada e cabe ao usuário validar em sua sessão real autenticada em `https://chatgpt.com/dots` quais `data-testid` / `aria-label` aparecem na versão atual do cliente web.
