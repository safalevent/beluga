import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SentinelSync, syncable } from '../src/core/sentinel/account-sync.js';
import { lacksOf } from '../src/core/sentinel/can-run-here.js';
import { missingThere } from '../src/core/sentinel/cover.js';
import { FileMirror, NumberMirror, RunMirror } from '../src/core/sentinel/mirror.js';
import type { RunSummary } from '../src/core/sentinel/model.js';
import { WhaleFiles } from '../src/core/sentinel/whale-files.js';
import { AccountSync } from '../src/net/mesh/account-sync.js';
import { setup } from './sentinel-fakes.js';

/** A whale is one whale on all your computers: what one does and makes, the others have (BLG-1883). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function computer(name: string, clock: { t: number }) {
  const home = mkdtempSync(path.join(os.tmpdir(), `beluga-mirror-${name}-`));
  dirs.push(home);
  const c = setup({ now: () => clock.t });
  const files = new WhaleFiles(home);
  const sync = new SentinelSync(c.sentinels.syncPort(), null, () => clock.t);
  const deps = { port: c.sentinels.whalePort(), files, dir: null, computer: () => name, now: () => clock.t };
  const stores = { runs: new RunMirror(deps), numbers: new NumberMirror(deps), files: new FileMirror(deps) };
  c.store.onAction((a) => void (a.type === 'sentinel_runs_gone' && stores.runs.removed(a.ids)));
  return { name, ...c, files, sync, stores, port: deps.port, all: [sync, ...Object.values(stores)] };
}

function pair() {
  // Files have the disk's times: the clock goes with them.
  const clock = { t: Date.now() };
  const [a, b] = [computer('a', clock), computer('b', clock)];
  const nodes = new Map<string, AccountSync>();
  let frames = 0;
  for (const c of [a, b]) {
    const net = new AccountSync({ send: (to, frame) => void ((frames += 1), queueMicrotask(() => nodes.get(to)?.handle(c.name, structuredClone(frame)))) });
    for (const x of c.all) net.add(x);
    nodes.set(c.name, net);
  }
  nodes.get('a')!.peerUp('b');
  nodes.get('b')!.peerUp('a');
  /** The two compare until neither has anything more to say. → the frames of the last compare. */
  const meet = async (): Promise<number> => {
    let last = 0;
    for (let i = 0; i < 4; i++) {
      frames = 0;
      for (const c of [a, b]) for (const x of c.all) nodes.get(c.name)!.changed(x.name);
      for (let n = 0; n < 200; n++) await Promise.resolve();
      last = frames;
    }
    return last;
  };
  return { a, b, clock, meet };
}

const run = (id: string, sentinelId: string, at: number): RunSummary => ({ id, sentinelId, by: 'schedule', trigger: { kind: 'schedule', summary: 'Every day', slot: at }, state: 'done', startedAt: at, endedAt: at + 1000, headline: `Found ${id}`, steps: [], tasks: [], channel: 'ws:only-on-a' }) as unknown as RunSummary;

describe('a whale on all your computers', () => {
  it('a run, its report, its numbers and its files are on the other one, once, and a delete goes too', async () => {
    const { a, b, clock, meet } = pair();
    const { id } = a.sentinels.create({ name: 'Mail', trigger: { kind: 'schedule', every: 'day', at: '08:00', missed: 'skip' } } as never);
    await meet();
    a.port.folders.write('run_1', 'report.md', '# Three mails');
    a.port.adopt([run('run_1', id, clock.t)]);
    a.port.metricFiles.setMeta(id, 'mails', { label: 'Mails', unit: 'count', better: 'up', kind: 'number' });
    a.port.metricFiles.append(id, 'mails', { at: clock.t, runId: 'run_1', value: 3 });
    // Bigger than one frame of the link takes.
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    a.files.write(id, 'work/mail.bin', big);
    a.files.write(id, 'work/.token', Buffer.from('secret'));
    await meet();

    const there = b.port.runsOf(id);
    expect(there.map((r) => [r.id, r.headline, r.on, r.channel])).toEqual([['run_1', 'Found run_1', { factory: 'a', own: true }, undefined]]);
    expect(b.port.folders.read('run_1', 'report.md')).toBe('# Three mails');
    expect(b.port.metricFiles.read(id, 'mails').map((l) => l.value)).toEqual([3]);
    expect(Buffer.from(b.files.read(id, 'work/mail.bin')!.bytes).equals(big)).toBe(true);
    // Equal: only the digests are said, nobody sends the same again.
    expect(await meet()).toBe(8);
    expect(b.port.metricFiles.read(id, 'mails')).toHaveLength(1);

    clock.t = Date.now() + 1000;
    b.port.letGo('run_1');
    b.files.remove(id, 'work/mail.bin');
    await meet();
    expect(a.port.hasRun('run_1')).toBe(false);
    expect(a.files.read(id, 'work/mail.bin')).toBeUndefined();
    expect(await meet()).toBe(8);
  });

  it('a folder that can’t be looked into deletes nothing on the other one', async () => {
    const { a, b, clock, meet } = pair();
    const { id } = a.sentinels.create({ name: 'Notes', trigger: { kind: 'manual' } } as never);
    clock.t = Date.now() + 1000;
    a.files.write(id, 'notes.md', Buffer.from('mine'));
    await meet();
    rmSync(a.files.folder(id)!, { recursive: true, force: true });
    await meet();
    expect(readFileSync(path.join(b.files.folder(id)!, 'notes.md'), 'utf8')).toBe('mine');
  });
});

describe('what a computer lacks for a whale', () => {
  it('names the file, program or variable that isn’t here, and nothing when all is', () => {
    const { sentinels } = setup({});
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-lacks-'));
    dirs.push(home);
    const s = sentinels.create({ name: 'Mail', trigger: { kind: 'manual' }, steps: [{ kind: 'script', name: 'Get', command: 'python3 "$HOME/.mail/mail.py" fetch && node -e "process.env.MAIL_KEY"' }] } as never);
    expect(syncable(s)).toBe(true);
    const look = (env: Record<string, string>, programs = true) => lacksOf(s, { home, env: () => env, program: () => programs });
    expect(look({})).toBe('the file mail.py');
    mkdirSync(path.join(home, '.mail'));
    writeFileSync(path.join(home, '.mail', 'mail.py'), '');
    expect(look({}, false)).toMatch(/^the program /);
    expect(look({})).toBe('the variable MAIL_KEY');
    expect(look({ MAIL_KEY: 'x' })).toBeUndefined();
  });

  it('a project’s database that isn’t named on the factory is a lack, not a failure of the whale', () => {
    const run = (why: string) => missingThere({ steps: [] }, { state: 'failed', why, steps: [{ id: 'a', state: 'failed', why }] });
    expect(run('Orders: the source didn’t answer: No database found: set DATABASE_URL to its connection string')).toBeDefined();
    expect(run('Orders: the source didn’t answer: connection refused')).toBeUndefined();
  });
});
