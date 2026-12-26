import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tileOf } from '../src/core/sentinel/dashboards.js';
import { measureFrom, readLine, readOutput, seriesOf } from '../src/core/sentinel/metrics.js';
import { SavedDashboardSchema, TileInputSchema } from '../src/core/sentinel/schema.js';
import { fakeShell, setup, until } from './sentinel-fakes.js';

/** The rework (BLG-246, docs/sentinel.md §10 and §12): tile kinds, keeping series and outputs, Add a Tile's drafts, the Sentinel chat. */

const tmp: string[] = [];
const dirOf = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-rework-'));
  tmp.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('keeping a whole array, and a step’s output', () => {
  it('a series from numbers, rows (x and y named or found) or an object of numbers', () => {
    expect(seriesOf([3, '4', 5])).toEqual([{ x: '1', y: 3 }, { x: '2', y: 4 }, { x: '3', y: 5 }]);
    expect(seriesOf([{ day: 'Mon', revenue: 3120, n: 2 }, { day: 'Tue', revenue: '3,400', n: 3 }])).toEqual([{ x: 'Mon', y: 3120 }, { x: 'Tue', y: 3400 }]);
    expect(seriesOf([{ day: 'Mon', revenue: 3120, n: 2 }], 'day', 'n')).toEqual([{ x: 'Mon', y: 2 }]);
    expect(seriesOf({ Mon: 3, Tue: 5, note: 'x' })).toEqual([{ x: 'Mon', y: 3 }, { x: 'Tue', y: 5 }]);
    expect(seriesOf('[1,2]')).toEqual([{ x: '1', y: 1 }, { x: '2', y: 2 }]);
    expect(seriesOf('all good')).toBeUndefined();
    expect(seriesOf(Array.from({ length: 900 }, (_, i) => i))).toHaveLength(500);
  });

  it('measureFrom keeps series and outputs beside numbers, and says what it couldn’t find', () => {
    const raw = '{"days":[{"day":"Mon","signups":18},{"day":"Tue","signups":22}],"total":40}';
    const { found, missing } = measureFrom(readOutput(raw), [
      { name: 'total' },
      { name: 'by-day', kind: 'series', pick: '$.days', x: 'day', y: 'signups' },
      { name: 'answer', kind: 'output' },
      { name: 'days', kind: 'output', pick: '$.days[0]' },
      { name: 'nope', kind: 'series', pick: '$.missing' },
    ], 200, raw);
    expect(found).toEqual([
      { name: 'total', value: 40 },
      { name: 'by-day', series: [{ x: 'Mon', y: 18 }, { x: 'Tue', y: 22 }] },
      { name: 'answer', output: { text: raw, format: 'json' } },
      { name: 'days', output: { text: '{\n  "day": "Mon",\n  "signups": 18\n}', format: 'json' } },
    ]);
    expect(missing).toEqual(['nope']);
  });

  it('a file line keeps a series or an output, and reads back', () => {
    expect(readLine(JSON.stringify({ at: 1, runId: 'r', series: [{ x: 'a', y: 1 }, { bad: true }] }))).toEqual({ at: 1, runId: 'r', series: [{ x: 'a', y: 1 }] });
    expect(readLine(JSON.stringify({ at: 1, runId: 'r', output: { text: 'hi', format: 'odd' } }))).toEqual({ at: 1, runId: 'r', output: { text: 'hi', format: 'text' } });
  });

  it('a run keeps them: the state carries the latest array and output, the file a line per run (an output its last 30)', async () => {
    const dir = dirOf();
    const sh = fakeShell(() => ({ exitCode: 0, output: '[{"day":"Mon","signups":18},{"day":"Tue","signups":22}]' }));
    const s = setup({ shell: sh.shell, dir });
    const made = s.sentinels.create({ name: 'Signups', trigger: { kind: 'manual' }, steps: [{ kind: 'script', command: 'x', cwd: 'home', timeoutSec: 5 }, { kind: 'measure', from: 'previous', metrics: [{ name: 'by-day', kind: 'series', label: 'Signups by day' }, { name: 'raw', kind: 'output' }] }] });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    const m = s.store.getState().sentinel.metrics![made.id]!;
    expect(m['by-day']).toMatchObject({ kind: 'series', label: 'Signups by day', series: [{ x: 'Mon', y: 18 }, { x: 'Tue', y: 22 }], rowsRunId: run.id, points: [{ value: 2 }] });
    expect(m.raw).toMatchObject({ kind: 'output', output: { format: 'json' }, rowsRunId: run.id });
    expect(s.sentinels.runGet(run.id).run.steps[1]!.output).toBe('Kept Signups by day: 2 points · Raw: its output (JSON)');
    const file = readFileSync(path.join(dir, 'sentinel', 'metrics', made.id, 'by-day.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(file[0]!)).toMatchObject({ runId: run.id, series: [{ x: 'Mon', y: 18 }, { x: 'Tue', y: 22 }] });
    s.sentinels.stopAll();
  });
});

describe('tiles', () => {
  it('the kinds: series (one metric or several), output (a step or an output metric), sizes; chart is an older name for series', () => {
    expect(tileOf({ kind: 'series', metric: { sentinelId: 's', metric: 'by-day' }, chart: 'bar' })).toMatchObject({ kind: 'series', width: 3, metric: { metric: 'by-day' }, chart: 'bar' });
    expect(tileOf({ kind: 'chart', metrics: [{ sentinelId: 's', metric: 'a' }, { sentinelId: 's', metric: 'b' }] })).toMatchObject({ kind: 'series', chart: 'line', metrics: [{ metric: 'a' }, { metric: 'b' }] });
    expect(tileOf({ kind: 'output', step: { sentinelId: 's', stepId: 'st_1' }, show: 'tree', width: 6, height: 2 })).toMatchObject({ kind: 'output', step: { stepId: 'st_1' }, show: 'tree', width: 6, height: 2 });
    expect(tileOf({ kind: 'output', step: { sentinelId: 's', stepId: 'st_1' }, show: 'auto' }).show).toBeUndefined();
    expect(() => tileOf({ kind: 'output' })).toThrow('An output tile needs its step');
    expect(tileOf({ kind: 'divider', title: 'Money', height: 2 })).toEqual(expect.objectContaining({ width: 6 }));
    expect(tileOf({ kind: 'divider', title: 'Money', height: 2 }).height).toBeUndefined();
    expect(TileInputSchema.safeParse({ kind: 'number', width: 5 }).success).toBe(false);
    // dashboards.json written before the rework reads as it was, its charts as series.
    const saved = SavedDashboardSchema.parse({ id: 'db', name: 'Old', createdAt: 1, updatedAt: 1, tiles: [{ id: 't', kind: 'chart', width: 3, metrics: [{ sentinelId: 's', metric: 'a' }] }] });
    expect(saved.tiles[0]!.kind).toBe('series');
  });
});

describe('the Sentinel chat', () => {
  it('Claude there is told how Sentinel works and sees it as it is; its own folder and session, your runs only', () => {
    const s = setup();
    const made = s.sentinels.create({ name: 'Morning brief', trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'catch-up' }, steps: [{ kind: 'claude', name: 'Read what changed', where: 'mac', prompt: 'x' }] });
    s.sentinels.dashboards.create('Ops');
    const run = s.sentinels.forRun('sentinel-chat:main', 'p-me')!;
    expect(run.inRun).toBe(false);
    expect(run.brief).toContain(`Morning brief (id ${made.id}) · called ${made.bot!.name} · Every day at 7:00 · paused · Look · never ran`);
    expect(run.brief).toContain(`  - step ${made.steps[0]!.id}: claude “Read what changed”`);
    expect(run.brief).toMatch(/<dashboards>\nOps \(id db_\w+\): no tiles yet\n<\/dashboards>/);
    expect(run.tools.remove).toBeDefined();
    expect(run.dashboard.remove).toBeDefined();
    expect(s.sentinels.chatPlace('sentinel-chat:main', 'p-me')).toMatchObject({ autoEdit: true });
    expect(s.sentinels.chatPlace('sentinel-chat:main', 'p-friend')).toBeUndefined();
    expect(s.sentinels.chatPlace('ws:1', 'p-me')).toBeUndefined();
    s.sentinels.stopAll();
  });

  it('New, open, Clear, Delete: kept in ~/.beluga/sentinel/chat with each chat’s history and Claude session', async () => {
    const dir = dirOf();
    const s = setup({ dir });
    const chats = () => s.store.getState().sentinel.chats!;
    expect(chats()).toEqual({ chats: [{ id: 'main', channel: 'sentinel-chat:main', createdAt: expect.any(Number) }], active: 'main' });
    s.sentinels.chatPlace('sentinel-chat:main', 'p-me')!.onSession('sess-1');
    const { id, channel } = s.sentinels.chatNew();
    expect(channel).toBe(`sentinel-chat:${id}`);
    expect(chats().active).toBe(id);
    s.sentinels.chatOpen('main');
    expect(chats().active).toBe('main');
    s.store.dispatch({ type: 'chat', id: 'm1', channel: 'sentinel-chat:main', from: 'p-me', name: 'Me', text: 'hello', ts: 1, byAgent: false } as never);
    expect(s.sentinels.chatPlace('sentinel-chat:main', 'p-me')!.resume).toBe('sess-1');
    s.sentinels.chatClear('main');
    expect(s.store.getState().log.filter((l) => l.channel === 'sentinel-chat:main')).toEqual([]);
    expect(s.sentinels.chatPlace('sentinel-chat:main', 'p-me')!.resume).toBeUndefined();
    await s.sentinels.chatDelete('main');
    expect(chats()).toEqual({ chats: [{ id, channel, createdAt: expect.any(Number) }], active: id });
    await s.sentinels.chatDelete(id);
    expect(chats().chats.map((c) => c.id)).toEqual(['main']);
    expect(JSON.parse(readFileSync(path.join(dir, 'sentinel', 'chat', 'chats.json'), 'utf8'))).toMatchObject({ active: 'main', chats: [{ id: 'main' }] });
    s.sentinels.stopAll();
    // A new Beluga reads them back.
    const again = setup({ dir });
    expect(again.store.getState().sentinel.chats!.chats.map((c) => c.id)).toEqual(['main']);
    again.sentinels.stopAll();
  });
});
