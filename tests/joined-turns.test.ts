import { describe, expect, it } from 'vitest';
import type { LogItem } from '../src/core/store.js';
import type { StepSummary } from '../src/shared/steps.js';
import { NOTICE_ID, goesOnLine, joinMovedTurns, makingLine, movedAnswer, workingLine } from '../src/shared/joined-turns.js';
import { stepsOfRuns, withNotes } from '../packages/mac/src/chat/steps/joined-steps.js';

/** A request that moves into a worktree runs as two turns and is drawn as one. */

type Agent = Extract<LogItem, { type: 'agent' }>;
const chat = (id: string, ts: number): LogItem => ({ id, type: 'chat', channel: 'ws:1', from: 'me', name: 'me', text: id, ts, byAgent: false });
const line = (id: string, ts: number, text: string): LogItem => ({ id, type: 'system', channel: 'ws:1', text, ts, level: 'info' });
const run = (id: string, ts: number, more: Partial<Agent> = {}): Agent => ({ id, type: 'agent', channel: 'ws:1', requestId: `r-${id}`, owner: 'me', ownerName: 'me', requesterName: 'me', status: 'started', text: '', steps: [], subagents: [], ts, ...more });
const moved = (id: string, ts: number, endTs: number): Agent => run(id, ts, { status: 'done', endTs, steps: ['Read a.ts', 'work_in_project'], text: movedAnswer(['fix']) });
const handOff = (to: string, ts: number): LogItem => line(`${NOTICE_ID}r-${to}`, ts, goesOnLine('app', 'Fix: all of it'));
const move = (ts: number, first = true): LogItem[] => [line(`m${ts}`, ts, makingLine('app')), line(`w${ts}`, ts + 1, workingLine('app', first, 'branch fix'))];

const ids = (items: readonly LogItem[]) => joinMovedTurns(items).map((l) => l.id);

describe('joinMovedTurns', () => {
  it('draws the runs of one request, and the lines between them, as one card that ends as the last run does', () => {
    const items = [chat('ask', 1), moved('a', 2, 10), ...move(4), handOff('b', 11), run('b', 12, { steps: ['Edit a.ts'], status: 'done', endTs: 30, text: 'Fixed.' })];
    const [, card, ...rest] = joinMovedTurns(items) as [LogItem, Agent];
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ id: 'a', ts: 2, endTs: 30, status: 'done', text: 'Fixed.', steps: ['Read a.ts', 'work_in_project', 'Edit a.ts'] });
    expect(card.remarks).toBeUndefined();
    expect(card.joined?.notes.map((n) => n.ts)).toEqual([5, 11]);
    // The same card while nothing in it changed.
    expect(joinMovedTurns([...items])[1]).toBe(card);
  });

  it('a second worktree goes on in the same card, but an answer is never taken into another run', () => {
    const second = [moved('b', 12, 20), ...move(14, false), handOff('c', 21), run('c', 22)];
    expect(ids([moved('a', 2, 10), ...move(4), handOff('b', 11), ...second])).toEqual(['a']);
    // Two worktrees asked for at once: the first one's work was answered before the second one's began.
    const answered = run('b', 12, { status: 'done', endTs: 20, text: 'Did the first.' });
    expect(ids([moved('a', 2, 10), ...move(4), ...move(6, false), handOff('b', 11), answered, handOff('c', 11), run('c', 21)])).toEqual(['a', 'c']);
  });

  it('what a person said in between keeps the runs apart; a failure stays a line of its own', () => {
    expect(ids([moved('a', 2, 10), ...move(4), chat('also', 6), handOff('b', 11), run('b', 12)])).toEqual(['a', 'also', 'b']);
    const failed = line('no', 5, 'Couldn’t make this chat a worktree: no space');
    expect(ids([run('a', 2, { steps: ['work_in_project'], status: 'done', endTs: 10, text: 'It failed.' }), line('m', 4, makingLine('app')), failed])).toEqual(['a', 'no']);
    // You moved the chat yourself after an answer: that answer stays, and so does the line with your task.
    expect(ids([run('a', 2, { status: 'done', endTs: 3, text: 'Yes.' }), ...move(5), handOff('b', 11), run('b', 12)])).toEqual(['a', 'm5', 'w5', `${NOTICE_ID}r-b`, 'b']);
  });
});

describe('the steps of a joined card', () => {
  const step = (id: string, startedAt: number, more: Partial<StepSummary> = {}): StepSummary => ({ id, kind: id.startsWith('think') ? 'thinking' : 'tool', title: id, status: 'done', startedAt, endedAt: startedAt + 1, ...more });

  it('no two rows share an id, and each still opens in the run it is of', () => {
    const all = stepsOfRuns([{ id: 'a' }, { id: 'b' }], new Map([['a', [step('think-1', 1), step('t1', 3)]]]), [step('think-1', 12), step('t1', 14)]);
    expect(new Set(all.steps!.map((x) => x.id)).size).toBe(4);
    expect(all.whose.get(all.steps![2]!.id)).toEqual({ run: 'b', id: 'think-1' });
    expect(all.whose.get(all.steps![3]!.id)).toEqual({ run: 'b', id: 't1' });
  });

  it('a line goes where it was said, and never after the step still running', () => {
    const notes = [{ id: 'w', text: 'Working in app', ts: 5 }];
    expect(withNotes([step('t1', 3), step('t2', 8)], notes).map((x) => x.id)).toEqual(['t1', 'note:w', 't2']);
    expect(withNotes([step('t1', 3, { status: 'running' })], notes).map((x) => x.id)).toEqual(['t1']);
  });
});
