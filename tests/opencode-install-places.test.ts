// OpenCode installed with `npm i -g opencode-ai` showed "Not installed" (#568 / BLG-999): npm's global
// folder under a Node version manager (nvm, fnm, Volta, pnpm) or a prefix of your own isn't on the
// PATH the Mac app has when your shell's PATH couldn't be read in time, and an OpenCode that was
// found but couldn't list its models was called missing too.
import { describe, expect, it } from 'vitest';
import { findOpenCode } from '../src/agent/runtime/opencode/connection.js';
import { type FolderReader } from '../src/agent/runtime/version-managers.js';

const home = '/Users/me';
const only = (...files: string[]) => (file: string): boolean => files.includes(file);

/** A disk with these folders (each one's entries). */
const disk = (folders: Readonly<Record<string, readonly string[]>> = {}): FolderReader => ({ list: (dir) => folders[dir] ?? [] });

describe('OpenCode installed with npm under a Node version manager', () => {
  it('is found under nvm when the app’s PATH is bare', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v22.11.0'] });
    expect(findOpenCode({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, 'darwin', only('/Users/me/.nvm/versions/node/v22.11.0/bin/opencode'), home, fs)).toBe('/Users/me/.nvm/versions/node/v22.11.0/bin/opencode');
  });

  it('keeps PATH first: the one your shell runs wins', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v22.11.0'] });
    expect(findOpenCode({ PATH: '/opt/homebrew/bin' }, 'darwin', only('/opt/homebrew/bin/opencode', '/Users/me/.nvm/versions/node/v22.11.0/bin/opencode'), home, fs)).toBe('/opt/homebrew/bin/opencode');
  });
});

