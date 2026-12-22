import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import type { Subscriptions } from '../src/core/subscriptions.js';
import { type AutoUpdateDeps, FactoryAutoUpdate } from '../src/factory/auto-update.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { ProjectEnv } from '../src/factory/project-env.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { FactorySetupHere } from '../src/factory/setup-here.js';
import { UPKEEP_DEFAULTS } from '../src/shared/factory.js';
import type { Project } from '../src/workspaces/types.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-rest-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const FID = 'f'.repeat(64);
const ADA = 'Ada_peer_id_0000000000';
const BO = 'Bo_peer_id_00000000000';
const DAY = 86_400_000;
const SECRET = 'sk_live_51HxVeryPrivateValue';

/** A factory daemon's Runs With and queue, with three items: two on the factory's key (Ada's, Bo's), one on Ada's own subscription. */
function factory() {
  let now = new Date(2026, 11, 18, 21, 0).getTime();
  const dir = path.join(tmp(), 'factory');
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  const ws = (id: string, by: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, askedBy: { kind: 'member', id: by, name: by.slice(0, 3) } });
  store.dispatch({ type: 'projects', projects: [{ id: 'p-api', name: 'api', root: '/p', workspaces: [ws('wt-a00000000001', ADA), ws('wt-b00000000001', BO), ws('wt-a00000000002', ADA)] } as unknown as Project] });
  const subs = { attachFactory: () => undefined, add: async () => 'sub-00000000', remove: async () => undefined, env: () => ({}), check: async () => undefined } as unknown as Subscriptions;
  const yielded: Array<[string, string]> = [];
  const dropped: string[] = [];
  const host = { attachFactoryQueue: () => undefined, yieldRun: (c: string, why: string) => (yielded.push([c, why]), true), dropWaiting: (c: string) => (dropped.push(c), 1) };
  const env = new ProjectEnv(dir);
  const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'build-box', command: () => undefined, spawn: () => ({}) as never, now: () => now, projectEnv: (id) => env.envFor(id) }).attach();
  runs.setRunsWith('wt-a00000000001', { kind: 'factory', id: 'key-0123abcd' });
  runs.setRunsWith('wt-b00000000001', { kind: 'factory', id: 'key-0123abcd' });
  runs.setRunsWith('wt-a00000000002', { kind: 'mine', agent: 'claude' });
  return { runs, store, dir, env, yielded, dropped, later: (ms: number) => void (now += ms) };
}

describe('the rest of upkeep', () => {
  it('past a member’s daily limit, their work on the factory’s key waits with why; others’ work and their own subscription go on; tomorrow it runs', async () => {
    const f = factory();
    await f.runs.call('factory.upkeep.set', [FID, { ...UPKEEP_DEFAULTS, spendPerDay: 5 }]);
    const q = f.runs.queue!;
    f.runs.usage('ws:wt-a00000000001', 3);
    expect(q.admit('ws:wt-a00000000001')).toEqual({ go: true });
    q.start('ws:wt-a00000000001')();
    // Over: the run going is asked to stop at the end of its step, then it waits.
    f.runs.usage('ws:wt-a00000000001', 2.5);
    expect(f.yielded).toEqual([['ws:wt-a00000000001', 'you reached today’s limit (5.00) on build-box’s key: it goes on tomorrow, or pick another Runs With']]);
    expect(q.admit('ws:wt-a00000000001')).toMatchObject({ go: false, why: 'Waiting: you reached today’s limit (5.00) on build-box’s key: it goes on tomorrow, or pick another Runs With' });
    expect(q.admit('ws:wt-b00000000001')).toEqual({ go: true });
    q.start('ws:wt-b00000000001');
    expect(q.admit('ws:wt-a00000000002')).toEqual({ go: true });
    q.start('ws:wt-a00000000002');
    // Usage on a subscription isn't counted.
    f.runs.usage('ws:wt-a00000000002', 100);
    expect(f.runs.spend.spent(ADA)).toBe(5.5);
    // The factory's next day: it goes on.
    f.later(DAY);
    expect(q.admit('ws:wt-a00000000001')).toEqual({ go: true });
  });

  it('updates by itself only to a newer release, when nothing runs, and never again at once after a restart', async () => {
    const file = path.join(tmp(), 'auto-update.json');
    let running = ['1 agent working'];
    let newer: string | undefined;
    let now = 0;
    let updates = 0;
    // Each one is a Beluga that just started: only the file outlives it.
    const started = (over: Partial<AutoUpdateDeps> = {}) =>
      new FactoryAutoUpdate({ enabled: () => true, running: async () => running, newer: async () => newer, update: async () => (updates++, { state: 'restarting', words: '' }), notify: () => undefined, file, now: () => now, ...over });
    newer = '3.16.0';
    expect(await started().tick()).toBe('waiting');
    running = [];
    newer = undefined;
    expect(await started().tick()).toBe('current');
    newer = '3.16.0';
    expect(await started({ enabled: () => false }).tick()).toBe('off');
    expect(updates).toBe(0);
    expect(await started().tick()).toBe('updating');
    // It came back on the old version: the same release waits a day, a newer one doesn't.
    now += 10 * 60_000;
    expect(await started().tick()).toBe('notYet');
    expect(updates).toBe(1);
    newer = '3.16.1';
    expect(await started().tick()).toBe('updating');
    now += DAY;
    expect(await started().tick()).toBe('updating');
    // The try can't be kept: no update, or each restart would start another.
    const notices: string[] = [];
    expect(await started({ file: path.join(file, 'x.json'), notify: (t) => void notices.push(t) }).tick()).toBe('failed');
    expect(notices).toHaveLength(1);
    expect(updates).toBe(3);
  });

  it('a removed member’s running work stops at the end of its step and doesn’t go on', async () => {
    const f = factory();
    const q = f.runs.queue!;
    q.admit('ws:wt-b00000000001');
    q.start('ws:wt-b00000000001');
    q.admit('ws:wt-a00000000002');
    q.start('ws:wt-a00000000002');
    await f.runs.memberRemoved(BO);
    expect(f.yielded).toEqual([['ws:wt-b00000000001', 'Its owner left the factory: this run stops here']]);
    expect(f.dropped).toEqual(['ws:wt-b00000000001']);
  });

  it('keeps a project variable an admin set out of every prompt, answer, log and state snapshot; its runs get it', async () => {
    const f = factory();
    const logs: string[] = [];
    const setup = new FactorySetupHere({
      dir: f.dir,
      sh: async (c) => (logs.push(c), { code: 1, out: '' }),
      projects: () => [{ id: 'p-api', name: 'api', variables: f.env.names('p-api') }],
      setVariable: (p, k, v) => f.env.set(p, k, v),
      importEnv: (p, text) => f.env.importText(p, text),
      runners: () => [],
      signIns: () => [],
      who: () => ({ peer: ADA, name: 'Ada' }),
    });
    const answers = [setup.setVariable('p-api', 'STRIPE_KEY', SECRET), setup.importEnv('p-api', `# api\nDATABASE_URL="postgres://u:${SECRET}@db/api"\nexport REGION=eu\n`)];
    const status = await setup.status();
    const everywhere = [JSON.stringify(answers), JSON.stringify(status), JSON.stringify(f.store.getState()), logs.join('\n'), readFileSync(path.join(f.dir, 'setup-history.json'), 'utf8')].join('\n');
    expect(everywhere).not.toContain('VeryPrivate');
    expect(status.projects[0]!.variables).toEqual(['STRIPE_KEY', 'DATABASE_URL', 'REGION']);
    // Kept 0600 on the factory, and every run of the project gets it.
    const file = path.join(f.dir, 'project-env', 'p-api.env');
    // Windows has no POSIX file modes: 0600 is checked where it applies.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(f.runs.runEnv('ws:wt-a00000000001')).toMatchObject({ STRIPE_KEY: SECRET, DATABASE_URL: `postgres://u:${SECRET}@db/api`, REGION: 'eu' });
  });
});
