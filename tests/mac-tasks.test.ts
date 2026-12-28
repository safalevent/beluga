import { describe, expect, it } from 'vitest';
import { type Actor } from '../src/core/board/model.js';
import { checklist, toggleCheck } from '../packages/mac/src/tasks/tasks-model.js';
import { NO_TEAM, canAssign } from '../src/core/team/model.js';

/** The Tasks screens' pure parts, and the words tasks are shown in. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };

describe('the Tasks view', () => {
  it('gives a project’s tasks only to you or its teammates (BLG-299)', () => {
    const team = { ...NO_TEAM, enabled: true, teams: { api: { projectId: 'api', repo: 'acme/api', mates: [{ peerId: 'p-ata', name: 'ata', since: 1 }] } } };
    expect(canAssign(team, 'api', 'p-me', 'p-ata')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-me')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', undefined)).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-mia')).toBe(false);
    expect(canAssign(team, 'web', 'p-me', 'p-ata')).toBe(false);
  });
});

describe('words', () => {
  it('checklists: counted, and ticked one at a time', () => {
    const text = '- [x] One\n- [ ] Two\nnote\n* [ ] Three';
    expect(checklist(text)).toEqual({ done: 1, deferred: 0, notDone: 0, open: 2, total: 3 });
    expect(toggleCheck(text, 1)).toBe('- [x] One\n- [x] Two\nnote\n* [ ] Three');
    expect(toggleCheck(text, 0)).toBe('- [ ] One\n- [ ] Two\nnote\n* [ ] Three');
    expect(checklist(undefined)).toMatchObject({ done: 0, total: 0 });
  });
});
