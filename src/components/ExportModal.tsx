import { useState } from 'react';
import { Check, Copy, Download, X } from 'lucide-react';
import { sanitizeConfigForExport, type DotDesktopConfig } from '../lib/config';
import { NATIVE_FILES } from '../lib/nativeFiles';

interface ExportModalProps {
  open: boolean;
  config: DotDesktopConfig;
  onClose: () => void;
}

export function ExportModal({ open, config, onClose }: ExportModalProps) {
  const [copiedCmd, setCopiedCmd] = useState(false);

  if (!open) return null;

  const cleanJson = JSON.stringify(sanitizeConfigForExport(config), null, 2);
  const commands = [
    'chmod +x native/*.sh native/*.py',
    './native/install.sh',
    'dotktop',
    '# Chat direto no Chrome/Chromium app-mode:',
    'dotktop --chat',
    '# Atualizador real:',
    'dotktop-updater --check',
  ].join('\n');

  const downloadConfig = () => {
    const blob = new Blob([`${cleanJson}\n`], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const copyCommands = async () => {
    try {
      await navigator.clipboard.writeText(commands);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      // Clipboard opcional
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-[#2B3344] bg-[#11151C] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#232A37] px-6 py-4">
          <div>
            <h2 id="export-modal-title" className="text-lg font-semibold text-[#F1F5F9]">
              Exportar pacote DOTKtop
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Escopo do usuário sem sudo · preserva Codex Ponte Dot e perfis Chrome
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de exportação"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-[#161B24] hover:text-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 p-6 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[#F1F5F9]">Instalação no Ubuntu GNOME Wayland</span>
              <button
                type="button"
                onClick={copyCommands}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#2B3344] px-2.5 py-1 text-[11px] text-[#E2E8F0] hover:bg-[#161B24]"
              >
                {copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copiedCmd ? 'Copiado' : 'Copiar comandos'}</span>
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-[#090B10] p-3.5 font-mono text-[11px] leading-relaxed text-[#93C5FD]">
              {commands}
            </pre>
          </div>

          <div className="space-y-2 border-t border-[#232A37] pt-4">
            <div className="font-medium text-[#F1F5F9]">Inventário nativo ({NATIVE_FILES.length} arquivos)</div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 font-mono text-[11px] text-[#CBD5E1]">
              {NATIVE_FILES.map((f) => (
                <div key={f.id}>{f.path}</div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#232A37] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#2B3344] px-4 py-2 text-xs font-medium text-[#E2E8F0] hover:bg-[#161B24]"
            >
              Fechar
            </button>
            <button
              type="button"
              onClick={downloadConfig}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2F6FED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#255ED1]"
            >
              <Download size={14} aria-hidden="true" />
              <span>Baixar config.json</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
