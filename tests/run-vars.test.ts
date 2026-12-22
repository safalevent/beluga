import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIVE_VARS, LiveVars } from '../src/agent/runtime/claude/live-vars.js';
import { ZSH_COMPAT } from '../src/agent/runtime/claude/zsh-compat.js';
import { keysChangedNote, varsChange } from '../src/core/run-vars.js';

const none: ReadonlySet<string> = new Set();

/** Keys changed while a run is open (BLG-1737). */
describe('what changed in a run’s variables', () => {
  it('sets what is new or different, and unsets what went', () => {
    expect(varsChange({ A: '1', B: '2', C: '3' }, { A: '1', B: 'two', D: '4' }, none, {})).toEqual({ set: { B: 'two', D: '4' }, unset: ['C'] });
  });

  it('keeps the old name of a renamed key, gives back the daemon’s own value, and leaves fixed names alone', () => {
    expect(varsChange({ OLD: 'k' }, { NEW: 'k' }, none, {})).toEqual({ set: { NEW: 'k' }, unset: [] });
    expect(varsChange({ HOME_KEY: 'mine' }, {}, none, { HOME_KEY: 'daemon' })).toEqual({ set: { HOME_KEY: 'daemon' }, unset: [] });
    expect(varsChange({ PATH: '/a' }, { PATH: '/b' }, new Set(['PATH']), {})).toEqual({ set: {}, unset: [] });
  });

  it('tells the agent names, never values', () => {
    const note = keysChangedNote({ OLD: 'secret-1', X: 'secret-2', Z: 'secret-3' }, { NEW: 'secret-1', X: 'secret-4', Y: 'secret-5' })!;
    for (const said of ['$OLD is now named $NEW', '$Y was added', '$X has a new value', '$Z was removed']) expect(note).toContain(said);
    expect(note).not.toContain('secret');
    expect(keysChangedNote({ A: '1' }, { A: '1' })).toBeUndefined();
  });
});

describe.skipIf(process.platform === 'win32')('an open run’s next command', () => {
  const shells = ['/bin/bash', '/bin/zsh', '/usr/bin/zsh'].filter((f) => existsSync(f));

  it.each(shells)('has the variables as they are now (%s)', (shell) => {
    const was = { GONE: 'x', KEPT: 'old' };
    let now: Record<string, string> = was;
    const live = new LiveVars(() => varsChange(was, now, none, {}), mkdtempSync(path.join(os.tmpdir(), 'live-vars-')));
    const run = (): string => {
      live.refresh();
      return execFileSync(shell, ['-c', `${ZSH_COMPAT}printf '%s|' "$KEPT" "$ADDED" "\${GONE-unset}"`], { encoding: 'utf8', env: { ...was, [LIVE_VARS]: live.file } });
    };
    expect(run()).toBe('old||x|');
    expect(existsSync(live.file)).toBe(false);
    now = { KEPT: 'new', ADDED: `it's "$HOME" \`id\`\nline 2` };
    expect(run()).toBe(`new|it's "$HOME" \`id\`\nline 2|unset|`);
    expect(statSync(live.file).mode & 0o777).toBe(0o600);
    now = was;
    expect(run()).toBe('old||x|');
    live.remove();
    expect(existsSync(live.file)).toBe(false);
  });
});
