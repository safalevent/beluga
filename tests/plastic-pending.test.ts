import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLASTIC_PENDING_REASON, denyReason, runsTaskCm } from '../src/agent/policy.js';
import { buildPlasticTaskAppend } from '../src/agent/prompt.js';
import { branchState } from '../src/core/branch-state.js';
import { landingWords } from '../src/core/land-on-base.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { landPending } from '../src/workspaces/plastic-pending.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm, verb } from './fake-cm.js';

/**
 * Pending changes mode (docs/plastic.md): a Plastic task with no branch whose work is copied into
 * the main folder as pending changes. Nothing reaches the server unless the owner checks in.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake Plastic: each folder's changeset and pending list (set by the test, as cm status would say it), and the branch's head. */
function plastic() {
  const at = new Map<string, number>();
  const pending = new Map<string, Array<readonly [code: string, rel: string]>>();
  const diffs = new Map<string, string[]>();
  /** Whole cm status lines for a folder, for the ones `pending` can't say (a move). */
  const status = new Map<string, string[]>();
  const server = { head: 7 };
  /** What Plastic has for a file (its full path): cm ls gives its MD5. */
  const kept = new Map<string, string>();
  const fake = fakeCm((args, cwd) => {
    const cs = at.get(cwd) ?? 7;
    if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:${cs} - ${cs === server.head ? 'head' : `head:${server.head}`})\n`;
    if (args[0] === 'status') return [...(pending.get(cwd) ?? []).map(([code, rel]) => `${code} ${path.join(cwd, rel)} False NO_MERGES`), ...(status.get(cwd) ?? [])].join('\n');
    if (args[0] === 'workspace' && args[1] === 'create') {
      mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      at.set(args[3]!, server.head);
    }
    if (args[0] === 'ls') {
      const asked = (fake.calls.at(-1)?.input ?? '').split('\n');
      return asked.filter((f) => kept.has(f)).map((f) => `${createHash('md5').update(kept.get(f)!).digest('base64')}|${f}`).join('\n');
    }
    if (args[0] === 'diff') return (diffs.get(`${args[1]} ${args[2]}`) ?? []).join('\n');
    if (args[0] === 'update') at.set(cwd, server.head);
    if (args[0] === 'undo') pending.set(cwd, []);
    // cm remove deletes the file and keeps the delete as a pending change.
    if (args[0] === 'remove') for (const f of (fake.calls.at(-1)?.input ?? '').split('\n')) rmSync(f, { force: true });
    if (args[0] === 'checkin') {
      const sent = (fake.calls.at(-1)?.input ?? '').split('\n');
      pending.set(cwd, (pending.get(cwd) ?? []).filter(([, rel]) => !sent.includes(path.join(cwd, rel))));
      at.set(cwd, ++server.head);
      return `Created changeset cs:${server.head}@br:/main@${REP}\n`;
    }
    return '';
  });
  return { ...fake, at, pending, diffs, status, server, kept };
}

async function project() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-pending-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
  writeFileSync(path.join(root, 'Enemy.cs'), 'class Enemy {}\n');
  const p = plastic();
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = p.cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  const id = mgr.list.find((x) => x.root === root)!.id;
  /** A task in the mode, its folder holding what the main folder holds. */
  const task = async (name: string) => {
    const ws = await mgr.createWorktree(id, name, undefined, { pendingMode: true });
    for (const f of ['Main.cs', 'Enemy.cs']) writeFileSync(path.join(ws.path, f), readFileSync(path.join(root, f)));
    return ws;
  };
  /** The agent changed a file in its task folder, and cm status there says so. */
  const agentWrites = (dir: string, rel: string, text: string, code = 'CH'): void => {
    writeFileSync(path.join(dir, rel), text);
    p.pending.set(dir, [...(p.pending.get(dir) ?? []).filter(([, r]) => r !== rel), [code, rel]]);
  };
  const live = (wsId: string) => mgr.list.find((x) => x.id === id)!.workspaces.find((w) => w.id === wsId)!;
  const steps = (wsId: string): string[] => branchState({ projects: mgr.list, gh: true, prs: {}, conflicts: {} }, live(wsId))!.steps.map((s) => s.id);
  return { ...p, mgr, root, id, task, agentWrites, live, steps };
}

const toServer = (calls: ReturnType<typeof plastic>['calls']): string[] => calls.map((c) => verb(c)).filter((v) => /^(checkin|ci|branch|merge|shelveset|codereview)\b/.test(v));

describe('a Plastic task in pending changes mode', () => {
  it('has no branch, and its work lands in the main folder as pending changes with nothing sent to the server', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    expect(ws.branch).toBeUndefined();
    expect(ws).toMatchObject({ base: '/main', plasticTask: { rep: REP, baseCs: 7, pendingMode: { laid: {} } } });

    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Jump.cs', 'class Jump {}\n', 'PR');
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 2, inMain: 0 } });
    expect(t.steps(ws.id)).toEqual(['land', 'delete']);

    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: true, landed: 2, pending: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { void Jump() {} }\n');
    expect(readFileSync(path.join(t.root, 'Jump.cs'), 'utf8')).toBe('class Jump {}\n');
    expect(toServer(t.calls)).toEqual([]);

    // Plastic lists them as pending in the main folder now: the owner can check in, here or in the Plastic client.
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Jump.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 0, inMain: 2 } });
    expect(t.steps(ws.id)).toEqual(['checkin_pending', 'archive', 'delete']);

    // The owner undoes one of them in the main folder: it waits in the task again, and Put in the Main Folder is back.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    t.pending.set(t.root, [['PR', 'Jump.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 1, inMain: 1 } });
    expect(t.steps(ws.id)[0]).toBe('land');
  });

  it('never writes over the owner’s own change: the landing is refused whole and names the file', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');

    const out = await t.mgr.land(ws.id, 'unused');
    expect(out).toEqual({ ok: false, reason: 'dirty', files: ['Main.cs'] });
    expect(landingWords(out, '/main', true)!.text).toContain('Main.cs');
    // Nothing was written, not even the file that didn't clash.
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { /* mine */ }\n');
    expect(readFileSync(path.join(t.root, 'Enemy.cs'), 'utf8')).toBe('class Enemy {}\n');

    // Once the owner's change to that file is out of the way, it lands, and their other file is as they left it.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 2 });
    expect(readFileSync(path.join(t.root, 'Notes.txt'), 'utf8')).toBe('mine\n');
    expect(toServer(t.calls)).toEqual([]);
  });

  it('keeps two tasks apart: the second one to change a file is refused, and a later turn of the first still lands', async () => {
    const t = await project();
    const a = await t.task('Jump higher');
    const b = await t.task('Run faster');
    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    expect(await t.mgr.land(a.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    t.pending.set(t.root, [['CH', 'Main.cs']]);

    t.agentWrites(b.path, 'Main.cs', 'class Main { void Run() {} }\n');
    expect(await t.mgr.land(b.id, 'unused')).toEqual({ ok: false, reason: 'dirty', files: ['Main.cs'] });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { void Jump() {} }\n');

    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} void Land() {} }\n');
    expect(await t.mgr.land(a.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Land');
  });

  it('a check-in from one task reads the other pending tasks again: their numbers are counted against the main folder (B2-102)', async () => {
    const t = await project();
    const a = await t.task('Jump higher');
    const b = await t.task('Run faster');
    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(b.path, 'Run.cs', 'class Run {}\n', 'PR');
    await t.mgr.land(a.id, 'unused');
    await t.mgr.land(b.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Run.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(b.id).status).toMatchObject({ pendingMode: { waiting: 0, inMain: 1 } });
    // The owner throws B's file away in the main folder, then checks A in: B waits again, with no check asked for.
    rmSync(path.join(t.root, 'Run.cs'));
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    await t.mgr.checkInPending(a.id, 'Jump higher');
    expect(t.live(b.id).status).toMatchObject({ pendingMode: { waiting: 1, inMain: 0 } });
  });

  it('is done once the owner checks its files in from Beluga, and its folder starts again from the newest changeset', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);

    const out = await t.mgr.checkInPending(ws.id, 'Jump higher');
    expect(out).toEqual({ checkedIn: ['Main.cs'], changeset: 8 });
    const checkin = t.calls.find((c) => c.args[0] === 'checkin')!;
    expect(checkin.cwd).toBe(t.root);
    expect(checkin.input).toBe(path.join(t.root, 'Main.cs'));
    expect(checkin.args).toContain('-c=Jump higher');
    // The owner's own pending file stays pending.
    expect(t.pending.get(t.root)).toEqual([['PR', 'Notes.txt']]);
    expect(t.live(ws.id).status).toMatchObject({ landed: true, changed: 0 });
    expect(t.live(ws.id).plasticTask).toMatchObject({ baseCs: 8, pendingMode: { laid: {}, checkedIn: true } });
    expect(t.steps(ws.id)).toEqual(['archive', 'delete']);
    expect(toServer(t.calls)).toEqual(['checkin -']);
  });

  it('refuses a file that changed on the branch between the two folders, and takes back a change the agent took back', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    // The main folder was updated to cs:9, where a teammate changed Enemy.cs.
    t.server.head = 9;
    t.at.set(t.root, 9);
    t.diffs.set('cs:7 cs:9', ['/Enemy.cs']);
    const laid = {};
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid })).toEqual({ ok: false, reason: 'moved', files: ['Enemy.cs'], newer: 'main' });

    // The agent takes its Enemy.cs change back: only Main.cs lands. Then it takes that back too, and the main folder's file is undone.
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid });
    expect(first).toMatchObject({ ok: true, written: 1, total: 1 });
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    t.pending.set(ws.path, []);
    const second = await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} });
    expect(second).toEqual({ ok: true, written: 1, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11 (B2-82): a file only deleted on disk ("LD") comes back with the next cm update to a newer
  // changeset, so the delete was lost. A file removed through cm ("DE") stays removed.
  it('removes a file the task deleted through cm, a move’s old path too, and only deletes a file Plastic never had', async () => {
    const t = await project();
    const ws = await t.task('Drop the enemy');
    rmSync(path.join(ws.path, 'Enemy.cs'));
    mkdirSync(path.join(ws.path, 'Core'));
    renameSync(path.join(ws.path, 'Main.cs'), path.join(ws.path, 'Core', 'Main.cs'));
    t.pending.set(ws.path, [['DE', 'Enemy.cs']]);
    t.status.set(ws.path, [`CH+MV 100% ${path.join(ws.path, 'Main.cs')} ${path.join(ws.path, 'Core', 'Main.cs')} False NO_MERGES`]);
    const landed = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(landed).toMatchObject({ ok: true, laid: { 'Enemy.cs': 'gone', 'Main.cs': 'gone' } });
    const removed = t.calls.filter((c) => c.cwd === t.root && c.args[0] === 'remove').flatMap((c) => (c.input ?? '').split('\n'));
    expect(removed.sort()).toEqual([path.join(t.root, 'Enemy.cs'), path.join(t.root, 'Main.cs')].sort());
    expect(existsSync(path.join(t.root, 'Core', 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11: a file written back to its old content stays "CH" in cm status, and a new folder is a line of its own.
  it('takes back a file the agent wrote back to what Plastic has, and a new folder once its last file is gone', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    mkdirSync(path.join(ws.path, 'New'));
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.pending.set(ws.path, [...t.pending.get(ws.path)!, ['PR', 'New']]);
    t.agentWrites(ws.path, path.join('New', 'Jump.cs'), 'class Jump {}\n', 'PR');
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(first).toMatchObject({ ok: true, total: 2 });
    expect(existsSync(path.join(t.root, 'New', 'Jump.cs'))).toBe(true);
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'New'], ['PR', path.join('New', 'Jump.cs')]]);

    for (const dir of [t.root, ws.path]) t.kept.set(path.join(dir, 'Main.cs'), 'class Main {}\n');
    writeFileSync(path.join(ws.path, 'Main.cs'), 'class Main {}\n');
    rmSync(path.join(ws.path, 'New'), { recursive: true });
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} })).toEqual({ ok: true, written: 2, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
    expect(existsSync(path.join(t.root, 'New'))).toBe(false);
  });

  it('refuses what needs changesets or a branch with a sentence, and archives only once its work is in the main folder', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await expect(t.mgr.rewindPlasticTask(ws.id, 7)).rejects.toThrow(/checks nothing in/);
    await expect(t.mgr.merge(ws.id)).rejects.toThrow(/nothing to merge/);
    await expect(t.mgr.commitAll(ws.id, 'x')).rejects.toThrow(/checks nothing in/);
    await expect(t.mgr.fork(ws.id, 'copy', { atCs: 7 })).rejects.toThrow(/fork the task as it is now/);
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);
    // A rename only changes the label: there is no branch to rename.
    await t.mgr.renameByUser(ws.id, 'Leap');
    expect(t.calls.some((c) => verb(c) === 'branch rename')).toBe(false);

    // A fork is a task in the same mode, with the pending file laid on it.
    const fork = await t.mgr.fork(ws.id, 'copy');
    expect(fork.branch).toBeUndefined();
    expect(fork.plasticTask?.pendingMode).toEqual({ laid: {} });
    expect(readFileSync(path.join(fork.path, 'Main.cs'), 'utf8')).toContain('Jump');

    await t.mgr.land(ws.id, 'unused');
    await t.mgr.archive(ws.id);
    expect(existsSync(ws.path)).toBe(false);
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Jump');
    // Delete takes the folder only: no branch is ever deleted.
    await t.mgr.remove(fork.id);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('archives once its work was put in the main folder, also when the owner changed it there since', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { void Jump() {} /* mine */ }\n');
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ pendingMode: { waiting: 0 } });
    // A later change of the task is waiting again.
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} void Run() {} }\n');
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.archive(ws.id);
    expect(existsSync(ws.path)).toBe(false);
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('mine');
  });

  it('is the project’s default when set, except for a task that names a branch or goes straight to main', async () => {
    const t = await project();
    t.mgr.setPendingChanges(t.id, true);
    expect(t.mgr.list.find((p) => p.id === t.id)!.plastic).toMatchObject({ pendingChanges: true });
    expect((await t.mgr.createWorktree(t.id, 'One')).plasticTask?.pendingMode).toBeDefined();
    expect((await t.mgr.createWorktree(t.id, 'Two', undefined, { pendingMode: false })).branch).toBe('/main/beluga-two');
    expect((await t.mgr.createWorktree(t.id, 'Three', undefined, { landOnBase: true })).branch).toBe('/main/beluga-three');
  });

  it('starts with the main folder’s pending changes, which stay the owner’s: never counted, landed or taken back as the task’s work', async () => {
    const t = await project();
    const mine = 'class Main { /* mine */ }\n';
    writeFileSync(path.join(t.root, 'Main.cs'), mine);
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    writeFileSync(path.join(t.root, '.env'), 'KEY=1\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt'], ['PR', '.env']]);
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true });
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe(mine);
    expect(readFileSync(path.join(ws.path, 'Notes.txt'), 'utf8')).toBe('mine\n');
    // Never a secret.
    expect(existsSync(path.join(ws.path, '.env'))).toBe(false);

    // cm status in the task's folder lists them, and they are not the task's work.
    t.pending.set(ws.path, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 0, pendingMode: { waiting: 0, inMain: 0 } });
    expect((await t.mgr.review(ws.id)).files).toEqual([]);

    // The agent builds on the owner's version: that goes over it, and is the task's work from there on.
    writeFileSync(path.join(ws.path, 'Enemy.cs'), readFileSync(path.join(t.root, 'Enemy.cs')));
    t.agentWrites(ws.path, 'Main.cs', 'class Main { /* mine */ void Jump() {} }\n');
    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: true, landed: 1, pending: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Jump');
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid)).toEqual(['Main.cs']);

    // The agent takes its change back: the main folder has the owner's version again, never Plastic's.
    t.agentWrites(ws.path, 'Main.cs', mine);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe(mine);
    expect(t.live(ws.id).plasticTask!.pendingMode!.laid).toEqual({});
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo')).toBe(false);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('opens reading the main folder once, while its workspace is made (B2-69)', async () => {
    const t = await project();
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    const from = t.calls.length;
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true });
    expect(Object.keys(ws.plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
    const calls = t.calls.slice(from);
    const main = (args: string): number => calls.filter((c) => c.cwd === t.root && c.args.join(' ').startsWith(args)).length;
    expect([main('status --header'), main('status --machinereadable')]).toEqual([1, 1]);
    // The task folder's changeset is the one read after its switch, not asked again.
    expect(calls.filter((c) => c.cwd === ws.path && verb(c) === 'status --header')).toHaveLength(1);
    expect(calls.findIndex((c) => c.cwd === t.root && verb(c) === 'status --machinereadable')).toBeLessThan(calls.findIndex((c) => verb(c) === 'switch br:/main'));
  });

  it('leaves behind a pending file that changed on the branch since the main folder’s changeset, and gets them again after a check-in', async () => {
    const t = await project();
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    // The main folder is behind: a teammate changed Main.cs since.
    t.server.head = 9;
    t.at.set(t.root, 7);
    t.diffs.set('cs:7 cs:9', ['/Main.cs']);
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true });
    expect(Object.keys(ws.plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
    expect(existsSync(path.join(ws.path, 'Main.cs'))).toBe(false);

    // Its own work is checked in: the folder starts again, with what is pending in the main folder now.
    t.at.set(t.root, 9);
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine, later\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['PR', 'Notes.txt'], ['CH', 'Enemy.cs']]);
    expect(await t.mgr.checkInPending(ws.id, 'Enemy hp')).toMatchObject({ checkedIn: ['Enemy.cs'] });
    expect(readFileSync(path.join(ws.path, 'Notes.txt'), 'utf8')).toBe('mine, later\n');
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
  });
});

describe('the agent in pending changes mode', () => {
  it('is never told to check in, and a check-in is refused with what to do instead', () => {
    const prompt = buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true });
    expect(prompt).toContain('Never check in');
    expect(prompt).not.toContain('cm checkin --all');
    for (const cmd of ['cm checkin --all --private -c="x"', 'cm ci -c=x', '"cm" checkin', 'cm status && cm.exe checkin']) expect(runsTaskCm(cmd, true)).toBe(true);
    expect(runsTaskCm('cm status --short', true)).toBe(false);
    expect(runsTaskCm('cm checkin --all', false)).toBe(false);
    const ctx = { cwd: os.tmpdir(), roots: [os.tmpdir()], autoEdit: true, scope: { kind: 'full' }, plasticTask: 'pending' } as unknown as Parameters<typeof denyReason>[2];
    expect(denyReason('Bash', { command: 'cm checkin --all' }, ctx)).toBe(PLASTIC_PENDING_REASON);
  });
});
