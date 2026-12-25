import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCallAudioAlert, INITIAL_ALERT_STATE } from './audioAlerts';

test('silence or pause never triggers a disconnect sound', () => {
  const res = evaluateCallAudioAlert(INITIAL_ALERT_STATE, 'silence_or_pause', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 1000,
  });
  assert.equal(res.shouldPlay, false);
  assert.equal(res.kind, null);
});

test('intentional hangup never triggers a disconnect sound', () => {
  const res = evaluateCallAudioAlert(INITIAL_ALERT_STATE, 'intentional_end', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 1000,
  });
  assert.equal(res.shouldPlay, false);
  assert.equal(res.nextState.lostAlertActive, false);
});

test('real disconnect plays once, suppresses duplicates, then reconnect plays distinct tone', () => {
  const d1 = evaluateCallAudioAlert(INITIAL_ALERT_STATE, 'connection_lost', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 5000,
  });
  assert.equal(d1.shouldPlay, true);
  assert.equal(d1.kind, 'disconnected');

  // Repeated lost signal while still down must be suppressed
  const d2 = evaluateCallAudioAlert(d1.nextState, 'connection_lost', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 30000,
  });
  assert.equal(d2.shouldPlay, false);

  // Reconnection emits distinct reconnect alert
  const r1 = evaluateCallAudioAlert(d2.nextState, 'connected', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 35000,
  });
  assert.equal(r1.shouldPlay, true);
  assert.equal(r1.kind, 'reconnected');

  // Rapid subsequent loss inside cooldown is suppressed
  const d3 = evaluateCallAudioAlert(r1.nextState, 'connection_lost', {
    enabled: true,
    cooldownSeconds: 10,
    nowMs: 38000,
  });
  assert.equal(d3.shouldPlay, false);
});

test('disabled audio preference suppresses tone playback', () => {
  const res = evaluateCallAudioAlert(INITIAL_ALERT_STATE, 'connection_lost', {
    enabled: false,
    cooldownSeconds: 10,
    nowMs: 5000,
  });
  assert.equal(res.shouldPlay, false);
});
