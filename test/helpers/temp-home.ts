import { writeFileSync } from 'fs';
import * as path from 'path';
import { afterAll } from 'vitest';
import { makeTempDir, cleanupFixtures } from './fixtures.js';

// Runs in each test file's process before the file is imported. Child processes
// inherit these variables.
const home = makeTempDir('wf-suite-home-');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.XDG_CONFIG_HOME = path.join(home, '.config');

// The developer's own git config is out of reach now, so supply an identity.
writeFileSync(
  path.join(home, '.gitconfig'),
  '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n',
  'utf8'
);

afterAll(cleanupFixtures);
