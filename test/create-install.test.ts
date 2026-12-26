import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import {
  makeRepo,
  makeTempDir,
  cleanupFixtures,
  runCli,
  gitIn,
  type Fixture
} from './helpers/fixtures.js';

const saved = { HOME: process.env.HOME, PATH: process.env.PATH, LOG: process.env.WF_INSTALL_LOG };
let home = '';
let log = '';

/**
 * Stand-ins for the package managers: each records its arguments and, like the
 * real one, leaves a lockfile behind when it has none and is not told otherwise.
 */
const FAKES: Record<string, { lockfiles: string[]; noLockfileFlag: string }> = {
  npm: { lockfiles: ['package-lock.json', 'npm-shrinkwrap.json'], noLockfileFlag: '--no-package-lock' },
  pnpm: { lockfiles: ['pnpm-lock.yaml'], noLockfileFlag: '--lockfile=false' },
  yarn: { lockfiles: ['yarn.lock'], noLockfileFlag: '--no-lockfile' },
  bun: { lockfiles: ['bun.lock', 'bun.lockb'], noLockfileFlag: '--no-save' }
};

beforeAll(() => {
  home = makeTempDir('wf-home-');
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  for (const [name, fake] of Object.entries(FAKES)) {
    const file = path.join(bin, name);
    writeFileSync(
      file,
      `#!/bin/sh
echo "${name} $*" >> "$WF_INSTALL_LOG"
case " $* " in
  *" ${fake.noLockfileFlag} "*) ;;
  *)
    for existing in ${fake.lockfiles.join(' ')}; do
      [ -f "$existing" ] && exit 0
    done
    echo generated > ${fake.lockfiles[0]}
    ;;
esac
`,
      'utf8'
    );
    chmodSync(file, 0o755);
  }
  log = path.join(home, 'installs.log');
  process.env.HOME = home;
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  process.env.WF_INSTALL_LOG = log;
});

afterAll(() => {
  process.env.HOME = saved.HOME;
  process.env.PATH = saved.PATH;
  if (saved.LOG === undefined) {
    delete process.env.WF_INSTALL_LOG;
  } else {
    process.env.WF_INSTALL_LOG = saved.LOG;
  }
  cleanupFixtures();
});

type Setup = {
  /** Committed and pushed, so the new worktree checks these out. */
  tracked?: Record<string, string>;
  /** Written into the main checkout only. */
  untracked?: Record<string, string>;
  preference?: string;
};

function commit(repo: Fixture, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(repo.seed, name), content, 'utf8');
  }
  gitIn(repo.seed, ['add', '-A']);
  gitIn(repo.seed, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'files']);
  gitIn(repo.seed, ['push', '-q', 'origin', 'release']);
}

function createWorktree({ tracked = {}, untracked = {}, preference }: Setup) {
  const repo = makeRepo({ primary: 'release' });
  commit(repo, { 'package.json': '{"name":"x"}\n', ...tracked });
  for (const [name, content] of Object.entries(untracked)) {
    writeFileSync(path.join(repo.local, name), content, 'utf8');
  }

  mkdirSync(path.join(home, '.workforge'), { recursive: true });
  writeFileSync(
    path.join(home, '.workforge', 'config.json'),
    JSON.stringify(preference ? { preferences: { packageManager: preference } } : {}),
    'utf8'
  );
  writeFileSync(log, '', 'utf8');

  const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'a', '-y']);
  const worktree = path.join(repo.root, 'feat/a');
  expect(existsSync(worktree), run.output).toBe(true);

  return {
    output: run.output,
    installs: readFileSync(log, 'utf8').split('\n').filter(Boolean),
    status: gitIn(worktree, ['status', '--porcelain'])
  };
}

const manifest = (packageManager: string) => JSON.stringify({ name: 'x', packageManager }) + '\n';

describe('create: package manager detection', () => {
  it.each([
    ['pnpm-lock.yaml', 'pnpm install'],
    ['yarn.lock', 'yarn install'],
    ['package-lock.json', 'npm install'],
    ['npm-shrinkwrap.json', 'npm install'],
    ['bun.lock', 'bun install'],
    ['bun.lockb', 'bun install']
  ])('installs with the manager that owns a tracked %s', (lockfile, expected) => {
    const result = createWorktree({ tracked: { [lockfile]: 'x\n' } });

    expect(result.installs, result.output).toEqual([expected]);
    expect(result.status).toBe('');
  });

  it.each([
    ['npm@10.8.0', 'npm install --no-package-lock'],
    ['pnpm@8.15.0', 'pnpm install --lockfile=false'],
    ['yarn@1.22.22', 'yarn install --no-lockfile'],
    ['bun@1.1.0', 'bun install --no-save']
  ])('follows packageManager %s without writing a lockfile', (field, expected) => {
    const result = createWorktree({ tracked: { 'package.json': manifest(field) } });

    expect(result.installs, result.output).toEqual([expected]);
    expect(result.status).toBe('');
  });

  it('prefers a tracked lockfile over the packageManager field', () => {
    const result = createWorktree({
      tracked: { 'package.json': manifest('pnpm@8.15.0'), 'package-lock.json': '{}\n' }
    });

    expect(result.installs, result.output).toEqual(['npm install']);
    expect(result.status).toBe('');
  });

  it('skips the install when nothing identifies a manager', () => {
    const result = createWorktree({});

    expect(result.installs, result.output).toEqual([]);
    expect(result.output).toContain('skipping dependency installation');
    expect(result.status).toBe('');
  });

  it('ignores an untracked lockfile left in the main checkout', () => {
    const result = createWorktree({ untracked: { 'pnpm-lock.yaml': 'x\n' } });

    expect(result.installs, result.output).toEqual([]);
    expect(result.status).toBe('');
  });

  it('still installs when the main checkout holds a git-ignored lockfile', () => {
    const result = createWorktree({
      tracked: { '.gitignore': '.env\npackage-lock.json\n' },
      untracked: { 'package-lock.json': '{}\n' }
    });

    expect(result.installs, result.output).toEqual(['npm install']);
    expect(result.status).toBe('');
  });

  it('skips yarn 2+ with no tracked yarn.lock, which cannot install without writing one', () => {
    const result = createWorktree({ tracked: { 'package.json': manifest('yarn@4.5.0') } });

    expect(result.installs, result.output).toEqual([]);
    expect(result.output).toContain('skipping dependency installation');
    expect(result.status).toBe('');
  });

  it('keeps a configured preference but does not let it add a second lockfile', () => {
    const result = createWorktree({
      tracked: { 'package-lock.json': '{}\n' },
      preference: 'pnpm'
    });

    expect(result.installs, result.output).toEqual(['pnpm install --lockfile=false']);
    expect(result.status).toBe('');
  });
});
