import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import {
  CLI,
  makeRepo,
  makeTempDir,
  cleanupFixtures,
  runCli,
  gitIn,
  branchExists,
  type Fixture
} from './helpers/fixtures.js';

afterAll(cleanupFixtures);

describe('create: base branch resolution', () => {
  it('forks from the remote tip, not the stale local branch', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });

    // The clone's local `release` is behind; only origin/release has the new commit.
    expect(gitIn(repo.local, ['rev-parse', '--short', 'release'])).not.toBe(
      repo.remoteTip('release')
    );

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'a', '-y']);

    expect(run.output).toContain('Detected primary branch: release');
    expect(run.output).toContain('Branching from origin/release');
    expect(repo.tipOf('feat/a')).toBe(repo.remoteTip('release'));
    expect(readFileSync(path.join(repo.root, 'feat/a/file.txt'), 'utf8').trim()).toBe('v2');
  });

  it('does not set the base branch as the new branch upstream', () => {
    const repo = makeRepo({ primary: 'release' });
    runCli(repo.local, ['create', '-t', 'feat', '-n', 'a', '-y']);

    const upstream = gitIn(path.join(repo.root, 'feat/a'), [
      'rev-parse',
      '--abbrev-ref',
      '--symbolic-full-name',
      '@{u}'
    ]);
    expect(upstream).toBe('');
  });

  it('accepts a base that exists only on the remote', () => {
    const repo = makeRepo({ primary: 'main', branches: ['develop'] });
    expect(branchExists(repo.local, 'develop')).toBe(false);

    const run = runCli(repo.local, ['create', '-t', 'fix', '-n', 'b', '-b', 'develop', '-y']);

    expect(run.output).toContain('Workspace created successfully');
    expect(run.output).toContain('Branching from origin/develop');
    expect(repo.tipOf('fix/b')).toBe(repo.remoteTip('develop'));
  });

  it('never overrides an explicit --base with auto-detection', () => {
    const repo = makeRepo({ primary: 'release', branches: ['main'] });

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'c', '-b', 'main', '-y']);

    expect(run.output).toContain('Using base branch from --base: main');
    expect(run.output).not.toContain('Detected primary branch');
    expect(repo.tipOf('feat/c')).toBe(repo.remoteTip('main'));
  });

  it('accepts a base already qualified as origin/<branch>', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'i', '-b', 'origin/release', '-y']);

    expect(run.output).toContain('Branching from origin/release');
    expect(repo.tipOf('feat/i')).toBe(repo.remoteTip('release'));
  });

  it('accepts a tag as the base', () => {
    const repo = makeRepo({ primary: 'release' });
    gitIn(repo.local, ['tag', 'v0.1']);

    const run = runCli(repo.local, ['create', '-t', 'chore', '-n', 'j', '-b', 'v0.1', '-y']);

    expect(run.output).toContain('commit-ish');
    expect(repo.tipOf('chore/j')).toBe(gitIn(repo.local, ['rev-parse', '--short', 'v0.1']));
  });
});

describe('create: primary branch inference', () => {
  it('queries the remote when origin/HEAD is not cached locally', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });
    gitIn(repo.local, ['symbolic-ref', '-d', 'refs/remotes/origin/HEAD']);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'g', '-y']);

    expect(run.output).toContain('Detected primary branch: release');
    expect(repo.tipOf('feat/g')).toBe(repo.remoteTip('release'));
    expect(gitIn(repo.local, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).toBe(
      'origin/release'
    );
  });

  it('picks up a default branch the remote has since renamed', () => {
    const repo = makeRepo({ primary: 'master' });

    // The remote renames master -> main after the clone was taken.
    gitIn(repo.seed, ['checkout', '--quiet', '-b', 'main']);
    gitIn(repo.seed, ['push', '--quiet', 'origin', 'main']);
    gitIn(repo.remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    gitIn(repo.seed, ['push', '--quiet', 'origin', '--delete', 'master']);

    expect(gitIn(repo.local, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).toBe(
      'origin/master'
    );

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'a1', '-y']);

    expect(run.output).toContain('Detected primary branch: main');
    expect(gitIn(repo.local, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).toBe(
      'origin/main'
    );
  });

  it('uses a remote that is not named origin', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });
    gitIn(repo.local, ['remote', 'rename', 'origin', 'upstream']);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'f', '-y']);

    expect(run.output).toContain('upstream');
    expect(repo.tipOf('feat/f')).toBe(repo.remoteTip('release'));
  });
});

describe('create: degraded environments', () => {
  it('warns but still creates a worktree when no remote is configured', () => {
    const root = makeTempDir('wf-noremote-');
    const local = path.join(root, 'local');
    mkdirSync(local, { recursive: true });
    gitIn(local, ['init', '--quiet']);
    gitIn(local, ['config', 'user.email', 'test@example.com']);
    gitIn(local, ['config', 'user.name', 'Test']);
    gitIn(local, ['checkout', '--quiet', '-b', 'release']);
    writeFileSync(path.join(local, 'f.txt'), 'x\n', 'utf8');
    gitIn(local, ['add', '-A']);
    gitIn(local, ['commit', '--quiet', '-m', 'c1']);

    const run = runCli(local, ['create', '-t', 'feat', '-n', 'd', '-y']);

    expect(run.output).toContain('No Git remote configured');
    expect(run.output).toContain('Workspace created successfully');
    expect(run.output).toContain('warning(s)');
    expect(existsSync(path.join(root, 'feat/d'))).toBe(true);
  });

  it('warns but continues when the remote is unreachable', () => {
    const repo = makeRepo({ primary: 'release' });
    gitIn(repo.local, ['remote', 'set-url', 'origin', path.join(repo.root, 'missing.git')]);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'e', '-y']);

    expect(run.output).toContain('Failed to fetch');
    expect(run.output).toContain('Workspace created successfully');
    expect(run.output).toContain('origin/release');
  });
});

describe('create: errors and collisions', () => {
  it('lists both local and remote branches when the base does not exist', () => {
    const repo = makeRepo({ primary: 'release' });

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'h', '-b', 'nope', '-y']);

    expect(run.output).toContain('not found locally or on the remote');
    expect(run.output).toContain('Remote branches');
    expect(run.output).toContain('Local branches');
  });

  it('refuses a branch name that already exists on the remote, with a remedy', () => {
    const repo = makeRepo({ primary: 'release', branches: ['feat/taken'] });
    gitIn(repo.local, ['fetch', '--quiet', '--prune']);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'taken', '-y']);

    expect(run.output).toContain('already exists on');
    expect(run.output).toContain('git worktree add');
  });
});

describe('create: worktree placement and extras', () => {
  it('places a worktree as a sibling even when run from inside another worktree', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });
    runCli(repo.local, ['create', '-t', 'feat', '-n', 'first', '-y']);

    const run = runCli(path.join(repo.root, 'feat/first'), [
      'create',
      '-t',
      'feat',
      '-n',
      'second',
      '-y'
    ]);

    expect(run.output).toContain('Found main repository');
    expect(existsSync(path.join(repo.root, 'feat/second'))).toBe(true);
    expect(existsSync(path.join(repo.local, 'feat/second'))).toBe(false);
    expect(repo.tipOf('feat/second')).toBe(repo.remoteTip('release'));
  });

  it('copies .env from the main repository', () => {
    const repo = makeRepo({ primary: 'release' });
    writeFileSync(path.join(repo.local, '.env'), 'SECRET=abc123\n', 'utf8');

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'l', '-y']);

    expect(run.output).toContain('Copied .env');
    expect(readFileSync(path.join(repo.root, 'feat/l/.env'), 'utf8')).toBe('SECRET=abc123\n');
  });

  it('includes the Jira ticket in the branch and folder names', () => {
    const repo = makeRepo({ primary: 'release', advanceRemote: true });

    runCli(repo.local, ['create', '-t', 'feat', '-n', 'm', '-j', 'BZ-123', '-y']);

    const worktree = path.join(repo.root, 'feat/BZ-123-m');
    expect(gitIn(worktree, ['branch', '--show-current'])).toBe('feat/BZ-123-m');
    expect(repo.tipOf('feat/BZ-123-m')).toBe(repo.remoteTip('release'));
  });

  it('continues through the remaining steps when dependency install fails', () => {
    const repo = makeRepo({ primary: 'release' });
    writeFileSync(path.join(repo.seed, 'package.json'), '{"name":"x"}\n', 'utf8');
    writeFileSync(path.join(repo.seed, 'pnpm-lock.yaml'), 'lockfileVersion: 6.0\nNOT VALID: [\n', 'utf8');
    gitIn(repo.seed, ['add', '-A']);
    gitIn(repo.seed, ['commit', '--quiet', '-m', 'broken lockfile']);
    gitIn(repo.seed, ['push', '--quiet', 'origin', 'release']);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'k', '-y']);

    expect(run.output).toContain('Installing dependencies');
    expect(run.output).toContain('Workspace created successfully');
    expect(existsSync(path.join(repo.root, 'feat/k'))).toBe(true);
  });
});

/**
 * A repository that installs with npm and no dependencies, so nothing touches
 * the network. Its `setup` script leaves a marker file behind when it runs.
 */
function makeNodeRepo(scripts: Record<string, string>, files: Record<string, string> = {}): Fixture {
  const repo = makeRepo({ primary: 'release' });
  const manifest = { name: 'fixture', version: '1.0.0', scripts };
  const lock = {
    name: 'fixture',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'fixture', version: '1.0.0' } }
  };
  writeFileSync(path.join(repo.seed, 'package.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(path.join(repo.seed, 'package-lock.json'), JSON.stringify(lock), 'utf8');
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(repo.seed, name), content, 'utf8');
  }
  gitIn(repo.seed, ['add', '-A']);
  gitIn(repo.seed, ['commit', '--quiet', '-m', 'node project']);
  gitIn(repo.seed, ['push', '--quiet', 'origin', 'release']);
  return repo;
}

/** A throwaway home, so neither workforge nor npm reads or writes the real one. */
function isolatedEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: makeTempDir('wf-home-'),
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    WORKFORGE_SKIP_SETUP: '',
    WORKFORGE_SETUP_TIMEOUT_SECONDS: '',
    ...extra
  };
}

const MARK = `node -e "require('fs').writeFileSync('setup-ran','')"`;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPid(file: string): number {
  const pid = Number(readFileSync(file, 'utf8'));
  expect(pid).toBeGreaterThan(1);
  return pid;
}

/**
 * Expects the process to end. It is only looked at, never signalled, because
 * the number came from a file; the fixtures' processes end by themselves.
 */
async function expectGone(pid: number, message?: string): Promise<void> {
  await expect.poll(() => isRunning(pid), { message }).toBe(false);
}

describe('create: repo setup script', () => {
  const create = ['create', '-t', 'feat', '-n', 's', '-y'];
  const marker = (repo: Fixture) => path.join(repo.root, 'feat/s/setup-ran');

  it('runs the setup script when package.json declares one', () => {
    const repo = makeNodeRepo({ setup: MARK });

    const run = runCli(repo.local, create, { env: isolatedEnv() });

    expect(run.output).toContain('Repo setup script completed');
    expect(existsSync(marker(repo))).toBe(true);
  });

  it('does nothing extra when there is no setup script', () => {
    const repo = makeNodeRepo({ test: 'echo ok' });

    const run = runCli(repo.local, create, { env: isolatedEnv() });

    expect(run.output).toContain('Dependencies installed successfully');
    expect(run.output).not.toContain('setup script');
    expect(run.output).not.toContain('warning(s)');
  });

  it('is skipped by WORKFORGE_SKIP_SETUP=1', () => {
    const repo = makeNodeRepo({ setup: MARK });

    const run = runCli(repo.local, create, {
      env: isolatedEnv({ WORKFORGE_SKIP_SETUP: '1' })
    });

    expect(run.output).toContain('WORKFORGE_SKIP_SETUP=1: skipping');
    expect(existsSync(marker(repo))).toBe(false);
  });

  it('is skipped by --skip-setup', () => {
    const repo = makeNodeRepo({ setup: MARK });

    const run = runCli(repo.local, [...create, '--skip-setup'], { env: isolatedEnv() });

    expect(run.output).toContain('--skip-setup: skipping');
    expect(existsSync(marker(repo))).toBe(false);
  });

  it('records a warning and still completes when the script fails', () => {
    const repo = makeNodeRepo({ setup: 'exit 3' });

    const run = runCli(repo.local, create, { env: isolatedEnv() });

    expect(run.status).toBe(0);
    expect(run.output).toContain('Completed with 1 warning(s)');
    expect(run.output).toContain('• Repo setup script (npm run setup) failed: exit code 3');
  });

  it('is not run when the install fails, and the summary says the install failed', () => {
    const repo = makeNodeRepo({ preinstall: 'exit 1', setup: MARK });

    const run = runCli(repo.local, create, { env: isolatedEnv() });

    expect(run.status).toBe(0);
    expect(run.output).toContain('• Dependency installation failed (npm install)');
    expect(run.output).not.toContain("Running the repo's setup script");
    expect(existsSync(marker(repo))).toBe(false);
  });

  it('gives the script no stdin when its own stdin is not a terminal', () => {
    // /dev/null is a character device; the pipe the CLI is given here is not.
    const repo = makeNodeRepo(
      { setup: 'node stdin-kind.cjs' },
      {
        'stdin-kind.cjs':
          "const fs = require('fs');\n" +
          "fs.writeFileSync('setup-ran', String(fs.fstatSync(0).isCharacterDevice()));\n"
      }
    );

    runCli(repo.local, create, { env: isolatedEnv() });

    expect(readFileSync(marker(repo), 'utf8')).toBe('true');
  });

  it('stops a script that outlives the timeout, along with what it started', async () => {
    const repo = makeNodeRepo(
      // The trailing command keeps a shell between npm and the hanging process.
      { setup: 'node hang.cjs && echo done' },
      {
        'hang.cjs':
          "require('fs').writeFileSync('setup-pid', String(process.pid));\n" +
          'setTimeout(() => {}, 60000);\n'
      }
    );

    const run = runCli(repo.local, create, {
      env: isolatedEnv({ WORKFORGE_SETUP_TIMEOUT_SECONDS: '15' })
    });

    expect(run.status).toBe(0);
    expect(run.output).toContain('timed out after 15s');
    expect(run.output).toContain('Completed with 1 warning(s)');
    const pid = Number(readFileSync(path.join(repo.root, 'feat/s/setup-pid'), 'utf8'));
    await expect.poll(() => isRunning(pid)).toBe(false);
  });

  // hang.cjs starts a child in a process group of its own that ignores SIGTERM,
  // so signalling the script's group alone would leave it running.
  const detachedChild = {
    'hang.cjs':
      "const { spawn } = require('child_process');\n" +
      "spawn(process.execPath, ['stubborn.cjs'], { detached: true, stdio: 'ignore' });\n" +
      'setTimeout(() => {}, 60000);\n',
    'stubborn.cjs':
      "process.on('SIGTERM', () => {});\n" +
      "require('fs').writeFileSync('child-pid', String(process.pid));\n" +
      'setTimeout(() => {}, 60000);\n'
  };

  it('also stops a child of the script that left its process group', async () => {
    const repo = makeNodeRepo({ setup: 'node hang.cjs' }, detachedChild);

    const run = runCli(repo.local, create, {
      env: isolatedEnv({ WORKFORGE_SETUP_TIMEOUT_SECONDS: '15' })
    });

    expect(run.output).toContain('stopped along with the processes it started');
    const pid = readPid(path.join(repo.root, 'feat/s/child-pid'));
    await expectGone(pid, `the child is still running; the run printed:\n${run.output}`);
  });

  it('stops the whole process tree when interrupted', async () => {
    const repo = makeNodeRepo({ setup: 'node hang.cjs' }, detachedChild);
    const pidFile = path.join(repo.root, 'feat/s/child-pid');
    const cli = spawn(process.execPath, [CLI, ...create], {
      cwd: repo.local,
      stdio: 'ignore',
      env: { ...process.env, ...isolatedEnv() }
    });
    const exited = new Promise((resolve) => cli.on('exit', (_code, signal) => resolve(signal)));

    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', {
      timeout: 60_000
    }).toBe(true);
    cli.kill('SIGINT');

    expect(await exited).toBe('SIGINT');
    await expectGone(readPid(pidFile));
  });

  it('names the script in the confirmation prompt before anything is created', () => {
    const repo = makeNodeRepo({ setup: MARK });

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 's'], {
      env: isolatedEnv(),
      input: 'n\n'
    });

    expect(run.output).toContain('"npm run setup" runs after install');
    expect(run.output).toContain('setup-ran');
    expect(run.output).toContain('Operation cancelled by user');
    expect(existsSync(path.join(repo.root, 'feat/s'))).toBe(false);
  });

  it('documents the opt-outs in create --help', () => {
    const run = runCli(makeTempDir(), ['create', '--help'], { env: isolatedEnv() });

    // yargs wraps descriptions to the terminal width, even inside a word.
    const help = run.output.replace(/\s+/g, '');
    expect(help).toContain('--skip-setup');
    expect(help).toContain('WORKFORGE_SKIP_SETUP=1');
    expect(help).toContain('-smeans--switchhere;onclose,-smeans--skip-sync');
  });
});

describe('create: --switch', () => {
  it('does not open a shell when stdio is not a terminal', () => {
    const repo = makeRepo({ primary: 'release' });
    const bin = makeTempDir('wf-shell-');
    const shell = path.join(bin, 'shell.sh');
    writeFileSync(shell, `#!/bin/sh\n: > '${path.join(bin, 'shell-opened')}'\n`, 'utf8');
    chmodSync(shell, 0o755);

    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'w', '--switch', '-y'], {
      env: isolatedEnv({ SHELL: shell })
    });

    expect(run.status).toBe(0);
    expect(run.output).toContain('--switch ignored: not an interactive terminal');
    expect(existsSync(path.join(bin, 'shell-opened'))).toBe(false);
  });
});
