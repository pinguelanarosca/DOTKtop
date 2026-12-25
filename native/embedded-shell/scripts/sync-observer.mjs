#!/usr/bin/env node
'use strict';

/**
 * Sincroniza/verifica native/embedded-shell/preload-observer.js a partir da
 * fonte única native/browser-extension/content.js — evitando divergência entre
 * o sensor da superfície incorporada e a extensão Chrome opcional.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.resolve(ROOT, '..', 'browser-extension', 'content.js');
const TARGET_PATH = path.join(ROOT, 'preload-observer.js');

const contentJs = fs.readFileSync(SOURCE_PATH, 'utf-8');

const header = `/**
 * ARQUIVO GERADO POR scripts/sync-observer.mjs a partir de ../browser-extension/content.js.
 * NÃO edite manualmente — edite content.js e execute: npm run sync-observer.
 *
 * Preload sandbox-safe do DOTKtop para a WebContentsView oficial https://chatgpt.com/*.
 * Mantém contextIsolation=true e nodeIntegration=false: o shim chrome.runtime existe
 * exclusivamente no escopo isolado do preload (nunca é exposto à página chatgpt.com).
 */
(function attachDotktopEmbeddedBridge() {
  if (typeof require === 'function') {
    try {
      const { ipcRenderer } = require('electron');
      const listeners = [];
      const shimChrome = {
        runtime: {
          sendMessage(msg) {
            try {
              ipcRenderer.send('dotktop:observer-event', msg);
            } catch {
              // canal fechado durante encerramento
            }
          },
          onMessage: {
            addListener(fn) {
              if (typeof fn === 'function') listeners.push(fn);
            },
          },
        },
      };
      // Disponível somente no mundo isolado do preload (sandbox)
      globalThis.__dotktopEmbeddedChrome = shimChrome;
      ipcRenderer.on('dotktop:observer-command', (_evt, cmd) => {
        for (const fn of listeners) {
          try {
            fn(cmd, { id: 'dotktop-embedded' }, (reply) => {
              if (cmd && cmd.requestId) {
                ipcRenderer.send('dotktop:observer-reply', { requestId: cmd.requestId, reply });
              }
            });
          } catch {
            // erro isolado do listener
          }
        }
      });
    } catch {
      // Ambiente de fixture/teste sem módulo electron: usa globalThis.chrome pré-definido
    }
  }
})();

`;

const footer = '';
const wrapped =
  header +
  `/* DOTKTOP_SHARED_OBSERVER_BEGIN */\n` +
  `const chrome = globalThis.__dotktopEmbeddedChrome || globalThis.chrome;\n` +
  contentJs +
  `\n/* DOTKTOP_SHARED_OBSERVER_END */\n` +
  footer;

const checkOnly = process.argv.includes('--check');
if (checkOnly) {
  if (!fs.existsSync(TARGET_PATH)) {
    console.error('preload-observer.js ausente. Execute: node scripts/sync-observer.mjs');
    process.exit(1);
  }
  const current = fs.readFileSync(TARGET_PATH, 'utf-8');
  if (current !== wrapped) {
    console.error('preload-observer.js fora de sincronia com browser-extension/content.js.');
    process.exit(1);
  }
  console.log('OBSERVER_SYNC_OK');
  process.exit(0);
}

fs.writeFileSync(TARGET_PATH, wrapped, 'utf-8');
console.log(`Gerado ${TARGET_PATH} (${wrapped.length} bytes)`);
