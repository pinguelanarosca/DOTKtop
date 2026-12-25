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
      // Silencioso caso clipboard não esteja disponível no sandbox
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="rounded-xl border border-[#1E304F] bg-[#0C1526] p-4 space-y-3">
        <div className="px-1">
          <p className="text-xs text-[#94A7C4]">Ubuntu GNOME Wayland · sem sudo</p>
          <h1 className="mt-1 text-lg font-semibold text-white">Arquivos nativos</h1>
        </div>
        <nav aria-label="Lista de arquivos nativos" className="space-y-1">
          {NATIVE_FILES.map((file) => {
            const active = file.id === activeFile.id;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => setSelectedId(file.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full rounded-lg px-3 py-2.5 text-left transition-colors ${
                  active ? 'bg-[#172540] text-white' : 'text-[#C7D4EA] hover:bg-[#111D33]'
                }`}
              >
                <div className="font-mono text-xs font-medium">{file.filename}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-[#94A7C4]">{file.role}</div>
              </button>
            );
          })}
        </nav>
      </aside>

      <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[#1E304F] bg-[#0C1526]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E304F] px-5 py-4">
          <div className="min-w-0">
            <div className="font-mono text-sm font-medium text-white truncate">{activeFile.path}</div>
            <div className="mt-0.5 text-xs text-[#94A7C4]">{activeFile.role}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B4269] px-3 py-1.5 text-xs font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
            >
              {copiedId === activeFile.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copiedId === activeFile.id ? 'Copiado' : 'Copiar'}</span>
            </button>
            <button
              type="button"
              onClick={() => triggerDownload(activeFile.filename, activeFile.content)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
            >
              <Download size={13} aria-hidden="true" />
              <span>Baixar</span>
            </button>
          </div>
        </div>
        <pre className="max-h-[620px] flex-1 overflow-auto bg-[#070D19] p-5 font-mono text-[12px] leading-relaxed text-[#D7E2F2]">
          <code>{activeFile.content}</code>
        </pre>
      </section>
    </div>
  );
}
