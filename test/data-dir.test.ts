import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveDataDir } from '../src/utils/dataDir.js';
import { ProjectIdentifier } from '../src/core/ProjectIdentifier.js';
import { makeRepo, makeTempDir, cleanupFixtures, runCli } from './helpers/fixtures.js';

afterAll(cleanupFixtures);

describe('the suite runs with its own HOME', () => {
  // The `wf-suite-home-` prefix is only ever created by the setup file, so this holds
  // only if the suite set HOME itself, whatever the caller passed in.
  it('replaces whatever HOME the caller had', () => {
    expect(path.basename(os.homedir())).toMatch(/^wf-suite-home-/);
  });

  it('hands that HOME to child processes', () => {
    const child = spawnSync(process.execPath, ['-p', 'require("os").homedir()'], {
      encoding: 'utf8'
    });
    expect(child.stdout.trim()).toBe(os.homedir());
  });

  it('makes the built CLI write its project metadata there', () => {
    const repo = makeRepo();
    const run = runCli(repo.local, ['create', '-t', 'feat', '-n', 'home', '-y']);
    expect(run.status).toBe(0);

    const id = ProjectIdentifier.generateId(repo.local);
    expect(existsSync(path.join(os.homedir(), '.workforge', 'projects', id, '.meta.json'))).toBe(
      true
    );
  });
});

describe('resolveDataDir', () => {
  // Stand-ins: none of these is anybody's real home.
  const root = makeTempDir('wf-datadir-');
  const fakeRealHome = path.join(root, 'account');
  const realHome = () => fakeRealHome;
  const underTest = { VITEST: 'true' };

  it.each([
    ['the home itself', fakeRealHome],
    ['a folder below it', path.join(fakeRealHome, 'nested')],
    ['a path that walks back into it', `${root}/elsewhere/../account`]
  ])('refuses %s under a test runner', (_label, home) => {
    expect(() => resolveDataDir(home, underTest, realHome)).toThrow(/Refusing to use/);
  });

  it.each([
    ['a sibling', path.join(root, 'temp-home')],
    ['a sibling sharing the prefix', `${fakeRealHome}-other`],
    ['a sibling starting with dots', path.join(root, '..account')]
  ])('allows %s under a test runner', (_label, home) => {
    expect(resolveDataDir(home, underTest, realHome)).toBe(path.join(home, '.workforge'));
  });

  it('does nothing outside a test runner, and never asks for the real home', () => {
    const unexpected = (): string => {
      throw new Error('asked for the real home');
    };
    for (const env of [{}, { NODE_ENV: 'test' }]) {
      expect(resolveDataDir(fakeRealHome, env, unexpected)).toBe(
        path.join(fakeRealHome, '.workforge')
      );
    }
  });
});
