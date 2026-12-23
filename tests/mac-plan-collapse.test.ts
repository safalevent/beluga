import { describe, expect, it } from 'vitest';
import { LIST, collapse, columnsOf, stay, taskSteps } from '../packages/mac/src/plans/plan-collapse.js';

const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, blockedBy: i ? [`t${i - 1}`] : [] }));
const task = (id: string, state: string, more: { queued?: boolean; forYou?: boolean } = {}) => ({ id, state: state as 'ready', forYou: false, ...more });

describe('a long milestone at work, collapsed', () => {
  it('counts steps inside the milestone, and survives tasks that wait on each other', () => {
    expect([...taskSteps([{ id: 'c', blockedBy: ['b', 'elsewhere'] }, { id: 'a', blockedBy: ['elsewhere'] }, { id: 'b', blockedBy: ['a'] }])]).toEqual([['c', 2], ['a', 0], ['b', 1]]);
    expect(taskSteps([{ id: 'a', blockedBy: ['b'] }, { id: 'b', blockedBy: ['a'] }]).size).toBe(2);
  });

  it('never makes a row of a task that waits for you, and never leaves Now empty while work is left', () => {
    const steps = taskSteps(chain(6));
    const tasks = [task('t0', 'done'), task('t1', 'asking'), task('t2', 'stalled'), task('t3', 'ready', { queued: true, forYou: true }), task('t4', 'ready', { queued: true }), task('t5', 'blocked')];
    expect(columnsOf(tasks, steps)).toEqual({ done: ['t0'], now: ['t1', 't2', 't3'], next: ['t4', 't5'] });
    expect(columnsOf([task('t0', 'done'), task('t1', 'ready', { queued: true }), task('t2', 'blocked')], steps)).toEqual({ done: ['t0'], now: ['t1'], next: ['t2'] });
  });

  it('is as wide for forty steps as for five, with every row inside its list', () => {
    const laid = (n: number, open = {}) => {
      const tasks = chain(n);
      const steps = taskSteps(tasks);
      const half = Math.floor(n / 2);
      return collapse(tasks, columnsOf(tasks.map((t, i) => task(t.id, i < half ? 'done' : i === half ? 'running' : 'blocked')), steps), steps, 252, open);
    };
    expect(laid(40).size.width).toBe(laid(5).size.width);
    for (const at of [laid(40), laid(40, { done: true, next: true })])
      for (const col of at.columns.filter((c) => c.kind !== 'now')) {
        const rows = [...at.spots.values()].filter((s) => s.form === 'row' && s.x === col.box.x + LIST.inset);
        const seen = rows.filter((r) => !r.tucked).sort((a, b) => a.y - b.y);
        expect(rows.length).toBe(col.count);
        expect(seen.length + (col.more?.hidden ?? 0)).toBe(col.count);
        seen.forEach((r, i) => i && expect(r.y).toBe(seen[i - 1]!.y + seen[i - 1]!.height));
        for (const r of rows) expect(r.y >= col.box.y && r.y + r.height <= col.box.y + col.box.height).toBe(true);
      }
  });

  it('holds what you look at still, its left side in view when it opens', () => {
    const small = { x: 600, y: 50, width: 605, height: 400 };
    const wide = { x: 24, y: 90, width: 1872, height: 430 };
    // Room for it: its middle and top stay.
    expect(stay(small, wide, { x: 900, zoom: 1 })).toEqual({ x: 600 + 302.5 - 936 - 24, y: -40 });
    // No room: from its left side.
    expect(stay(small, wide, { x: 0, zoom: 1 }).x).toBe(0);
  });
});
