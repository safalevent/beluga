import { describe, expect, it } from 'vitest';
import { stepEffort } from '../src/core/sentinel/model.js';
import type { AgentRef } from '../src/protocol.js';
import { fakePlaces, setup, until } from './sentinel-fakes.js';

/** BLG-498: an Ask Your Agent step's effort reaches its run, when its model takes it. */

describe('stepEffort', () => {
  it('a known effort its model takes; none, an unknown word or one the model doesn’t take: Settings’', () => {
    expect(stepEffort({ effort: 'high' }, undefined)).toBe('high');
    expect(stepEffort({ effort: 'high' }, ['low', 'medium', 'high'])).toBe('high');
    expect(stepEffort({ effort: 'max' }, ['low', 'medium', 'high'])).toBeUndefined();
    expect(stepEffort({ effort: 'turbo' }, undefined)).toBeUndefined();
    expect(stepEffort({}, ['high'])).toBeUndefined();
  });
});

describe('a step’s effort in its run', () => {
  it('goes with the step’s agent to the run’s chat, only when its model takes it', async () => {
    const set: Array<[string, AgentRef | undefined, string | undefined]> = [];
    const p = fakePlaces();
    const s = setup({ reply: () => 'ok', places: { ...p.places, setAgent: (id, agent, effort) => void set.push([id, agent, effort]) } });
    s.store.dispatch({ type: 'models', models: [{ value: 'opus', label: 'Opus', description: '', efforts: ['low', 'medium', 'high', 'max'] }, { value: 'haiku', label: 'Haiku', description: '', efforts: ['low'] }] });
    const made = s.sentinels.create({
      name: 'Efforts',
      projectId: 'api',
      steps: [
        { kind: 'claude', name: 'Hard', where: 'project', prompt: 'Think', runtime: 'claude', model: 'opus', effort: 'max' },
        { kind: 'claude', name: 'Quick', where: 'project', prompt: 'Skim', runtime: 'claude', model: 'haiku', effort: 'high' },
        { kind: 'claude', name: 'Default', where: 'project', prompt: 'Sum up', effort: 'medium' },
      ],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(run.id).run.state));
    expect(set).toEqual([
      ['c1', { runtime: 'claude', label: 'Claude', model: 'opus' }, 'max'],
      // Haiku doesn't take high: Settings' effort.
      ['c1', { runtime: 'claude', label: 'Claude', model: 'haiku' }, undefined],
      // Your default agent's model isn't known here: the step's effort goes as it is.
      ['c1', undefined, 'medium'],
    ]);
  });
});
