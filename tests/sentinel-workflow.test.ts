import { describe, expect, it } from 'vitest';
import { parseGraph } from '../src/shared/graph-spec.js';
import type { Dashboard } from '../src/core/sentinel/dashboard-model.js';
import type { Sentinel } from '../src/core/sentinel/model.js';
import { RECIPES } from '../src/core/sentinel/recipes.js';
import { sentinelGraph } from '../src/core/sentinel/workflow.js';

/** BLG-352: a sentinel's workflow as a graph: what starts it, its steps, where results land, what runs after. */

const base = { icon: 'graph', access: 'work', limits: { minutes: 30, pauseAfter: 3 }, notify: 'phone', paused: false, failures: 0, createdAt: 1, updatedAt: 1 } as const;

const chain: Sentinel = {
  ...base,
  id: 'sn_a',
  name: 'Fetch, analyse, send',
  trigger: { kind: 'schedule', every: 'day', at: '08:00', missed: 'catch-up' },
  steps: [
    { id: 'st1', name: 'Fetch the data', kind: 'script', command: '', code: 'print(1)', language: 'python', cwd: 'project', timeoutSec: 120 },
    { id: 'st2', name: 'Analyse it', kind: 'claude', prompt: 'Analyse {{previous}}', where: 'worktree' },
    { id: 'st3', name: 'Send it', kind: 'http', method: 'POST', url: '$RESULTS_URL', headers: { Authorization: 'Bearer $KEY' }, body: '{"r": "{{previous}}"}', timeoutSec: 30 },
    { id: 'st4', name: 'Keep it', kind: 'measure', from: 'previous', metrics: [{ name: 'answer', kind: 'rows', columns: [{ key: 'retry', type: 'action', sentinel: 'sn_c', button: 'Retry' }] }] },
    { id: 'st5', name: 'Tell me', kind: 'notify', phone: true },
  ],
};
const after: Sentinel = { ...base, id: 'sn_b', name: 'When it fails', trigger: { kind: 'after', sentinelId: 'sn_a', on: 'failure' }, steps: [{ id: 'x', name: 'Fix', kind: 'notify', phone: false }] };
const retry: Sentinel = { ...base, id: 'sn_c', name: 'Retry one', trigger: { kind: 'manual' }, steps: [] };
const board: Dashboard = { id: 'db1', name: 'Ops', compare: 'previous', tiles: [{ id: 't1', kind: 'table', width: 3, metric: { sentinelId: 'sn_a', metric: 'answer' } }], createdAt: 1, updatedAt: 1 };

describe('a sentinel as a graph', () => {
  const g = sentinelGraph(chain, { items: [chain, after, retry], dashboards: [board] });

  it('never shows a header’s value, only its name', () => {
    const card = g.nodes.find((n) => n.id === 'step:st3')?.details ?? '';
    expect(card).toContain('Authorization');
    expect(card).not.toContain('Bearer');
  });

  it('draws every recipe', () => {
    for (const r of RECIPES) {
      const s = { ...base, id: r.id, name: r.sentinel.name, trigger: r.sentinel.trigger ?? { kind: 'manual' }, steps: (r.sentinel.steps ?? []).map((st, i) => ({ ...st, id: `s${i}`, name: st.name ?? `Step ${i + 1}` })) } as unknown as Sentinel;
      expect(parseGraph(JSON.stringify(sentinelGraph(s))).ok).toBe(true);
    }
  });
});
