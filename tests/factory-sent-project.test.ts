import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sendBranches, takeBranches } from '../src/core/plans/move-git.js';
import { projectSentAs, receivedAt } from '../src/core/sent-projects.js';
import { BringCourier, type CourierDeps } from '../src/machines/bring-courier.js';
import { type LandDeps, type Sendable, landSent } from '../src/machines/bring-land.js';
import { readyThere } from '../src/machines/continue-there.js';
import { landLocal } from '../src/machines/bring-local.js';
import { mentionedProjects } from '../src/machines/bring-mentioned.js';
import { startOf } from '../src/workspaces/chat-start.js';
import { packLocal } from '../src/machines/bring-pack.js';
import { BringReceiver } from '../src/machines/bring-receive.js';
import type { BringNext, BringPiece } from '../src/shared/bring.js';
import { waitFor } from './helpers.js';

/** A project a factory can't clone, sent from the computer of the member who tagged it: real repositories, both ends, no network. */

const ADA = 'ada';
const home = process.env.BELUGA_HOME;
let base: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-sent-')));
  process.env.BELUGA_HOME = path.join(base, 'home');
});
afterEach(() => {
  home === undefined ? delete process.env.BELUGA_HOME : (process.env.BELUGA_HOME = home);
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString().trim();
const write = (dir: string, files: Record<string, string>): void => Object.entries(files).forEach(([f, text]) => (mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), writeFileSync(path.join(dir, f), text)));
const commit = (dir: string, files: Record<string, string>, message = 'more'): string => (write(dir, files), git(dir, 'add', '.'), git(dir, 'commit', '-q', '-m', message), git(dir, 'rev-parse', 'HEAD'));

function local(at: string, words = at): string {
  const dir = path.join(base, 'mac', at);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, { 'README.md': `# ${words}\n`, '.gitignore': 'build/\n' }, words);
  return dir;
}

/** A factory's folder and projects, and Ada's computer beside it. */
function both(more: Partial<CourierDeps> = {}, receiver = new BringReceiver({ pollMs: 200 })) {
  const projects: { id: string; name: string; root: string }[] = [];
  const folder = path.join(base, 'factory');
  mkdirSync(folder, { recursive: true });
  const land: LandDeps = { by: ADA, receiver, folder: () => folder, projects: () => projects, addProject: async (root) => (projects.push({ id: root, name: path.basename(root), root }), { id: root }) };
  const calls: string[] = [];
  const call = async (_m: string, method: string, args: readonly unknown[]): Promise<BringNext> => {
    calls.push(method);
    return method === 'machines.bring.next' ? receiver.next(ADA, args[0] as string) : receiver.put(ADA, args[0] as string, args[1] as BringPiece);
  };
  const courier = new BringCourier({ call, backoffMs: [5], lostMs: 100, ...more });
  const offer = async (root: string, name = path.basename(root)): Promise<Sendable> => {
    const made = await courier.offer(root);
    if (!made || !('offer' in made)) throw new Error('no offer');
    const changed = git(root, 'status', '--porcelain').split('\n').filter(Boolean).length;
    return { name, offer: made.offer, ...(changed ? { changed } : {}) };
  };
  const send = async (root: string, opts: { name?: string; signal?: AbortSignal; say?: (s: string) => void } = {}) => {
    const p = await offer(root, opts.name);
    receiver.register(ADA, [p]);
    courier.follow('f', [p.offer.id]);
    return landSent(p, land, opts.say ?? (() => undefined), opts.signal);
  };
  return { receiver, land, courier, call, calls, offer, send, folder, names: () => readdirSync(folder).sort() };
}

describe('a project sent from the member’s own computer', () => {
  it('comes whole with its changes not committed, without secrets or ignored files, and leaves the original as it was', async () => {
    const mine = local('app');
    git(mine, 'branch', 'feature');
    git(mine, 'tag', '-a', 'v1', '-m', 'one');
    write(mine, { 'README.md': '# changed\n', 'new.ts': 'new', '.env': 'KEY=secret-value', 'deploy.pem': 'private', '.envrc': 'export KEY=secret-value', 'build/out.js': 'built' });
    git(mine, 'add', 'new.ts');
    const as = (): string[] => [git(mine, 'status', '--porcelain'), git(mine, 'for-each-ref'), git(mine, 'count-objects', '-v'), git(mine, 'config', '--list', '--local')];
    const before = as();
    const said: string[] = [];
    const f = both();
    const got = await f.send(mine, { say: (s) => said.push(s) });
    expect(as()).toEqual(before);
    expect(got).toMatchObject({ fresh: true, work: { changed: 2 }, secrets: 3 });
    expect(readFileSync(path.join(got.root, 'README.md'), 'utf8')).toBe('# app\n');
    expect(git(got.root, 'status', '--porcelain')).toBe('');
    expect(git(got.root, 'remote')).toBe('');
    expect(git(got.root, 'branch', '--format=%(refname:short)').split('\n')).toEqual(expect.arrayContaining(['main', 'feature', got.work!.branch]));
    expect(git(got.root, 'tag')).toBe('v1');
    // Its changes are there to pick up; no secret is in any object that came.
    expect(git(got.root, 'ls-tree', '-r', '--name-only', got.work!.branch).split('\n').sort()).toEqual(['.gitignore', 'README.md', 'new.ts']);
    expect(said.some((s) => /Getting app from your computer: .+ of /.test(s))).toBe(true);
    expect(f.names()).toEqual(['app']);
  });

  it('sent again: the same copy, brought forward, and never over work that is there', async () => {
    const mine = local('app');
    const f = both();
    const first = await f.send(mine);
    const asked = f.calls.filter((c) => c.endsWith('put')).length;
    expect(await f.send(mine)).toMatchObject({ fresh: false, root: first.root, bytes: 0 });
    expect(f.calls.filter((c) => c.endsWith('put')).length).toBe(asked);

    const next = commit(mine, { 'two.md': '2' });
    const forward = await f.send(mine);
    expect(forward).toMatchObject({ fresh: false, kept: [] });
    expect(forward.stale).toBeUndefined();
    expect(git(first.root, 'rev-parse', 'main')).toBe(next);
    expect(existsSync(path.join(first.root, 'two.md'))).toBe(true);

    const there = commit(first.root, { 'theirs.md': 'factory work' });
    commit(mine, { 'three.md': '3' });
    expect(await f.send(mine)).toMatchObject({ kept: ['main'] });
    expect(git(first.root, 'rev-parse', 'main')).toBe(there);
    // Only its changes not committed are new.
    write(mine, { 'four.md': '4' });
    const work = (await f.send(mine)).work!;
    expect(git(first.root, 'show', `${work.branch}:four.md`)).toBe('4');
    // Work done on that branch there stays when the same changes come again.
    git(first.root, 'checkout', '-q', work.branch);
    const on = commit(first.root, { 'five.md': '5' });
    await f.send(mine);
    expect(git(first.root, 'rev-parse', work.branch)).toBe(on);
    expect(f.names()).toEqual(['app']);

    // Its folder there holds another project by now: nothing of this one goes into it.
    rmSync(first.root, { recursive: true, force: true });
    renameSync(local('other'), first.root);
    expect((await f.send(mine)).root).not.toBe(first.root);
    expect(git(first.root, 'log', '--format=%s')).toBe('other');
  });

  it('another project with the same name, or in the same folder, is another copy; a moved folder is the same', async () => {
    const f = both();
    const one = await f.send(local('a/app', 'one'));
    const two = await f.send(local('b/app', 'two'));
    expect(two.root).not.toBe(one.root);
    expect(git(one.root, 'log', '--format=%s')).toBe('one');
    const moved = path.join(base, 'mac', 'moved');
    renameSync(path.join(base, 'mac', 'a', 'app'), moved);
    expect((await f.send(moved)).root).toBe(one.root);
    // Another member's project never becomes, or updates, Ada's.
    const p = await f.offer(moved);
    const quiet = new BringReceiver({ silentMs: 50 });
    quiet.register('bo', [p]);
    await expect(landSent(p, { ...f.land, by: 'bo', receiver: quiet }, () => undefined)).rejects.toThrow(/offline/);
    expect(f.names()).toHaveLength(2);
  });

  it('a piece whose answer is lost isn’t written twice; a link that stays gone, and Stop, leave nothing', async () => {
    const mine = local('app');
    writeFileSync(path.join(mine, 'big.bin'), randomBytes(1_300_000));
    let puts = 0;
    let mode: 'lossy' | 'gone' | 'stop' = 'lossy';
    const stop = new AbortController();
    const linked = (receiver: BringReceiver) => both({
      call: async (m, method, args) => {
        if (method.endsWith('put')) puts++;
        if (mode === 'gone' && puts > 1) throw new Error('gone');
        const answer = await both({}, receiver).call(m, method, args);
        if (mode === 'stop' && puts > 1) stop.abort();
        if (mode === 'lossy' && puts === 2) throw new Error('the answer was lost');
        return answer;
      },
    }, receiver);
    const f = linked(new BringReceiver({ pollMs: 200 }));
    mode = 'gone';
    await expect(linked(new BringReceiver({ pollMs: 200, silentMs: 300 })).send(mine)).rejects.toThrow(/went offline/);
    expect(f.names()).toEqual([]);
    puts = 0;
    mode = 'stop';
    await expect(f.send(mine, { signal: stop.signal })).rejects.toThrow(/Stopped/);
    expect(f.names()).toEqual([]);
    puts = 0;
    mode = 'lossy';
    const got = await f.send(mine);
    expect(git(got.root, 'fsck', '--full')).not.toContain('missing');
    expect(f.names()).toEqual(['app']);
  });

  it('too big: the changes not committed stay first, then it says so', async () => {
    const mine = local('app');
    writeFileSync(path.join(mine, 'big.bin'), randomBytes(200_000));
    const packed = await packLocal(mine, path.join(base, 'out'), [], 100_000);
    expect(packed.about).toMatchObject({ workLeft: true });
    expect(packed.about.work).toBeUndefined();
    await expect(packLocal(mine, path.join(base, 'out2'), [], 100)).rejects.toThrow(/at most/);
  });
});

describe('what origin lacks of a project the factory can clone', () => {
  it('only the branch it’s on and its changes come; a secret in a commit not pushed keeps it all back; the original stays as it was', async () => {
    const github = path.join(base, 'github.git');
    const mine = local('app');
    git(base, 'clone', '-q', '--bare', mine, github);
    git(mine, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    git(mine, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const there = path.join(base, 'there');
    git(base, 'clone', '-q', github, there);
    git(mine, 'checkout', '-q', '-b', 'private');
    const secretBranch = commit(mine, { 'other.md': 'another branch' });
    git(mine, 'checkout', '-q', 'main');
    git(mine, 'tag', 'mine-only', secretBranch);
    const f = both();
    const get = async (chat: string) => {
      const [p] = (await mentionedProjects('@app', { projects: () => [{ name: 'app', root: mine }], friends: () => [], offer: (r) => f.courier.offer(r) }))!;
      const sent = p as Sendable;
      f.receiver.register(ADA, [sent]);
      f.courier.follow('f', [sent.offer.id]);
      return { p: sent, got: await landLocal(sent, there, chat, { receiver: f.receiver, fetch: async () => undefined, alive: (id) => id !== 'gone' }, () => undefined) };
    };
    const as = (): string[] => [git(mine, 'status', '--porcelain'), git(mine, 'for-each-ref'), git(mine, 'count-objects', '-v'), git(mine, 'config', '--list', '--local')];

    // Only changes: they stand on origin's own commit.
    write(mine, { 'README.md': '# changed\n', '.env': 'KEY=secret-value', 'build/out.js': 'built' });
    git(mine, 'add', 'README.md');
    const before = as();
    expect((await get('gone')).got).toMatchObject({ unpushed: 0, changed: 1, secrets: 1 });
    expect(as()).toEqual(before);

    const tip = commit(mine, { '.env.example': 'KEY=' , 'README.md': '# mine\n', '.gitignore': 'build/\n.env\n' });
    write(mine, { 'new.md': 'new' });
    const { p, got } = await get('chat-1');
    expect(p).toMatchObject({ changed: 1, unpushed: 1, on: [git(there, 'rev-parse', 'HEAD')] });
    expect(got).toMatchObject({ branch: 'main', tip, unpushed: 1, changed: 1, secrets: 0 });
    expect(await startOf(there, 'chat-1')).toEqual({ tip, work: got.work });
    expect(git(there, 'ls-tree', '-r', '--name-only', got.work!).split('\n')).toEqual(['.env.example', '.gitignore', 'README.md', 'new.md']);
    // A conversation that's gone keeps nothing, and no other branch or tag came.
    expect(await startOf(there, 'gone')).toBeUndefined();
    expect(() => git(there, 'cat-file', '-e', secretBranch)).toThrow();
    expect(git(there, 'tag')).toBe('');
    expect(git(there, 'for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');

    // In one commit, gone in the next: still in what would be sent.
    write(mine, { 'conf/.env.local': 'KEY=secret-value' });
    git(mine, 'add', '-f', 'conf/.env.local');
    git(mine, 'commit', '-q', '-m', 'oops');
    git(mine, 'rm', '-q', 'conf/.env.local');
    git(mine, 'commit', '-q', '-m', 'gone again');
    await expect(get('chat-1')).rejects.toThrow(/holds secrets/);
    // What came before isn't their version any more.
    expect(await startOf(there, 'chat-1')).toBeUndefined();
  });
});

describe('who may ask for what', () => {
  it('a factory gets nothing for an id this computer didn’t offer with that message, or offers a second time', async () => {
    const asked: unknown[] = [];
    const c = new BringCourier({ call: async (_m, _method, args) => (asked.push(args), { state: 'wanted', off: 0, have: [], path: '/etc', name: 'other' }), pack: async () => { throw new Error('no'); }, backoffMs: [5] });
    const made = await c.offer(local('app'));
    // Made, but its message wasn't sent: nobody is asked, nothing is packed.
    c.follow('f', ['11111111-1111-4111-8111-111111111111']);
    await new Promise((r) => setImmediate(r));
    expect(asked).toEqual([]);
    const id = (made as { offer: { id: string } }).offer.id;
    c.follow('f', [id]);
    c.follow('other', [id]);
    await waitFor(() => asked.length === 2);
    expect(asked).toEqual([[id], [id, { cannot: 'failed' }]]);
  });

  it('only the project that was offered is packed, whatever the factory answers', async () => {
    const packedAt: string[] = [];
    const mine = local('app');
    const c = new BringCourier({ call: async () => ({ state: 'wanted', off: 0, have: [], root: '/', project: 'secret' }), pack: async (root) => (packedAt.push(root), Promise.reject(new Error('seen'))), backoffMs: [5] });
    c.follow('f', [((await c.offer(mine)) as { offer: { id: string } }).offer.id]);
    await waitFor(() => packedAt.length > 0);
    expect(packedAt).toEqual([mine]);
  });

  it('another member, or no member, is told nothing and heard for nothing', async () => {
    const f = both();
    const p = await f.offer(local('app'));
    f.receiver.register(ADA, [p]);
    // Someone else's message naming the same id doesn't take it over.
    f.receiver.register('bo', [p]);
    const stop = new AbortController();
    const wanted = f.receiver.want(p.offer.id, path.join(base, 'stage'), { have: [], signal: stop.signal, onBytes: () => undefined });
    const end = wanted.catch((e: Error) => e.message);
    const piece = { off: 0, size: 3, b64: 'YWJj' };
    for (const who of ['bo', undefined]) {
      expect(await f.receiver.put(who, p.offer.id, piece)).toEqual({ state: 'unknown' });
      expect(await f.receiver.next(who, p.offer.id)).toEqual({ state: 'unknown' });
    }
    expect(await f.receiver.next(ADA, p.offer.id)).toMatchObject({ state: 'wanted', off: 0 });
    stop.abort();
    expect(await end).toBe('Stopped');
  });

  it('what comes must be the project that was offered', async () => {
    const other = local('other');
    const f = both({ pack: (_root, out, have) => packLocal(other, out, have) });
    await expect(f.send(local('app'))).rejects.toThrow(/isn’t the project/);
    expect(f.names()).toEqual([]);
  });
});

describe('the way back', () => {
  it('a branch made there comes back to the project it came from, and work of the same name here is kept', async () => {
    const mine = local('app');
    const f = both();
    const { root } = await f.send(mine);
    git(root, 'checkout', '-q', '-b', 'beluga/fix');
    const done = commit(root, { 'fix.md': 'fixed' });
    const came = receivedAt(root)!;
    const projects = [{ name: 'app', root: local('x/app', 'x') }, { name: 'app', root: mine }];
    expect((await projectSentAs(projects, came.project, 'app'))?.root).toBe(mine);
    expect(await projectSentAs(projects.slice(0, 1), came.project, 'app')).toBeUndefined();

    // Continue On asks this computer for it by that id: it has no address to clone it from.
    const here = { call: async (method: string, ...args: unknown[]) => (method === 'machines.bring.mine' ? (await projectSentAs(projects, args[0] as never, args[1] as string))?.root : Promise.reject(new Error(method))) };
    expect(await readyThere(here, 'here', { name: 'app', sent: came.project }, async () => undefined)).toBe(mine);

    git(mine, 'checkout', '-q', '-b', 'beluga/fix');
    const own = commit(mine, { 'own.md': 'mine' });
    git(mine, 'checkout', '-q', 'main');
    const sent = await sendBranches(root, ['beluga/fix']);
    expect(sent?.via).toBe('bundle');
    const kept: string[] = [];
    await takeBranches(mine, sent!, { force: true, kept });
    expect(git(mine, 'rev-parse', 'beluga/fix')).toBe(done);
    expect(kept).toHaveLength(1);
    expect(git(mine, 'rev-parse', kept[0]!)).toBe(own);
  });
});
