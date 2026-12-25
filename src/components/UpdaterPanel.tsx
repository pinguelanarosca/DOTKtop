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
      message: config.updater.repoUrl.trim()
        ? `Origem configurada: ${config.updater.repoUrl} (branch ${config.updater.branch}).`
        : 'Configuração pendente: defina o repositório Git confiável (REPO_URL) antes de consultar atualizações.',
    },
  ]);

  const repoValidation = validateRepoUrl(repoDraft);
  const branchValidation = validateBranchName(branchDraft);

  const appendLog = (level: UpdaterLogEntry['level'], message: string) => {
    setLogs((prev) => [{ timestamp: nowIsoShort(), level, message }, ...prev].slice(0, 40));
  };

  const handleSaveOrigin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoValidation.ok || !branchValidation.ok) {
      appendLog('error', repoValidation.error || branchValidation.error || 'Configuração inválida.');
      return;
    }
    const cleanRepo = repoDraft.trim();
    const cleanBranch = branchDraft.trim();
    onConfigChange({
      ...config,
      updater: {
        ...config.updater,
        repoUrl: cleanRepo,
        branch: cleanBranch,
      },
    });
    if (!cleanRepo) {
      setStatus('pending_config');
      setRemoteSha(null);
      appendLog('info', 'REPO_URL esvaziado. Atualizador em estado de configuração pendente.');
    } else {
      setStatus('idle');
      appendLog('info', `Origem atualizada localmente: ${cleanRepo} (${cleanBranch}). Homologação remota pendente no Ubuntu.`);
    }
  };

  const handleRealCheckPlaceholder = () => {
    const cleanRepo = repoDraft.trim();
    if (!cleanRepo) {
      setStatus('pending_config');
      setProgress(0);
      appendLog('warn', 'Consulta ignorada: REPO_URL ainda não configurado.');
      return;
    }
    setStatus('idle');
    appendLog(
      'info',
      'No navegador web não há execução local do Git. No Ubuntu, execute: dot-desktop-updater --check (ou use os cenários de fixture abaixo).',
    );
  };

  const handleRunFixture = (fixture: UpdaterFixtureScenario) => {
    setLastFixture(fixture);
    setProgress(20);
    const cmp = evaluateRepoComparison({
      configuredRepoUrl: repoDraft.trim() || 'file:///tmp/dot-desktop-fixture.git',
      previousOriginUrl: repoDraft.trim() || 'file:///tmp/dot-desktop-fixture.git',
      branch: branchDraft.trim() || 'main',
      ...fixture.comparison,
    });
    setRemoteSha(fixture.remoteSha);
    setStatus(cmp.status);
    appendLog(cmp.status === 'network_error' || cmp.status === 'diverged' ? 'error' : 'info', `[FIXTURE ${fixture.label}] ${cmp.reason}`);

    if (!cmp.canUpdate) {
      setProgress(cmp.status === 'up_to_date' ? 100 : 0);
      return;
    }

    // Planejamento de atualização atômica
    const plan = planAtomicUpdate({
      targetSha: fixture.remoteSha ?? '',
      previousVersion: fixture.installedVersion,
      hasActiveCall: activeCallInProgress,
      hasActiveWork,
    });

    setProgress(65);
    if (fixture.id === 'novo') {
      // Deixa pronto para o usuário clicar em "Atualizar" manualmente
      appendLog('info', `[FIXTURE] Staging planejado em ${plan.stagingDir}. Clique em "Atualizar agora" para executar o fluxo.`);
      return;
    }

    const outcome = resolvePostInstallOutcome({
      buildSucceeded: fixture.buildSucceeds,
      healthCheckSucceeded: fixture.healthCheckSucceeds,
      deferRestart: plan.deferRestart,
    });
    setStatus(outcome.finalStatus);
    setProgress(outcome.finalStatus === 'build_failed' ? 50 : 100);
    appendLog(outcome.rolledBack || outcome.finalStatus === 'build_failed' ? 'warn' : 'info', `[FIXTURE ${fixture.label}] ${outcome.summary}`);
  };

  const handleApplyAtomicUpdate = () => {
    if (status !== 'update_available' || !remoteSha) return;
    const plan = planAtomicUpdate({
      targetSha: remoteSha,
      previousVersion: config.appVersion,
      hasActiveCall: activeCallInProgress,
      hasActiveWork,
    });
    setProgress(55);
    setStatus('updating');
    appendLog('info', `Staging isolado criado em ${plan.stagingDir}.`);
    const outcome = resolvePostInstallOutcome({
      buildSucceeded: lastFixture ? lastFixture.buildSucceeds : true,
      healthCheckSucceeded: lastFixture ? lastFixture.healthCheckSucceeds : true,
      deferRestart: plan.deferRestart,
    });
    setStatus(outcome.finalStatus);
    setProgress(100);
    if (outcome.finalStatus === 'updated') {
      onConfigChange({
        ...config,
        installedSha: remoteSha,
      });
    }
    appendLog(outcome.rolledBack ? 'warn' : 'info', `[FIXTURE] ${outcome.summary}`);
  };

  const statusTone =
    status === 'updated' || status === 'up_to_date'
      ? 'text-[#86EFAC]'
      : status === 'update_available' || status === 'deferred_active_call'
        ? 'text-[#93C5FD]'
        : status === 'pending_config' || status === 'idle'
          ? 'text-[#C7D4EA]'
          : 'text-[#FCA5A5]';

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-6 rounded-xl border border-[#1E304F] bg-[#0C1526] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1E304F] pb-5">
          <div>
            <p className="text-xs text-[#94A7C4]">
              Versão {config.appVersion} · SHA {formatShortSha(config.installedSha)} · sem sudo
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-white">Atualizador integrado</h1>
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

        {/* Estado principal SHA instalado x remoto */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-b border-[#1E304F] pb-5 text-xs">
          <div>
            <div className="text-[#94A7C4]">Versão / SHA instalado</div>
            <div className="mt-1 font-mono tabular-nums text-sm text-white">
              v{config.appVersion} · {formatShortSha(config.installedSha)}
            </div>
          </div>
          <div>
            <div className="text-[#94A7C4]">SHA remoto ({branchDraft || 'main'})</div>
            <div className="mt-1 font-mono tabular-nums text-sm text-white">{formatShortSha(remoteSha)}</div>
          </div>
          <div>
            <div className="text-[#94A7C4]">Origem Git configurada</div>
            <div className="mt-1 truncate font-mono text-sm text-white">
              {config.updater.repoUrl.trim() || 'REPO_URL pendente'}
            </div>
          </div>
        </div>

        {/* Barra de progresso real do fluxo */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#94A7C4]">
            <span>Progresso da etapa</span>
            <span className="tabular-nums font-mono">{progress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#070D19]">
            <div
              className="h-full rounded-full bg-[#3B82F6] transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>

        {/* Configuração do repositório confiável */}
        <form onSubmit={handleSaveOrigin} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_160px]">
            <div className="space-y-1.5">
              <label htmlFor="updater-repo-url" className="block text-xs font-medium text-[#C7D4EA]">
                Repositório Git confiável (REPO_URL)
              </label>
              <input
                id="updater-repo-url"
                type="text"
                value={repoDraft}
                onChange={(e) => setRepoDraft(e.target.value)}
                placeholder="https://github.com/sua-conta/dot-desktop.git (inicialmente vazio)"
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
              />
              {!repoValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {repoValidation.error}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="updater-branch" className="block text-xs font-medium text-[#C7D4EA]">
                Branch
              </label>
              <input
                id="updater-branch"
                type="text"
                value={branchDraft}
                onChange={(e) => setBranchDraft(e.target.value)}
                placeholder="main"
                className="w-full rounded-lg border border-[#2B4269] bg-[#070D19] px-3.5 py-2 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
              />
              {!branchValidation.ok && (
                <p className="text-xs text-[#FCA5A5]" role="alert">
                  {branchValidation.error}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              className="rounded-lg border border-[#2B4269] px-3.5 py-2 text-xs font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
            >
              Salvar origem
            </button>
            <button
              type="button"
              onClick={handleRealCheckPlaceholder}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#172540] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E304F] whitespace-nowrap"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Verificar atualização</span>
            </button>
            <button
              type="button"
              onClick={handleApplyAtomicUpdate}
              disabled={status !== 'update_available'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
            >
              <span>Atualizar agora</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStatus('rolled_back');
                setProgress(100);
                appendLog('warn', 'Rollback manual simulado para versão anterior recuperável.');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E304F] px-3 py-2 text-xs text-[#94A7C4] hover:text-white whitespace-nowrap"
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Rollback</span>
            </button>
          </div>
        </form>

        {/* Política opt-in e proteção durante chamada */}
        <div className="grid grid-cols-1 gap-3 border-t border-[#1E304F] pt-5 text-xs sm:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className="text-[#C7D4EA]">Busca automática (intervalo moderado: {config.updater.checkIntervalHours}h)</span>
            <input
              type="checkbox"
              checked={config.updater.autoCheck}
              onChange={(e) =>
                onConfigChange({ ...config, updater: { ...config.updater, autoCheck: e.target.checked } })
              }
              className="h-4 w-4 accent-[#3B82F6]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className="text-[#C7D4EA]">Instalação automática (opt-in explícito)</span>
            <input
              type="checkbox"
              checked={config.updater.autoInstall}
              onChange={(e) =>
                onConfigChange({ ...config, updater: { ...config.updater, autoInstall: e.target.checked } })
              }
              className="h-4 w-4 accent-[#3B82F6]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3 sm:col-span-2">
            <span className="text-[#C7D4EA]">
              Simular trabalho ativo (adia reinício junto com chamada ativa: {activeCallInProgress ? 'ativa' : 'inativa'})
            </span>
            <input
              type="checkbox"
              checked={hasActiveWork}
              onChange={(e) => setHasActiveWork(e.target.checked)}
              className="h-4 w-4 accent-[#3B82F6]"
            />
          </label>
        </div>

        {/* Log real da sessão */}
        <div className="space-y-2 border-t border-[#1E304F] pt-5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-white">Log de verificação e instalação</span>
            <span className="font-mono text-[11px] text-[#94A7C4]">{DEFAULT_LOG_PATH}</span>
          </div>
          <div
            data-testid="updater-log"
            className="max-h-52 overflow-y-auto rounded-lg bg-[#070D19] p-3 font-mono text-[11px] leading-relaxed"
          >
            {logs.map((entry, idx) => (
              <div key={`${entry.timestamp}-${idx}`} className="py-0.5 text-[#C7D4EA]">
                <span className="text-[#647A9C]">{entry.timestamp}</span>{' '}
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

      {/* Painel de testes com fixtures rotuladas */}
      <aside className="rounded-xl border border-[#1E304F] bg-[#0C1526] p-5 space-y-4">
        <div>
          <p className="text-xs text-[#94A7C4]">Simulação local · fixtures rotuladas</p>
          <h2 className="mt-1 text-base font-semibold text-white">Testar cenários</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[#94A7C4]">
            Executa a máquina de estados real em memória. Testes com repositório <span className="font-mono text-[#E6EEF8]">git</span>{' '}
            local também rodam via <span className="font-mono text-[#E6EEF8]">npx tsx --test</span>. Homologação remota
            fica pendente até definir <span className="font-mono text-[#E6EEF8]">REPO_URL</span>.
          </p>
        </div>

        <div className="divide-y divide-[#1E304F]">
          {UPDATER_TEST_FIXTURES.map((fx) => (
            <div key={fx.id} className="py-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">{fx.label}</span>
                <button
                  type="button"
                  onClick={() => handleRunFixture(fx)}
                  className="rounded-md border border-[#2B4269] px-2.5 py-1 text-[11px] font-medium text-[#E6EEF8] hover:bg-[#172540] whitespace-nowrap"
                >
                  Executar
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-[#94A7C4]">{fx.description}</p>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
