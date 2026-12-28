import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DASHBOARD_TOOL_NAMES, createDashboardToolDefs } from '../src/agent/dashboard-tools.js';
import { decideTool } from '../src/agent/policy.js';
import { MetricFiles } from '../src/core/sentinel/metric-files.js';
import { measureFrom, pickPath, readOutput } from '../src/core/sentinel/metrics.js';
import { type Sentinel, POINTS_IN_STATE, claudeWidened } from '../src/core/sentinel/model.js';
import { attachSentinel } from '../src/core/sentinel/registry.js';
import { StepInputSchema } from '../src/core/sentinel/schema.js';
import type { Session } from '../src/core/session.js';
import { API, parseArgs } from '../src/ipc/api.js';
import { DASHBOARD_HANDLERS } from '../src/ipc/dashboard-handlers.js';
import { SENTINEL_HANDLERS } from '../src/ipc/sentinel-handlers.js';
import { PHONE } from '../src/companion/coverage.js';
import { fakeShell, setup, until } from './sentinel-fakes.js';

/** Numbers and dashboards (docs/sentinel.md §10): reading, picking, comparing, keeping, the tools and the API. */

const DAY = 24 * 60 * 60_000;

const tmp: string[] = [];
const dirOf = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-numbers-'));
  tmp.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('reading what a step said', () => {
  it('a bare number, JSON, "name: value" lines, CSV, or text', () => {
    expect(readOutput('1204\n')).toBe(1204);
    expect(readOutput('  $3,400.50 ')).toBe(3400.5);
    expect(readOutput('{"items":[{"statistics":{"subscriberCount":"1204"}}]}')).toEqual({ items: [{ statistics: { subscriberCount: '1204' } }] });
    expect(readOutput('customers: 41\nrevenue = $3,400\nnote: fine')).toEqual({ customers: 41, revenue: 3400, note: 'fine' });
    expect(readOutput('name,count\njobs,12\nusers,30')).toEqual([{ name: 'jobs', count: 12 }, { name: 'users', count: 30 }]);
    expect(readOutput('all good today')).toBe('all good today');
    expect(readOutput('')).toBeUndefined();
  });

  it('paths: $., dots and [0], a leading rows on rows, a column of rows, names read kindly', () => {
    const yt = { items: [{ statistics: { subscriberCount: '1204' } }] };
    expect(pickPath(yt, '$.items[0].statistics.subscriberCount')).toBe('1204');
    const rows = [{ Customers: 41, who: 'Ata' }];
    expect(pickPath(rows, 'rows[0].Customers')).toBe(41);
    expect(pickPath(rows, 'customers')).toBe(41);
    expect(pickPath({ a: 1 }, '$.b.c')).toBeUndefined();
    expect(pickPath(5, '')).toBe(5);
  });

  it('measureFrom: named metrics (a missing one says so), rows kept to 200, every top-level number when none is named', () => {
    const got = measureFrom({ revenue: '3400', failed: 2 }, [{ name: 'revenue', unit: 'currency:USD' }, { name: 'failed-payments', pick: 'failed', better: 'down' }, { name: 'refunds' }]);
    expect(got.found).toEqual([{ name: 'revenue', unit: 'currency:USD', value: 3400 }, { name: 'failed-payments', better: 'down', value: 2 }]);
    expect(got.missing).toEqual(['refunds']);
    // A count query's one row and column is that number.
    expect(measureFrom([{ count: 41 }], [{ name: 'customers', pick: '' }]).found[0]).toMatchObject({ value: 41 });
    const many = Array.from({ length: 300 }, (_, i) => ({ who: `p${i}`, job: 'build' }));
    const rows = measureFrom(many, [{ name: 'last-jobs', kind: 'rows' }]).found[0]!;
    expect(rows.rows).toHaveLength(200);
    expect(rows.columns).toEqual(['who', 'job']);
    expect(measureFrom(many, [{ name: 'last-jobs', kind: 'rows' }], 5).found[0]!.rows).toHaveLength(5);
    expect(measureFrom({ subscriberCount: '1204', views: 9, title: 'x', live: true }, []).found).toEqual([
      { name: 'subscriber-count', label: 'Subscriber count', value: 1204 },
      { name: 'views', label: 'Views', value: 9 },
    ]);
    expect(measureFrom(42, []).found).toEqual([{ name: 'value', label: 'Value', value: 42 }]);
  });
});

describe('the files', () => {
  it('a line per run in <sentinel>/<name>.jsonl, read back (a torn line skipped), pruned once it grows past the limit, removed with its sentinel', () => {
    const dir = dirOf();
    let now = 10_000 * DAY;
    const files = new MetricFiles(dir, () => now);
    files.setMeta('sn_a', 'subscribers', { label: 'Subscribers', unit: 'count', better: 'up', kind: 'number' });
    files.append('sn_a', 'subscribers', { at: now - 800 * DAY, runId: 'r0', value: 1 });
    files.append('sn_a', 'subscribers', { at: now, runId: 'r1', value: 2 });
    const file = path.join(dir, 'sentinel', 'metrics', 'sn_a', 'subscribers.jsonl');
    // The old point made it due a prune at once: two years only.
    expect(readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))).toEqual([{ at: now, runId: 'r1', value: 2 }]);
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"at": 12, "ru`);
    now += DAY;
    // Beluga closed while writing; the next start's first point goes on a line of its own.
    new MetricFiles(dir, () => now).append('sn_a', 'subscribers', { at: now, runId: 'r2', value: 3 });
    const again = new MetricFiles(dir, () => now);
    expect(again.read('sn_a', 'subscribers').map((l) => l.value)).toEqual([2, 3]);
    expect(again.read('sn_a', 'subscribers', now).map((l) => l.value)).toEqual([3]);
    expect(again.meta('sn_a').subscribers).toMatchObject({ label: 'Subscribers' });
    expect(again.list()).toEqual([{ sentinelId: 'sn_a', names: ['subscribers'] }]);
    again.remove('sn_a');
    expect(readdirSync(path.join(dir, 'sentinel', 'metrics'))).toEqual([]);
  });
});

const yt = { name: 'YouTube subscribers', trigger: { kind: 'manual' as const }, steps: [{ kind: 'script' as const, name: 'Ask YouTube', command: 'curl', cwd: 'home' as const, timeoutSec: 30 }, { kind: 'measure' as const, name: 'Keep the numbers', from: 'previous' as const, metrics: [{ name: 'subscribers', label: 'Subscribers', pick: '$.items[0].statistics.subscriberCount' }] }] };

describe('the measure step', () => {
  it('keeps the step before’s numbers with the run, in the state (the last 90), and makes the first dashboard', async () => {
    let n = 1000;
    const sh = fakeShell(() => ({ exitCode: 0, output: JSON.stringify({ items: [{ statistics: { subscriberCount: String(n) } }] }) }));
    const s = setup({ shell: sh.shell });
    const made = s.sentinels.create(yt);
    for (let i = 0; i < 92; i++) {
      n += 10;
      const run = s.sentinels.start(made.id, 'you');
      await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    }
    const st = s.store.getState().sentinel;
    const m = st.metrics![made.id]!.subscribers!;
    expect(m).toMatchObject({ label: 'Subscribers', unit: 'count', better: 'up', kind: 'number' });
    expect(m.points).toHaveLength(POINTS_IN_STATE);
    expect(m.points.at(-1)!.value).toBe(1920);
    const last = s.sentinels.runsOf(made.id)[0]!;
    expect(m.points.at(-1)!.runId).toBe(last.id);
    expect(last.headline).toBe('Kept Subscribers: 1,920');
    // The whole history stays in the file (memory here), past what the state carries.
    expect(s.sentinels.metricRead(made.id, 'subscribers').lines).toHaveLength(92);
    // The first number made the first dashboard, once.
    expect(st.dashboards).toHaveLength(1);
    expect(st.dashboards![0]).toMatchObject({ name: 'Everything', auto: true, compare: 'previous' });
    expect(st.dashboards![0]!.tiles.map((t) => t.kind)).toEqual(['status', 'says', 'next', 'series']);
    s.sentinels.dashboards.remove(st.dashboards![0]!.id);
    const again = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.runGet(again.id).run.state === 'done');
    expect(s.store.getState().sentinel.dashboards).toEqual([]);
  });

  it('a Claude change to a source pauses the sentinel', () => {
    const base = { id: 'm', name: 'Keep' } as const;
    expect(StepInputSchema.parse({ kind: 'measure' })).toEqual({ kind: 'measure', from: 'previous', metrics: [] });
    expect(StepInputSchema.safeParse({ kind: 'measure', metrics: [{ name: 'Bad Name' }] }).success).toBe(false);
    const was = { access: 'look' as const, steps: [{ ...base, kind: 'measure' as const, from: 'previous' as const, metrics: [] }] } as Pick<Sentinel, 'steps' | 'access'>;
    expect(claudeWidened(was, { ...was, steps: [{ ...base, kind: 'measure', from: 'previous', metrics: [{ name: 'x' }] }] })).toBe(false);
    expect(claudeWidened(was, { ...was, steps: [{ ...base, kind: 'measure', from: 'source', source: { kind: 'command', command: 'curl x', format: 'auto' }, metrics: [] }] })).toBe(true);
  });
});

describe('beluga_dashboard', () => {
  it('your own runs get the tools, never asking; sentinel_measure only inside a run', async () => {
    const s = setup();
    const forRun = s.sentinels.forRun('ws:else', 'p-me')!;
    const defs = createDashboardToolDefs(forRun.dashboard);
    expect(defs.map((d) => `mcp__beluga_dashboard__${d.name}`)).toEqual(DASHBOARD_TOOL_NAMES.slice(1));
    // Every dashboard tool just runs, deleting one too.
    for (const name of DASHBOARD_TOOL_NAMES) expect(decideTool(name, {}, { cwd: '/tmp', roots: [], autoEdit: false })).toBe('allow');
    expect(s.sentinels.forRun('ws:else', 'p-friend')).toBeUndefined();
    expect(forRun.brief).toMatch(/metric_read\(sentinel, name, since\)/);
  });
});

describe('the dashboard.* API', () => {
  it('handlers reach the session’s dashboards; the phone may refresh and read numbers, the rest is the Mac’s', async () => {
    const s = setup();
    const session = {} as Session;
    attachSentinel(session, s.sentinels);
    const d = DASHBOARD_HANDLERS['dashboard.create'](session, 'Ops', undefined);
    const [, tile] = parseArgs('dashboard.addTile', [d.id, { kind: 'divider', title: 'Ops' }]);
    expect(DASHBOARD_HANDLERS['dashboard.addTile'](session, d.id, tile, undefined).tile.kind).toBe('divider');
    expect(DASHBOARD_HANDLERS['dashboard.refresh'](session, d.id)).toEqual({ total: 0 });
    expect(() => parseArgs('dashboard.addTile', [d.id, { kind: 'pie' }])).toThrow();
    expect(() => SENTINEL_HANDLERS['sentinel.metricRead'](session, 'nope', 'x', undefined)).toThrow("There's no whale nope");
    const methods = Object.keys(API).filter((m) => m.startsWith('dashboard.') || m === 'sentinel.metricRead');
    expect(methods.filter((m) => PHONE[m as keyof typeof PHONE] === 'phone').sort()).toEqual(['dashboard.refresh', 'sentinel.metricRead']);
  });
});
