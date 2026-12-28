import { describe, expect, it, vi } from 'vitest';
import { attachFactoryExtension, keepRunsWith } from '../src/factory/host.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import { chosenChoice, runsWithChoices } from '../packages/mac/src/factory/item/runs-with-model.js';

/**
 * Factory items finished (BLG-1572): owner-only actions ask the daemon's own rule, a knock reaches its
 * owner as a NeedsYou item, the Runs With pick is kept with the work, and board tasks get Claim.
 */

const { you, theo, mia } = DEMO_FACTORY_PEOPLE;

describe('Runs With travels with the work', () => {
  it('keeps a start’s pick on the factory, checked, and nothing off a factory', () => {
    const session = {};
    const kept = vi.fn();
    keepRunsWith(session, 'wt-0123456789ab', { kind: 'mine', agent: 'claude' });
    attachFactoryExtension(session, { handles: () => false, call: () => undefined, view: (v) => v, keepRunsWith: kept });
    keepRunsWith(session, 'wt-0123456789ab', { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' });
    keepRunsWith(session, undefined, { kind: 'mine', agent: 'claude' });
    keepRunsWith(session, 'sentinel:s1', undefined);
    expect(kept).toHaveBeenCalledTimes(1);
    expect(kept).toHaveBeenCalledWith('wt-0123456789ab', { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' });
    expect(() => keepRunsWith(session, 'wt-0123456789ab', { kind: 'someone-else' })).toThrow();
  });

  it('sends the kept pick, or the default when it can’t run there, and never the factory’s GitHub', () => {
    const view = demoFactory(0);
    const choices = runsWithChoices({ ...view, runners: [...view.runners, { id: 'github', kind: 'github', label: 'The factory’s GitHub' }] });
    expect(choices.some((c) => c.key.includes('github'))).toBe(false);
    expect(chosenChoice(choices, 'factory:runner-claude')?.runsWith).toEqual({ kind: 'factory', id: 'runner-claude' });
    // One that can't run now stays the pick: never your own Claude instead, which you didn't pick.
    expect(chosenChoice(choices, 'mine:codex')?.runsWith).toEqual({ kind: 'mine', agent: 'codex' });
    expect(chosenChoice(choices, 'local:http://127.0.0.1:11434:gone:7b')?.runsWith).toEqual({ kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'gone:7b' });
    expect(chosenChoice(choices, null)?.runsWith).toEqual({ kind: 'mine', agent: 'claude' });
  });
});
