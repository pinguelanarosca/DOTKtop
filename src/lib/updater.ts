/**
 * Máquina de estados pura do atualizador integrado do Dot Desktop v0.1.
 * Compara commits e protege contra divergência, histórico reescrito,
 * origem alterada, branch inválida, falha de build e reinício durante chamada ativa.
 */

export type UpdaterStatus =
  | 'pending_config'
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'update_available'
  | 'diverged'
  | 'history_rewritten'
  | 'origin_changed'
  | 'invalid_branch'
  | 'network_error'
  | 'build_failed'
  | 'deferred_active_call'
  | 'updating'
  | 'updated'
  | 'rolled_back';

export interface UpdaterLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RepoComparisonInput {
  configuredRepoUrl: string;
  previousOriginUrl: string;
  branch: string;
  installedSha: string;
  remoteSha: string | null;
  branchExists: boolean;
  isFastForward: boolean;
  isAncestorRewritten: boolean;
  networkOk: boolean;
  releaseChecksumValid?: boolean;
}

export interface RepoComparisonResult {
  status: UpdaterStatus;
  canUpdate: boolean;
  shouldDownload: boolean;
  reason: string;
}

export interface AtomicUpdatePlan {
  stagingDir: string;
  targetReleaseDir: string;
  previousReleaseDir: string;
  rollbackOnFailure: boolean;
  deferRestart: boolean;
  steps: string[];
}

export interface UpdaterFixtureScenario {
  id: 'igual' | 'novo' | 'erro_rede' | 'divergencia' | 'falha_build' | 'rollback';
  label: string;
  description: string;
  expectedStatus: UpdaterStatus;
  installedVersion: string;
  installedSha: string;
  remoteSha: string | null;
  buildSucceeds: boolean;
  healthCheckSucceeds: boolean;
  comparison: Omit<RepoComparisonInput, 'configuredRepoUrl' | 'previousOriginUrl' | 'branch'>;
}

export const SHORT_SHA_LEN = 7;

export function formatShortSha(sha: string | null | undefined): string {
  if (!sha || /^0+$/.test(sha)) return 'não definido';
  return sha.slice(0, SHORT_SHA_LEN);
}

export function evaluateRepoComparison(input: RepoComparisonInput): RepoComparisonResult {
  const repoUrl = input.configuredRepoUrl.trim();
  if (!repoUrl) {
    return {
      status: 'pending_config',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Configuração pendente: defina o endereço do repositório Git confiável (REPO_URL).',
    };
  }

  if (input.previousOriginUrl.trim() && input.previousOriginUrl.trim() !== repoUrl) {
    return {
      status: 'origin_changed',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Origem do repositório alterada em relação à instalação atual. Atualização interrompida para revisão manual.',
    };
  }

  if (!input.networkOk) {
    return {
      status: 'network_error',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Falha de rede ao consultar o repositório configurado. Nenhuma alteração foi feita.',
    };
  }

  if (!input.branchExists || !input.remoteSha) {
    return {
      status: 'invalid_branch',
      canUpdate: false,
      shouldDownload: false,
      reason: `Branch "${input.branch}" não encontrada no repositório configurado.`,
    };
  }

  if (input.installedSha === input.remoteSha) {
    return {
      status: 'up_to_date',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Versão instalada já corresponde exatamente ao commit remoto. Nenhum download necessário.',
    };
  }

  if (input.isAncestorRewritten) {
    return {
      status: 'history_rewritten',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Histórico remoto foi reescrito (force-push detectado). Atualização bloqueada para evitar sobrescrever dados.',
    };
  }

  if (!input.isFastForward) {
    return {
      status: 'diverged',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Histórico local e remoto divergiram. Atualização interrompida sem sobrescrever arquivos.',
    };
  }

  if (input.releaseChecksumValid === false) {
    return {
      status: 'build_failed',
      canUpdate: false,
      shouldDownload: false,
      reason: 'Checksum SHA-256 do artefato não confere. Pacote descartado.',
    };
  }

  return {
    status: 'update_available',
    canUpdate: true,
    shouldDownload: true,
    reason: `Nova revisão disponível (${formatShortSha(input.installedSha)} → ${formatShortSha(input.remoteSha)}).`,
  };
}

export function planAtomicUpdate(options: {
  targetSha: string;
  previousVersion: string;
  hasActiveCall: boolean;
  hasActiveWork: boolean;
}): AtomicUpdatePlan {
  const shortSha = formatShortSha(options.targetSha);
  const deferRestart = options.hasActiveCall || options.hasActiveWork;
  return {
    stagingDir: `~/.local/share/dot-desktop/staging/${shortSha}`,
    targetReleaseDir: `~/.local/share/dot-desktop/releases/${shortSha}`,
    previousReleaseDir: `~/.local/share/dot-desktop/releases/${options.previousVersion}`,
    rollbackOnFailure: true,
    deferRestart,
    steps: [
      'Criar diretório temporário isolado em staging',
      `Baixar código fixado no SHA ${shortSha} e validar origem`,
      'Validar integridade, checksum e dependências',
      'Executar build e verificação de tipos antes de instalar',
      'Trocar symlink current atomicamente mantendo previous',
      deferRestart
        ? 'Adiar reinício até encerrar chamada/trabalho ativo'
        : 'Reiniciar exclusivamente o Dot Desktop e validar inicialização',
    ],
  };
}

export function resolvePostInstallOutcome(options: {
  buildSucceeded: boolean;
  healthCheckSucceeded: boolean;
  deferRestart: boolean;
}): { finalStatus: UpdaterStatus; rolledBack: boolean; summary: string } {
  if (!options.buildSucceeded) {
    return {
      finalStatus: 'build_failed',
      rolledBack: false,
      summary: 'Build falhou no diretório isolado. Versão instalada foi preservada intacta.',
    };
  }
  if (options.deferRestart) {
    return {
      finalStatus: 'deferred_active_call',
      rolledBack: false,
      summary: 'Atualização preparada e validada. Reinício adiado até o término da chamada ou trabalho ativo.',
    };
  }
  if (!options.healthCheckSucceeded) {
    return {
      finalStatus: 'rolled_back',
      rolledBack: true,
      summary: 'Falha na verificação de inicialização após troca atômica. Rollback automático para a versão anterior concluído.',
    };
  }
  return {
    finalStatus: 'updated',
    rolledBack: false,
    summary: 'Atualização instalada atomicamente com preferências e sessão oficial preservadas.',
  };
}

export const UPDATER_STATUS_LABEL: Record<UpdaterStatus, string> = {
  pending_config: 'Configuração pendente',
  idle: 'Aguardando consulta',
  checking: 'Consultando repositório',
  up_to_date: 'Atualizado (mesmo SHA)',
  update_available: 'Atualização disponível',
  diverged: 'Divergência detectada',
  history_rewritten: 'Histórico reescrito',
  origin_changed: 'Origem alterada',
  invalid_branch: 'Branch inválida',
  network_error: 'Erro de rede',
  build_failed: 'Falha no build',
  deferred_active_call: 'Reinício adiado (chamada ativa)',
  updating: 'Instalando em staging',
  updated: 'Atualizado com sucesso',
  rolled_back: 'Rollback automático concluído',
};

/**
 * Fixtures rotuladas para validação local da tela do atualizador.
 * Não representam um repositório remoto homologado.
 */
export const UPDATER_TEST_FIXTURES: UpdaterFixtureScenario[] = [
  {
    id: 'igual',
    label: 'Igual',
    description: 'Commit local e remoto coincidem — nenhum download é disparado.',
    expectedStatus: 'up_to_date',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    buildSucceeds: true,
    healthCheckSucceeds: true,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      branchExists: true,
      isFastForward: true,
      isAncestorRewritten: false,
      networkOk: true,
    },
  },
  {
    id: 'novo',
    label: 'Novo commit',
    description: 'Avanço linear (fast-forward) pronto para staging e troca atômica.',
    expectedStatus: 'update_available',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: 'f9e8d7c6b5a403129876543210fedcba98765432',
    buildSucceeds: true,
    healthCheckSucceeds: true,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: 'f9e8d7c6b5a403129876543210fedcba98765432',
      branchExists: true,
      isFastForward: true,
      isAncestorRewritten: false,
      networkOk: true,
    },
  },
  {
    id: 'erro_rede',
    label: 'Erro de rede',
    description: 'Timeout ao consultar origem; estado local permanece intacto.',
    expectedStatus: 'network_error',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: null,
    buildSucceeds: false,
    healthCheckSucceeds: false,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: null,
      branchExists: false,
      isFastForward: false,
      isAncestorRewritten: false,
      networkOk: false,
    },
  },
  {
    id: 'divergencia',
    label: 'Divergência',
    description: 'Histórico não linear; atualização bloqueada sem sobrescrever.',
    expectedStatus: 'diverged',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: '77776666555544443333222211110000abcdef12',
    buildSucceeds: true,
    healthCheckSucceeds: true,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: '77776666555544443333222211110000abcdef12',
      branchExists: true,
      isFastForward: false,
      isAncestorRewritten: false,
      networkOk: true,
    },
  },
  {
    id: 'falha_build',
    label: 'Falha de build',
    description: 'Novo commit falha ao compilar no staging; versão atual preservada.',
    expectedStatus: 'build_failed',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: '22223333444455556666777788889999abcdef01',
    buildSucceeds: false,
    healthCheckSucceeds: false,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: '22223333444455556666777788889999abcdef01',
      branchExists: true,
      isFastForward: true,
      isAncestorRewritten: false,
      networkOk: true,
    },
  },
  {
    id: 'rollback',
    label: 'Rollback',
    description: 'Falha de inicialização após troca atômica aciona retorno automático.',
    expectedStatus: 'rolled_back',
    installedVersion: '0.1.0',
    installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    remoteSha: '99998888777766665555444433332222abcdef99',
    buildSucceeds: true,
    healthCheckSucceeds: false,
    comparison: {
      installedSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      remoteSha: '99998888777766665555444433332222abcdef99',
      branchExists: true,
      isFastForward: true,
      isAncestorRewritten: false,
      networkOk: true,
    },
  },
];
