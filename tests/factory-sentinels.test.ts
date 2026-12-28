import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NoticeEvent } from '../src/core/notify.js';
import type { MetricLine } from '../src/core/sentinel/metrics.js';
import type { MetricSeries, RunSummary, Sentinel, SentinelAction, SentinelDraft } from '../src/core/sentinel/model.js';
import { type SyncEntryOf, runStamp } from '../src/core/sentinel/sync-model.js';
import { SentinelMirror } from '../src/factory/sentinel-mirror.js';
import { sentinelRefuses } from '../src/factory/sentinel-rule.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';

/** Sentinels on a factory (docs/factory.md, Sentinels): whose they are, what comes back, and what never leaves. */

const net = useFactoryNet();
const draft: SentinelDraft = {
  name: 'Nightly check',
  projectId: 'api',
  trigger: { kind: 'schedule', every: 'day', at: '02:00', missed: 'catch-up' },
  steps: [
    { kind: 'claude', name: 'Look', where: 'project', prompt: 'Read the SECRET-PLAN' },
    { kind: 'script', name: 'Count', command: 'wc -l private.txt', cwd: 'project', timeoutSec: 5 },
  ],
};

describe('what an admin may do with a member’s sentinel', () => {
  const call = (method: string, ...args: unknown[]) => sentinelRefuses({ method, args, peer: 'admin', admin: true }, { id: 'sn_1', owner: 'alice', access: 'private' });
  it('pause it, stop it or delete it; never turn it on, change it or run it on her account', () => {
    for (const ok of [call('sentinel.pause', 'sn_1', true), call('sentinel.stop', 'run_1'), call('sentinel.remove', 'sn_1')]) expect(ok).toBeUndefined();
    for (const no of [call('sentinel.pause', 'sn_1', false), call('sentinel.update', 'sn_1', {}), call('sentinel.run', 'sn_1'), call('sentinel.runGet', 'run_1')]) expect(no).toBeTruthy();
  });
});

describe('a copy after the factory was out of reach', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const FID = 'f'.repeat(64);
  const at = Date.UTC(2026, 11, 20);
  const run = (n: number): RunSummary => ({ id: `run_${n}`, sentinelId: 'sn_1', by: 'schedule', trigger: { kind: 'schedule', summary: 'Every hour' }, state: n % 5 ? 'done' : 'failed', startedAt: at + n * 3_600_000, endedAt: at + n * 3_600_000 + 1000, headline: `Run ${n}`, steps: [], tasks: [] });
  const line = (n: number): MetricLine => ({ at: at + n * 3_600_000, runId: `run_${n}`, value: n });
  const sentinel = { id: 'sn_1', name: 'Hourly', icon: 'eye', trigger: { kind: 'manual' }, steps: [], access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'mac', paused: false, failures: 0, createdAt: at, updatedAt: at } as Sentinel;

  function setup() {
    const dir = mkdtempSync(path.join(tmpdir(), 'mirror-'));
    dirs.push(dir);
    const has = { runs: [] as number[], breakAfter: Infinity };
    const asked: string[] = [];
    const call = async (_f: string, method: string, args: readonly unknown[]): Promise<unknown> => {
      asked.push(method);
      if (asked.length > has.breakAfter) throw new Error('The link dropped');
      const runs = has.runs.map(run);
      if (method === 'sentinel.syncList') return { v: 1, items: [{ sentinel, mine: true, owner: 'Me', access: 'private', runs: runs.map((r) => [r.id, runStamp(r)] as const), metrics: [['count', line(has.runs.at(-1)!).at]] } satisfies SyncEntryOf] };
      if (method === 'sentinel.syncRuns') return runs.filter((r) => (args[0] as string[]).includes(r.id)).map((r) => ({ run: r, report: `Report ${r.id}` }));
      return { metric: { name: 'count', label: 'Count', unit: 'count', better: 'none', kind: 'number', sentinelId: 'sn_1', points: [] } as MetricSeries, lines: has.runs.map(line).filter((l) => args[2] === undefined || l.at >= (args[2] as number)) };
    };
    const notices: NoticeEvent[] = [];
    const actions: SentinelAction[] = [];
    let rev = 0;
    const view = { online: true };
    const make = () => new SentinelMirror({ dir, factories: () => [{ id: FID, name: 'lucebox', online: view.online, sentinels: { rev: String(rev) } } as FactoryView], call, projects: () => [], own: () => false, dispatch: (a) => void actions.push(a), showAll: () => undefined, outputsChanged: () => undefined, notify: (e) => void notices.push(e), now: () => at + 400 * 3_600_000 });
    return { has, asked, notices, view, make, moved: () => ++rev };
  }
  const span = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('takes each run and each number once, also when the link drops halfway, and tells it in one line', async () => {
    const t = setup();
    t.has.runs = span(1, 40);
    const first = t.make();
    first.look();
    await first.sync(FID);
    expect(t.notices).toEqual([]);
    first.stop();

    // A week later: 60 more ran there, the factory let the oldest go, and the link drops in the middle.
    t.has.runs = span(21, 100);
    t.moved();
    const again = t.make();
    again.look();
    t.asked.length = 0;
    t.has.breakAfter = 2;
    await again.sync(FID).catch(() => undefined);
    t.has.breakAfter = Infinity;
    await again.sync(FID);
    await again.sync(FID);
    expect(((await again.call('sentinel.runs', ['sn_1'])) as RunSummary[]).map((r) => r.id)).toEqual(span(21, 100).reverse().map((n) => `run_${n}`));
    // The factory forgot runs 1 to 20; their numbers stay here.
    expect(again.metricRead('sn_1', 'count').lines.map((l) => l.runId)).toEqual(span(1, 100).map((n) => `run_${n}`));
    expect(t.notices).toHaveLength(1);
    expect(t.notices[0]!.body).toContain('12 failed');

    // Offline, the reports are still here to read, and a change says it can't be made.
    t.view.online = false;
    expect(((await again.call('sentinel.runGet', ['run_100'])) as { report: string }).report).toBe('Report run_100');
    await expect(again.call('sentinel.pause', ['sn_1', true])).rejects.toThrow(/can’t be reached/);
    again.stop();
  });
});
