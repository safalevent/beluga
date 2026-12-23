import { describe, expect, it } from 'vitest';
import type { ModelChoice, SentinelDraft } from '../src/core/sentinel/model.js';
import { brief, fakePlaces, setup, until } from './sentinel-fakes.js';

/** Models and fallbacks (docs/sentinel.md §1): which model does a step, and what happens when none can. */

const step = (name: string, first: ModelChoice, ...fallbacks: ModelChoice[]) => ({ kind: 'claude' as const, name, where: 'project' as const, prompt: `Do ${name}`, ...first, fallbacks });
const draft = (...steps: SentinelDraft['steps'] & object): SentinelDraft => ({ ...brief, steps });
/** Every model there is; the ones in `down` can't run. */
const ready = (down: ReadonlySet<string>) => async (_s: unknown, c: ModelChoice) => ({
  label: c.model ?? 'default',
  agent: { runtime: c.runtime ?? 'claude', label: 'x', ...(c.model ? { model: c.model } : {}) },
  ...(down.has(c.model ?? '') ? { why: `${c.model} isn’t running` } : {}),
});

describe('a step’s models', () => {
  it('each step uses its own; one that’s down gives way to the next, and the run says so', async () => {
    const used: Array<string | undefined> = [];
    const places = { ...fakePlaces().places, setAgent: (_id: string, a: { model?: string } | undefined) => void used.push(a?.model) };
    const s = setup({ reply: () => 'All good', ready: ready(new Set(['qwen'])), places });
    const made = s.sentinels.create(draft(step('look', { runtime: 'local', model: 'qwen' }, { runtime: 'local', model: 'gemma' }), step('write', { runtime: 'claude', model: 'opus' })));
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    expect(used).toEqual(['gemma', 'opus']);
    expect(s.sentinels.runGet(run.id).run.steps).toMatchObject([{ ranWith: 'gemma', tried: [{ label: 'qwen', why: 'qwen isn’t running' }] }, { ranWith: 'opus' }]);
  });

  it('a model that goes away in the middle hands over; the next one is told what happened', async () => {
    const s = setup({ ready: ready(new Set()) });
    const run = s.sentinels.start(s.sentinels.create(draft(step('look', { model: 'opus' }, { model: 'gemma' }))).id, 'you');
    await until(() => s.asked.length === 1);
    s.asked[0]!.fail('API Error: 529 Overloaded');
    await until(() => s.asked.length === 2);
    expect(s.asked[1]!.prompt).toContain('opus started this step');
    s.asked[1]!.answer('Done');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
  });

  it('an agent that failed at the work itself is not tried again on another model', async () => {
    const s = setup({ ready: ready(new Set()) });
    const run = s.sentinels.start(s.sentinels.create(draft(step('look', { model: 'opus' }, { model: 'gemma' }))).id, 'you');
    await until(() => s.asked.length === 1);
    s.asked[0]!.fail('It needed an approval');
    await until(() => s.sentinels.runGet(run.id).run.state === 'failed');
    expect(s.asked).toHaveLength(1);
  });

  it('with every model down it says why for each, tries again later, and never pauses for it', async () => {
    let now = new Date(2026, 11, 6, 9, 0).getTime();
    const s = setup({ now: () => now, ready: ready(new Set(['qwen', 'gemma'])) });
    const made = s.sentinels.create({ ...draft(step('look', { model: 'qwen' }, { model: 'gemma' })), limits: { pauseAfter: 1 } });
    s.sentinels.pause(made.id, false);
    for (let i = 0; i < 4; i++) {
      if (i) s.sentinels.tick();
      else s.sentinels.start(made.id, 'schedule');
      await until(() => s.sentinels.runsOf(made.id).length === i + 1 && s.sentinels.runsOf(made.id)[0]!.state === 'failed');
      now += 46 * 60_000;
    }
    const last = s.sentinels.runsOf(made.id)[0]!;
    expect(last.why).toContain('qwen isn’t running');
    expect(last.why).toContain('gemma isn’t running');
    // The last try is told once; the sentinel stays on.
    expect(s.notices).toHaveLength(1);
    expect(s.sentinels.need(made.id)).toMatchObject({ paused: false, failures: 0 });
  });
});
