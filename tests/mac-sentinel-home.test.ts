import { describe, expect, it } from 'vitest';
import { MAC_SCOPE, needsOf } from '../packages/mac/src/sentinel/sentinel-model.js';

import { CLAUDE_CHANGED, NO_SENTINEL, type RunSummary, type Sentinel, type SentinelState } from '../src/core/sentinel/model.js';

/** Sentinel as one page (BLG-300): what needs you, the dot strip, the project dropdown, what came back, starting points, the board's sizes and looks. */

const at = (h: number, m = 0): number => new Date(2026, 9, 28, h, m).getTime();

const sentinel = (over: Partial<Sentinel> & Pick<Sentinel, 'id' | 'name'>): Sentinel => ({
  icon: 'calendar',
  trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'catch-up' },
  steps: [],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  notify: 'mac',
  paused: false,
  failures: 0,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const run = (over: Partial<RunSummary> & Pick<RunSummary, 'id' | 'sentinelId'>): RunSummary => ({
  by: 'schedule',
  trigger: { kind: 'schedule', summary: 'Every day at 7:00' },
  state: 'done',
  startedAt: at(7),
  endedAt: at(7, 2),
  headline: '3 commits landed',
  steps: [],
  tasks: [],
  ...over,
});

const brief = sentinel({ id: 'sn_brief', name: 'Morning brief', projectId: 'api', steps: [{ id: 'a', kind: 'claude', name: 'Read what changed', prompt: 'Brief', where: 'project' }, { id: 'b', kind: 'notify', name: 'Tell me', phone: true }] });
const fix = sentinel({ id: 'sn_fix', name: 'Fix what broke', projectId: 'api', trigger: { kind: 'manual' } });
const nightly = sentinel({ id: 'sn_night', name: 'Nightly tests', projectId: 'api', paused: true, pausedWhy: 'Paused after 3 failures in a row', failures: 3 });
const changed = sentinel({ id: 'sn_changed', name: 'Deploy watch', projectId: 'landing', paused: true, pausedWhy: CLAUDE_CHANGED });
const draft = sentinel({ id: 'sn_draft', name: 'Open pull requests', paused: true, steps: brief.steps });
const uptime = sentinel({ id: 'sn_up', name: 'Uptime', projectId: 'landing' });

const runs: RunSummary[] = [
  run({ id: 'r1', sentinelId: 'sn_brief', startedAt: at(7), endedAt: at(7, 2) }),
  run({ id: 'r0', sentinelId: 'sn_brief', startedAt: at(6), endedAt: at(6, 1), state: 'failed', headline: 'CI was down' }),
  run({ id: 'r2', sentinelId: 'sn_fix', state: 'needs-you', startedAt: at(9), endedAt: undefined, pr: { number: 52, url: 'u' }, headline: 'Merge the fix for #48?' }),
  run({ id: 'r3', sentinelId: 'sn_night', state: 'failed', startedAt: at(2), headline: 'exit 1' }),
  run({ id: 'r4', sentinelId: 'sn_up', startedAt: at(11), endedAt: at(11, 1), headline: 'Back after 17 minutes' }),
];

const state = (over: Partial<SentinelState> = {}): SentinelState => ({ ...NO_SENTINEL, enabled: true, items: [brief, fix, nightly, changed, draft, uptime], runs, troubles: { sn_up: 'Sign in to GitHub first' }, ...over });

describe('Sentinel as one page', () => {
  it('what needs you: a merge, then Claude’s change, failures, a trigger that can’t watch, then drafts', () => {
    const needs = needsOf(state());
    expect(needs.map((x) => [x.kind, x.sentinel.id])).toEqual([
      ['merge', 'sn_fix'],
      ['failing', 'sn_night'],
      ['changed', 'sn_changed'],
      ['trouble', 'sn_up'],
      ['draft', 'sn_draft'],
    ]);
    // One project's: only its own.
    expect(needsOf(state(), 'landing').map((x) => x.sentinel.id)).toEqual(['sn_changed', 'sn_up']);
    expect(needsOf(state(), MAC_SCOPE).map((x) => x.sentinel.id)).toEqual(['sn_draft']);
    // One that is still being told what to do has nothing to turn on yet.
    expect(needsOf(state({ items: [{ ...draft, steps: [] }] }))).toEqual([]);
  });
});
