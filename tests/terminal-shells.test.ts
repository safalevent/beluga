
import { describe, expect, it } from 'vitest';
import { isPosixShell, joinArgs, splitArgs } from '../src/shared/shells.js';
import { scriptShell } from '../src/terminal/shells.js';

describe('picking the shell', () => {
  it('splits typed arguments like a shell, and joins them back for editing', () => {
    expect(splitArgs('  --rcfile "my rc"  -i ')).toEqual(['--rcfile', 'my rc', '-i']);
    expect(splitArgs("-c 'a b' \"\"")).toEqual(['-c', 'a b', '']);
    expect(splitArgs('')).toEqual([]);
    for (const args of [['--rcfile', 'my rc', '-i'], ['-o', ''], []]) expect(splitArgs(joinArgs(args))).toEqual(args);
  });

  // Not on Windows: Windows runs them in Git Bash (tests/platform-shells.test.ts).
  it.skipIf(process.platform === 'win32')('runs setup and run commands in an sh-like shell even when yours is fish', () => {
    expect(scriptShell('/bin/bash')).toBe('/bin/bash');
    expect(isPosixShell(scriptShell('/opt/homebrew/bin/fish', { SHELL: '/opt/homebrew/bin/fish' }))).toBe(true);
    expect(isPosixShell(scriptShell(undefined, {}))).toBe(true);
  });
});
