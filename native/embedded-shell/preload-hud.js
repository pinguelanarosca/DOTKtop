'use strict';

/**
 * DOTKtop — Preload mínimo e seguro da interface HUD interna (ui/hud.html).
 * Expõe apenas comandos explícitos e sanitizados via contextBridge.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dotktopShell', {
  getBootstrap: () => ipcRenderer.invoke('dotktop:get-bootstrap'),
  setMode: (mode) => ipcRenderer.invoke('dotktop:set-mode', mode),
  sendMonitorCommand: (cmd) => ipcRenderer.invoke('dotktop:monitor-command', cmd),
  setMicrophoneDecision: (decision) => ipcRenderer.invoke('dotktop:set-mic-decision', decision),
  respondPermissionPrompt: (payload) => ipcRenderer.invoke('dotktop:permission-response', payload),
  reloadOfficial: () => ipcRenderer.invoke('dotktop:reload-official'),
  openExternalOfficial: () => ipcRenderer.invoke('dotktop:open-external-official'),
  testAudio: (kind) => ipcRenderer.invoke('dotktop:test-audio', kind),
  runUpdater: (flag) => ipcRenderer.invoke('dotktop:run-updater', flag),
  onState: (cb) => ipcRenderer.on('dotktop:state', (_evt, snap) => cb(snap)),
  onPermissionPrompt: (cb) => ipcRenderer.on('dotktop:permission-prompt', (_evt, req) => cb(req)),
  onShellStatus: (cb) => ipcRenderer.on('dotktop:shell-status', (_evt, info) => cb(info)),
});
