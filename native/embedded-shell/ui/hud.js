(function () {
  'use strict';

  const STATE_LABELS = {
    inativa: 'Chamada inativa',
    conectando: 'Conectando',
    ativa: 'Ativa',
    reconectando: 'Reconectando',
    desconectada: 'Desconectada',
    encerramento_intencional: 'Encerramento intencional',
    desconhecido: 'Estado desconhecido',
  };

  const api = window.dotktopShell || null;
  let lastSeq = 0;
  let activePermissionId = null;

  const $ = (id) => document.getElementById(id);

  function switchView(mode) {
    for (const m of ['recolhido', 'chat', 'chamada', 'ajustes']) {
      const el = $(`view-${m}`);
      if (el) el.classList.toggle('hidden', m !== mode);
    }
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
  }

  function applyStatus(status) {
    if (!status) return;
    if (status.mode) switchView(status.mode);
    const shortcutEl = $('lbl-shortcut');
    if (shortcutEl && status.globalShortcut) shortcutEl.textContent = status.globalShortcut;
    const verEl = $('lbl-version');
    if (verEl) {
      const sha = status.installedSha ? String(status.installedSha).slice(0, 7) : 'artifact';
      verEl.textContent = `DOTKtop v${status.appVersion || '0.5.0'} · ${sha} · ${status.surface || 'embedded'}`;
    }
    const modeBadge = $('lbl-monitor-mode');
    if (modeBadge) {
      if (status.externalHostActive) {
        modeBadge.textContent = 'Host externo (extensão)';
      } else if (status.monitorConnected) {
        modeBadge.textContent = 'Sensor interno ativo';
      } else {
        modeBadge.textContent = 'Monitor local';
      }
    }
    const selMic = $('sel-mic-perm');
    if (selMic && status.microphoneDecision) selMic.value = status.microphoneDecision;
    const profEl = $('lbl-profile-path');
    if (profEl && status.isolatedProfilePath) profEl.textContent = status.isolatedProfilePath;
  }

  function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (typeof snap.seq === 'number' && lastSeq > 0 && snap.seq < lastSeq) return;
    if (typeof snap.seq === 'number' && snap.seq > lastSeq) lastSeq = snap.seq;

    const st = String(snap.state || 'inativa');
    const label = STATE_LABELS[st] || st;
    const badge = $('state-badge');
    badge.textContent = label;
    badge.className = 'badge';
    if (st === 'ativa') badge.classList.add('badge-live');
    else if (st === 'conectando' || st === 'reconectando' || st === 'desconhecido') badge.classList.add('badge-warn');
    else if (st === 'desconectada') badge.classList.add('badge-danger');

    $('lbl-call-state').textContent = label;
    $('lbl-call-cause').textContent = snap.lastCauseLabel || 'Aguardando sinal do cliente oficial.';
    $('lbl-col-status').textContent = `Estado atual: ${label}`;

    const rec = snap.recovery || {};
    const recEl = $('lbl-recovery');
    const cancelBtn = $('btn-cancel-recovery');
    if (rec.status === 'waiting_network' || rec.status === 'waiting_native' || rec.status === 'attempting') {
      recEl.textContent = `Retomada (${rec.attempt || 0}/${rec.maxAttempts || 3}): ${rec.reason || ''}`;
      recEl.classList.remove('hidden');
      cancelBtn.classList.remove('hidden');
    } else if (rec.reason && ['blocked', 'exhausted', 'cancelled', 'manual_required'].includes(rec.status)) {
      recEl.textContent = `Retomada: ${rec.reason}`;
      recEl.classList.remove('hidden');
      cancelBtn.classList.add('hidden');
    } else {
      recEl.classList.add('hidden');
      cancelBtn.classList.add('hidden');
    }

    const banner = snap.alertBanner;
    const alertBox = $('alert-box');
    if (banner && !banner.acknowledged) {
      alertBox.className = 'alert-box';
      if (banner.urgency === 'critical') alertBox.classList.add('alert-critical');
      else if (banner.urgency === 'warning') alertBox.classList.add('alert-warning');
      else alertBox.classList.add('alert-info');
      $('lbl-alert-title').textContent = banner.title || 'Aviso de chamada';
      $('lbl-alert-body').textContent = banner.body || '';
      alertBox.classList.remove('hidden');
    } else {
      alertBox.classList.add('hidden');
    }
  }

  function showPermissionPrompt(req) {
    if (!req || !req.id) return;
    activePermissionId = req.id;
    $('mic-prompt-origin').textContent = `${req.origin || 'https://chatgpt.com'} solicita acesso somente ao microfone para chamadas de voz.`;
    $('mic-prompt').classList.remove('hidden');
  }

  function hidePermissionPrompt() {
    activePermissionId = null;
    $('mic-prompt').classList.add('hidden');
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      switchView(mode);
      if (api) api.setMode(mode);
    });
  });

  $('btn-expand-chat').addEventListener('click', () => {
    switchView('chat');
    if (api) api.setMode('chat');
  });

  $('btn-reopen-call').addEventListener('click', () => {
    if (api) api.sendMonitorCommand('reopen');
    else switchView('chat');
  });

  $('btn-alert-reopen').addEventListener('click', async () => {
    if (!api) return;
    const res = await api.sendMonitorCommand('reopen');
    if (res && res.ok && res.snapshot) applySnapshot(res.snapshot);
  });

  $('btn-alert-ack').addEventListener('click', async () => {
    if (!api) return;
    const res = await api.sendMonitorCommand('acknowledge');
    if (res && res.ok && res.snapshot) applySnapshot(res.snapshot);
  });

  $('btn-cancel-recovery').addEventListener('click', async () => {
    if (!api) return;
    const res = await api.sendMonitorCommand('cancel_recovery');
    if (res && res.ok && res.snapshot) applySnapshot(res.snapshot);
  });

  $('btn-reload-official').addEventListener('click', () => {
    if (api) api.reloadOfficial();
  });

  $('btn-open-external').addEventListener('click', () => {
    if (api) api.openExternalOfficial();
  });

  $('btn-test-drop').addEventListener('click', () => {
    if (api) api.testAudio('disconnected');
  });

  $('btn-test-reconnect').addEventListener('click', () => {
    if (api) api.testAudio('reconnected');
  });

  $('sel-mic-perm').addEventListener('change', (e) => {
    if (api) api.setMicrophoneDecision(e.target.value);
  });

  $('btn-mic-once').addEventListener('click', () => {
    if (api && activePermissionId) api.respondPermissionPrompt({ id: activePermissionId, choice: 'allow_once' });
    hidePermissionPrompt();
  });
  $('btn-mic-always').addEventListener('click', () => {
    if (api && activePermissionId) api.respondPermissionPrompt({ id: activePermissionId, choice: 'allow_always' });
    hidePermissionPrompt();
  });
  $('btn-mic-deny').addEventListener('click', () => {
    if (api && activePermissionId) api.respondPermissionPrompt({ id: activePermissionId, choice: 'deny' });
    hidePermissionPrompt();
  });

  document.querySelectorAll('[data-upd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!api) return;
      const flag = btn.dataset.upd;
      const logEl = $('updater-log');
      logEl.textContent += `\n$ dotktop-updater ${flag} ...\n`;
      const res = await api.runUpdater(flag);
      logEl.textContent += `(exit ${res.exitCode})\n${res.output || ''}\n`;
      logEl.scrollTop = logEl.scrollHeight;
    });
  });

  if (api) {
    api.getBootstrap().then((boot) => {
      if (!boot) return;
      if (boot.status) applyStatus(boot.status);
      if (boot.snapshot) applySnapshot(boot.snapshot);
    }).catch(() => {});
    api.onState((snap) => applySnapshot(snap));
    api.onShellStatus((st) => applyStatus(st));
    api.onPermissionPrompt((req) => showPermissionPrompt(req));
  }

  // Exposição read-only para verificação automatizada da interface HUD
  window.__dotktopHudProbe = {
    applySnapshot,
    applyStatus,
    showPermissionPrompt,
    switchView,
  };
})();
