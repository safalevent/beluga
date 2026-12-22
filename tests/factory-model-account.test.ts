import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { accountGroups, accountLine, accountsOf, localRows } from '../packages/mac/src/factory/item/account-model.js';
import { pickThere } from '../packages/mac/src/factory/item/runs-with-model.js';

/**
 * The model selector on a factory (BLG-1589): each agent's models under Mine and the factory's own
 * account, its local models apart; a row maps to a RunsWith and back; another member's account is
 * never offered.
 */

const view: Pick<FactoryView, 'name' | 'you' | 'runners'> = {
  name: 'build-box',
  you: { role: 'member', signIns: ['claude'] },
  runners: [
    { id: 'runner-claude', kind: 'subscription', agent: 'claude', label: 'build-box’s Claude Max' },
    { id: 'gh', kind: 'github', label: 'GitHub' } as FactoryView['runners'][number],
    { id: 'runner-qwen', kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b', label: 'Qwen3 Coder on build-box' },
  ],
};

describe('account groups on a factory', () => {
  it('never offers another member’s account or the factory’s GitHub sign-in', () => {
    const all = [...accountGroups(view, 'claude'), ...accountGroups(view, 'codex'), ...accountGroups(view, 'opencode'), ...localRows(view)];
    expect(all.every((g) => g.runsWith.kind !== 'factory' || g.runsWith.id !== 'gh')).toBe(true);
    // Mine is always your own: a RunsWith of kind mine names no person, so it runs on whoever started it.
    expect(all.filter((g) => g.account === 'mine').every((g) => g.runsWith.kind === 'mine' && Object.keys(g.runsWith).sort().join() === 'agent,kind')).toBe(true);
  });
});

describe('which account a run on a factory uses, by name (BLG-1647)', () => {
  const named: Pick<FactoryView, 'name' | 'you' | 'runners'> = {
    ...view,
    you: {
      role: 'member',
      signIns: ['claude'],
      accounts: [
        { agent: 'claude', mine: { label: 'Your Claude', signedIn: true, account: 'a•••@example.com' }, factory: { label: 'The factory’s Claude', signedIn: true, account: 'k•••@example.com' } },
        { agent: 'codex', factory: { label: 'The factory’s Codex', signedIn: false } },
      ],
    },
  };

  it('reads both accounts from an older factory too, and says each one in a line', () => {
    const older = { ...view, runners: [{ id: 'claude:main', kind: 'subscription' as const, agent: 'claude' as const, label: 'The factory’s Claude', signedIn: true, account: 'k•••@example.com' }] };
    expect(accountsOf(older)).toEqual([
      { agent: 'claude', mine: { label: 'Your Claude' }, factory: { label: 'The factory’s Claude', signedIn: true, account: 'k•••@example.com' } },
      { agent: 'codex' },
    ]);
    expect(accountsOf(named)).toBe(named.you.accounts);
    expect([accountLine(undefined), accountLine({ label: 'x', signedIn: false }), accountLine({ label: 'x' }), accountLine({ label: 'x', account: 'k•••@example.com' })]).toEqual(['Not signed in', 'Not signed in', 'Signed in', 'Signed in as k•••@example.com']);
  });
});

describe('a local model picked from this computer’s own list, for work on a factory', () => {
  const qwen = { kind: 'local', endpoint: 'http://127.0.0.1:8081', model: 'qwen3.8-flash-next' } as const;
  const box: Pick<FactoryView, 'name' | 'you' | 'runners'> = {
    name: 'lucebox',
    you: { role: 'admin', signIns: [] },
    runners: [
      { id: 'claude:main', kind: 'subscription', agent: 'claude', label: 'The factory’s Claude', signedIn: false },
      { id: 'q', label: 'Qwen on lucebox', ...qwen },
    ],
  };
  const mac = (model: string) => ({ agent: { runtime: 'local', label: 'Local model', model: `lucebox-s-models/${model}` }, effort: 'high' as const });
  const claude = { kind: 'factory', id: 'claude:main' } as const;

  it('runs with the factory’s own model of that name, never its Claude', () => {
    expect(pickThere(box, mac('qwen3.8-flash-next'), claude)).toEqual({ pick: { effort: 'high' }, runsWith: qwen });
    expect(() => pickThere(box, mac('gone'), claude)).toThrow(/lucebox doesn’t have gone/);
    // One picked under On lucebox wins, and other agents’ picks go as they are.
    expect(pickThere(box, mac('gone'), qwen)).toEqual({ pick: { effort: 'high' }, runsWith: qwen });
    expect(pickThere(box, { model: 'opus' }, claude)).toEqual({ pick: { model: 'opus' }, runsWith: claude });
  });
});
