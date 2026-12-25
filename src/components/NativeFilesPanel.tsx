import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { NATIVE_FILES, type NativeFileEntry } from '../lib/nativeFiles';

function triggerDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function NativeFilesPanel() {
  const [selectedId, setSelectedId] = useState(NATIVE_FILES[0].id);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeFile: NativeFileEntry =
    NATIVE_FILES.find((file) => file.id === selectedId) ?? NATIVE_FILES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedId(activeFile.id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard opcional
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[310px_minmax(0,1fr)]">
      <aside className="rounded-2xl border border-[#232A37] bg-[#11151C] p-4 space-y-3">
        <div className="px-1">
          <p className="text-xs text-[#94A3B8]">Ubuntu GNOME Wayland · sem sudo</p>
          <h1 className="mt-1 text-lg font-semibold text-[#F1F5F9]">Arquivos nativos DOTKtop</h1>
        </div>
        <nav aria-label="Lista de arquivos nativos" className="max-h-[600px] space-y-1 overflow-y-auto">
          {NATIVE_FILES.map((file) => {
            const active = file.id === activeFile.id;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => setSelectedId(file.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                  active ? 'bg-[#1D2330] text-white' : 'text-[#CBD5E1] hover:bg-[#161B24]'
                }`}
              >
                <div className="font-mono text-xs font-medium">{file.filename}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-[#94A3B8]">{file.role}</div>
              </button>
            );
          })}
        </nav>
      </aside>

      <section className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-[#232A37] bg-[#11151C]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232A37] px-5 py-4">
          <div className="min-w-0">
            <div className="truncate font-mono text-sm font-medium text-[#F1F5F9]">{activeFile.path}</div>
            <div className="mt-0.5 text-xs text-[#94A3B8]">{activeFile.role}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3344] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#161B24] whitespace-nowrap"
            >
              {copiedId === activeFile.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copiedId === activeFile.id ? 'Copiado' : 'Copiar'}</span>
            </button>
            <button
              type="button"
              onClick={() => triggerDownload(activeFile.filename, activeFile.content)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2F6FED] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#255ED1] whitespace-nowrap"
            >
              <Download size={13} aria-hidden="true" />
              <span>Baixar</span>
            </button>
          </div>
        </div>
        <pre className="max-h-[620px] flex-1 overflow-auto bg-[#090B10] p-5 font-mono text-[12px] leading-relaxed text-[#E2E8F0]">
          <code>{activeFile.content}</code>
        </pre>
      </section>
    </div>
  );
}
