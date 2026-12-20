import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideTool, denyReason } from '../src/agent/policy.js';
import { checkinMainPaths, checkinTask } from '../src/workspaces/plastic-tasks.js';
import { fakeCm } from './fake-cm.js';

/** B22-93: in a Unity project an asset's .meta goes with it, in Beluga's check-ins and in the agent's cm mv / cm rm. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const project = (unity: boolean, files: readonly string[]): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-unity-meta-'));
  dirs.push(d);
  for (const f of [...(unity ? ['ProjectSettings/ProjectVersion.txt'] : []), ...files]) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), f);
  }
  return d;
};
const line = (dir: string, state: string, ...rels: string[]): string => `${state} ${state === 'MV' ? '100% ' : ''}${rels.map((r) => path.join(dir, r)).join(' ')} False NO_MERGES`;

describe('Unity .meta files', () => {
  it('a task’s check-in moves a moved asset’s .meta along and removes a deleted one’s first', async () => {
    const dir = project(true, ['Assets/Enemy.cs.meta', 'Assets/Old.cs.meta', 'Assets/Foe.cs']);
    let paired = false;
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'mv' || args[0] === 'remove') paired = true;
      if (args[0] !== 'status') return '';
      const base = [line(dir, 'MV', 'Assets/Enemy.cs', 'Assets/Foe.cs'), line(dir, 'LD', 'Assets/Old.cs')];
      return (paired ? [...base, line(dir, 'MV', 'Assets/Enemy.cs.meta', 'Assets/Foe.cs.meta'), line(dir, 'DE', 'Assets/Old.cs.meta')] : base).join('\n');
    });
    expect(await checkinTask(cm, dir, 'Rename the enemy')).toBe(true);
    expect(calls.filter((c) => c.args[0] === 'mv' || c.args[0] === 'remove').map((c) => c.args)).toEqual([
      ['mv', path.join(dir, 'Assets/Enemy.cs.meta'), path.join(dir, 'Assets/Foe.cs.meta')],
      ['remove', path.join(dir, 'Assets/Old.cs.meta')],
    ]);
    expect(calls.at(-1)!.args[0]).toBe('checkin');
  });

  it('a check-in by paths takes each named asset’s pending .meta with it', async () => {
    const root = project(true, ['Assets/Enemy.cs', 'Assets/Enemy.cs.meta', 'Assets/Other.cs.meta']);
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? [line(root, 'PR', 'Assets/Enemy.cs'), line(root, 'PR', 'Assets/Enemy.cs.meta'), line(root, 'PR', 'Assets/Other.cs.meta')].join('\n') : ''));
    const done = await checkinMainPaths(cm, root, ['Assets/Enemy.cs'], 'Add the enemy');
    expect(done.checkedIn).toEqual(['Assets/Enemy.cs', 'Assets/Enemy.cs.meta']);
    expect(calls.find((c) => c.args[0] === 'checkin')!.input!.split('\n')).toEqual([path.join(root, 'Assets/Enemy.cs'), path.join(root, 'Assets/Enemy.cs.meta')]);
  });

  it('not a Unity project: nothing is paired', async () => {
    const root = project(false, ['Assets/Enemy.cs', 'Assets/Enemy.cs.meta']);
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? [line(root, 'PR', 'Assets/Enemy.cs'), line(root, 'PR', 'Assets/Enemy.cs.meta')].join('\n') : ''));
    expect((await checkinMainPaths(cm, root, ['Assets/Enemy.cs'], 'x')).checkedIn).toEqual(['Assets/Enemy.cs']);
    const moved = fakeCm((args) => (args[0] === 'status' ? line(root, 'MV', 'Assets/Enemy.cs', 'Assets/Foe.cs') : ''));
    await checkinTask(moved.cm, root, 'x');
    expect(moved.calls.some((c) => c.args[0] === 'mv')).toBe(false);
  });

  it('the agent’s cm mv / cm rm of an asset alone is refused with the command that takes both', () => {
    const cwd = project(true, ['Assets/Enemy.cs', 'Assets/Enemy.cs.meta', 'Assets/Notes.txt']);
    const ctx = { cwd, roots: [cwd], autoEdit: true, scope: 'full' as const, plasticTask: true };
    const bash = (command: string) => decideTool('Bash', { command }, ctx);
    expect(bash('cm mv Assets/Enemy.cs Assets/Foe.cs')).toBe('deny');
    expect(denyReason('Bash', { command: 'cm mv Assets/Enemy.cs Assets/Foe.cs' }, ctx)).toContain('cm mv "Assets/Enemy.cs" "Assets/Foe.cs" && cm mv "Assets/Enemy.cs.meta" "Assets/Foe.cs.meta"');
    expect(denyReason('Bash', { command: 'cm rm Assets/Enemy.cs' }, ctx)).toContain('cm rm "Assets/Enemy.cs" "Assets/Enemy.cs.meta"');
    expect(bash('cm mv Assets/Enemy.cs Assets/Foe.cs && cm mv Assets/Enemy.cs.meta Assets/Foe.cs.meta')).not.toBe('deny');
    expect(bash('cm rm Assets/Enemy.cs Assets/Enemy.cs.meta')).not.toBe('deny');
    // No .meta beside it, or not a Unity project: as before.
    expect(bash('cm mv Assets/Notes.txt Assets/Readme.txt')).not.toBe('deny');
    const plain = project(false, ['Assets/Enemy.cs', 'Assets/Enemy.cs.meta']);
    expect(decideTool('Bash', { command: 'cm mv Assets/Enemy.cs Assets/Foe.cs' }, { ...ctx, cwd: plain, roots: [plain] })).not.toBe('deny');
  });
});
