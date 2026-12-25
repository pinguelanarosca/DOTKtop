import { useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_LOG_PATH,
  validateBranchName,
  validateRepoUrl,
  type DotDesktopConfig,
} from '../lib/config';
import {
  evaluateRepoComparison,
  formatShortSha,
  planAtomicUpdate,
  resolvePostInstallOutcome,
  UPDATER_STATUS_LABEL,
  UPDATER_TEST_FIXTURES,
  type UpdaterFixtureScenario,
  type UpdaterLogEntry,
  type UpdaterStatus,
} from '../lib/updater';

interface UpdaterPanelProps {
  config: DotDesktopConfig;
  activeCallInProgress: boolean;
  onConfigChange: (next: DotDesktopConfig) => void;
}

function nowIsoShort() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function UpdaterPanel({ config, activeCallInProgress, onConfigChange }: UpdaterPanelProps) {
  const [repoDraft, setRepoDraft] = useState(config.updater.repoUrl);
  const [branchDraft, setBranchDraft] = useState(config.updater.branch);
  const [confirmOriginChange, setConfirmOriginChange] = useState(false);
  const [status, setStatus] = useState<UpdaterStatus>(
    config.updater.repoUrl.trim() ? 'idle' : 'pending_config',
  );
  const [remoteSha, setRemoteSha] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [hasActiveWork, setHasActiveWork] = useState(false);
  const [lastFixture, setLastFixture] = useState<UpdaterFixtureScenario | null>(null);
  const [logs, setLogs] = useState<UpdaterLogEntry[]>([
    {
      timestamp: nowIsoShort(),
      level: 'info',
      message: `Repositório padrão: ${config.updater.repoUrl || 'pendente'} (branch ${config.updater.branch}). Execução Git real ocorre via dotktop-updater.sh no Ubuntu.`,
    },
  ]);

  const repoValidation = validateRepoUrl(repoDraft);
  const branchValidation = validateBranchName(branchDraft);
  const isChangingExistingOrigin =
    Boolean(config.updater.repoUrl.trim()) && repoDraft.trim() !== config.updater.repoUrl.trim();

  const appendLog = (level: UpdaterLogEntry['level'], message: string) => {
    setLogs((prev) => [{ timestamp: nowIsoShort(), level, message }, ...prev].slice(0, 40));
  };

  const handleSaveOrigin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoValidation.ok || !branchValidation.ok) {
      appendLog('error', repoValidation.error || branchValidation.error || 'Configuração inválida.');
      return;
    }
    if (isChangingExistingOrigin && !confirmOriginChange) {
      appendLog(
        'warn',
        'Origem já configurada. Marque a confirmação explícita antes de substituir o repositório confiável.',
      );
      return;
    }
    const cleanRepo = repoDraft.trim();
    const cleanBranch = branchDraft.trim();
    onConfigChange({
      ...config,
      updater: { ...config.updater, repoUrl: cleanRepo, branch: cleanBranch },
    });
    setConfirmOriginChange(false);
    setStatus(cleanRepo ? 'idle' : 'pending_config');
    appendLog('info', cleanRepo ? `Origem atualizada: ${cleanRepo} (${cleanBranch}).` : 'REPO_URL limpo.');
  };

  const handleRealCliHint = (flag: '--check' | '--update' | '--rollback') => {
    appendLog(
      'info',
      `Ambiente web sem acesso ao shell Ubuntu. No HUD nativo GTK4 ou terminal, execute: dotktop-updater ${flag}`,
    );
  };

  const handleRunFixture = (fixture: UpdaterFixtureScenario) => {
    setLastFixture(fixture);
    setProgress(25);
    const cmp = evaluateRepoComparison({
      configuredRepoUrl: repoDraft.trim() || config.updater.repoUrl,
      previousOriginUrl: repoDraft.trim() || config.updater.repoUrl,
      branch: branchDraft.trim() || 'main',
      ...fixture.comparison,
    });
    setRemoteSha(fixture.remoteSha);
    setStatus(cmp.status);
    appendLog(
      cmp.status === 'network_error' || cmp.status === 'diverged' ? 'error' : 'info',
      `[TESTE SINTÉTICO · ${fixture.label}] ${cmp.reason}`,
    );

    if (!cmp.canUpdate) {
      setProgress(cmp.status === 'up_to_date' ? 100 : 0);
      return;
    }
    const plan = planAtomicUpdate({
      targetSha: fixture.remoteSha ?? '',
      previousVersion: fixture.installedVersion,
      hasActiveCall: activeCallInProgress,
      hasActiveWork,
    });
    setProgress(65);
    if (fixture.id === 'novo') {
      appendLog('info', `[TESTE SINTÉTICO] Staging planejado em ${plan.stagingDir}.`);
      return;
    }
    const outcome = resolvePostInstallOutcome({
      buildSucceeded: fixture.buildSucceeds,
      healthCheckSucceeded: fixture.healthCheckSucceeds,
      deferRestart: plan.deferRestart,
    });
    setStatus(outcome.finalStatus);
    setProgress(outcome.finalStatus === 'build_failed' ? 50 : 100);
    appendLog(
      outcome.rolledBack || outcome.finalStatus === 'build_failed' ? 'warn' : 'info',
      `[TESTE SINTÉTICO · ${fixture.label}] ${outcome.summary}`,
    );
  };

  const handleApplySynthetic = () => {
    if (status !== 'update_available' || !remoteSha) return;
    const plan = planAtomicUpdate({
      targetSha: remoteSha,
      previousVersion: config.appVersion,
      hasActiveCall: activeCallInProgress,
      hasActiveWork,
    });
    const outcome = resolvePostInstallOutcome({
      buildSucceeded: lastFixture ? lastFixture.buildSucceeds : true,
      healthCheckSucceeded: lastFixture ? lastFixture.healthCheckSucceeds : true,
      deferRestart: plan.deferRestart,
    });
    setStatus(outcome.finalStatus);
    setProgress(100);
    appendLog(outcome.rolledBack ? 'warn' : 'info', `[TESTE SINTÉTICO] ${outcome.summary}`);
  };

  const statusTone =
    status === 'updated' || status === 'up_to_date'
      ? 'text-[#4ADE80]'
      : status === 'update_available' || status === 'deferred_active_call'
        ? 'text-[#93C5FD]'
        : status === 'pending_config' || status === 'idle'
          ? 'text-[#CBD5E1]'
          : 'text-[#FCA5A5]';

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-6 rounded-2xl border border-[#232A37] bg-[#11151C] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#232A37] pb-5">
          <div>
            <p className="text-xs text-[#94A3B8]">
              DOTKtop v{config.appVersion} · SHA {formatShortSha(config.installedSha)} · sem sudo
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#F1F5F9]">Atualizador integrado</h1>
          </div>
          <div className={`flex items-center gap-2 text-xs font-medium ${statusTone}`}>
            {status === 'updated' || status === 'up_to_date' ? (
              <CheckCircle2 size={15} aria-hidden="true" />
            ) : status === 'diverged' || status === 'network_error' || status === 'build_failed' || status === 'rolled_back' ? (
              <AlertTriangle size={15} aria-hidden="true" />
            ) : (
              <ShieldCheck size={15} aria-hidden="true" />
            )}
            <span>{UPDATER_STATUS_LABEL[status]}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 border-b border-[#232A37] pb-5 text-xs sm:grid-cols-3">
          <div>
            <div className="text-[#94A3B8]">Versão / SHA local</div>
            <div className="mt-1 font-mono tabular-nums text-sm text-[#F1F5F9]">
              v{config.appVersion} · {formatShortSha(config.installedSha)}
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">SHA remoto ({branchDraft || 'main'})</div>
            <div className="mt-1 font-mono tabular-nums text-sm text-[#F1F5F9]">{formatShortSha(remoteSha)}</div>
          </div>
          <div>
            <div className="text-[#94A3B8]">Repositório confiável</div>
            <div className="mt-1 truncate font-mono text-sm text-[#F1F5F9]">
              {config.updater.repoUrl.trim() || 'REPO_URL pendente'}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Progresso da verificação</span>
            <span className="tabular-nums font-mono">{progress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#090B10]">
            <div
              className="h-full rounded-full bg-[#2F6FED] transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>

        <form onSubmit={handleSaveOrigin} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_150px]">
            <div className="space-y-1.5">
              <label htmlFor="updater-repo-url" className="block text-xs font-medium text-[#CBD5E1]">
                Repositório Git confiável (REPO_URL)
              </label>
              <input
                id="updater-repo-url"
                type="text"
                value={repoDraft}
                onChange={(e) => setRepoDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 font-mono text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              />
              {!repoValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {repoValidation.error}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="updater-branch" className="block text-xs font-medium text-[#CBD5E1]">
                Branch
              </label>
              <input
                id="updater-branch"
                type="text"
                value={branchDraft}
                onChange={(e) => setBranchDraft(e.target.value)}
                className="w-full rounded-lg border border-[#2B3344] bg-[#090B10] px-3.5 py-2 font-mono text-xs text-white focus:border-[#2F6FED] focus:outline-none"
              />
            </div>
          </div>

          {isChangingExistingOrigin && (
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[#78350F] bg-[#261B0D] px-3.5 py-2.5 text-xs text-[#FDE68A]">
              <input
                type="checkbox"
                checked={confirmOriginChange}
                onChange={(e) => setConfirmOriginChange(e.target.checked)}
                className="h-4 w-4 accent-[#F59E0B]"
              />
              <span>Confirmo que revisei e desejo substituir a origem Git já configurada.</span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              className="rounded-lg border border-[#2B3344] px-3.5 py-2 text-xs font-medium text-[#E2E8F0] hover:bg-[#161B24] whitespace-nowrap"
            >
              Salvar origem
            </button>
            <button
              type="button"
              onClick={() => handleRealCliHint('--check')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#161B24] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1D2330] whitespace-nowrap"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Comando --check</span>
            </button>
            <button
              type="button"
              onClick={handleApplySynthetic}
              disabled={status !== 'update_available'}
              className="rounded-lg bg-[#2F6FED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#255ED1] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
            >
              Simular atualização
            </button>
            <button
              type="button"
              onClick={() => handleRealCliHint('--rollback')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#232A37] px-3 py-2 text-xs text-[#94A3B8] hover:text-white whitespace-nowrap"
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Comando --rollback</span>
            </button>
          </div>
        </form>

        <div className="grid grid-cols-1 gap-3 border-t border-[#232A37] pt-5 text-xs sm:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className="text-[#CBD5E1]">Busca automática ({config.updater.checkIntervalHours}h)</span>
            <input
              type="checkbox"
              checked={config.updater.autoCheck}
              onChange={(e) =>
                onConfigChange({ ...config, updater: { ...config.updater, autoCheck: e.target.checked } })
              }
              className="h-4 w-4 accent-[#2F6FED]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className="text-[#CBD5E1]">Instalação automática (opt-in)</span>
            <input
              type="checkbox"
              checked={config.updater.autoInstall}
              onChange={(e) =>
                onConfigChange({ ...config, updater: { ...config.updater, autoInstall: e.target.checked } })
              }
              className="h-4 w-4 accent-[#2F6FED]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3 sm:col-span-2">
            <span className="text-[#CBD5E1]">
              Adiar reinício quando houver trabalho/chamada ativa ({activeCallInProgress ? 'chamada ativa' : 'inativa'})
            </span>
            <input
              type="checkbox"
              checked={hasActiveWork}
              onChange={(e) => setHasActiveWork(e.target.checked)}
              className="h-4 w-4 accent-[#2F6FED]"
            />
          </label>
        </div>

        <div className="space-y-2 border-t border-[#232A37] pt-5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#F1F5F9]">Log de execução</span>
            <span className="font-mono text-[11px] text-[#94A3B8]">{DEFAULT_LOG_PATH}</span>
          </div>
          <div
            data-testid="updater-log"
            className="max-h-52 overflow-y-auto rounded-lg bg-[#090B10] p-3 font-mono text-[11px] leading-relaxed"
          >
            {logs.map((entry, idx) => (
              <div key={`${entry.timestamp}-${idx}`} className="py-0.5 text-[#CBD5E1]">
                <span className="text-[#64748B]">{entry.timestamp}</span>{' '}
                <span
                  className={
                    entry.level === 'error'
                      ? 'text-[#FCA5A5]'
                      : entry.level === 'warn'
                        ? 'text-[#FCD34D]'
                        : 'text-[#93C5FD]'
                  }
                >
                  [{entry.level.toUpperCase()}]
                </span>{' '}
                <span>{entry.message}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <aside className="rounded-2xl border border-[#232A37] bg-[#11151C] p-5 space-y-4">
        <div>
          <p className="text-xs text-[#94A3B8]">TESTE SINTÉTICO · máquina de estados</p>
          <h2 className="mt-1 text-base font-semibold text-[#F1F5F9]">Cenários de validação</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
            Na prévia web os cenários abaixo testam apenas a lógica local. No Ubuntu, o HUD GTK4 executa{' '}
            <span className="font-mono text-[#E2E8F0]">dotktop-updater.sh</span> diretamente contra o Git real.
          </p>
        </div>

        <div className="divide-y divide-[#232A37]">
          {UPDATER_TEST_FIXTURES.map((fx) => (
            <div key={fx.id} className="py-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F1F5F9]">{fx.label}</span>
                <button
                  type="button"
                  onClick={() => handleRunFixture(fx)}
                  className="rounded-md border border-[#2B3344] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] hover:bg-[#161B24] whitespace-nowrap"
                >
                  Executar
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-[#94A3B8]">{fx.description}</p>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
