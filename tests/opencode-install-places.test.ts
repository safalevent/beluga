// OpenCode installed with `npm i -g opencode-ai` showed "Not installed" (#568 / BLG-999): npm's global
// folder under a Node version manager (nvm, fnm, Volta, pnpm) or a prefix of your own isn't on the
// PATH the Mac app has when your shell's PATH couldn't be read in time, and an OpenCode that was
// found but couldn't list its models was called missing too.
import { describe, expect, it } from 'vitest';
import { findCodex } from '../src/agent/runtime/codex/app-server.js';
import { findCopilot } from '../src/agent/runtime/copilot/connection.js';
import { findOpenCode } from '../src/agent/runtime/opencode/connection.js';
import { nodeGlobalBinDirs, type FolderReader } from '../src/agent/runtime/version-managers.js';

const home = '/Users/me';
const only = (...files: string[]) => (file: string): boolean => files.includes(file);

/** A disk with these folders (each one's entries). */
const disk = (folders: Readonly<Record<string, readonly string[]>> = {}): FolderReader => ({ list: (dir) => folders[dir] ?? [] });

describe('where npm puts global commands beyond the app’s PATH', () => {
  it('nvm’s versions, the newest first', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v18.20.4', 'v22.11.0', 'v20.9.0', '.DS_Store'] });
    const dirs = nodeGlobalBinDirs({}, home, 'darwin', fs);
    const nvm = dirs.filter((d) => d.includes('.nvm'));
    expect(nvm).toEqual(['/Users/me/.nvm/versions/node/v22.11.0/bin', '/Users/me/.nvm/versions/node/v20.9.0/bin', '/Users/me/.nvm/versions/node/v18.20.4/bin']);
  });
});

describe('OpenCode installed with npm under a Node version manager', () => {
  it('is found under nvm when the app’s PATH is bare', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v22.11.0'] });
    expect(findOpenCode({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, 'darwin', only('/Users/me/.nvm/versions/node/v22.11.0/bin/opencode'), home, fs)).toBe('/Users/me/.nvm/versions/node/v22.11.0/bin/opencode');
  });

  it('is found under Volta, fnm and an npm prefix of your own', () => {
    expect(findOpenCode({ PATH: '/usr/bin' }, 'darwin', only('/Users/me/.volta/bin/opencode'), home, disk())).toBe('/Users/me/.volta/bin/opencode');
    expect(findOpenCode({ PATH: '/usr/bin' }, 'darwin', only('/Users/me/.npm-global/bin/opencode'), home, disk())).toBe('/Users/me/.npm-global/bin/opencode');
    const fnm = disk({ '/Users/me/Library/Application Support/fnm/node-versions': ['v20.9.0'] });
    expect(findOpenCode({ PATH: '/usr/bin' }, 'darwin', only('/Users/me/Library/Application Support/fnm/node-versions/v20.9.0/installation/bin/opencode'), home, fnm)).toBe('/Users/me/Library/Application Support/fnm/node-versions/v20.9.0/installation/bin/opencode');
  });

  it('keeps PATH first: the one your shell runs wins', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v22.11.0'] });
    expect(findOpenCode({ PATH: '/opt/homebrew/bin' }, 'darwin', only('/opt/homebrew/bin/opencode', '/Users/me/.nvm/versions/node/v22.11.0/bin/opencode'), home, fs)).toBe('/opt/homebrew/bin/opencode');
  });
});

describe('Codex and Copilot, also installed with npm', () => {
  it('are found under nvm too', () => {
    const fs = disk({ '/Users/me/.nvm/versions/node': ['v22.11.0'] });
    expect(findCodex({ PATH: '/usr/bin' }, 'darwin', only('/Users/me/.nvm/versions/node/v22.11.0/bin/codex'), home, fs)).toBe('/Users/me/.nvm/versions/node/v22.11.0/bin/codex');
    expect(findCopilot({ PATH: '/usr/bin' }, 'darwin', only('/Users/me/.nvm/versions/node/v22.11.0/bin/copilot'), home, fs)).toBe('/Users/me/.nvm/versions/node/v22.11.0/bin/copilot');
  });
});

