import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { commitDetail, historyFilters, log, parseNumstat, parseRefs, splitDiff } from '../src/workspaces/history.js';
import { mergePreview } from '../src/workspaces/merge-preview.js';

/** History for the Mac app: commits with parents and refs (the graph), filters, one commit's diff. */

let repo: string;
const git = (cwd: string, who: string, ...args: string[]) => execFileSync('git', ['-c', `user.name=${who}`, '-c', `user.email=${who.toLowerCase()}@x.dev`, ...args], { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: '2026-10-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T12:00:00Z' } }).toString();
const commit = (who: string, file: string, content: string, message: string, when: string) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', `user.name=${who}`, '-c', `user.email=${who.toLowerCase()}@x.dev`, 'commit', '-q', '-m', message], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
};

beforeAll(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-hist-')));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  commit('Ada', 'README.md', '# app\n', 'Initial commit', '2026-10-01T10:00:00Z');
  commit('Ada', 'src/server.ts', 'one\n', 'Add the server', '2026-10-01T11:00:00Z');
  execFileSync('git', ['switch', '-q', '-c', 'feat/auth'], { cwd: repo });
  commit('Bo', 'src/auth/session.ts', 'session\n', 'Add sessions\n\nCookies, signed.', '2026-10-02T09:00:00Z');
  execFileSync('git', ['switch', '-q', 'main'], { cwd: repo });
  commit('Ada', 'src/server.ts', 'one\ntwo\n', 'Log requests', '2026-10-02T10:00:00Z');
  git(repo, 'Ada', 'merge', '-q', '--no-ff', 'feat/auth', '-m', 'Merge feat/auth');
  git(repo, 'Ada', 'mv', 'README.md', 'docs.md');
  git(repo, 'Ada', 'commit', '-q', '-m', 'Rename the readme');
  execFileSync('git', ['tag', 'v1.0'], { cwd: repo });
});

describe('log', () => {
  it('lists every branch newest first, children before parents, with refs', async () => {
    const page = await log(repo, { branch: 'all' });
    expect(page.commits.map((c) => c.subject)).toEqual(['Rename the readme', 'Merge feat/auth', 'Log requests', 'Add sessions', 'Add the server', 'Initial commit']);
    const [top, merge] = page.commits;
    expect(top!.refs).toEqual([{ name: 'HEAD', kind: 'head' }, { name: 'main', kind: 'branch' }, { name: 'v1.0', kind: 'tag' }]);
    expect(merge!.parents).toHaveLength(2);
    expect(page.commits.find((c) => c.subject === 'Add sessions')).toMatchObject({ author: { name: 'Bo', email: 'bo@x.dev' }, body: 'Cookies, signed.', refs: [{ name: 'feat/auth', kind: 'branch' }] });
    expect(top!.short).toHaveLength(7);
    expect(top!.date).toBeGreaterThan(Date.parse('2026-01-01'));
    expect(page.next).toBeUndefined();
  });

  it('pages', async () => {
    const first = await log(repo, { limit: 4 });
    expect(first.commits).toHaveLength(4);
    expect(first.next).toBe('4');
    const second = await log(repo, { limit: 4, before: first.next });
    expect(second.commits.map((c) => c.subject)).toEqual(['Add the server', 'Initial commit']);
    expect(second.next).toBeUndefined();
  });

  it('filters by branch, author and path', async () => {
    expect((await log(repo, { branch: 'feat/auth' })).commits.map((c) => c.subject)).toEqual(['Add sessions', 'Add the server', 'Initial commit']);
    expect((await log(repo, { author: 'bo@X' })).commits.map((c) => c.subject)).toEqual(['Add sessions']);
    expect((await log(repo, { path: 'src/server.ts' })).commits.map((c) => c.subject)).toEqual(['Log requests', 'Add the server']);
    expect((await log(repo, { path: 'auth' })).commits.map((c) => c.subject)).toEqual(['Add sessions']);
    await expect(log(repo, { branch: '--output=/tmp/x' })).rejects.toThrow(/no branch/);
    await expect(log(repo, { branch: 'nope' })).rejects.toThrow(/no branch/);
  });

  it('marks what the upstream has that HEAD doesn’t ("current")', async () => {
    const clone = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-hist-clone-')));
    execFileSync('git', ['clone', '-q', repo, clone]);
    execFileSync('git', ['reset', '-q', '--hard', 'HEAD~2'], { cwd: clone });
    const page = await log(clone, { branch: 'current' });
    expect(page.commits.filter((c) => c.incoming).map((c) => c.subject)).toEqual(['Rename the readme', 'Merge feat/auth', 'Add sessions']);
    expect(page.upstream).toBe('origin/main');
    expect(page.commits.some((c) => c.outgoing)).toBe(false);
  });

  it('marks what HEAD has that the upstream doesn’t ("current"): not pushed', async () => {
    const clone = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-hist-ahead-')));
    execFileSync('git', ['clone', '-q', repo, clone]);
    execFileSync('git', ['switch', '-q', '-c', 'task', '--track', 'origin/main'], { cwd: clone });
    git(clone, 'Ada', 'commit', '-q', '--allow-empty', '-m', 'Local only');
    const page = await log(clone, { branch: 'current' });
    expect(page.upstream).toBe('origin/main');
    expect(page.commits.filter((c) => c.outgoing).map((c) => c.subject)).toEqual(['Local only']);
    expect(page.commits.some((c) => c.incoming)).toBe(false);
    // A merged pull request's head (a squash merge keeps it off main) counts as pushed.
    const shippedAt = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: clone }).toString().trim();
    git(clone, 'Ada', 'commit', '-q', '--allow-empty', '-m', 'After the merge');
    const after = await log(clone, { branch: 'current' }, { branch: 'main', upstream: 'origin/main', shipped: shippedAt });
    expect(after.commits.filter((c) => c.outgoing).map((c) => c.subject)).toEqual(['After the merge']);
    // No upstream: nothing to compare with.
    execFileSync('git', ['switch', '-q', '-c', 'loose'], { cwd: clone });
    const loose = await log(clone, { branch: 'current' });
    expect(loose.upstream).toBeUndefined();
    expect(loose.commits.some((c) => c.outgoing)).toBe(false);
  });
});

describe('one commit', () => {
  it('has its files with +/− and each file’s diff', async () => {
    const page = await log(repo, {});
    const logReq = page.commits.find((c) => c.subject === 'Log requests')!;
    const detail = await commitDetail(repo, logReq.hash);
    expect(detail.commit.subject).toBe('Log requests');
    expect(detail.files).toEqual([{ path: 'src/server.ts', added: 1, removed: 0, state: 'modified', diff: expect.stringContaining('+two') }]);
    const rename = await commitDetail(repo, page.commits[0]!.hash);
    expect(rename.files[0]).toMatchObject({ path: 'docs.md', from: 'README.md', state: 'renamed' });
    const first = await commitDetail(repo, page.commits.at(-1)!.hash);
    expect(first.files).toEqual([expect.objectContaining({ path: 'README.md', state: 'added', added: 1 })]);
    expect(first.against).toBeUndefined();
    await expect(commitDetail(repo, 'not-a-hash')).rejects.toThrow();
    await expect(commitDetail(repo, 'deadbeef')).rejects.toThrow(/no commit/);
  });
});

describe('parsing', () => {
  it('reads decorations', () => {
    expect(parseRefs('HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v2')).toEqual([
      { name: 'HEAD', kind: 'head' },
      { name: 'main', kind: 'branch' },
      { name: 'origin/main', kind: 'remote' },
      { name: 'v2', kind: 'tag' },
    ]);
    expect(parseRefs('HEAD')).toEqual([{ name: 'HEAD', kind: 'head' }]);
    expect(parseRefs('')).toEqual([]);
  });

  it('numstat with renames and binaries; diffs per file', () => {
    expect(parseNumstat('3\t1\ta.ts\0-\t-\timg.png\0' + '0\t0\t\0old.md\0new.md\0', 'M\0a.ts\0A\0img.png\0R100\0old.md\0new.md\0')).toEqual([
      { path: 'a.ts', added: 3, removed: 1, state: 'modified' },
      { path: 'img.png', added: 0, removed: 0, state: 'added', binary: true },
      { path: 'new.md', from: 'old.md', added: 0, removed: 0, state: 'renamed' },
    ]);
    const parts = splitDiff('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n');
    expect([...parts.keys()]).toEqual(['a.ts', 'gone.ts']);
  });
});

describe('the default branch’s history', () => {
  it('shows main and its upstream wherever the folder is, marking what main hasn’t got yet', async () => {
    const clone = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-hist-default-')));
    execFileSync('git', ['clone', '-q', repo, clone]);
    execFileSync('git', ['switch', '-q', '-c', 'elsewhere', 'HEAD~3'], { cwd: clone });
    execFileSync('git', ['branch', '-q', '-f', 'main', 'origin/main~2'], { cwd: clone, stdio: 'pipe' });
    const page = await log(clone, { branch: 'default' }, { branch: 'main', upstream: 'origin/main' });
    expect(page.commits[0]!.subject).toBe('Rename the readme');
    expect(page.commits.filter((c) => c.incoming).map((c) => c.subject)).toEqual(['Rename the readme', 'Merge feat/auth', 'Add sessions']);
    expect(page.commits.some((c) => c.outgoing)).toBe(false);
    // Main ahead of origin/main: its own commits are marked not pushed.
    execFileSync('git', ['switch', '-q', 'main'], { cwd: clone });
    execFileSync('git', ['reset', '-q', '--hard', 'origin/main'], { cwd: clone });
    git(clone, 'Ada', 'commit', '-q', '--allow-empty', '-m', 'Merged here, not pushed');
    const ahead = await log(clone, { branch: 'default' }, { branch: 'main', upstream: 'origin/main' });
    expect(ahead.upstream).toBe('origin/main');
    expect(ahead.commits.filter((c) => c.outgoing).map((c) => c.subject)).toEqual(['Merged here, not pushed']);
    expect(ahead.commits.filter((c) => c.localMain).map((c) => c.subject)).toEqual(['Merged here, not pushed']);
    // A worktree on a branch of its own: its commits are in main here only once merged.
    execFileSync('git', ['switch', '-q', '-c', 'wt', '--track', 'origin/main'], { cwd: clone });
    git(clone, 'Ada', 'commit', '-q', '--allow-empty', '-m', 'Worktree work');
    const refs = { branch: 'main', upstream: 'origin/main' };
    const before = await log(clone, { branch: 'current' }, refs);
    expect(before.commits.filter((c) => c.outgoing).map((c) => c.subject)).toEqual(['Worktree work']);
    expect(before.commits.some((c) => c.localMain)).toBe(false);
    execFileSync('git', ['branch', '-q', '-f', 'main', 'wt'], { cwd: clone });
    const merged = await log(clone, { branch: 'current' }, refs);
    expect(merged.commits.filter((c) => c.localMain).map((c) => c.subject)).toEqual(['Worktree work']);
    // Without the project's refs it falls back to what's checked out.
    expect((await log(clone, { branch: 'default' })).commits[0]!.subject).not.toBe('Rename the readme');
  });
});

describe('one person with two identities', () => {
  const MAILMAP = 'Ada Lovelace <ada@x.dev>\nAda Lovelace <ada@x.dev> <1+ada@users.noreply.github.com>\n';
  const twoIdentities = (mailmap?: string): string => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-hist-mailmap-')));
    const as = (name: string, email: string, message: string) => execFileSync('git', ['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', message], { cwd: dir });
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    // A git set up not to use mailmaps by itself still finds all of a person's commits.
    execFileSync('git', ['config', 'log.mailmap', 'false'], { cwd: dir });
    as('Ada Lovelace', 'ada@x.dev', 'Local');
    as('ada', '1+ada@users.noreply.github.com', 'Merged on GitHub');
    as('Bo', 'bo@x.dev', 'Other');
    if (mailmap) writeFileSync(path.join(dir, '.mailmap'), mailmap);
    return dir;
  };
  const subjects = async (dir: string, author: string) => (await log(dir, { author })).commits.map((c) => c.subject).sort();

  it('shows once, and is found by either commit, with a .mailmap', async () => {
    const dir = twoIdentities(MAILMAP);
    const ada = { name: 'Ada Lovelace', email: 'ada@x.dev' };
    expect((await historyFilters(dir)).authors).toEqual([{ ...ada, commits: 2 }, { name: 'Bo', email: 'bo@x.dev', commits: 1 }]);
    const merged = (await log(dir)).commits.find((c) => c.subject === 'Merged on GitHub')!;
    expect(merged.author).toEqual(ada);
    expect((await commitDetail(dir, merged.hash)).commit.author).toEqual(ada);
    expect(await subjects(dir, ada.email)).toEqual(['Local', 'Merged on GitHub']);
    expect((await mergePreview({ folder: dir, from: 'main', into: 'main~2', uncommitted: 0 })).commits.map((c) => c.author)).toEqual(['Bo', 'Ada Lovelace']);
  });

  it('stays as Git recorded without one', async () => {
    const dir = twoIdentities();
    expect((await historyFilters(dir)).authors).toHaveLength(3);
    expect(await subjects(dir, 'ada@x.dev')).toEqual(['Local']);
  });
});
