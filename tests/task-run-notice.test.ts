import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { cleanTaskRunMark, oldTaskRunNotice, taskRunText, taskRunTone } from '../src/shared/task-run-notice.js';
import { noticesByRequest, taskRunNoticeOf } from '../packages/mac/src/chat/task-run-model.js';

const ME = 'p-me';

describe('task-run notices (BLG-1258)', () => {
  it('say what happened in plain words, with a tone per outcome', () => {
    expect(taskRunText({ key: 'BLG-12', outcome: 'done' })).toBe('BLG-12 finished its run');
    expect(taskRunText({ key: 'BLG-12', outcome: 'failed' })).toBe('BLG-12 ended with an error');
    expect(taskRunText({ key: 'BLG-12', outcome: 'question' })).toBe('BLG-12 asks a question');
    expect([taskRunTone('done'), taskRunTone('failed'), taskRunTone('question'), taskRunTone('stopped')]).toEqual(['ok', 'error', 'warn', 'muted']);
  });

  it('keep only a sane mark', () => {
    expect(cleanTaskRunMark({ key: 'BLG-1', worktree: 'wt-1', outcome: 'plan' })).toEqual({ key: 'BLG-1', worktree: 'wt-1', outcome: 'plan' });
    expect(cleanTaskRunMark({ key: 'BLG-1', worktree: '../x', outcome: 'done' })).toEqual({ key: 'BLG-1', outcome: 'done' });
    expect(cleanTaskRunMark({ key: 'BLG-1', outcome: 'exploded' })).toBeUndefined();
    expect(cleanTaskRunMark({ key: '<b>', outcome: 'done' })).toBeUndefined();
    expect(cleanTaskRunMark('BLG-1')).toBeUndefined();
  });

  it('are a system line with no person as author', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'system', id: 'n1', ts: 1, channel: 'ws:a', text: 'BLG-1 finished its run', taskRun: { key: 'BLG-1', worktree: 'wt-b', outcome: 'done' } });
    store.dispatch({ type: 'system', id: 'n2', ts: 2, channel: 'ws:a', text: 'x', taskRun: { key: 'BLG-1', outcome: 'nope' } as never });
    const [n1, n2] = store.getState().log;
    expect(n1).toMatchObject({ type: 'system', taskRun: { key: 'BLG-1', worktree: 'wt-b', outcome: 'done' } });
    expect(n1).not.toHaveProperty('from');
    expect(n1).not.toHaveProperty('name');
    expect(n2).not.toHaveProperty('taskRun');
    expect(taskRunNoticeOf(n1!, ME)).toEqual({ key: 'BLG-1', worktree: 'wt-b', outcome: 'done' });
  });

  it('saved before as your message are found by their exact words, and nothing else is', () => {
    const line = (text: string, more: Record<string, unknown> = {}) => ({ type: 'chat', from: ME, byAgent: false, text, ...more });
    expect(oldTaskRunNotice(line('RAT-2204 finished its run'), ME)).toEqual({ key: 'RAT-2204', outcome: 'done' });
    expect(oldTaskRunNotice(line('BLG-1248 ended with an error'), ME)).toEqual({ key: 'BLG-1248', outcome: 'failed' });
    expect(oldTaskRunNotice(line('BLG-9 waits for the user’s approval'), ME)).toEqual({ key: 'BLG-9', outcome: 'approval' });
    // Your own words around it, a friend's line, an agent's, or an app's: a message as usual.
    expect(oldTaskRunNotice(line('I think RAT-2204 finished its run'), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { from: 'p-bob' }), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { byAgent: true }), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { fromApp: 'x' }), ME)).toBeUndefined();
    expect(oldTaskRunNotice({ type: 'system', text: 'RAT-2204 finished its run' }, ME)).toBeUndefined();
  });

  it('the Mac draws an old line as the notice too', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'chat', id: 'c1', from: ME, text: 'RAT-2205 finished its run', ts: 1, byAgent: false, channel: 'ws:a' });
    store.dispatch({ type: 'chat', id: 'c2', from: ME, text: 'thanks', ts: 2, byAgent: false, channel: 'ws:a' });
    const [c1, c2] = store.getState().log;
    expect(taskRunNoticeOf(c1!, ME)).toEqual({ key: 'RAT-2205', outcome: 'done' });
    expect(taskRunNoticeOf(c2!, ME)).toBeUndefined();
  });

  it('the Mac knows which of your agent’s turns answers which notice, new or old', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'system', id: 'task-run-r1', ts: 1, channel: 'ws:a', text: 'BLG-1 finished its run', taskRun: { key: 'BLG-1', outcome: 'done' } });
    store.dispatch({ type: 'chat', id: 'c1', from: ME, text: 'BLG-2 asks a question', ts: 2, byAgent: false, channel: 'ws:a', request: 'r2' });
    store.dispatch({ type: 'chat', id: 'c2', from: ME, text: 'hello', ts: 3, byAgent: false, channel: 'ws:a', request: 'r3' });
    const found = noticesByRequest(store.getState().log, ME);
    expect([...found]).toEqual([
      ['r1', { key: 'BLG-1', outcome: 'done' }],
      ['r2', { key: 'BLG-2', outcome: 'question' }],
    ]);
  });
});
