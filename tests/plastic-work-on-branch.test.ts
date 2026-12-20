import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { switchToNewBranch } from '../src/workspaces/plastic-branch-off.js';
import { fakeCm, verb } from './fake-cm.js';

/** Work on a Branch for a Straight to its branch task: its folder onto a new branch, its pending files kept as they were. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REP = 'game@team@example.com';

function folder(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-branch-off-test-')));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'scripts'));
  writeFileSync(path.join(dir, 'scripts', 'hud.gd'), 'the task’s edit\n');
  writeFileSync(path.join(dir, 'new.txt'), 'a new file\n');
  return dir;
}

/** A fake cm on /main/dev at cs:12 with hud.gd changed and new.txt added; `onSwitch` acts as the switch does. */
function cmFor(dir: string, onSwitch: () => void) {
  let on = '/main/dev';
  let checkedOut = false;
  const { cm, calls } = fakeCm((args, cwd) => {
    if (verb({ cwd, args }) === 'status --header') return `${on}@${REP} (cs:12 - head)\n`;
    if (args[0] === 'status') return ['STATUS 12 game', `${checkedOut ? 'CO+RP' : 'CH'} ${path.join(dir, 'scripts', 'hud.gd')} False NO_MERGES`, `${checkedOut ? 'CO+CP' : 'AD'} ${path.join(dir, 'new.txt')} False NO_MERGES`].join('\n');
    if (args[0] === 'switch') {
      onSwitch();
      // cm brings the pending changes along checked out, as cm 11 does.
      on = args[1]!.slice('br:'.length);
      checkedOut = true;
    }
    if (args[0] === 'undocheckout') checkedOut = false;
    return '';
  });
  return { cm, calls, on: () => on };
}

describe('Work on a Branch for a Straight to P task', () => {
  it('makes the branch at the folder’s changeset, switches with its pending work along and puts the checkouts back', async () => {
    const dir = folder();
    const { cm, calls, on } = cmFor(dir, () => undefined);
    expect(await switchToNewBranch(cm, dir, '/main/dev/beluga-fix', 'fix')).toBe('/main/dev/beluga-fix');
    expect(calls.find((c) => verb(c) === 'branch create')?.args).toContain('--changeset=cs:12');
    expect(calls.find((c) => c.args[0] === 'switch')?.args).toEqual(['switch', 'br:/main/dev/beluga-fix', '--noinput']);
    expect(calls.find((c) => c.args[0] === 'undocheckout')?.args).toContain('--keepchanges');
    expect(calls.some((c) => c.args[0] === 'undo')).toBe(false);
    expect(on()).toBe('/main/dev/beluga-fix');
    expect(readFileSync(path.join(dir, 'scripts', 'hud.gd'), 'utf8')).toBe('the task’s edit\n');
  });

  it('a switch that fails half way lays the pending files back and deletes the empty branch', async () => {
    const dir = folder();
    const { cm, calls } = cmFor(dir, () => {
      writeFileSync(path.join(dir, 'scripts', 'hud.gd'), 'as on the branch\n');
      rmSync(path.join(dir, 'new.txt'));
      throw new Error('The server example.com is unreachable');
    });
    await expect(switchToNewBranch(cm, dir, '/main/dev/beluga-fix', 'fix')).rejects.toThrow(/unreachable/);
    expect(readFileSync(path.join(dir, 'scripts', 'hud.gd'), 'utf8')).toBe('the task’s edit\n');
    expect(readFileSync(path.join(dir, 'new.txt'), 'utf8')).toBe('a new file\n');
    expect(calls.find((c) => verb(c) === 'branch delete')?.args).toEqual(['branch', 'delete', 'br:/main/dev/beluga-fix']);
  });
});
