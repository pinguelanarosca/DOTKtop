import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_CALL_SNAPSHOT,
  transitionCallMonitor,
  type CallMonitorOptions,
} from './callMonitor';

const OPTS: CallMonitorOptions = {
  alertsEnabled: true,
  cooldownSeconds: 10,
  bringToFrontOnDisconnect: true,
};

test('ativa -> perda de rede -> reconexão emite sons distintos e foco', () => {
  const r1 = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  );
  assert.equal(r1.snapshot.state, 'ativa');
  assert.equal(r1.shouldPlaySound, null);

  const r2 = transitionCallMonitor(
    r1.snapshot,
    { type: 'network_lost', source: 'network_observer', timestampMs: 20000 },
    OPTS,
  );
  assert.equal(r2.snapshot.state, 'desconectada');
  assert.equal(r2.snapshot.disconnectReason, 'network_lost');
  assert.equal(r2.shouldPlaySound, 'disconnected');
  assert.equal(r2.shouldNotify, true);
  assert.equal(r2.shouldRequestFocus, true);
  assert.equal(r2.snapshot.alertBanner?.title, 'Chamada desconectada');
  assert.equal(r2.snapshot.alertBanner?.actionLabel, 'Reabrir chamada');

  const r3 = transitionCallMonitor(
    r2.snapshot,
    { type: 'call_active', source: 'official_extension', timestampMs: 32000 },
    OPTS,
  );
  assert.equal(r3.snapshot.state, 'ativa');
  assert.equal(r3.shouldPlaySound, 'reconnected');
  assert.equal(r3.snapshot.alertBanner?.title, 'Chamada reconectada');
});

test('silêncio, pausa, processamento e demora de resposta nunca disparam desconexão', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  for (const type of ['silence_or_pause', 'processing_delay', 'no_response_timeout'] as const) {
    const res = transitionCallMonitor(
      active,
      { type, source: 'official_extension', timestampMs: 5000 },
      OPTS,
    );
    assert.equal(res.snapshot.state, 'ativa');
    assert.equal(res.shouldPlaySound, null);
    assert.equal(res.shouldNotify, false);
    assert.equal(res.snapshot.alertBanner, null);
  }
});

test('encerramento voluntário nunca dispara alarme de falha', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  const end = transitionCallMonitor(
    active,
    { type: 'user_hangup', source: 'user_action', timestampMs: 5000 },
    OPTS,
  );
  assert.equal(end.snapshot.state, 'encerramento_intencional');
  assert.equal(end.shouldPlaySound, null);
  assert.equal(end.shouldNotify, false);
  assert.equal(end.snapshot.alertBanner, null);
});

test('estado desconhecido durante chamada ativa alerta sem falsa certeza', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  const unk = transitionCallMonitor(
    active,
    { type: 'signal_unavailable', source: 'official_extension', timestampMs: 15000 },
    OPTS,
  );
  assert.equal(unk.snapshot.state, 'desconhecido');
  assert.equal(unk.shouldPlaySound, 'unknown_warning');
  assert.equal(unk.shouldRequestFocus, false);
  assert.equal(unk.snapshot.alertBanner?.title, 'Não foi possível confirmar a conexão');
});

test('eventos duplicados de desconexão são idempotentes e não repetem alarme', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  const d1 = transitionCallMonitor(
    active,
    { type: 'network_lost', source: 'network_observer', timestampMs: 15000 },
    OPTS,
  );
  const d2 = transitionCallMonitor(
    d1.snapshot,
    { type: 'network_lost', source: 'network_observer', timestampMs: 60000 },
    OPTS,
  );
  assert.equal(d1.shouldPlaySound, 'disconnected');
  assert.equal(d2.shouldPlaySound, null);
  assert.equal(d2.deduplicated, true);
});

test('perda de microfone e fechamento de janela são causas distintas', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  const mic = transitionCallMonitor(
    active,
    { type: 'mic_lost', source: 'audio_device_observer', timestampMs: 15000 },
    OPTS,
  );
  assert.equal(mic.snapshot.disconnectReason, 'mic_lost');
  assert.equal(mic.snapshot.micAvailable, false);
  assert.equal(mic.snapshot.alertBanner?.title, 'Microfone desconectado');

  const win = transitionCallMonitor(
    active,
    { type: 'window_closed', source: 'window_lifecycle', timestampMs: 15000 },
    OPTS,
  );
  assert.equal(win.snapshot.disconnectReason, 'window_closed');
  assert.equal(win.snapshot.alertBanner?.title, 'Chamada desconectada');
});

test('alerta permanece ativo até o usuário reconhecer ou reabrir chamada', () => {
  const active = transitionCallMonitor(
    INITIAL_CALL_SNAPSHOT,
    { type: 'call_active', source: 'synthetic_test', timestampMs: 1000 },
    OPTS,
  ).snapshot;

  const drop = transitionCallMonitor(
    active,
    { type: 'network_lost', source: 'network_observer', timestampMs: 15000 },
    OPTS,
  );
  assert.equal(drop.snapshot.alertBanner?.persistent, true);
  assert.equal(drop.snapshot.alertBanner?.acknowledged, false);

  const ack = transitionCallMonitor(
    drop.snapshot,
    { type: 'user_acknowledge', source: 'user_action', timestampMs: 16000 },
    OPTS,
  );
  assert.equal(ack.snapshot.alertBanner?.acknowledged, true);
  assert.equal(ack.snapshot.alertBanner?.persistent, false);

  const reopen = transitionCallMonitor(
    drop.snapshot,
    { type: 'user_reopen_call', source: 'user_action', timestampMs: 17000 },
    OPTS,
  );
  assert.equal(reopen.snapshot.state, 'inativa');
  assert.equal(reopen.snapshot.alertBanner, null);
});
