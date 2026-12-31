import { afterEach, describe, expect, it } from 'vitest';
import { markedPath, withNewDirs } from '../src/core/login-path.js';
import { AgentInstalls, type InstallerDeps, type RunProgram, plainOutput } from '../src/machines/agent-install/installer.js';
import { profileLine } from '../src/machines/agent-install/keep-path.js';
import { ltsBuilds, shaOf } from '../src/machines/agent-install/node.js';
import { NO_FETCH, installProblem, installWays, npmPackages } from '../src/machines/agent-install/plan.js';
import { waitFor } from './helpers.js';

/** Install (BLG-1972): an agent's CLI on a computer with nothing, and PATH read again while Beluga runs (BLG-1973). */

const kinds = (id: string, platform: NodeJS.Platform, listed?: string): string[] => installWays(id, { platform, env: {} }, listed).map((w) => w.kind);

describe('the ways to install an agent', () => {
  it('its maker’s own first, npm last, and never bash on Windows', () => {
    expect(kinds('codex', 'win32')).toEqual(['command', 'npm']);
    expect(kinds('copilot', 'win32')).toEqual(['winget', 'npm']);
    expect(kinds('codex', 'linux')).toEqual(['command', 'npm']);
    const windows = installWays('codex', { platform: 'win32', env: { SystemRoot: 'D:\\Windows' } })[0]!;
    expect(windows.kind === 'command' && windows.command.file).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('an agent on Beluga’s own list comes from npm when its command says so; anything else is refused', () => {
    expect(npmPackages('npm i -g @mariozechner/pi-coding-agent pi-acp')).toEqual(['@mariozechner/pi-coding-agent', 'pi-acp']);
    expect(npmPackages('npm i -g x; rm -rf ~')).toBeUndefined();
    expect(npmPackages('npm i -g --prefix /')).toBeUndefined();
    expect(kinds('goose', 'darwin', 'brew install block-goose-cli')).toEqual([]);
    expect(kinds('constructor', 'win32')).toEqual([]);
  });

  it('says what to do about a failure', () => {
    expect(installProblem('OpenAI’s installer', 'curl: (6) Could not resolve host: chatgpt.com')).toMatch(/internet/);
    expect(installProblem('OpenAI’s installer', NO_FETCH)).toMatch(/curl/);
    expect(installProblem('npm', 'working\nboom\n')).toBe('npm didn’t finish: boom');
  });
});

describe('Node for npm', () => {
  it('the newest build of each LTS line this computer has a file for', () => {
    const index = [
      { version: 'v27.0.0', lts: false, files: ['win-arm64-zip', 'linux-x64'] },
      { version: 'v26.15.1', lts: 'Lithium', files: ['win-x64-zip', 'linux-x64'] },
      { version: 'v26.15.0', lts: 'Lithium', files: ['win-arm64-zip', 'win-x64-zip', 'linux-x64'] },
      { version: 'v24.1.0', lts: 'Krypton', files: ['win-arm64-zip'] },
      { version: 'v20.1.0', lts: 'Iron', files: ['win-arm64-zip'] },
    ];
    expect(ltsBuilds(index, 'win32', 'arm64').map((b) => b.file)).toEqual(['node-v26.15.0-win-arm64.zip', 'node-v24.1.0-win-arm64.zip']);
    expect(ltsBuilds(index, 'linux', 'x64')[0]?.file).toBe('node-v26.15.1-linux-x64.tar.gz');
    expect(ltsBuilds(index, 'linux', 'ia32')).toEqual([]);
    expect(ltsBuilds({ no: 1 }, 'linux', 'x64')).toEqual([]);
  });

  it('is checked by its own line of the checksums', () => {
    const sha = 'a'.repeat(64);
    expect(shaOf(`${'b'.repeat(64)}  node.tar.xz\n${sha}  node.tar.gz\n`, 'node.tar.gz')).toBe(sha);
    expect(shaOf('nonsense  node.tar.gz', 'node.tar.gz')).toBeUndefined();
  });
});

describe('PATH', () => {
  it('takes what the login shell says between the marks, and only adds to Beluga’s', () => {
    expect(markedPath('welcome!\n__BELUGA_PATH__/a:/b\n__BELUGA_PATH__')).toBe('/a:/b');
    expect(markedPath('__BELUGA_PATH__/a')).toBeUndefined();
    expect(withNewDirs('/usr/bin:/a', '/new:/a:relative')).toBe('/usr/bin:/a:/new');
  });

  it('goes in the file a new terminal reads, never one that would hide another', () => {
    const at = { platform: 'darwin' as const, home: '/u', env: {}, exists: (f: string) => f === '/u/.profile' };
    expect(profileLine('/bin/zsh', '/u/.local/bin', at).file).toBe('/u/.zprofile');
    expect(profileLine('/bin/bash', '/u/.local/bin', at).file).toBe('/u/.profile');
    expect(profileLine('/bin/bash', '/u/.local/bin', { ...at, platform: 'linux' }).file).toBe('/u/.bashrc');
    expect(profileLine('/bin/zsh', "/u/it's $x", at).line).toBe(`export PATH="$PATH":'/u/it'\\''s $x'`);
  });
});

describe('one install', () => {
  const had = process.env.PATH;
  afterEach(() => void (process.env.PATH = had));

  /** An installer whose ways each do what `ways` says, by what they run. */
  const installer = (deps: { readonly works: readonly string[]; readonly out?: string }) => {
    const ran: string[] = [];
    let here = false;
    const run: RunProgram = async ({ file, args }) => {
      if (args.includes('--version')) return { code: 0, out: '1.0.0' };
      const way = file.includes('npm') || args.includes('install') ? 'npm' : 'maker';
      ran.push(way);
      here ||= deps.works.includes(way);
      return deps.works.includes(way) ? { code: 0, out: '' } : { code: 1, out: deps.out ?? 'boom' };
    };
    const told: string[] = [];
    const all: InstallerDeps = { platform: 'linux', find: async () => (here ? '/home/u/.local/bin/codex' : undefined), installed: async (id) => told.push(id), run, refresh: async () => undefined, keep: async () => undefined, npm: async () => '/node/bin/npm' };
    return { installs: new AgentInstalls(all), ran, told };
  };
  const ended = (i: AgentInstalls): Promise<unknown> => waitFor(() => i.list()[0]?.state !== 'running');

  it('goes on with npm when its maker’s installer fails; a second click joins the first', async () => {
    const { installs, ran, told } = installer({ works: ['npm'] });
    await Promise.all([installs.start('codex'), installs.start('codex')]);
    await ended(installs);
    expect(installs.list()).toMatchObject([{ id: 'codex', state: 'done' }]);
    expect(ran).toEqual(['maker', 'npm']);
    expect(told).toEqual(['codex']);
  });

  it('stops at the first way when the computer is offline, and says so', async () => {
    const { installs, ran } = installer({ works: [], out: 'curl: (6) Could not resolve host: chatgpt.com' });
    await installs.start('codex');
    await ended(installs);
    expect(ran).toEqual(['maker']);
    expect(installs.list()[0]).toMatchObject({ state: 'failed', error: expect.stringMatching(/internet/) as string });
  });

  it('shows what was printed as a terminal would', () => {
    expect(plainOutput('\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\ndone')).toBe('ok\n100%\ndone');
  });
});
