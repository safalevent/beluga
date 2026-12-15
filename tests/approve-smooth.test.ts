import { describe, expect, it } from 'vitest';
import { type BoardState, type Issue, findIssue, issueById } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';

/** BLG-1362: approving a plan on a big board stays smooth (indexed task lookups, one look per burst). */

const issue = (id: string, key: string, extra: Partial<Issue> = {}): Issue => ({ id, key, worktrees: [], activity: [], ...extra }) as unknown as Issue;
const board = (issues: Issue[]): BoardState => ({ enabled: true, issues, projects: {}, autoTasks: false }) as unknown as BoardState;

describe('task lookups on a big board', () => {
  it('find the same task as a scan, before and after the list gets its index', () => {
    const issues = [issue('a', 'BLG-1'), issue('b', 'BLG-2'), issue('dup', 'BLG-3'), issue('dup', 'BLG-4'), issue('c', 'BLG-2'), issue('d', 'OLD-9', { aliases: ['NEW-1'] })];
    const b = board(issues);
    for (let n = 0; n < 10; n++) {
      expect(issueById(b, 'b')?.key).toBe('BLG-2');
      // Two tasks with one id or one key: the first, as a scan finds it.
      expect(issueById(b, 'dup')?.key).toBe('BLG-3');
      expect(findIssue(b, 'blg-2')?.id).toBe('b');
      expect(findIssue(b, ' c ')?.key).toBe('BLG-2');
      expect(findIssue(b, 'new-1')?.id).toBe('d');
      expect(issueById(b, 'nope')).toBeUndefined();
      expect(findIssue(b, 'NOPE-1')).toBeUndefined();
    }
  });

  it('a new list (a change) is looked up afresh, never through an old index', () => {
    const first = board([issue('a', 'BLG-1')]);
    for (let n = 0; n < 10; n++) issueById(first, 'a');
    const next = board([...first.issues, issue('b', 'BLG-2')]);
    for (let n = 0; n < 10; n++) expect(issueById(next, 'b')?.key).toBe('BLG-2');
    expect(issueById(first, 'b')).toBeUndefined();
  });
});

describe('Store.batch', () => {
  const said = (store: Store, text: string): void => store.dispatch({ type: 'system', channel: 'room', text, level: 'info' });

  it('tells what watches the state once, at the end, and streams every action as it happens', () => {
    const store = new Store(initialState('room'));
    let looks = 0;
    const actions: string[] = [];
    store.subscribe(() => void looks++);
    store.onAction((a) => void actions.push(a.type));
    const out = store.batch(() => {
      said(store, 'one');
      said(store, 'two');
      store.batch(() => said(store, 'three'));
      expect(looks).toBe(0);
      return 42;
    });
    expect(out).toBe(42);
    expect(looks).toBe(1);
    expect(actions).toHaveLength(3);
    said(store, 'four');
    expect(looks).toBe(2);
  });

  it('tells nobody when nothing changed, and still tells them when the burst throws', () => {
    const store = new Store(initialState('room'));
    let looks = 0;
    store.subscribe(() => void looks++);
    store.batch(() => undefined);
    expect(looks).toBe(0);
    expect(() =>
      store.batch(() => {
        said(store, 'one');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(looks).toBe(1);
  });
});
