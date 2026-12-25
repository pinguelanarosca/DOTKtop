import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_CONFIG,
  buildChromeAppCommand,
  checkShortcutConflict,
  clampChatSize,
  clampHudPosition,
  sanitizeConfigForExport,
  validateBranchName,
  validateOfficialUrl,
  validateProfileDirectory,
  validateRepoUrl,
} from './config';

test('validateOfficialUrl accepts only HTTPS chatgpt.com URLs', () => {
  assert.equal(validateOfficialUrl('https://chatgpt.com/dots').ok, true);
  assert.equal(validateOfficialUrl('https://chatgpt.com/c/12345').ok, true);
  assert.equal(validateOfficialUrl('http://chatgpt.com/dots').ok, false);
  assert.equal(validateOfficialUrl('https://example.com/dots').ok, false);
  assert.equal(validateOfficialUrl('https://user:pass@chatgpt.com/dots').ok, false);
  assert.equal(validateOfficialUrl('').ok, false);
});

test('validateRepoUrl permits empty (pending), HTTPS, or explicit local file repos', () => {
  assert.equal(validateRepoUrl('').ok, true);
  assert.equal(validateRepoUrl('https://github.com/org/dot-desktop.git').ok, true);
  assert.equal(validateRepoUrl('file:///tmp/dot-test-repo').ok, true);
  assert.equal(validateRepoUrl('http://github.com/org/dot-desktop.git').ok, false);
  assert.equal(validateRepoUrl('https://token@github.com/org/dot-desktop.git').ok, false);
});

test('validateBranchName rejects invalid git branch names', () => {
  assert.equal(validateBranchName('main').ok, true);
  assert.equal(validateBranchName('release/v0.1').ok, true);
  assert.equal(validateBranchName('').ok, false);
  assert.equal(validateBranchName('main..other').ok, false);
  assert.equal(validateBranchName('-bad').ok, false);
  assert.equal(validateBranchName('feat.lock').ok, false);
});

test('validateProfileDirectory prevents path traversal', () => {
  assert.equal(validateProfileDirectory('Default').ok, true);
  assert.equal(validateProfileDirectory('Profile 2').ok, true);
  assert.equal(validateProfileDirectory('../other').ok, false);
  assert.equal(validateProfileDirectory('a/b').ok, false);
});

test('checkShortcutConflict detects reserved GNOME bindings and accepts safe shortcuts', () => {
  assert.equal(checkShortcutConflict('Super+Alt+D').hasConflict, false);
  assert.equal(checkShortcutConflict('Super+L').hasConflict, true);
  assert.equal(checkShortcutConflict('Super+D').hasConflict, true);
  assert.equal(checkShortcutConflict('Ctrl+Alt+T').hasConflict, true);
  assert.equal(checkShortcutConflict('K').error !== undefined, true);
});

test('geometry clamping preserves safe bounds', () => {
  assert.deepEqual(clampChatSize(420, 600), { width: 420, height: 600 });
  assert.deepEqual(clampChatSize(100, 100), { width: 340, height: 440 });
  assert.deepEqual(clampChatSize(2000, 2000), { width: 720, height: 820 });
  assert.deepEqual(clampHudPosition(-50, 9999, 800, 500, 56, 12), { x: 12, y: 432 });
});

test('sanitizeConfigForExport strips any credential-like keys', () => {
  const dirty = {
    ...INITIAL_CONFIG,
    token: 'secret-token',
    cookies: 'sid=123',
    updater: {
      ...INITIAL_CONFIG.updater,
      apiKey: 'should-be-removed',
    },
  };
  const clean = sanitizeConfigForExport(dirty);
  const json = JSON.stringify(clean);
  assert.equal(json.includes('secret-token'), false);
  assert.equal(json.includes('sid=123'), false);
  assert.equal(json.includes('should-be-removed'), false);
  assert.equal(clean.officialUrl, 'https://chatgpt.com/dots');
});

test('buildChromeAppCommand produces dedicated app-mode launch command', () => {
  const cmd = buildChromeAppCommand(INITIAL_CONFIG);
  assert.ok(cmd.startsWith('google-chrome '));
  assert.ok(cmd.includes('--profile-directory="Default"'));
  assert.ok(cmd.includes('--app="https://chatgpt.com/dots"'));
  assert.ok(cmd.includes('--class=DotDesktop'));
  assert.ok(cmd.includes('--window-size=420,600'));
});
