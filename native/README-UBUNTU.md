# Dot Desktop v0.1 — Ubuntu GNOME Wayland

Aplicação desktop dedicada ao seu **Dot existente do ChatGPT** (`https://chatgpt.com/dots`), com foco em privacidade, simplicidade e compatibilidade realista com **Ubuntu GNOME Wayland**.

## Princípios de segurança e isolamento
- Nenhum proxy, interceptação de sessão, cópia de cookies/tokens, scraping privado ou chave de API.
- Não cria outro agente ou chatbot e não usa Gemini para imitar o Dot.
- Não depende de `iframe`. Abre a conversa oficial em janela independente Chrome/Chromium (`--app=`) reutilizando o perfil selecionado por você.
- Preserva integralmente o Codex Ponte Dot, o Codex de execução e os perfis do navegador.
- Configuração local XDG em `~/.config/dot-desktop/config.json` sem credenciais, sessões ou histórico de conversa.

## Instalação (escopo do usuário, sem sudo)
```bash
chmod +x native/*.sh native/*.py
./native/install.sh
```
Para habilitar autostart opcional em `~/.config/autostart/dot-desktop.desktop`:
```bash
./native/install.sh --with-autostart
```

## Execução
- Janela dedicada Chrome/Chromium app-mode:
  ```bash
  dot-desktop
  ```
- HUD leve GTK4 (opcional, se PyGObject/GTK4 estiver instalado):
  ```bash
  dot-desktop --hud
  ```
- Registrar atalho global no GNOME (opt-in, não sobrescreve atalhos existentes):
  ```bash
  ./native/dot-desktop-gnome-hotkey.sh "<Super><Alt>d"
  ```

## Avisos sonoros de chamada
```bash
python3 native/dot-desktop-audio.py disconnected 35
python3 native/dot-desktop-audio.py reconnected 35
```
Observação: o cliente oficial do ChatGPT no navegador não expõe uma API pública de estado de chamada para apps externos. Portanto, os avisos sonoros permanecem preparados e não capturam/retransmitem áudio nem inventam estados falsos de conexão.

## Atualizador integrado
O campo `updater.repoUrl` inicia **vazio** (configuração pendente). Depois de definir um repositório Git HTTPS confiável (ou `file://` para teste local) em `~/.config/dot-desktop/config.json`:
```bash
dot-desktop-updater --check
dot-desktop-updater --update
dot-desktop-updater --rollback
```
- Compara SHAs via `git ls-remote` antes de baixar.
- Bloqueia em divergência, branch inválida, histórico reescrito ou origem alterada.
- Se `~/.local/state/dot-desktop/active-call.lock` existir, adia o reinício.
- Executa troca atômica via symlink (`current` / `previous`) e rollback automático se a validação pós-instalação falhar.

## Desinstalação
```bash
./native/uninstall.sh
```
Para remover também `~/.config/dot-desktop`:
```bash
./native/uninstall.sh --purge-config
```

## Limitações reais no GNOME Wayland
1. **Posicionamento absoluto (`x, y`) e "sempre acima"**: o GNOME Shell Wayland impede que aplicativos clientes movam suas próprias janelas para coordenadas arbitrárias ou forcem `keep-above` sem uma extensão do compositor. A alternativa suportada é usar o lançador nativo com atalho global e tamanho inicial (`--window-size=420,600`).
2. **Sinal confiável de queda/reconexão de chamada**: requer mecanismo suportado pelo cliente oficial; enquanto indisponível, o Dot Desktop preserva a interface oficial sem simular estados.
3. **Homologação remota**: pendente até a definição do `REPO_URL` Git confiável e execução em Ubuntu GNOME Wayland real.
