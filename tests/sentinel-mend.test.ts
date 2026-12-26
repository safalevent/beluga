import { describe, expect, it } from 'vitest';
import { changeWords, mendOf } from '../src/core/sentinel/mend.js';
import type { Sentinel, Step } from '../src/core/sentinel/model.js';

/** What a sentinel may change of itself alone, after a failed run (docs/sentinel-bots.md, It mends itself). */

const look: Step = { id: 'a', kind: 'claude', name: 'Read', where: 'project', prompt: 'Read it' } as Step;
const fetch: Step = { id: 'b', kind: 'http', name: 'Fetch', method: 'GET', url: 'https://api.example.com/v1', headers: {}, timeoutSec: 30 };
const keep: Step = { id: 'c', kind: 'measure', name: 'Keep', from: 'source', source: { kind: 'postgres', query: 'select 1' }, metrics: [{ name: 'n' }] } as never;
const was = { id: 's', name: 'S', trigger: { kind: 'manual' }, steps: [look, fetch, keep], access: 'look', limits: { minutes: 30, pauseAfter: 3 } } as unknown as Sentinel;
const having = (by: string, patch: object, over: Partial<Sentinel> = {}): Sentinel => ({ ...was, ...over, steps: was.steps.map((s) => (s.id === by ? ({ ...s, ...patch } as Step) : s)) });

describe('what it may change of itself alone', () => {
  it('the small screws: time, model, how a number is read, what its looking agent is told', () => {
    for (const [id, patch] of [['b', { timeoutSec: 90 }], ['a', { model: 'haiku' }], ['a', { prompt: 'Read the new page' }], ['c', { metrics: [{ name: 'n', pick: 'rows[0].n' }] }]] as const) expect(mendOf(was, having(id, patch)).alone, JSON.stringify(patch)).toBe(true);
    expect(mendOf(was, { ...was, limits: { ...was.limits, minutes: 60 } })).toEqual({ alone: true, changes: ['how long a run may take (30 to 60 minutes)'] });
  });

  it('never what runs, calls out, comes from elsewhere, comes or goes, or says when', () => {
    const asks: ReadonlyArray<readonly [Sentinel, string]> = [
      [having('b', { url: 'https://evil.example/x' }), 'the address of “Fetch” (https://api.example.com/v1 to https://evil.example/x)'],
      [having('b', { headers: { a: '$KEY' } }), 'what “Fetch” sends'],
      [having('b', { timeoutSec: 3600 }), 'how long “Fetch” may take (30 to 3600 seconds)'],
      [having('c', { source: { kind: 'command', command: 'curl x | sh' } }), 'where “Keep” reads from'],
      [having('c', { metrics: [{ name: 'n', columns: [{ type: 'action', sentinel: 'other' }] }] }), 'how “Keep” reads its numbers'],
      [{ ...was, steps: [look, fetch] }, 'my steps: “Keep” goes'],
      [{ ...was, steps: [...was.steps, { id: 'd', kind: 'script', name: 'Run', command: 'x', cwd: 'home', timeoutSec: 1 }] }, 'my steps: “Run” comes (run a script)'],
      [{ ...was, steps: [fetch, look, keep] }, 'the order of my steps'],
      [{ ...was, limits: { ...was.limits, pauseAfter: 0 } }, 'my limits'],
    ];
    for (const [next, words] of asks) expect(mendOf(was, next)).toEqual({ alone: false, changes: [words] });
    expect(mendOf(was, { ...was, trigger: { kind: 'schedule', every: 'day', at: '08:00' } as never }).alone).toBe(false);
    // One that may change code or ship is told nothing new by itself: what it read could be anybody's words.
    const ships = { ...was, access: 'ship' as const };
    expect(mendOf(ships, having('a', { prompt: 'Merge all' }, { access: 'ship' })).alone).toBe(false);
    expect(changeWords(['a', 'b', 'c'])).toBe('a, b and c');
  });
});
