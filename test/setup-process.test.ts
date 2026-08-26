import { describe, it, expect, afterAll } from 'vitest';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { pathToFileURL } from 'url';
import { ProcessTree, runSetupProcess, type ProcessEntry } from '../src/core/SetupProcess.js';
import { makeTempDir, cleanupFixtures, REPO_ROOT } from './helpers/fixtures.js';

const BUILT = path.join(REPO_ROOT, 'dist', 'core', 'SetupProcess.js');

afterAll(cleanupFixtures);

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === 'win32')('runSetupProcess, interactive', () => {
  // This takes the interactive code path (no process group of its own) without
  // a real terminal.
  it('stops what the script started, even a child that ignores SIGTERM', async () => {
    const dir = makeTempDir('wf-tree-');
    const command = path.join(dir, 'fake-manager.sh');
    writeFileSync(
      command,
      '#!/bin/sh\n' +
        `sh -c 'trap "" TERM; echo $$ > child-pid; exec sleep 60' &\n` +
        'wait\n'
    );
    chmodSync(command, 0o755);

    await expect(
      runSetupProcess({ command, cwd: dir, timeoutSeconds: 3, interactive: true })
    ).rejects.toThrow('timed out after 3s; it was stopped along with the processes it started');

    const pid = Number(readFileSync(path.join(dir, 'child-pid'), 'utf8'));
    expect(pid).toBeGreaterThan(1);
    // Only looked at, never signalled: the number came from a file. Left
    // running, its "sleep 60" ends by itself.
    expect(isRunning(pid)).toBe(false);
  });
});

describe('ProcessTree signals, over an injected process list', () => {
  // Above any real pid limit, and nothing is delivered anyway.
  const ROOT = 90_000_001;
  const CHILD = 90_000_002;
  const GRANDCHILD = 90_000_003;
  const STRANGER = 90_000_004;

  const entry = (pid: number, ppid: number, pgid: number): ProcessEntry => ({
    pid,
    ppid,
    pgid,
    zombie: false,
    started: 'then'
  });

  function setUp() {
    const root = { pid: ROOT, exitCode: null as number | null, signalCode: null, kill: () => true };
    const state = { table: [] as ProcessEntry[] | null };
    const sent: number[] = [];
    const tree = new ProcessTree(
      root,
      true,
      () => state.table,
      (pid) => sent.push(pid)
    );
    const signalled = (): number[] => {
      sent.length = 0;
      tree.signal('SIGTERM');
      return [...sent];
    };
    return { root, state, tree, signalled };
  }

  it('signals the group and its members while the root is alive', () => {
    const { state, signalled } = setUp();
    state.table = [entry(ROOT, 1, ROOT), entry(CHILD, ROOT, ROOT)];

    expect(signalled()).toEqual([-ROOT, ROOT, CHILD]);
  });

  it('leaves a group alone once the root is gone and nothing remembered is in it', () => {
    const { root, state, signalled } = setUp();
    root.exitCode = 0;
    state.table = [entry(STRANGER, 1, ROOT), entry(CHILD, STRANGER, ROOT)];

    expect(signalled()).toEqual([]);
  });

  it('skips the empty group but still signals a remembered process that left it', () => {
    const { root, state, tree, signalled } = setUp();
    state.table = [entry(ROOT, 1, ROOT), entry(CHILD, ROOT, CHILD)];
    tree.refresh();
    root.exitCode = 0;
    state.table = [entry(CHILD, 1, CHILD), entry(STRANGER, 1, ROOT)];

    expect(signalled()).toEqual([CHILD]);
  });

  it('follows remembered processes and their descendants after the root is gone', () => {
    const { root, state, tree, signalled } = setUp();
    state.table = [entry(ROOT, 1, ROOT), entry(CHILD, ROOT, ROOT)];
    tree.refresh();
    root.exitCode = 0;
    state.table = [entry(CHILD, 1, ROOT), entry(GRANDCHILD, CHILD, ROOT)];

    expect(signalled()).toEqual([-ROOT, CHILD, GRANDCHILD]);
  });

  it('after a terminal Ctrl-C, signals only what left the foreground group', () => {
    const TERMINAL = 90_000_009;
    const root = { pid: ROOT, exitCode: null, signalCode: null, kill: () => true };
    const sent: number[] = [];
    const tree = new ProcessTree(
      root,
      false,
      () => [
        entry(process.pid, 1, TERMINAL),
        entry(ROOT, process.pid, TERMINAL),
        entry(CHILD, ROOT, TERMINAL),
        entry(GRANDCHILD, ROOT, GRANDCHILD)
      ],
      (pid) => sent.push(pid)
    );

    tree.signalBeyondTerminal('SIGINT');

    expect(sent).toEqual([GRANDCHILD]);
  });

  it('still signals the group when processes cannot be listed and the root is alive', () => {
    const { state, signalled } = setUp();
    state.table = null;

    expect(signalled()).toEqual([-ROOT]);
  });

  it.each([
    ['exited', 0, null],
    ['was killed', null, 'SIGTERM' as const]
  ])('sends nothing when processes cannot be listed and the root %s', (_how, code, signal) => {
    const sent: Array<number | string> = [];
    const root = {
      pid: ROOT,
      exitCode: code,
      signalCode: signal,
      kill: () => sent.push('root') > 0
    };
    const tree = new ProcessTree(root, true, () => null, (pid) => sent.push(pid));

    tree.signal('SIGKILL');

    expect(sent).toEqual([]);
  });

  it.each([
    ['fails', false, []],
    ['works', true, [GRANDCHILD]]
  ])('reads the list once after a terminal Ctrl-C, when the read %s', (_how, works, expected) => {
    let reads = 0;
    const sent: Array<number | string> = [];
    const root = {
      pid: ROOT,
      exitCode: null,
      signalCode: null,
      kill: () => sent.push('root') > 0
    };
    const table = [
      entry(process.pid, 1, ROOT),
      entry(ROOT, process.pid, ROOT),
      entry(GRANDCHILD, ROOT, GRANDCHILD)
    ];
    const tree = new ProcessTree(
      root,
      false,
      // Only the first read can succeed, or fail.
      () => (reads++ === 0 ? (works ? table : null) : works ? null : table),
      (pid) => sent.push(pid)
    );

    tree.signalBeyondTerminal('SIGINT');

    expect(reads).toBe(1);
    expect(sent).toEqual(expected);
  });

  const COULD_NOT_READ = 'the list of processes could not be read';

  it('says the list could not be read, even when a later read works', async () => {
    let reads = 0;
    const root = { pid: ROOT, exitCode: null, signalCode: null, kill: () => true };
    const tree = new ProcessTree(root, true, () => (reads++ === 0 ? null : []), () => {});

    const summary = await tree.end('SIGKILL');

    expect(summary).toContain('it was stopped along with the processes it started');
    expect(summary).toContain(`${COULD_NOT_READ} at least once while stopping it`);
  });

  it('does not mention the list when every read works', async () => {
    const { state, tree } = setUp();
    state.table = [];

    expect(await tree.end('SIGKILL')).not.toContain(COULD_NOT_READ);
  });

  it('says so when the list is never read and the root is still alive', async () => {
    const { state, tree } = setUp();
    state.table = null;

    expect(await tree.end('SIGKILL')).toBe(
      `${COULD_NOT_READ}; its process group was stopped, but a process that left the group ` +
        'may still be running'
    );
  });

  it('says nothing was signalled when the list is never read and the root is gone', async () => {
    const { root, state, tree } = setUp();
    root.exitCode = 0;
    state.table = null;

    expect(await tree.end('SIGKILL')).toContain(
      `${COULD_NOT_READ} and the script had already exited, so nothing more was signalled`
    );
  });
});

describe.skipIf(process.platform === 'win32')('runSetupProcess, Ctrl-C in an interactive run', () => {
  it('does not repeat the SIGINT the terminal already delivered', async () => {
    const dir = makeTempDir('wf-int-');
    const command = path.join(dir, 'fake-manager.sh');
    // Counts the SIGINTs it receives and then finishes by itself.
    writeFileSync(
      command,
      `#!/bin/sh\nexec '${process.execPath}' count.cjs\n`
    );
    writeFileSync(
      path.join(dir, 'count.cjs'),
      "const fs = require('fs');\n" +
        "process.on('SIGINT', () => {\n" +
        "  fs.appendFileSync('ints', 'x');\n" +
        "  setTimeout(() => { fs.writeFileSync('finished', ''); process.exit(0); }, 1000);\n" +
        "});\n" +
        "fs.writeFileSync('ready', '');\n" +
        "setTimeout(() => {}, 60000);\n"
    );
    chmodSync(command, 0o755);
    const runner = path.join(dir, 'runner.mjs');
    writeFileSync(
      runner,
      `import { runSetupProcess } from ${JSON.stringify(pathToFileURL(BUILT).href)};\n` +
        `await runSetupProcess({ command: ${JSON.stringify(command)}, cwd: ${JSON.stringify(dir)}, ` +
        `timeoutSeconds: 30, interactive: true });\n`
    );

    // A group of its own stands in for the terminal's foreground group, so one
    // signal to it reaches the runner and the script together, as Ctrl-C does.
    const child = spawn(process.execPath, [runner], {
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: true
    });
    let warnings = '';
    child.stderr!.on('data', (chunk) => (warnings += String(chunk)));
    const exited = new Promise((resolve) => child.on('close', (_code, signal) => resolve(signal)));
    try {
      await expect.poll(() => existsSync(path.join(dir, 'ready')), { timeout: 60_000 }).toBe(true);
      process.kill(-child.pid!, 'SIGINT');

      expect(await exited).toBe('SIGINT');
      expect(warnings).toContain('a background process whose parent had exited');
      expect(readFileSync(path.join(dir, 'ints'), 'utf8')).toBe('x');
      expect(existsSync(path.join(dir, 'finished'))).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        process.kill(-child.pid!, 'SIGKILL');
      }
    }
  });
});
