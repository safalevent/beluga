import { describe, expect, it } from 'vitest';
import { issuesProject, lastReport, readIssuesPrefs } from '../packages/mac/src/issues/issues-model.js';
import type { LogItem } from '../src/core/store.js';

/** The Mac's Issues screens, their plain parts: states, label colors, prefs, the project shown, Claude's report. */

describe('Issues on the Mac', () => {
  it('remembers open or closed, and shows the project asked for, else the last one, else the first', () => {
    expect(readIssuesPrefs('{"state":"closed"}')).toEqual({ state: 'closed' });
    expect(readIssuesPrefs('nonsense')).toEqual({ state: 'open' });
    expect(readIssuesPrefs(null)).toEqual({ state: 'open' });
    const projects: Array<{ id: string; root: string; error?: string }> = [{ id: 'chats', root: '' }, { id: 'a', root: '/a' }, { id: 'b', root: '/b' }, { id: 'broken', root: '/c', error: 'gone' }];
    expect(issuesProject(projects, 'b', 'a')).toBe('b');
    expect(issuesProject(projects, 'broken', 'a')).toBe('a');
    expect(issuesProject(projects, undefined, 'nope')).toBe('a');
    expect(issuesProject([], undefined, undefined)).toBeUndefined();
  });

  it('finds Claude’s last report in a conversation (not a question, not another conversation)', () => {
    const agent = (channel: string, status: string, text: string) => ({ type: 'agent', channel, status, text, subagents: [], requestId: text, owner: 'me', ownerName: 'Kay', requesterName: 'Kay', steps: [], ts: 0 }) as unknown as LogItem;
    const log = [agent('ws:w1', 'done', 'First report'), agent('ws:w2', 'done', 'Elsewhere'), agent('ws:w1', 'done', '**Why:** found it'), agent('ws:w1', 'started', 'Working…')];
    expect(lastReport(log, 'ws:w1')).toBe('**Why:** found it');
    expect(lastReport(log, 'ws:w3')).toBeUndefined();
    expect(lastReport([agent('ws:w1', 'done', '(done)')], 'ws:w1')).toBeUndefined();
  });
});
