import { ChildProcess, execFileSync, spawn } from 'child_process';

/** How long the processes of a setup script get to exit before SIGKILL. */
const KILL_GRACE_MS = 5_000;

const POLL_MS = 100;

/** How often an interactive run records what the script has started. */
const TRACK_MS = 1_000;

/** Largest delay Node timers accept; anything longer fires immediately. */
const MAX_TIMER_MS = 2_147_483_647;

export type ProcessEntry = {
  pid: number;
  ppid: number;
  pgid: number;
  zombie: boolean;
  /** Start time, which tells a process apart from a later one reusing its pid. */
  started: string;
};

/** Every process on the machine, or null where `ps` cannot list them. */
function listProcesses(): ProcessEntry[] | null {
  if (process.platform === 'win32') {
    return null;
  }

  try {
    const columns = ['pid=', 'ppid=', 'pgid=', 'stat=', 'lstart='].flatMap((c) => ['-o', c]);
    const output = execFileSync('ps', ['-A', ...columns], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 10_000
    });

    return output.split('\n').flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
      if (!match) {
        return [];
      }
      const [, pid, ppid, pgid, state, started] = match;
      return [
        {
          pid: Number(pid),
          ppid: Number(ppid),
          pgid: Number(pgid),
          zombie: state.startsWith('Z'),
          started: started.trim()
        }
      ];
    });
  } catch {
    return null;
  }
}

function send(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone, or not ours to signal; the survivor check reports the latter
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Root = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>;

/**
 * The processes a spawned script is made of: its descendants, plus its process
 * group when it has one of its own. Nothing is ever matched by name.
 *
 * Members are remembered, because a process whose parent has exited can no
 * longer be traced back to the script.
 */
export class ProcessTree {
  private readonly members = new Map<number, { started: string; pgid: number }>();
  /** A read of the process list has failed since end() began. */
  private unread = false;
  /** The last signal() sent nothing: no list, and the script had exited. */
  private heldBack = false;

  constructor(
    private readonly root: Root,
    private readonly ownGroup: boolean,
    private readonly list: () => ProcessEntry[] | null = listProcesses,
    private readonly deliver: (pid: number, signal: NodeJS.Signals) => void = send
  ) {}

  /** The pids still running, or null when processes cannot be listed. */
  refresh(table = this.list()): number[] | null {
    if (!table) {
      this.unread = true;
    }
    const rootPid = this.root.pid;
    if (!table || !rootPid) {
      return null;
    }

    const running = new Map(table.filter((p) => !p.zombie).map((p) => [p.pid, p]));
    for (const [pid, member] of this.members) {
      const now = running.get(pid);
      if (now?.started !== member.started) {
        this.members.delete(pid);
      } else {
        member.pgid = now.pgid;
      }
    }

    // Once the root has been reaped, its pid and its group id may belong to
    // someone else, so only what is already remembered can lead anywhere.
    const rootAlive = this.rootAlive();
    const found = [...running.values()].filter(
      (p) => rootAlive && (p.pid === rootPid || (this.ownGroup && p.pgid === rootPid))
    );
    const queue = [...found.map((p) => p.pid), ...this.members.keys()];
    for (const p of found) {
      this.members.set(p.pid, p);
    }

    for (let i = 0; i < queue.length; i++) {
      for (const p of running.values()) {
        if (p.ppid === queue[i] && p.pid !== process.pid && !this.members.has(p.pid)) {
          this.members.set(p.pid, p);
          queue.push(p.pid);
        }
      }
    }

    return [...this.members.keys()];
  }

  private rootAlive(): boolean {
    return this.root.exitCode === null && this.root.signalCode === null;
  }

  /** Members in the process group `except` are left alone. */
  signal(signal: NodeJS.Signals, except?: number, table = this.list()): void {
    // List first: signalling the root can orphan its children.
    const pids = this.refresh(table);
    const rootPid = this.root.pid;
    this.heldBack = !pids && !this.rootAlive();
    // Signal the group only on proof that it is still the script's: a
    // remembered process in it or, with no list, a root that is still alive.
    // Otherwise it is empty, or its number may now name somebody else's.
    if (
      this.ownGroup &&
      rootPid &&
      (pids ? [...this.members.values()].some((m) => m.pgid === rootPid) : !this.heldBack)
    ) {
      this.deliver(-rootPid, signal);
    }
    if (pids) {
      pids
        .filter((pid) => except === undefined || this.members.get(pid)?.pgid !== except)
        .forEach((pid) => this.deliver(pid, signal));
    } else if (!this.heldBack) {
      this.root.kill(signal);
    }
  }

  private async waitForExit(ms: number): Promise<number[] | null> {
    const deadline = Date.now() + ms;
    let pids = this.refresh();
    while (pids?.length && Date.now() < deadline) {
      await sleep(POLL_MS);
      pids = this.refresh();
    }
    return pids;
  }

  /**
   * Pass on a signal the terminal has just sent to our whole process group:
   * only processes that have left that group have not had it. Sending it again
   * at once would cut short whatever the others do on receiving it.
   */
  signalBeyondTerminal(signal: NodeJS.Signals): void {
    // One read: a second one failing would send the root the signal again.
    const table = this.list();
    this.unread ||= !table;
    const own = table?.find((p) => p.pid === process.pid)?.pgid;
    if (own !== undefined) {
      this.signal(signal, own, table);
    }
  }

  /**
   * Stop everything, giving it a chance to exit cleanly first when `signal` is
   * not SIGKILL. Returns what was and was not stopped, in words for the user.
   */
  async end(signal: NodeJS.Signals, fromTerminal = false): Promise<string> {
    this.unread = false;
    if (fromTerminal) {
      this.signalBeyondTerminal(signal);
    } else {
      this.signal(signal);
    }
    if (signal !== 'SIGKILL') {
      const left = await this.waitForExit(KILL_GRACE_MS);
      // Without a process list there is no telling whether it exited.
      if (left === null) {
        await sleep(KILL_GRACE_MS);
      }
      this.signal('SIGKILL');
    }

    return this.describe(await this.waitForExit(KILL_GRACE_MS));
  }

  private describe(survivors: number[] | null): string {
    if (survivors === null) {
      const unreadable = 'the list of processes could not be read';
      if (this.heldBack) {
        return (
          `${unreadable} and the script had already exited, so nothing more was signalled; ` +
          'processes it started may still be running'
        );
      }
      return this.ownGroup
        ? `${unreadable}; its process group was stopped, but a process that left the group ` +
            'may still be running'
        : `${unreadable}; only the package manager was stopped, so processes it started may ` +
            'still be running';
    }
    const missed = this.unread
      ? '; the list of processes could not be read at least once while stopping it, so some ' +
        'may have been missed'
      : '';
    if (survivors.length > 0) {
      return `these processes could not be stopped and are still running: ${survivors.join(', ')}${missed}`;
    }
    return (
      'it was stopped along with the processes it started that could be traced to it; ' +
      'others may still be running, such as one that had detached from it, or a background ' +
      `process whose parent had exited before it was noticed${missed}`
    );
  }
}

export type SetupProcessOptions = {
  command: string;
  cwd: string;
  timeoutSeconds: number;
  /** True when stdin is a terminal the script may read from. */
  interactive: boolean;
};

/**
 * Run `<command> run setup`, stopping its whole process tree on timeout or
 * interrupt.
 *
 * Without a terminal the script gets no stdin, so one that prompts reads
 * end-of-file instead of waiting forever, and it gets its own process group.
 * An interactive run stays in the terminal's foreground group, because a
 * background group cannot read from the terminal, so its tree is followed
 * through parent pids instead.
 */
export function runSetupProcess(options: SetupProcessOptions): Promise<void> {
  const { command, cwd, timeoutSeconds, interactive } = options;
  const ownGroup = !interactive && process.platform !== 'win32';

  return new Promise((resolve, reject) => {
    const child = spawn(command, ['run', 'setup'], {
      cwd,
      stdio: [interactive ? 'inherit' : 'ignore', 'inherit', 'inherit'],
      detached: ownGroup
    });
    const tree = new ProcessTree(child, ownGroup);
    const tracker = interactive ? setInterval(() => tree.refresh(), TRACK_MS) : undefined;

    const forwarded: NodeJS.Signals[] =
      process.platform === 'win32' ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
    let stopping: 'timeout' | 'interrupt' | undefined;

    const cleanUp = (): void => {
      clearTimeout(timer);
      clearInterval(tracker);
    };
    const removeForwarding = (): void => {
      for (const signal of forwarded) {
        process.removeListener(signal, forward);
      }
    };

    // End the script's processes, then die of the same signal.
    const forward = (signal: NodeJS.Signals): void => {
      const die = (): void => {
        removeForwarding();
        process.kill(process.pid, signal);
      };
      if (stopping === 'interrupt') {
        // Asked twice: stop waiting.
        tree.signal('SIGKILL');
        die();
        return;
      }
      stopping = 'interrupt';
      cleanUp();
      // Ctrl-C at a terminal reaches the whole foreground group by itself.
      void tree.end(signal, interactive && signal === 'SIGINT').then((summary) => {
        console.warn(`Interrupted the setup script: ${summary}`);
        die();
      });
    };

    const timer = setTimeout(() => {
      stopping = 'timeout';
      clearInterval(tracker);
      // A script with no terminal has no terminal state to restore.
      void tree.end(ownGroup ? 'SIGKILL' : 'SIGTERM').then((summary) => {
        removeForwarding();
        reject(
          new Error(
            `timed out after ${timeoutSeconds}s; ${summary}. ` +
              'Raise the limit with WORKFORGE_SETUP_TIMEOUT_SECONDS'
          )
        );
      });
    }, Math.min(timeoutSeconds * 1000, MAX_TIMER_MS));

    for (const signal of forwarded) {
      process.on(signal, forward);
    }

    child.on('error', (error) => {
      cleanUp();
      removeForwarding();
      reject(error);
    });

    child.on('exit', (code, signal) => {
      // While stopping, the promise settles only once the whole tree has ended.
      if (stopping) {
        return;
      }
      cleanUp();
      removeForwarding();
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(signal ? `killed by ${signal}` : `exit code ${code}`));
      }
    });
  });
}
