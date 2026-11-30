import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { pushMainStep } from '../src/core/branch-state.js';
import { defaultLineOf } from '../packages/mac/src/views/project/home-model.js';
import { isSyncMainCommand } from '../src/agent/sync-main.js';
import { type CmRunner, PLASTIC_MARK, parseStatusHeader, pendingInPlastic, plasticCheckin, plasticStatus, plasticUpdate, toCheckIn } from '../src/workspaces/plastic.js';
import { initProject } from '../src/workspaces/new-project.js';
import { pushWords } from '../src/workspaces/push-main.js';
import type { ProjectSync } from '../src/workspaces/types.js';

/**
 * Plastic SCM in GitHub's place (B2-2): a main folder that is a Plastic workspace and a local git
 * repository. Real git; cm is a fake that records what it was asked.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString().trim();

let repo: string;

function commit(file: string, text: string | null): void {
  if (text === null) rmSync(path.join(repo, file));
  else writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', `change ${file}`);
}

/** A fake cm: `answers` per subcommand (a function may change files, as cm update does). */
function fakeCm(answers: Record<string, string | ((cwd: string) => string) | Error>): { cm: CmRunner; calls: { args: readonly string[]; input?: string }[] } {
  const calls: { args: readonly string[]; input?: string }[] = [];
  const cm: CmRunner = async (cwd, args, input) => {
    calls.push({ args, ...(input !== undefined ? { input } : {}) });
    const a = answers[args[0] ?? ''];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(cwd) : (a ?? '');
  };
  return { cm, calls };
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 'T');
  mkdirSync(path.join(repo, '.plastic'));
  writeFileSync(path.join(repo, '.gitignore'), '.plastic/\n');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(path.join(repo, 'c.txt'), 'gone soon\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'start');
});

describe('reading cm', () => {
  it('reads the branch, the changeset and whether it is at head', () => {
    expect(parseStatusHeader('/main@game@cloud (cs:1057 - head)\n')).toEqual({ branch: '/main', changeset: 1057, atHead: true });
    expect(parseStatusHeader('/main/task@game@localhost:8084 (cs:12)')).toEqual({ branch: '/main/task', changeset: 12, atHead: false });
    expect(parseStatusHeader('cs:1050@game@cloud (head:1051)')).toEqual({ changeset: 1050, atHead: false });
    expect(parseStatusHeader('nothing here')).toEqual({});
  });

  it('counts the changed items cm status lists', () => {
    expect(pendingInPlastic('/main@game@cloud (cs:3 - head)\n')).toBe(0);
    expect(pendingInPlastic('/main@game@cloud (cs:3 - head)\n\nChanged\n  Status   Size   Path\n  Changed  1 KB   src/a.cs\n')).toBeGreaterThan(0);
  });
});

describe('check in (Push main on a Plastic project)', () => {
  it('checks in only the files main’s commits changed, with their subjects', async () => {
    expect(await toCheckIn(repo, 'main')).toBe(0);
    commit('a.txt', 'two\n');
    commit('b.txt', 'new\n');
    commit('c.txt', null);
    writeFileSync(path.join(repo, 'mine.txt'), 'being edited\n');
    expect(await toCheckIn(repo, 'main')).toBe(3);
    const { cm, calls } = fakeCm({ checkin: 'Created changeset cs:58@game@cloud' });
    const out = await plasticCheckin(repo, 'main', '/main', cm);
    expect(out).toMatchObject({ kind: 'pushed', commits: 3, upstream: 'Plastic /main as cs:58' });
    expect(pushWords(out).text).toMatch(/^Checked in 3 commits/);
    const sent = calls[0]!;
    expect(sent.args.slice(0, 4)).toEqual(['checkin', '-', '--all', '--private']);
    expect(sent.args[4]).toContain('change b.txt');
    expect(sent.input!.split('\n').map((f) => path.basename(f)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(git(repo, 'rev-parse', PLASTIC_MARK)).toBe(git(repo, 'rev-parse', 'main'));
    expect(await toCheckIn(repo, 'main')).toBe(0);
  });

  it('leaves files you are editing in the main folder alone', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    writeFileSync(path.join(repo, 'a.txt'), 'three, not committed\n');
    const { cm, calls } = fakeCm({});
    expect(await plasticCheckin(repo, 'main', '/main', cm)).toMatchObject({ kind: 'dirty', files: ['a.txt'] });
    expect(calls).toEqual([]);
  });

  it('hands newer changesets on the same files back as a conflict, and keeps the commits to check in', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const { cm } = fakeCm({ checkin: new Error('The workspace is not at the head of the branch. Please update first.') });
    expect(await plasticCheckin(repo, 'main', '/main', cm)).toMatchObject({ kind: 'conflict', files: ['a.txt'] });
    expect(await toCheckIn(repo, 'main')).toBe(1);
  });

  it('has nothing to check in when main matches Plastic', async () => {
    await toCheckIn(repo, 'main');
    expect(await plasticCheckin(repo, 'main', '/main', fakeCm({}).cm)).toMatchObject({ kind: 'nothing' });
  });
});

describe('update (Update main on a Plastic project)', () => {
  it('commits what cm update brought in on main', async () => {
    await toCheckIn(repo, 'main');
    const { cm } = fakeCm({ update: (cwd) => (writeFileSync(path.join(cwd, 'a.txt'), 'from a teammate\n'), 'Updated to cs:60') });
    expect(await plasticUpdate(repo, 'main', '/main', cm)).toMatchObject({ kind: 'updated', commits: 1, upstream: 'Plastic /main' });
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('Update from Plastic /main (cs:60)');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await toCheckIn(repo, 'main')).toBe(0);
  });

  it('says up to date when nothing came in', async () => {
    await toCheckIn(repo, 'main');
    expect(await plasticUpdate(repo, 'main', '/main', fakeCm({ update: '' }).cm)).toMatchObject({ kind: 'up_to_date' });
  });

  it('asks to check in first, and never updates over uncommitted changes', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const first = fakeCm({});
    expect(await plasticUpdate(repo, 'main', '/main', first.cm)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/check it in first/) });
    git(repo, 'update-ref', PLASTIC_MARK, 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'editing\n');
    expect(await plasticUpdate(repo, 'main', '/main', first.cm)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/uncommitted/) });
    expect(first.calls).toEqual([]);
  });

  it('moves the mark when Plastic and git both have nothing pending (brought together by hand)', async () => {
    await toCheckIn(repo, 'main');
    commit('a.txt', 'two\n');
    const line = await plasticStatus(repo, 'main', fakeCm({ status: '/main@game@cloud (cs:61 - head)\n' }).cm);
    expect(line).toMatchObject({ branch: '/main', changeset: 61, atHead: true, toCheckIn: 0 });
    commit('a.txt', 'three\n');
    const pending = await plasticStatus(repo, 'main', fakeCm({ status: '/main@game@cloud (cs:61 - head)\nChanged\n  Changed  a.txt\n' }).cm);
    expect(pending.toCheckIn).toBe(1);
    expect((await plasticStatus(repo, 'main', fakeCm({ status: new Error('cm: no server') }).cm)).error).toMatch(/no server/);
  });
});

describe('the rest of Beluga on a Plastic project', () => {
  const sync = (over: Partial<ProjectSync> = {}): ProjectSync => ({ branch: 'main', local: true, ahead: 0, behind: 0, onDefault: true, dirty: 0, ...over });

  it('offers Check In as Push main’s step only when main has commits Plastic lacks', () => {
    expect(pushMainStep(sync(), 'main', { toCheckIn: 2, branch: '/main' })).toMatchObject({ count: 2, upstream: 'Plastic /main', step: { id: 'push_main', label: 'Check In main to Plastic' } });
    expect(pushMainStep(sync(), 'main', { toCheckIn: 0 })).toBeUndefined();
    expect(pushMainStep(sync(), 'dev', { toCheckIn: 2 })).toBeUndefined();
  });

  it('says how main stands with Plastic on the project home', () => {
    expect(defaultLineOf(sync(), { toCheckIn: 2, branch: '/main' })).toMatchObject({ label: '2 commits not checked in to Plastic /main', tone: 'info' });
    expect(defaultLineOf(sync(), { toCheckIn: 0, atHead: false })).toMatchObject({ label: 'Plastic has newer changesets' });
    expect(defaultLineOf(sync(), { toCheckIn: 0, atHead: true, branch: '/main' })).toMatchObject({ label: 'Up to date with Plastic /main', tone: 'ok' });
  });

  it('lets a sync run use Plastic’s safe commands only in a Plastic workspace', () => {
    const scope = { branch: 'main', upstream: 'Plastic /main', plastic: true };
    expect(isSyncMainCommand('cm update', scope)).toBe(true);
    expect(isSyncMainCommand('cm checkin a.txt --all -c "fix"', scope)).toBe(true);
    expect(isSyncMainCommand('git commit -m "Update from Plastic"', scope)).toBe(true);
    expect(isSyncMainCommand('cm undo a.txt', scope)).toBe(false);
    expect(isSyncMainCommand('cm update', { branch: 'main', upstream: 'origin/main' })).toBe(false);
  });

  it('sets up git in a Plastic workspace with each ignoring the other', async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-init-')));
    mkdirSync(path.join(dir, '.plastic'));
    writeFileSync(path.join(dir, '.plastic', 'plastic.workspace'), 'game\n');
    writeFileSync(path.join(dir, 'Main.cs'), 'class Main {}\n');
    await initProject(dir);
    expect(readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('.plastic/');
    expect(readFileSync(path.join(dir, 'ignore.conf'), 'utf8')).toMatch(/^\.git$/m);
    expect(git(dir, 'ls-files')).not.toContain('.plastic');
    expect(existsSync(path.join(dir, '.git'))).toBe(true);
  });
});
