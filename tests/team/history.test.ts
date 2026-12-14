import { describe, expect, it } from 'vitest';
import type { Activity } from '../../src/core/board/model.js';
import { merge } from '../../src/core/team/crdt.js';
import { createdLine, derived, shared } from '../../src/core/team/history.js';

const line = (id: string, text: string, kind: Activity['kind'] = 'status', by: Activity['by'] = { kind: 'beluga' }): Activity => ({ id, at: 1, by, kind, text });

describe('which history lines travel (BLG-1306)', () => {
  it('keeps the moves every Mac makes for itself, and "created", at home', () => {
    expect(derived(line('a', 'all 3 sub-tasks are in review or done: moved this from In Progress to In Review'))).toBe(true);
    expect(derived(line('a', 'a sub-task is open again: moved this from In Review to In Progress'))).toBe(true);
    expect(derived(line('a', 'its sub-task is done: moved this from In Review to Done'))).toBe(true);
    expect(derived(line('a', 'done with its parent BLG-12: moved this from In Review to Done'))).toBe(true);
    expect(shared(line('a', 'created this task', 'created', { kind: 'person', id: 'p', name: 'Ata' }))).toBe(false);
  });

  it('sends what someone did, and Beluga moves that happen on one Mac only', () => {
    const ata = { kind: 'person', id: 'p', name: 'Ata' } as const;
    expect(shared(line('a', 'moved this from Ready to In Progress', 'status', ata))).toBe(true);
    // A person writing the same words isn't Beluga following sub-tasks.
    expect(shared(line('a', 'a sub-task is open again: moved this from In Review to In Progress', 'status', ata))).toBe(true);
    expect(shared(line('a', 'moved this from In Review to Merged into Plan'))).toBe(true);
    expect(shared(line('a', 'note', 'comment', ata))).toBe(true);
  });

  it('a merge drops the lines an older Mac still sends, and the ones kept from before', () => {
    const old = { id: 't', fields: {}, acts: [line('x', 'all 2 sub-tasks are done: moved this from In Review to Done'), line('y', 'renamed this', 'title')] };
    const { task, added } = merge(old, { id: 't', fields: {}, acts: [line('z', 'a sub-task is under way: moved this from Ready to In Progress'), line('c', 'created this task', 'created')] });
    expect(added).toEqual([]);
    expect(task.acts.map((a) => a.id)).toEqual(['y']);
  });

  it('writes "created" from born, the same on every Mac', () => {
    const born = { at: 5, by: { kind: 'person', id: 'p', name: 'Ata' } as const, origin: 'plan' as const };
    expect(createdLine('i_1', born)).toEqual({ id: 'a_born_i_1', at: 5, by: born.by, kind: 'created', text: 'created this task from a plan' });
    expect(createdLine('i_1', { ...born, origin: 'github' }, { number: 7 } as never).text).toBe('made this task from GitHub issue #7');
  });
});
