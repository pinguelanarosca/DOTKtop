import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  evaluateRepoComparison,
  planAtomicUpdate,
  resolvePostInstallOutcome,
  UPDATER_TEST_FIXTURES,
} from './updater';

test('evaluateRepoComparison returns pending_config when REPO_URL is empty', () => {
  const res = evaluateRepoComparison({
    configuredRepoUrl: '',
    previousOriginUrl: '',
    branch: 'main',
    installedSha: 'aaaaaaa111111111111111111111111111111111',
    remoteSha: null,
    branchExists: false,
    isFastForward: false,
    isAncestorRewritten: false,
    networkOk: true,
  });
  assert.equal(res.status, 'pending_config');
  assert.equal(res.shouldDownload, false);
});

test('evaluateRepoComparison blocks origin change, rewritten history, and invalid branch', () => {
  const originChange = evaluateRepoComparison({
    configuredRepoUrl: 'https://github.com/other/repo.git',
    previousOriginUrl: 'https://github.com/trusted/repo.git',
    branch: 'main',
    installedSha: 'a'.repeat(40),
    remoteSha: 'b'.repeat(40),
    branchExists: true,
    isFastForward: true,
    isAncestorRewritten: false,
    networkOk: true,
  });
  assert.equal(originChange.status, 'origin_changed');

  const rewritten = evaluateRepoComparison({
    configuredRepoUrl: 'https://github.com/trusted/repo.git',
    previousOriginUrl: 'https://github.com/trusted/repo.git',
    branch: 'main',
    installedSha: 'a'.repeat(40),
    remoteSha: 'b'.repeat(40),
    branchExists: true,
    isFastForward: false,
    isAncestorRewritten: true,
    networkOk: true,
  });
  assert.equal(rewritten.status, 'history_rewritten');

  const badBranch = evaluateRepoComparison({
    configuredRepoUrl: 'https://github.com/trusted/repo.git',
    previousOriginUrl: 'https://github.com/trusted/repo.git',
    branch: 'inexistente',
    installedSha: 'a'.repeat(40),
    remoteSha: null,
    branchExists: false,
    isFastForward: false,
    isAncestorRewritten: false,
    networkOk: true,
  });
  assert.equal(badBranch.status, 'invalid_branch');
});

test('all labeled updater fixtures evaluate to their expected outcomes', () => {
  for (const fx of UPDATER_TEST_FIXTURES) {
    const cmp = evaluateRepoComparison({
      configuredRepoUrl: 'file:///tmp/fixture-repo',
      previousOriginUrl: 'file:///tmp/fixture-repo',
      branch: 'main',
      ...fx.comparison,
    });
    if (fx.id === 'falha_build' || fx.id === 'rollback') {
      assert.equal(cmp.status, 'update_available');
      const outcome = resolvePostInstallOutcome({
        buildSucceeded: fx.buildSucceeds,
        healthCheckSucceeded: fx.healthCheckSucceeds,
        deferRestart: false,
      });
      assert.equal(outcome.finalStatus, fx.expectedStatus);
    } else {
      assert.equal(cmp.status, fx.expectedStatus);
    }
  }
});

test('planAtomicUpdate defers restart when call or active work is in progress', () => {
  const deferred = planAtomicUpdate({
    targetSha: 'f9e8d7c6b5a403129876543210fedcba98765432',
    previousVersion: '0.1.0',
    hasActiveCall: true,
    hasActiveWork: false,
  });
  assert.equal(deferred.deferRestart, true);
  assert.equal(deferred.rollbackOnFailure, true);

  const outcome = resolvePostInstallOutcome({
    buildSucceeded: true,
    healthCheckSucceeded: true,
    deferRestart: true,
  });
  assert.equal(outcome.finalStatus, 'deferred_active_call');
});

test('real local git repository integration: equal, new commit, and diverged branch', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dot-desktop-git-test-'));
  try {
    const remoteDir = path.join(tmpRoot, 'remote.git');
    const workDir = path.join(tmpRoot, 'work');
    const installedDir = path.join(tmpRoot, 'installed');

    const git = (cwd: string, args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

    git(tmpRoot, ['init', '--bare', '-b', 'main', remoteDir]);
    git(tmpRoot, ['clone', remoteDir, workDir]);
    git(workDir, ['config', 'user.email', 'test@dot-desktop.local']);
    git(workDir, ['config', 'user.name', 'Dot Test']);
    fs.writeFileSync(path.join(workDir, 'VERSION'), '0.1.0\n');
    git(workDir, ['add', 'VERSION']);
    git(workDir, ['commit', '-m', 'initial v0.1.0']);
    git(workDir, ['push', '-u', 'origin', 'main']);

    git(tmpRoot, ['clone', remoteDir, installedDir]);
    const sha1 = git(installedDir, ['rev-parse', 'HEAD']);
    const remoteSha1 = git(remoteDir, ['rev-parse', 'refs/heads/main']);

    // 1. Equal
    const eqRes = evaluateRepoComparison({
      configuredRepoUrl: `file://${remoteDir}`,
      previousOriginUrl: `file://${remoteDir}`,
      branch: 'main',
      installedSha: sha1,
      remoteSha: remoteSha1,
      branchExists: true,
      isFastForward: true,
      isAncestorRewritten: false,
      networkOk: true,
    });
    assert.equal(eqRes.status, 'up_to_date');

    // 2. New fast-forward commit
    fs.writeFileSync(path.join(workDir, 'VERSION'), '0.1.1\n');
    git(workDir, ['add', 'VERSION']);
    git(workDir, ['commit', '-m', 'release v0.1.1']);
    git(workDir, ['push', 'origin', 'main']);
    const remoteSha2 = git(remoteDir, ['rev-parse', 'refs/heads/main']);
    git(installedDir, ['fetch', 'origin', 'main']);
    const isFf = (() => {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', sha1, remoteSha2], { cwd: installedDir });
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(isFf, true);

    const newRes = evaluateRepoComparison({
      configuredRepoUrl: `file://${remoteDir}`,
      previousOriginUrl: `file://${remoteDir}`,
      branch: 'main',
      installedSha: sha1,
      remoteSha: remoteSha2,
      branchExists: true,
      isFastForward: isFf,
      isAncestorRewritten: false,
      networkOk: true,
    });
    assert.equal(newRes.status, 'update_available');

    // 3. Diverged commit on installed copy
    git(installedDir, ['config', 'user.email', 'test@dot-desktop.local']);
    git(installedDir, ['config', 'user.name', 'Dot Test']);
    fs.writeFileSync(path.join(installedDir, 'LOCAL'), 'diverged\n');
    git(installedDir, ['add', 'LOCAL']);
    git(installedDir, ['commit', '-m', 'local divergence']);
    const localSha = git(installedDir, ['rev-parse', 'HEAD']);
    const isFfAfterDiverge = (() => {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', localSha, remoteSha2], { cwd: installedDir });
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(isFfAfterDiverge, false);

    const divRes = evaluateRepoComparison({
      configuredRepoUrl: `file://${remoteDir}`,
      previousOriginUrl: `file://${remoteDir}`,
      branch: 'main',
      installedSha: localSha,
      remoteSha: remoteSha2,
      branchExists: true,
      isFastForward: isFfAfterDiverge,
      isAncestorRewritten: false,
      networkOk: true,
    });
    assert.equal(divRes.status, 'diverged');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
