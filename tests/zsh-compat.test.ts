import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZSH_COMPAT, ZSH_COMPAT_FILE, claudeCodeShell, zshCompatEnv } from '../src/agent/runtime/claude/zsh-compat.js';
import { keptBashInput } from '../src/workspaces/test-procs.js';

const home = (): string => mkdtempSync(path.join(os.tmpdir(), 'zsh-compat-'));

const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find((file) => existsSync(file));

/** Agents write bash, and Claude Code runs it in zsh on most Macs: zsh stopped whole commands on bash habits. */
describe('zsh compat for Claude runs', () => {
  it('points CLAUDE_ENV_FILE at a file it writes in Beluga’s home', () => {
    const dir = home();
    const env = zshCompatEnv({}, dir, 'darwin');
    expect(env.CLAUDE_ENV_FILE).toBe(path.join(dir, ZSH_COMPAT_FILE));
    expect(readFileSync(env.CLAUDE_ENV_FILE!, 'utf8')).toBe(ZSH_COMPAT);
  });

  it('leaves your own CLAUDE_ENV_FILE alone', () => {
    expect(zshCompatEnv({ CLAUDE_ENV_FILE: '/x/env.sh' }, home(), 'darwin')).toEqual({});
  });

  it.skipIf(!ZSH)('makes zsh take an unmatched glob, a bad pattern and == the way bash does', () => {
    const script = 'a=x; [ "$a" == x ] && echo eq; echo nope*.zzz; echo "a?b=1" ok*[; echo done';
    const out = execFileSync(ZSH!, ['-f', '-c', `${ZSH_COMPAT}${script}`], { encoding: 'utf8', cwd: home() });
    expect(out).toBe('eq\nnope*.zzz\na?b=1 ok*[\ndone\n');
  });

  it.skipIf(!ZSH)('leaves how zsh functions read $path, arrays and echo as zsh has them', () => {
    const fn = 'f() { n=0; for d in $path; do n=$((n+1)); done; arr=(a b c); echo "$n $#arr $arr[1]"; echo "x\\ty"; }; path=(/a /b /c); f';
    const out = execFileSync(ZSH!, ['-f', '-c', `${ZSH_COMPAT}${fn}`], { encoding: 'utf8', cwd: home() });
    expect(out).toBe('3 3 a\nx\ty\n');
  });

  it.skipIf(process.platform === 'win32')('does nothing in bash', () => {
    const out = execFileSync('/bin/sh', ['-c', `${ZSH_COMPAT}echo ok`], { encoding: 'utf8' });
    expect(out).toBe('ok\n');
  });
});

/** Claude Code picks its own shell (CLAUDE_CODE_SHELL, $SHELL when bash or zsh, else zsh first); the prompt follows it. */
describe("Claude Code's shell", () => {
  const all = (): boolean => true;
  const only = (...files: string[]) => (file: string): boolean => files.includes(file);

  it('takes CLAUDE_CODE_SHELL, then $SHELL, when either is a bash or zsh it can run', () => {
    expect(claudeCodeShell({ CLAUDE_CODE_SHELL: '/bin/bash', SHELL: '/bin/zsh' }, 'darwin', all)).toBe('bash');
    expect(claudeCodeShell({ SHELL: '/opt/homebrew/bin/zsh' }, 'darwin', all)).toBe('zsh');
    expect(claudeCodeShell({ SHELL: '/bin/bash' }, 'linux', all)).toBe('bash');
    // An override it can't run is passed over.
    expect(claudeCodeShell({ CLAUDE_CODE_SHELL: '/nope/bash', SHELL: '/bin/zsh' }, 'darwin', only('/bin/zsh'))).toBe('zsh');
  });

  it("runs a fish user's commands in zsh, before bash", () => {
    expect(claudeCodeShell({ SHELL: '/opt/homebrew/bin/fish', PATH: '/usr/bin' }, 'darwin', only('/bin/zsh', '/bin/bash'))).toBe('zsh');
    expect(claudeCodeShell({ SHELL: '/usr/bin/fish', PATH: '/usr/bin' }, 'linux', only('/usr/bin/bash'))).toBe('bash');
    expect(claudeCodeShell({ SHELL: '/usr/bin/fish' }, 'linux', () => false)).toBeUndefined();
  });
});

describe('a command kept past the turn', () => {
  it('runs zsh-compat.sh in its own shell first, only in zsh and when the file is there', () => {
    const kept = keptBashInput('Bash', { command: 'BELUGA_KEEP=1 npm run dev', run_in_background: true }, '/w/.beluga/scratch/kept.log', '/b/zsh-compat.sh');
    expect(String(kept?.command)).toContain(`-c '[ -n "$ZSH_VERSION" ] && [ -f '\\''/b/zsh-compat.sh'\\'' ] && . '\\''/b/zsh-compat.sh'\\''; BELUGA_KEEP=1 npm run dev'`);
    const without = keptBashInput('Bash', { command: 'BELUGA_KEEP=1 npm run dev', run_in_background: true }, '/w/.beluga/scratch/kept.log');
    expect(String(without?.command)).not.toContain('ZSH_VERSION');
  });

  it.skipIf(!ZSH)('takes an unmatched glob in the detached zsh', () => {
    const dir = home();
    const file = zshCompatEnv({}, dir, 'darwin').CLAUDE_ENV_FILE!;
    const log = path.join(dir, 'kept.log');
    const kept = keptBashInput('Bash', { command: 'BELUGA_KEEP=1 echo nope*.zzz', run_in_background: true }, log, file);
    // Only the inner command: the outer one starts it detached and returns at once.
    const inner = /-c ('(?:[^']|'\\'')*') >/.exec(String(kept?.command))?.[1] ?? '';
    const out = execFileSync(ZSH!, ['-f', '-c', `${ZSH} -f -c ${inner}`], { encoding: 'utf8', cwd: dir });
    expect(out).toBe('nope*.zzz\n');
  });
});
