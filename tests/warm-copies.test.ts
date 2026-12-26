import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShellReply } from '../src/core/gateway/serve.js';
import { MoveTransfers } from '../src/core/move-transfer.js';
import { Store, initialState } from '../src/core/store.js';
import { waitingNeeds } from '../src/companion/needs-you.js';
import { MEMBER_REFUSED } from '../src/factory/member-coverage.js';
import { type CopyReadyAsk, type CopyRunAsk, WARM_MS, WarmCopies } from '../src/factory/warm-copies.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import { runThereWords } from '../src/factory/run-there-here.js';
import { PlaceRuns, type RunOpts, runInCopy } from '../src/machines/place-runs.js';
import { waitFor } from './helpers.js';

/** run_on_place's warm copy, with real git on both sides: what a rerun sees, whose copy it is, and when it goes. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const tmp = (name: string): string => {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), `warm-${name}-`)));
  dirs.push(d);
  return d;
};

type Exec = (cwd: string, signal: AbortSignal) => Promise<ShellReply>;
const OK: ShellReply = { ok: true, exitCode: 0, output: '' };

/** An origin, a worktree here with a branch nobody pushed, and a place with its own clone. */
function setup() {
  const origin = tmp('origin');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const here = tmp('here');
  git(here, 'init', '-q', '-b', 'main');
  const write = (rel: string, text: string): void => {
    mkdirSync(path.dirname(path.join(here, rel)), { recursive: true });
    writeFileSync(path.join(here, rel), text);
  };
  write('.gitignore', 'node_modules\n.beluga\n');
  write('a.txt', 'a1');
  write('b.txt', 'b1');
  git(here, 'add', '.');
  git(here, 'commit', '-q', '-m', 'start');
  git(here, 'remote', 'add', 'origin', origin);
  git(here, 'push', '-q', '-u', 'origin', 'main');
  const there = tmp('there');
  git(there, 'clone', '-q', origin, '.');
  git(here, 'checkout', '-q', '-b', 'fix');

  const trees = tmp('trees');
  const live = new Map<string, string>();
  const clock = { now: 1_000_000 };
  const place: { exec: Exec; removeFails: boolean; made: number; kept: string[]; taken: Set<string>; removing?: (id: string) => Promise<void> } = { exec: (async () => OK) as Exec, removeFails: false, made: 0, kept: [] as string[], taken: new Set<string>() };
  const transfers = new MoveTransfers();
  const file = path.join(tmp('book'), 'run-copies.json');
  const open = (): WarmCopies =>
    new WarmCopies({
      file,
      ready: async () => 'p',
      rootOf: () => there,
      create: async (_p, _n, branch) => {
        const id = `wt-${++place.made}`;
        git(there, 'worktree', 'add', '-q', path.join(trees, id), branch);
        live.set(id, path.join(trees, id));
        return id;
      },
      pathOf: (id) => live.get(id),
      take: (token) => transfers.take(token),
      hold: (pkg) => transfers.send(pkg),
      exec: (cwd, _c, _t, signal) => place.exec(cwd, signal),
      stopLeft: async () => undefined,
      taken: (id) => place.taken.has(id),
      letGo: () => undefined,
      remove: async (id, branch) => {
        if (place.removeFails) throw new Error('busy');
        await place.removing?.(id);
        expect(branch).toMatch(/^beluga-run\//);
        git(there, 'worktree', 'remove', '--force', live.get(id)!);
        live.delete(id);
      },
      markKept: (id) => void place.kept.push(id),
      marked: () => [...live.keys()].map((id) => ({ id, branch: 'beluga-run/x' })),
      now: () => clock.now,
    });
  const at = { copies: open() };
  const sent: number[] = [];
  const outgoing = new MoveTransfers();
  const local: MoveCaller = { call: async (_m, token, n) => outgoing.chunk(token as string, n as number) };
  const remoteFor = (owner: string): MoveCaller => ({
    call: async (method, ...args) => {
      if (method === 'workspaces.moveReceive') return transfers.receive(args[0] as string, args[1] as number, args[2] as number, args[3] as string);
      if (method === 'machines.copies.ready') return at.copies.ready(owner, args[0] as CopyReadyAsk);
      if (method === 'machines.copies.run') return at.copies.run(owner, args[0] as CopyRunAsk);
      throw new Error(method);
    },
  });
  const run = (opts: RunOpts = {}, owner = 'member:kay') =>
    runInCopy({ local, remote: remoteFor(owner), placeName: 'lucebox', from: 'Kay', sendPackage: (pkg) => (sent.push(JSON.stringify(pkg).length), outgoing.send(pkg)) }, { id: 'w1', name: 'Fix it', path: here }, { name: 'app', origin }, 'npm test', opts);
  const copy = (id = 'wt-1'): string => live.get(id)!;
  const list = (dir: string): string[] => readdirSync(dir).filter((f) => f !== '.git').sort();
  return { local, remoteFor, outgoing, origin, here, there, write, place, live, clock, at, open, sent, run, copy, list };
}

describe('a rerun in the warm copy', () => {
  it('has exactly the files here: edits, new, deleted and reverted ones, and none of what a run left; ignored files stay', async () => {
    const s = setup();
    s.write('a.txt', 'a2');
    s.write('new.txt', 'n');
    s.write('.env.local', 'SECRET=1');
    s.write('.beluga/scratch/one.txt', '1');
    s.place.exec = async (cwd) => {
      expect(readFileSync(path.join(cwd, 'a.txt'), 'utf8')).toBe('a2');
      // The run makes a mess: tracked, untracked, ignored, a commit and another branch.
      mkdirSync(path.join(cwd, 'node_modules'));
      writeFileSync(path.join(cwd, 'node_modules', 'dep.js'), 'built');
      git(cwd, 'checkout', '-q', '-b', 'elsewhere');
      writeFileSync(path.join(cwd, 'b.txt'), 'mess');
      git(cwd, 'commit', '-q', '-am', 'mess');
      writeFileSync(path.join(cwd, 'report.xml'), 'old');
      writeFileSync(path.join(cwd, '.beluga', 'scratch', 'out.txt'), 'old');
      return { ok: true, exitCode: 1, output: 'failed' };
    };
    const first = await s.run();
    expect(first).toMatchObject({ exitCode: 1, copy: { id: 'wt-1', state: 'warm', until: s.clock.now + WARM_MS }, secretsLeft: 1 });
    expect(existsSync(path.join(s.copy(), '.env.local'))).toBe(false);

    // The fix: one file back as it was, one gone, one committed, one more changed.
    s.write('a.txt', 'a1');
    rmSync(path.join(s.here, 'new.txt'));
    s.write('c.txt', 'c1');
    git(s.here, 'add', 'c.txt');
    git(s.here, 'commit', '-q', '-m', 'fix');
    s.write('.beluga/scratch/two.txt', '2');
    rmSync(path.join(s.here, '.beluga/scratch/one.txt'));
    s.place.exec = async () => OK;
    await s.run();
    const dir = s.copy();
    expect(s.place.made).toBe(1);
    expect(s.list(dir)).toEqual(['.beluga', '.gitignore', 'a.txt', 'b.txt', 'c.txt', 'node_modules']);
    expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('a1');
    expect(readFileSync(path.join(dir, 'b.txt'), 'utf8')).toBe('b1');
    expect(readFileSync(path.join(dir, 'node_modules', 'dep.js'), 'utf8')).toBe('built');
    expect(readdirSync(path.join(dir, '.beluga', 'scratch'))).toEqual(['two.txt']);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(s.here, 'rev-parse', 'HEAD'));
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('sends only what changed, and origin never hears of the branch', async () => {
    const s = setup();
    const big = Array.from({ length: 4_000 }, (_, i) => `${i}:${Math.sin(i)}`).join('\n');
    s.write('big.txt', big);
    s.write('.beluga/scratch/big.txt', big);
    await s.run();
    s.write('a.txt', 'a2');
    await s.run();
    await s.run();
    expect(s.sent[0]).toBeGreaterThan(50_000);
    expect(s.sent[1]).toBeLessThan(5_000);
    expect(s.sent[2]).toBeLessThan(100);
    expect(git(s.origin, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    // Here, the branch, the staging and the files are as they were.
    expect(git(s.here, 'status', '--porcelain').split('\n').sort()).toEqual(['?? big.txt', 'M a.txt']);
  });

  it('two at once go one after the other, each with its own files', async () => {
    const s = setup();
    await s.run();
    const seen: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    s.place.exec = async (cwd) => {
      const before = readFileSync(path.join(cwd, 'a.txt'), 'utf8');
      if (!seen.length) {
        seen.push(before);
        await gate;
      } else seen.push(before);
      expect(readFileSync(path.join(cwd, 'a.txt'), 'utf8')).toBe(before);
      return OK;
    };
    s.write('a.txt', 'one');
    const one = s.run();
    await waitFor(() => seen.length === 1);
    s.write('a.txt', 'two');
    const two = s.run();
    await waitFor(() => s.sent.length === 3);
    open();
    await Promise.all([one, two]);
    expect(seen).toEqual(['one', 'two']);
    expect(s.place.made).toBe(1);
  });

  it('a copy that is gone, or broken, is made again without an error', async () => {
    const s = setup();
    s.write('.beluga/scratch/one.txt', '1');
    await s.run();
    rmSync(path.join(s.copy(), '.git'));
    s.write('a.txt', 'a2');
    expect(await s.run()).toMatchObject({ exitCode: 0, copy: { id: 'wt-2' } });
    expect(readFileSync(path.join(s.copy('wt-2'), 'a.txt'), 'utf8')).toBe('a2');
    expect(readdirSync(path.join(s.copy('wt-2'), '.beluga', 'scratch'))).toEqual(['one.txt']);
  });

  it('an older Beluga there is left for the one-shot way, with nothing sent', async () => {
    const s = setup();
    for (const said of ['Unknown method machines.copies.ready', MEMBER_REFUSED]) {
      const remote: MoveCaller = { call: () => Promise.reject(new Error(said)) };
      expect(await runInCopy({ local: remote, remote, placeName: 'lucebox', from: 'Kay', sendPackage: () => Promise.reject(new Error('sent')) as never }, { id: 'w1', name: 'x', path: s.here }, { name: 'app', origin: s.origin }, 'ls', {})).toBeUndefined();
    }
  });
});

describe('the setup that waits for a yes there', () => {
  it('hears whether the owner allowed that command here, only when the place names one, and the answer says it still waits', async () => {
    const s = setup();
    const said: unknown[][] = [];
    let names = true;
    const remote: MoveCaller = {
      call: async (method, ...args) => {
        if (method === 'machines.ready.say') return void said.push(args);
        const reply = (await s.remoteFor('member:kay').call(method, ...args)) as object;
        return names && method === 'machines.copies.ready' ? { ...reply, setup: { run: 'r1', command: './x.sh' } } : reply;
      },
    };
    const go = () => runInCopy({ local: s.local, remote, placeName: 'lucebox', from: 'Kay', sendPackage: (pkg) => s.outgoing.send(pkg), allowsSetup: (c) => c === './x.sh' }, { id: 'w1', name: 'x', path: s.here }, { name: 'app', origin: s.origin }, 'ls', {});
    await go();
    expect(said).toEqual([['r1', './x.sh', true]]);
    names = false;
    await go();
    expect(said).toHaveLength(1);
    expect(runThereWords('lucebox', 'ls', { ok: true, exitCode: 0, output: '', setup: { command: './x.sh' } })).toContain('`./x.sh`');
  });
});

describe('whose copy it is, and when it goes', () => {
  it('another member never gets it, nor deletes it', async () => {
    const s = setup();
    await s.run();
    expect(await s.run({}, 'member:theo')).toMatchObject({ copy: { id: 'wt-2' } });
    expect(await s.at.copies.remove('member:mia', 'w1', { id: 'wt-1', kept: true })).toBe(0);
    expect(await s.at.copies.remove('member:theo', 'w1')).toBe(1);
    expect([...s.live.keys()]).toEqual(['wt-1']);
  });

  it('goes after its time, a delete that failed is tried again, and one a crash cut off goes at start', async () => {
    const s = setup();
    await s.run();
    s.clock.now += WARM_MS - 1;
    await s.at.copies.sweep();
    expect(s.live.size).toBe(1);
    s.clock.now += 1;
    s.place.removeFails = true;
    await s.at.copies.sweep();
    expect(s.live.size).toBe(1);
    s.place.removeFails = false;
    await s.at.copies.sweep();
    expect(s.live.size).toBe(0);
    expect(git(s.there, 'for-each-ref', '--format=%(refname)', 'refs/beluga')).toBe('');

    s.place.exec = () => new Promise(() => undefined);
    void s.run();
    await waitFor(() => s.at.copies.busy === 1);
    await s.at.copies.sweep();
    expect(s.live.size).toBe(1);
    await s.open().sweep();
    expect(s.live.size).toBe(0);
  });

  it('kept: a rerun leaves it as it was, and it stays past its time and its chat, until its owner deletes it', async () => {
    const s = setup();
    s.place.exec = async (cwd) => (writeFileSync(path.join(cwd, 'look.txt'), 'at me'), OK);
    await s.run({ keep: true });
    s.place.exec = async () => OK;
    expect(await s.run()).toMatchObject({ copy: { id: 'wt-2', state: 'warm' } });
    expect(readFileSync(path.join(s.copy(), 'look.txt'), 'utf8')).toBe('at me');
    s.clock.now += WARM_MS * 10;
    await s.at.copies.sweep();
    expect(await s.at.copies.remove('member:kay', 'w1')).toBe(0);
    expect(s.live.size).toBe(1);
    expect(await s.at.copies.remove('member:kay', 'w1', { kept: true })).toBe(1);
    expect(s.live.size).toBe(0);
  });

  it('one somebody took over here is never deleted nor run in again', async () => {
    const s = setup();
    await s.run();
    s.place.taken.add('wt-1');
    expect(await s.run()).toMatchObject({ copy: { id: 'wt-2' } });
    s.place.taken.add('wt-2');
    s.clock.now += WARM_MS;
    await s.at.copies.sweep();
    await s.at.copies.sweep();
    expect(s.live.size).toBe(2);
  });

  it('a sweep never deletes one a run took while it deleted another', async () => {
    const s = setup();
    await s.run({}, 'member:theo');
    await s.run();
    s.clock.now += WARM_MS;
    let done!: () => void;
    s.place.exec = () => new Promise((r) => (done = () => r(OK)));
    let rerun: Promise<unknown> | undefined;
    s.place.removing = async () => {
      if (rerun) return;
      rerun = s.run();
      await waitFor(() => s.at.copies.busy === 1);
    };
    await s.at.copies.sweep();
    expect([...s.live.keys()]).toEqual(['wt-2']);
    done();
    await rerun;
  });

  it('deleted while it runs: the command stops, one that waits never starts, and the copy goes', async () => {
    const s = setup();
    s.place.exec = (_cwd, signal) => new Promise((r) => signal.addEventListener('abort', () => r({ ok: true, exitCode: 143, output: '' })));
    const run = s.run();
    await waitFor(() => s.at.copies.busy === 1);
    s.write('a.txt', 'next');
    const waits = expect(s.run()).rejects.toThrow('Stopped');
    await waitFor(() => git(s.there, 'for-each-ref', 'refs/beluga/run').split('\n').length === 2);
    expect(await s.at.copies.remove('member:kay', 'w1')).toBe(1);
    expect((await run)?.copy).toBeUndefined();
    await waits;
    expect(git(s.there, 'for-each-ref', 'refs/beluga')).toBe('');
    expect(s.live.size).toBe(0);
  });
});

describe('its chat put away here', () => {
  it('a warm copy is deleted there, offline too without an error; a kept one is asked about', async () => {
    const store = new Store(initialState('room'));
    const calls: unknown[] = [];
    const runs = new PlaceRuns({ file: path.join(tmp('runs'), 'runs.json'), store, callPlace: async (...a) => { calls.push(a); throw new Error('offline'); } });
    const box = { id: 'box', name: 'lucebox' };
    await runs.track(box, { id: 'chat1', name: 'Fix it' }, 'w1', 'npm test', async () => ({ ...OK, copy: { id: 'c1', state: 'warm', until: 5 } }));
    await runs.track(box, { id: 'chat2', name: 'Ship it' }, 'w2', 'npm test', async () => ({ ...OK, exitCode: 1, copy: { id: 'c2', state: 'kept' } }));
    expect(store.getState().placeRuns?.map((r) => r.state)).toEqual(['passed', 'failed']);
    await runs.gone('w1');
    await runs.gone('chat2');
    expect(calls).toEqual([['box', 'machines.copies.remove', [{ source: 'w1' }]]]);
    expect(waitingNeeds(store.getState()).map((n) => n.actions.map((a) => [a.method, a.args]))).toEqual([[['machines.runs.remove', ['box:w2:c2']], ['machines.runs.leave', ['box:w2:c2']]]]);
    // It could not be deleted now: it is still asked about.
    await expect(runs.remove('box:w2:c2')).rejects.toThrow('offline');
    expect(calls.at(-1)).toEqual(['box', 'machines.copies.remove', [{ source: 'w2', id: 'c2', kept: true }]]);
    expect(waitingNeeds(store.getState())).toHaveLength(1);
    runs.back('chat2');
    expect(waitingNeeds(store.getState())).toHaveLength(0);
  });
});
