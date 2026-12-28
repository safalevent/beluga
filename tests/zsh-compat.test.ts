import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZSH_COMPAT, claudeCodeShell } from '../src/agent/runtime/claude/zsh-compat.js';

const home = (): string => mkdtempSync(path.join(os.tmpdir(), 'zsh-compat-'));

const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find((file) => existsSync(file));

/** Agents write bash, and Claude Code runs it in zsh on most Macs: zsh stopped whole commands on bash habits. */
describe('zsh compat for Claude runs', () => {
  it.skipIf(!ZSH)('makes zsh take an unmatched glob, a bad pattern and == the way bash does', () => {
    const script = 'a=x; [ "$a" == x ] && echo eq; echo nope*.zzz; echo "a?b=1" ok*[; echo done';
    const out = execFileSync(ZSH!, ['-f', '-c', `${ZSH_COMPAT}${script}`], { encoding: 'utf8', cwd: home() });
    expect(out).toBe('eq\nnope*.zzz\na?b=1 ok*[\ndone\n');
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
});

