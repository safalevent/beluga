import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyStats, loadStats, snapshotOf } from '../src/core/stats/file.js';
import { fromHistory, observeWorkspaces } from '../src/core/stats/tally.js';
import { parseArgs } from '../src/ipc/api.js';
import { dailySeries, rangeStart, shiftDay, statDay, streaks, totalsBy, totalsOf } from '../src/shared/stats.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** Your stats (BLG-755): counted live, backfilled from records, histories and GitHub, summed by project and agent. */

const ROOT = '/code/app';
const NOW = new Date(2026, 10, 7, 15).getTime();
const DAY = 86_400_000;
const SELF = 'me';

const ws = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: ROOT, name: id, path: `/wt/${id}`, kind: 'worktree', branch: `beluga/${id}`, createdAt: NOW - 3 * DAY, external: false, ...more });
const project = (workspaces: Workspace[]): Project => ({ id: 'p1', name: 'app', root: ROOT, base: 'origin/main', workspaces });
const agentOf = (w: Pick<Workspace, 'agent'>): string => w.agent?.runtime ?? 'claude';
const usage = (input: number, cost: number, days?: Record<string, { tokens: number; cost: number }>) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, cost, runs: 1, ...(days ? { days } : {}) });

describe('observing workspaces', () => {
  it('backfills worktrees, chats, archives and tokens from the records, on their own days', () => {
    const made = NOW - 3 * DAY;
    const twoDaysAgo = statDay(NOW - 2 * DAY);
    const list = [
      ws('a', { usage: usage(1000, 1, { [twoDaysAgo]: { tokens: 600, cost: 0.6 } }) }),
      ws('b', { archived: true, archive: { freedBytes: 0, keptBytes: 0, remake: [], at: NOW - DAY }, agent: { runtime: 'codex', label: 'Codex' } }),
      ws('c', { kind: 'chat', branch: undefined }),
      ws('other-tool', { external: true }),
    ];
    const file = observeWorkspaces(emptyStats(NOW), [project(list)], agentOf, NOW);
    const all = totalsOf(snapshotOf(file, false), '');
    expect(all).toMatchObject({ worktrees: 2, chats: 1, archived: 1, tokens: 1000, cost: 1 });
    // 600 on the day they were spent, the other 400 on the day it was made.
    expect(file.days[twoDaysAgo]![ROOT]!.claude!.tokens).toBe(600);
    expect(file.days[statDay(made)]![ROOT]!.claude!.tokens).toBe(400);
    expect(totalsBy(snapshotOf(file, false), 'agent', '').get('codex')).toMatchObject({ worktrees: 1, archived: 1 });
  });
});

describe('reading the stats', () => {
  it('sums ranges, days and streaks', () => {
    let file = emptyStats(NOW);
    for (const ago of [0, 1, 2, 5, 6]) file = fromHistory(file, [{ id: String(ago), type: 'chat', channel: 'ws:a', from: SELF, name: 'Me', text: 'x', ts: NOW - ago * DAY, byAgent: false }], SELF, ROOT, 'claude', NOW + 1);
    const snap = snapshotOf(file, false);
    expect(totalsOf(snap, rangeStart('week', NOW)).prompts).toBe(5);
    expect(totalsOf(snap, rangeStart('week', NOW), shiftDay(statDay(NOW), -2)).prompts).toBe(2);
    expect(dailySeries(snap, 'prompts', NOW, 3).map((d) => d.value)).toEqual([1, 1, 1]);
    expect(streaks(snap, NOW)).toEqual({ current: 3, longest: 3 });
    expect(snap.since).toBeLessThanOrEqual(NOW - 6 * DAY);
  });

  it('keeps what still reads when one value in stats.json is bad, and a copy of the file as it was', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'stats-'));
    const file = path.join(dir, 'stats.json');
    const day = statDay(NOW - DAY);
    const pr = { project: ROOT, agent: 'claude', number: 4, opened: NOW - DAY, merged: NOW, added: 9, removed: 1 };
    const broken = {
      ...emptyStats(NOW - 9 * DAY),
      history: true,
      days: { [day]: { [ROOT]: { claude: { prompts: 3 }, codex: { prompts: -1 } } } },
      prs: { [`${ROOT}#4`]: pr, [`${ROOT}#5`]: { ...pr, number: 5, added: null } },
    };
    writeFileSync(file, JSON.stringify(broken));
    const loaded = loadStats(file, NOW);
    expect(loaded.startedAt).toBe(NOW - 9 * DAY);
    expect(loaded.history).toBe(true);
    expect(loaded.days[day]![ROOT]).toEqual({ claude: { prompts: 3 } });
    expect(Object.keys(loaded.prs)).toEqual([`${ROOT}#4`]);
    expect(readdirSync(dir).some((f) => f.startsWith('stats.json.unreadable-'))).toBe(true);
    // Not JSON at all: started over, the file kept beside it.
    writeFileSync(file, '{ not json');
    expect(loadStats(file, NOW + 1).days).toEqual({});
    expect(readdirSync(dir).filter((f) => f.startsWith('stats.json.unreadable-'))).toHaveLength(2);
  });
});

describe('the API', () => {
  it('takes only a length or a time from the Mac', () => {
    expect(() => parseArgs('stats.note', [{ kind: 'paste', chars: 12, channel: 'ws:a' }])).not.toThrow();
    expect(() => parseArgs('stats.note', [{ kind: 'paste', chars: 12, text: 'secret' }])).toThrow();
    expect(() => parseArgs('stats.note', [{ kind: 'dictation', ms: 0 }])).toThrow();
  });
});
