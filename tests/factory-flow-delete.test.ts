import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { demoFactory } from '../src/machines/demo.js';
import { OptimisticActions } from '../packages/mac/src/factory/item/optimistic.js';

/**
 * Every factory action shows at once (BLG-1676): the one helper applies it, marks it pending, and
 * takes it back with the factory's reason when refused, too late, or the link dropped. A Delete or
 * Archive on the factory reaches the other member's view through the push.
 */

/** A helper whose timers run when the test says. */
function helper() {
  const errors: string[] = [];
  const timers: Array<() => void> = [];
  const actions = new OptimisticActions({ onError: (t) => void errors.push(t), setTimer: (fn) => void timers.push(fn) });
  return { actions, errors, fire: () => timers.splice(0).forEach((fn) => fn()) };
}

const view = (): FactoryView => demoFactory(0);
const first = (v: FactoryView) => v.items.find((i) => i.item.kind === 'worktree' || i.item.kind === 'chat')!;

describe('the optimistic helper', () => {
  it('drops a row at once, and keeps it gone once the factory’s view agrees', async () => {
    const { actions } = helper();
    const v = view();
    const id = first(v).item.id;
    let answer!: (x: unknown) => void;
    const done = actions.run(v.id, { kind: 'drop', id }, () => new Promise((r) => (answer = r)));
    // The same frame: before any answer.
    expect(actions.overlay([v])[0]!.items.some((i) => i.item.id === id)).toBe(false);
    expect(actions.pending(v.id, id)).toBe(true);
    answer(true);
    await done;
    actions.heard([{ ...v, items: v.items.filter((i) => i.item.id !== id) }]);
    expect(actions.all()).toEqual([]);
  });

  it('puts the row back and says why when the factory refuses (someone else’s item)', async () => {
    const { actions, errors } = helper();
    const v = view();
    const id = first(v).item.id;
    const result = await actions.run(v.id, { kind: 'drop', id }, () => Promise.reject(new Error('That’s another member’s: only they or an admin can do that.')));
    expect(result).toBeUndefined();
    expect(actions.overlay([v])[0]!.items.some((i) => i.item.id === id)).toBe(true);
    expect(errors).toEqual(['That’s another member’s: only they or an admin can do that.']);
  });

  it('takes a change back when the factory doesn’t answer in time, or the link drops', async () => {
    const { actions, errors, fire } = helper();
    const v = view();
    const item = first(v);
    const other = item.owned.access === 'private' ? 'open' : 'private';
    const late = actions.run(v.id, { kind: 'access', id: item.item.id, access: other }, () => new Promise(() => undefined));
    expect(actions.overlay([v])[0]!.items.find((i) => i.item.id === item.item.id)!.owned.access).toBe(other);
    fire();
    expect(await late).toBeUndefined();
    expect(actions.overlay([v])[0]!.items.find((i) => i.item.id === item.item.id)!.owned.access).toBe(item.owned.access);
    expect(errors[0]).toMatch(/didn’t answer in time/);
    // A dropped link fails the call: back as it was, with why.
    await actions.run(v.id, { kind: 'stop', id: item.item.id }, () => Promise.reject(new Error('The factory closed the link')));
    expect(errors[1]).toBe('The factory closed the link');
    expect(actions.all()).toEqual([]);
  });
});

