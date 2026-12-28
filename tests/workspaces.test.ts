import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { findProjects } from '../src/workspaces/discovery.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

function makeRepo(parent: string, name: string): string {
  const origin = path.join(parent, `${name}.git`);
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(parent, 'code', name);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 'T');
  writeFileSync(path.join(dir, 'README.md'), '# hi\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', 'init');
  sh(dir, 'remote', 'add', 'origin', origin);
  sh(dir, 'push', '-u', 'origin', 'main');
  sh(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

let base: string;
let repo: string;
let mgr: WorkspaceManager;
const repos = () => mgr.list.filter((p) => p.root);

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-ws-')));
  repo = makeRepo(base, 'app');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

const commitIn = (dir: string, file: string, content: string, msg: string) => {
  writeFileSync(path.join(dir, file), content);
  sh(dir, 'add', '.');
  sh(dir, '-c', 'user.email=t@t', '-c', 'user.name=T', 'commit', '-m', msg);
};

describe('projects', () => {
  it('discovers git projects in parent folders and adds individual ones', async () => {
    expect(repos().map((p) => p.name)).toEqual(['app']);
    const project = repos()[0]!;
    expect(project.base).toBe('origin/main');
    expect(project.workspaces.map((w) => [w.kind, w.name, w.branch])).toEqual([['main', 'main', 'main']]);
    const other = makeRepo(path.join(base, 'elsewhere'), 'lib');
    mgr.addProject(other);
    await mgr.refresh();
    expect(repos().map((p) => p.name)).toEqual(['app', 'lib']);
    expect(() => mgr.addProject(base)).toThrow(/not a git project/);
    mgr.hideProject(repos()[1]!.id);
    await mgr.refresh();
    expect(repos().map((p) => p.name)).toEqual(['app']);
    expect(findProjects([path.join(base, 'nope')])).toEqual([]);
    expect(mgr.addFolder(path.join(base, 'code'))).toBe(1);
    expect(() => mgr.addFolder(path.join(base, 'missing'))).toThrow(/doesn't exist/);
  });
});

describe('worktree lifecycle', () => {

  it('merges nothing when the main folder’s changes clash, leaving them as they were, and aborts conflicts cleanly', async () => {
    const ws = await mgr.createWorktree(repos()[0]!.id, 'conflict');
    commitIn(ws.path, 'README.md', 'theirs\n', 'theirs');
    commitIn(ws.path, 'other.txt', 'o\n', 'other');
    writeFileSync(path.join(repo, 'README.md'), 'dirty\n');
    writeFileSync(path.join(repo, 'staged.txt'), 's\n');
    sh(repo, 'add', 'staged.txt');
    writeFileSync(path.join(repo, 'loose.txt'), 'l\n');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const status = sh(repo, 'status', '--porcelain');
    await mgr.refresh();
    expect(await mgr.merge(ws.id)).toEqual({ ok: false, reason: 'dirty', files: ['README.md'] });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'status', '--porcelain')).toBe(status);
    expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('dirty\n');
    expect(existsSync(path.join(repo, 'other.txt'))).toBe(false);
    expect(sh(repo, 'stash', 'list')).toBe('');
    sh(repo, 'reset', '-q', '--hard');
    rmSync(path.join(repo, 'loose.txt'), { force: true });
    rmSync(path.join(repo, 'staged.txt'), { force: true });
    commitIn(repo, 'README.md', 'ours\n', 'ours');
    expect(await mgr.merge(ws.id)).toEqual({ ok: false, reason: 'conflict', files: ['README.md'] });
    expect(sh(repo, 'status', '--porcelain')).toBe(''); // merge was aborted
  });

  it('forks with history, archives, restores and deletes', async () => {
    const ws = await mgr.createWorktree(repos()[0]!.id, 'idea');
    mgr.rememberSession(ws.id, 'session-1');
    mgr.saveHistory(ws.id, [{ text: 'hello' }]);
    commitIn(ws.path, 'idea.txt', 'v1', 'idea v1');
    await mgr.refresh();

    const fork = await mgr.fork(ws.id, 'idea 2');
    expect(fork).toMatchObject({ name: 'idea-2', forkedFrom: ws.id, forkFromSession: 'session-1', branch: 'beluga/idea-2' });
    expect(existsSync(path.join(fork.path, 'idea.txt'))).toBe(true); // starts from the parent's state
    expect(mgr.loadHistory(fork.id)).toEqual([{ text: 'hello' }]);
    mgr.rememberSession(fork.id, 'session-2');
    expect(mgr.find(fork.id)).toMatchObject({ sessionId: 'session-2', forkFromSession: undefined });

    // Uncommitted work is kept by the archive (it used to be lost to "archive anyway").
    writeFileSync(path.join(ws.path, 'wip.txt'), 'x');
    await mgr.refresh();
    const kept = await mgr.archive(ws.id);
    expect(mgr.find(ws.id)).toMatchObject({ archived: true, archive: { keptBytes: kept!.keptBytes } });
    expect(existsSync(ws.path)).toBe(false);
    expect(await mgr.restore(ws.id)).toMatchObject({ snapshot: kept!.snapshot });
    expect(existsSync(path.join(ws.path, 'idea.txt'))).toBe(true);
    expect(readFileSync(path.join(ws.path, 'wip.txt'), 'utf8')).toBe('x');
    expect(mgr.find(ws.id)?.archive).toBeUndefined();

    await mgr.remove(fork.id);
    expect(mgr.find(fork.id)).toBeUndefined();
    expect(sh(repo, 'branch', '--list', 'beluga/idea-2')).toBe('');
    await expect(mgr.archive(repos()[0]!.workspaces[0]!.id)).rejects.toThrow(/main folder/);
    const again = await mgr.createWorktree(repos()[0]!.id, 'idea'); // name taken by a live worktree → idea-2
    expect(again.name).toBe('idea');
    expect(path.basename(again.path)).toBe('idea-2');
    expect(again.id).not.toBe(ws.id);
  });

  it('forks the whole worktree: uncommitted changes and Scratch too, the source untouched', async () => {
    const ws = await mgr.createWorktree(repos()[0]!.id, 'whole');
    commitIn(ws.path, 'kept.txt', 'v1', 'kept v1');
    writeFileSync(path.join(ws.path, 'kept.txt'), 'v2 unsaved'); // changed, not staged
    writeFileSync(path.join(ws.path, 'staged.txt'), 'staged');
    sh(ws.path, 'add', 'staged.txt');
    writeFileSync(path.join(ws.path, 'new.txt'), 'brand new'); // untracked
    sh(ws.path, 'rm', '-q', 'README.md'); // deleted
    mkdirSync(path.join(ws.path, '.beluga', 'scratch', 'shots'), { recursive: true });
    writeFileSync(path.join(ws.path, '.beluga', 'scratch', 'shots', 'home.png'), 'png');
    writeFileSync(path.join(ws.path, '.beluga', 'scratch', 'notes.md'), 'notes');
    const before = sh(ws.path, 'status', '--porcelain');

    const fork = await mgr.fork(ws.id, 'whole 2', { id: 'chosen-id' });
    expect(fork.id).toBe('chosen-id');
    expect(readFileSync(path.join(fork.path, 'kept.txt'), 'utf8')).toBe('v2 unsaved');
    expect(readFileSync(path.join(fork.path, 'staged.txt'), 'utf8')).toBe('staged');
    expect(readFileSync(path.join(fork.path, 'new.txt'), 'utf8')).toBe('brand new');
    expect(existsSync(path.join(fork.path, 'README.md'))).toBe(false);
    // Still uncommitted there: the fork's branch is where the source's is.
    expect(sh(fork.path, 'rev-parse', 'HEAD')).toBe(sh(ws.path, 'rev-parse', 'HEAD'));
    expect(sh(fork.path, 'status', '--porcelain')).not.toBe('');
    expect(readFileSync(path.join(fork.path, '.beluga', 'scratch', 'shots', 'home.png'), 'utf8')).toBe('png');
    expect(readFileSync(path.join(fork.path, '.beluga', 'scratch', 'notes.md'), 'utf8')).toBe('notes');
    // Scratch stays out of git in the fork too.
    expect(sh(fork.path, 'status', '--porcelain')).not.toContain('.beluga');
    // The source is exactly as it was, and no ref of the copy is left behind.
    expect(sh(ws.path, 'status', '--porcelain')).toBe(before);
    expect(sh(repo, 'for-each-ref', 'refs/beluga/fork')).toBe('');
  });

  it("deleting a chat in the main folder forgets only its own Claude Code session", async () => {
    const claude = path.join(base, 'claude');
    process.env.CLAUDE_CONFIG_DIR = claude;
    try {
      const filed = path.join(claude, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
      mkdirSync(path.join(filed, 'mine'), { recursive: true });
      for (const s of ['mine', 'shared', 'other']) writeFileSync(path.join(filed, `${s}.jsonl`), '{}\n');
      const chat = await mgr.createChat(repos()[0]!.id, 'Quick');
      mgr.rememberSession(chat.id, 'mine');
      const twin = await mgr.createChat(repos()[0]!.id, 'Twin');
      mgr.rememberSession(twin.id, 'shared');
      const fork = await mgr.createChat(repos()[0]!.id, 'Fork');
      mgr.rememberSession(fork.id, 'shared');
      await mgr.remove(chat.id);
      // Another chat still resumes "shared": it stays.
      await mgr.remove(twin.id);
      expect(['mine', 'mine.jsonl', 'shared.jsonl', 'other.jsonl'].map((f) => existsSync(path.join(filed, f)))).toEqual([false, false, true, true]);
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });

  it('persists across restarts', async () => {
    const ws = await mgr.createWorktree(repos()[0]!.id, 'keep');
    mgr.rememberSession(ws.id, 's-9');
    const again = new WorkspaceManager(new WorkspaceStore(path.join(base, 'home')));
    await again.refresh();
    expect(again.find(ws.id)).toMatchObject({ name: 'keep', sessionId: 's-9', external: false });
  });
});

describe('env files and safe merges', () => {
  it('copies env files into new worktrees and offers to bring key changes back', async () => {
    writeFileSync(path.join(repo, '.env'), 'API=1\nKEEP=yes\n');
    mkdirSync(path.join(repo, '.aws'));
    writeFileSync(path.join(repo, '.aws', 'config'), '[default]\n');
    writeFileSync(path.join(repo, '.env.example'), 'API=\n');
    const ws = await mgr.createWorktree(repos()[0]!.id, 'envs');
    expect(readFileSync(path.join(ws.path, '.env'), 'utf8')).toBe('API=1\nKEEP=yes\n');
    expect(existsSync(path.join(ws.path, '.aws', 'config'))).toBe(true);
    // Key names and hashes only, never a value (B22-42).
    expect(Object.keys(ws.envSnapshot ?? {})).toEqual(['.aws/config', '.env', '.env\0API', '.env\0KEEP']);
    expect(Object.values(ws.envSnapshot ?? {}).every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(await mgr.envChanges(ws.id)).toEqual([]); // untouched

    writeFileSync(path.join(ws.path, '.env'), 'API=2\nKEEP=yes\nNEW=x\n');
    expect(await mgr.envChanges(ws.id)).toEqual([{ file: '.env', added: ['NEW'], changed: ['API'], removed: [], binary: false }]);
    expect(await mgr.applyEnvBack(ws.id)).toBe(1);
    expect(readFileSync(path.join(repo, '.env'), 'utf8')).toBe('API=2\nKEEP=yes\nNEW=x\n');
    writeFileSync(path.join(ws.path, '.aws', 'config'), '[changed]\n');
    expect((await mgr.envChanges(ws.id)).map((c) => [c.file, c.binary])).toEqual([['.aws/config', true]]);
  });

  it('two worktrees put away together: the second does not put back what the first one changed', async () => {
    writeFileSync(path.join(repo, '.env'), 'API=1\nWEB=1\n');
    const a = await mgr.createWorktree(repos()[0]!.id, 'env-one');
    const b = await mgr.createWorktree(repos()[0]!.id, 'env-two');
    writeFileSync(path.join(a.path, '.env'), 'API=a\nWEB=1\n');
    writeFileSync(path.join(b.path, '.env'), 'API=1\nWEB=b\n');
    const found = [await mgr.envChanges(a.id, true), await mgr.envChanges(b.id, true)];
    await mgr.applyEnvBack(a.id, { changes: found[0]! });
    await mgr.applyEnvBack(b.id, { changes: found[1]! });
    expect(readFileSync(path.join(repo, '.env'), 'utf8')).toBe('API=a\nWEB=b\n');
  });

  it('never force-removes worktrees made by other tools', async () => {
    sh(repo, 'worktree', 'add', '-b', 'tool', path.join(base, 'tool'));
    writeFileSync(path.join(base, 'tool', 'wip.txt'), 'unsaved');
    await mgr.refresh();
    const ext = repos()[0]!.workspaces.find((w) => w.external)!;
    await expect(mgr.remove(ext.id)).rejects.toThrow();
    expect(existsSync(path.join(base, 'tool', 'wip.txt'))).toBe(true);
  });
});

describe('choosing the base branch', () => {

  it('refuses a branch that does not exist or looks like an option', async () => {
    const id = repos()[0]!.id;
    await expect(mgr.createWorktree(id, 'x', 'no-such-branch')).rejects.toThrow("There's no branch called no-such-branch");
    await expect(mgr.createWorktree(id, 'y', '--upload-pack=touch /tmp/pwned')).rejects.toThrow(/There's no branch called --upload-pack/);
    expect(repos()[0]!.workspaces.filter((w) => w.kind === 'worktree')).toHaveLength(0);
  });
});

