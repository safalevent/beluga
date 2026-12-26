import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DASHBOARD_TOOL_NAMES, createDashboardToolDefs } from '../src/agent/dashboard-tools.js';
import { decideTool } from '../src/agent/policy.js';
import { tileDays, tileParts, tileState, autoTiles } from '../src/core/sentinel/dashboard-model.js';
import { DASHBOARD_RECIPES } from '../src/core/sentinel/dashboard-recipes.js';
import { Dashboards } from '../src/core/sentinel/dashboards.js';
import { MetricFiles } from '../src/core/sentinel/metric-files.js';
import {
  baselineOf,
  measureFrom,
  pickPath,
  prunePoints,
  readOutput,
  toNumber,
} from '../src/core/sentinel/metrics.js';
import { type MetricPoint, type Sentinel, POINTS_IN_STATE, claudeWidened } from '../src/core/sentinel/model.js';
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
const pts = (values: ReadonlyArray<readonly [number, number]>): MetricPoint[] => values.map(([at, value], i) => ({ at, value, runId: `r${i}` }));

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

  it('numbers read kindly, and only numbers', () => {
    expect([toNumber('12.5%'), toNumber('340 ms'), toNumber('1 204'), toNumber('-3'), toNumber('€9'), toNumber(7)]).toEqual([12.5, 340, 1204, -3, 9, 7]);
    expect([toNumber('twelve'), toNumber(''), toNumber(true), toNumber(Number.NaN), toNumber('1.2.3')]).toEqual([undefined, undefined, undefined, undefined, undefined]);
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

describe('compared to when', () => {
  const now = new Date(2026, 9, 27, 7, 0).getTime();

  it('the run before, or the nearest point at or before then', () => {
    const p = pts([
      [now - 40 * DAY, 100],
      [now - 8 * DAY, 150],
      [now - 7 * DAY, 160],
      [now - 1 * DAY - 60_000, 190],
      [now - 2 * 60 * 60_000, 195],
      [now, 200],
    ]);
    expect(baselineOf(p, 'previous')?.value).toBe(195);
    expect(baselineOf(p, 'day')?.value).toBe(190);
    expect(baselineOf(p, 'week')?.value).toBe(160);
    expect(baselineOf(p, 'month')?.value).toBe(100);
    expect(baselineOf(p.slice(-1), 'previous')).toBeUndefined();
    expect(baselineOf(p.slice(-2), 'week')).toBeUndefined();
    // A run a few minutes late a week on still counts as a week ago.
    expect(baselineOf(pts([[now - 7 * DAY + 5 * 60_000, 1], [now, 2]]), 'week')?.value).toBe(1);
  });
});

describe('the files', () => {
  it('prunePoints keeps two years and the newest 20 000', () => {
    const now = 1_000 * DAY;
    const lines = [{ at: now - 800 * DAY }, { at: now - 700 * DAY }, { at: now - DAY }];
    expect(prunePoints(lines, now)).toEqual(lines.slice(1));
    const many = Array.from({ length: 25 }, (_, i) => ({ at: now - (25 - i) * 1000 }));
    expect(prunePoints(many, now, 20)).toEqual(many.slice(5));
  });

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

  it('from a source: the daemon runs it, and a query’s rows are kept as rows', async () => {
    const asked: unknown[] = [];
    const s = setup({
      fetchSource: async (source, cwd) => {
        asked.push({ source, cwd });
        return { rows: [{ who: 'Ata', job: 'deploy', at: '09:12' }, { who: 'Mia', job: 'tests', at: '08:40' }], columns: ['who', 'job', 'at'] };
      },
    });
    const made = s.sentinels.create({
      name: 'Last job run',
      projectId: 'api',
      trigger: { kind: 'manual' },
      steps: [{ kind: 'measure', name: 'Who ran what', from: 'source', source: { kind: 'postgres', env: 'DATABASE_URL', query: 'select who, job, at from jobs order by at desc limit 20' }, metrics: [{ name: 'last-jobs', label: 'Last jobs', kind: 'rows' }, { name: 'jobs', pick: '', label: 'Jobs today' }] }],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => !['running', 'queued'].includes(s.sentinels.runGet(run.id).run.state));
    expect(asked).toEqual([{ source: expect.objectContaining({ kind: 'postgres' }), cwd: '/code/bob-api' }]);
    const m = s.store.getState().sentinel.metrics![made.id]!;
    expect(m['last-jobs']).toMatchObject({ kind: 'rows', better: 'none', columns: ['who', 'job', 'at'], points: [{ value: 2 }] });
    expect(m['last-jobs']!.rows![0]).toEqual({ who: 'Ata', job: 'deploy', at: '09:12' });
    // "jobs" picks nothing numeric from many rows: it says so.
    expect(s.sentinels.runGet(run.id).run.why).toBe('didn’t find jobs (the rest was kept)');
  });

  it('from Claude: sentinel_measure inside the run, kept by the step after it with its units', async () => {
    const s = setup();
    const made = s.sentinels.create({
      name: 'Stripe revenue',
      projectId: 'api',
      trigger: { kind: 'manual' },
      steps: [
        { kind: 'claude', name: 'Look it up', where: 'project', prompt: 'Find yesterday’s revenue' },
        { kind: 'measure', name: 'Keep the numbers', from: 'claude', metrics: [{ name: 'revenue', unit: 'currency:USD', label: 'Revenue' }] },
      ],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.asked.length === 1);
    const forRun = s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!;
    expect(forRun.brief).toMatch(/sentinel_measure\(name, value, unit\?\); it keeps revenue \(currency:USD\)/);
    const defs = createDashboardToolDefs(forRun.dashboard);
    expect(defs.map((d) => `mcp__beluga_dashboard__${d.name}`)).toEqual(DASHBOARD_TOOL_NAMES);
    const call = (name: string, args: unknown) => (defs.find((d) => d.name === name)!.handler as (a: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>)(args, {});
    expect((await call('sentinel_measure', { name: 'revenue', value: '$3,400' })).content[0]!.text).toBe('Noted Revenue = 3,400. The Keep the numbers step keeps it when you’re done.');
    expect(await call('sentinel_measure', { name: 'refunds', value: 'lots' })).toMatchObject({ isError: true });
    s.asked[0]!.answer('Revenue was $3,400 yesterday.');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    expect(s.store.getState().sentinel.metrics![made.id]!.revenue).toMatchObject({ unit: 'currency:USD', points: [{ value: 3400 }] });
    expect(s.sentinels.runGet(run.id).run.steps[1]!.output).toBe('Kept Revenue: $3,400');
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

describe('dashboards', () => {
  it('make, rename, add (checked), change, move and remove tiles; saved in dashboards.json; the first made only once', () => {
    const dir = dirOf();
    let seen = 0;
    const d = new Dashboards(dir, () => 5, () => void seen++, 0);
    const made = d.autoMake([{ sentinelId: 'sn_a', name: 'subscribers', kind: 'number' }, { sentinelId: 'sn_b', name: 'last-jobs', kind: 'rows' }])!;
    expect(made.tiles.map((t) => [t.kind, t.width])).toEqual([
      ['status', 2],
      ['says', 2],
      ['next', 2],
      ['series', 6],
      ['table', 6],
    ]);
    // However many numbers there are, each row of the board is full.
    for (const n of [1, 2, 3, 4, 5, 6, 8, 11]) {
      const tiles = autoTiles(Array.from({ length: n }, (_, i) => ({ sentinelId: 'sn_a', name: `n${i}`, kind: 'number' as const })), () => 't');
      expect(tiles.reduce((sum, t) => sum + t.width, 0) % 6).toBe(0);
    }
    const ops = d.create('Ops');
    expect(() => d.addTile(ops.id, { kind: 'number' })).toThrow(/needs its metric/);
    const a = d.addTile('ops', { kind: 'number', metric: { sentinelId: 'sn_a', metric: 'subscribers' } }).tile;
    const b = d.addTile(ops.id, { kind: 'divider', title: 'Money', width: 1 }, 0).tile;
    expect(b.width).toBe(6);
    // `chart` is what a series tile was called: still taken, as a series.
    const c = d.addTile(ops.id, { kind: 'chart', metric: { sentinelId: 'sn_a', metric: 'subscribers' } }).tile;
    expect(c).toMatchObject({ kind: 'series', chart: 'line', width: 3, metric: { sentinelId: 'sn_a', metric: 'subscribers' } });
    d.updateTile(ops.id, a.id, { width: 2, compare: 'week' });
    expect(d.get(ops.id)!.tiles.find((t) => t.id === a.id)).toMatchObject({ width: 2, compare: 'week' });
    d.updateTile(ops.id, a.id, { compare: null });
    expect(d.get(ops.id)!.tiles.find((t) => t.id === a.id)!.compare).toBeUndefined();
    d.moveTile(ops.id, c.id, 0);
    expect(d.get(ops.id)!.tiles.map((t) => t.id)).toEqual([c.id, b.id, a.id]);
    // Put on a spot (pulled in to fit its 2 columns): it keeps it, and so does every other tile; by index again the board flows.
    d.moveTile(ops.id, a.id, { col: 5, row: 0 });
    expect(d.get(ops.id)!.tiles.find((t) => t.id === a.id)).toMatchObject({ col: 4, row: 0 });
    d.updateTile(ops.id, a.id, { title: 'Subs' });
    expect(d.get(ops.id)!.tiles.find((t) => t.id === a.id)).toMatchObject({ col: 4, row: 0, title: 'Subs' });
    d.moveTile(ops.id, a.id, 2);
    expect(d.get(ops.id)!.tiles.some((t) => t.row !== undefined)).toBe(false);
    d.removeTile(ops.id, b.id);
    d.update(ops.id, { name: 'Operations', compare: 'month' });
    d.flush();
    const saved = JSON.parse(readFileSync(path.join(dir, 'dashboards.json'), 'utf8'));
    expect(saved).toMatchObject({ version: 1, made: true, dashboards: [{ name: 'Everything', auto: true }, { name: 'Operations', compare: 'month' }] });
    d.remove(made.id);
    d.remove(ops.id);
    d.flush();
    const again = new Dashboards(dir, () => 6, () => undefined, 0);
    expect(again.list()).toEqual([]);
    expect(again.autoMake([{ sentinelId: 'sn_a', name: 'subscribers', kind: 'number' }])).toBeUndefined();
    expect(seen).toBeGreaterThan(5);
  });
});

describe('ready dashboards and their pictures', () => {
  it('each uses the ones you have, makes the rest asleep, and every number it names is one they keep', () => {
    const s = setup();
    for (const r of DASHBOARD_RECIPES) {
      const d = s.sentinels.newDashboard(r.name, r.id);
      expect(d.tint).toBe(r.tint);
      expect(d.tiles).toHaveLength(r.tiles.length);
      for (const t of d.tiles) {
        for (const ref of [t.metric, ...(t.metrics ?? [])].flatMap((x) => x ?? [])) {
          const steps = s.sentinels.need(ref.sentinelId).steps.flatMap((st) => (st.kind === 'measure' ? st.metrics.map((m) => m.name) : []));
          expect(steps, `${r.id}: ${ref.metric}`).toContain(ref.metric);
        }
      }
    }
    const { items } = s.store.getState().sentinel;
    expect(items.every((i) => i.paused)).toBe(true);
    expect(new Set(items.map((i) => i.recipe)).size).toBe(items.length);
    expect(() => s.sentinels.newDashboard('X', 'nope')).toThrow('no ready dashboard');
  });

  it('parts: rows counted by what repeats, or added up; days: from Monday, with the bad ones', () => {
    const rows = [{ plan: 'Pro', who: 'a', paid: 20 }, { plan: 'Team', who: 'b', paid: 90 }, { plan: 'Pro', who: 'c', paid: 20 }];
    const s = { metrics: { a: { jobs: { name: 'jobs', label: 'Jobs', kind: 'rows', unit: 'plain', points: [], rows } } }, runs: [{ sentinelId: 'a', state: 'failed', startedAt: new Date(2026, 9, 7, 9).getTime() }, { sentinelId: 'a', state: 'done', startedAt: new Date(2026, 9, 7, 12).getTime() }] } as never;
    const metric = { sentinelId: 'a', metric: 'jobs' };
    expect(tileParts(s, { kind: 'share', metric, by: 'plan' })).toEqual([{ label: 'Pro', value: 2 }, { label: 'Team', value: 1 }]);
    expect(tileParts(s, { kind: 'rank', metric, by: 'plan', of: 'paid' })).toEqual([{ label: 'Team', value: 90 }, { label: 'Pro', value: 40 }]);
    const days = tileDays(s, { sentinelId: 'a' }, new Date(2026, 9, 8, 18).getTime(), 2);
    expect(days).toHaveLength(14);
    expect(new Date(days[0]!.at).getDay()).toBe(1);
    expect(days.filter((d) => d.value)).toEqual([{ at: new Date(2026, 9, 7).getTime(), value: 2, bad: true }]);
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

  it('a deleted sentinel’s numbers go with it; its tiles stay and say gone', async () => {
    const sh = fakeShell(() => ({ exitCode: 0, output: '7' }));
    const s = setup({ shell: sh.shell });
    const made = s.sentinels.create({ name: 'N', trigger: { kind: 'manual' }, steps: [{ kind: 'script', command: 'x', cwd: 'home', timeoutSec: 5 }, { kind: 'measure', from: 'previous', metrics: [] }] });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    s.sentinels.remove(made.id);
    const st = s.store.getState().sentinel;
    expect(st.metrics?.[made.id]).toBeUndefined();
    const tile = st.dashboards![0]!.tiles.find((t) => t.kind === 'series')!;
    expect(tileState(tile, st.items, () => false)).toBe('gone');
  });
});
