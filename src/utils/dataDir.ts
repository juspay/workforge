import * as os from 'os';
import * as path from 'path';

/**
 * Build `<home>/.workforge`, refusing under Vitest when that lands inside the
 * account's real home: a test that forgot to redirect HOME must not write there.
 *
 * `realHome` is a function so normal runs never ask the OS for it, which can
 * throw for a user with no passwd entry.
 */
export function resolveDataDir(
  home: string,
  env: NodeJS.ProcessEnv,
  realHome: () => string
): string {
  const dataDir = path.join(home, '.workforge');

  // Not NODE_ENV=test: people export that in shells where they use the CLI.
  if (env.VITEST) {
    const relative = path.relative(realHome(), path.resolve(dataDir));
    const outside =
      relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    if (!outside) {
      throw new Error(
        `Refusing to use ${dataDir} under a test runner: it is inside the real home folder. ` +
          'Set HOME to a temporary directory.'
      );
    }
  }

  return dataDir;
}

/** The folder holding WorkForge's config, project metadata and backups. */
export function getDataDir(): string {
  // os.homedir() follows HOME; os.userInfo() reports what the OS has on record.
  return resolveDataDir(os.homedir(), process.env, () => os.userInfo().homedir);
}
