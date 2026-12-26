import { afterEach, describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import type { Sentinel, SentinelDraft, SentinelPatch } from '../src/core/sentinel/model.js';
import { Sentinels, type SentinelsDeps } from '../src/core/sentinel/sentinels.js';
import { Store, initialState } from '../src/core/store.js';
import { answerForMember } from '../src/factory/access.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { accountOf, actorOf, askerFor, openChatBehind } from '../src/factory/sentinel-rule.js';
import { askedByOfChannel } from '../src/machines/attention.js';
import { waitFor } from './helpers.js';
import { fakeClaude, fakePlaces, project } from './sentinel-fakes.js';

/**
 * What must not cross when a sentinel on a factory is unlocked or locked (docs/factory.md, Lock and
 * unlock): a teammate's words onto its owner's accounts or computer, or its owner's things to a teammate.
 */

const alice = { kind: 'member', id: 'aaaaaaaaaaaaaaaa', name: 'Alice' } as const;
const bob = { kind: 'member', id: 'bbbbbbbbbbbbbbbb', name: 'Bob' } as const;
const sh = (command: string) => ({ kind: 'script', name: command, command, cwd: 'project', timeoutSec: 5 }) as const;
const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

function factory(more: Partial<SentinelsDeps> = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('p', 'api')] });
  const open = new Set<string>();
  /** Every command a run gave the shell: with whose account, and what started it. */
  const ran: Array<{ readonly command: string; readonly account: string; readonly trigger: string }> = [];
  let gate: { readonly wait: Promise<void>; readonly go: () => void } | undefined;
  const s = new Sentinels({
    store,
    dir: null,
    selfId: () => 'self',
    notify: () => undefined,
    tickMs: 0,
    claude: fakeClaude(() => 'ok').claude,
    places: fakePlaces().places,
    envFor: (_cwd, of) => ({ ACCOUNT: of ? accountOf(of) || 'factory' : 'none' }),
    shell: async (command, _cwd, _timeout, env) => {
      ran.push({ command, account: env?.ACCOUNT ?? '', trigger: env?.SENTINEL_TRIGGER ?? '' });
      if (command === 'slow') await gate?.wait;
      return { exitCode: 0, output: `OUT-OF-${command}`, truncated: false, timedOut: false, ms: 1 };
    },
    as: (of, make) => runAsAsker(askerFor(of), make),
    unlocked: (id) => open.has(id),
    scope: (m) => (m ? { kind: 'member', id: m, name: m } : 'nobody'),
    ...more,
  });
  stops.push(() => s.stopAll());
  return {
    s,
    store,
    ran,
    make: (name: string, steps: SentinelDraft['steps'], draft: Partial<SentinelDraft> = {}): Sentinel => runAsAsker(alice, () => s.create({ name, projectId: 'p', steps, ...draft })),
    change: (who: typeof alice | typeof bob, id: string, patch: SentinelPatch) => runAsAsker(who, () => s.update(id, patch)),
    // As the service does it (factory/service.ts setAccess).
    unlock: (id: string): void => {
      const all = [id, ...s.linked(id).map((x) => x.id)];
      s.unlock(...all);
      for (const x of all) open.add(x);
    },
    lock: (id: string): void => {
      const all = [id, ...s.linked(id).map((x) => x.id)];
      for (const x of all) open.delete(x);
      s.locked(...all);
    },
    hold: () => {
      let go!: () => void;
      const wait = new Promise<void>((r) => (go = r));
      gate = { wait, go };
      return go;
    },
    ended: (id: string, n: number) => waitFor(() => s.runsOf(id).filter((r) => r.endedAt).length >= n, 5000),
  };
}
const posted = (text: string) => ({ kind: 'webhook', summary: 'A post', payload: { text } }) as const;

describe('locking and unlocking a sentinel', () => {
  it('a run that waited its turn doesn’t start on the other side, with the other side’s material', async () => {
    const f = factory();
    const one = f.make('One', [sh('slow')]);
    const go = f.hold();
    f.s.start(one.id, 'you');
    f.s.start(one.id, 'event', posted('ALICE-PRIVATE'), undefined, true);
    f.unlock(one.id);
    f.change(bob, one.id, { steps: [sh('bobs')] });
    go();
    await f.ended(one.id, 2);
    expect(f.ran.map((r) => r.command)).toEqual(['slow']);

    // And back: what a teammate asked for never runs on her accounts.
    f.change(bob, one.id, { steps: [sh('slow')] });
    const again = f.hold();
    f.s.start(one.id, 'you');
    f.s.start(one.id, 'event', posted('BOBS-WORDS'), undefined, true);
    f.lock(one.id);
    f.change(alice, one.id, { accounts: 'owner' });
    again();
    await f.ended(one.id, 4);
    expect(f.ran.every((r) => !/ALICE-PRIVATE|BOBS-WORDS/.test(r.trigger))).toBe(true);
    expect(f.ran.map((r) => r.account)).toEqual([alice.id, 'factory']);
  });

  it('ones that work together are locked, unlocked and taken back as one; a locked and an unlocked one never feed each other', async () => {
    const f = factory();
    const shared = f.make('Shared', [sh('shared')]);
    const feeds = f.make('Her report', [sh('report'), { kind: 'trigger', name: 'Then', sentinelId: shared.id }]);
    const after = f.make('After it', [sh('after')], { trigger: { kind: 'after', sentinelId: shared.id, on: 'success' } });
    const alone = f.make('Alone', [sh('x')]);
    for (const x of [shared, after]) f.s.pause(x.id, false);
    f.unlock(shared.id);
    expect([shared, feeds, after, alone].map((x) => f.s.need(x.id).team ?? false)).toEqual([true, true, true, false]);
    f.s.start(feeds.id, 'you');
    await f.ended(after.id, 1);
    expect(f.ran.map((r) => [r.command, r.account])).toEqual([['report', 'factory'], ['shared', 'factory'], ['after', 'factory']]);

    // No link across, whichever names the other; and a teammate learns nothing of what is locked.
    expect(() => f.change(alice, alone.id, { trigger: { kind: 'after', sentinelId: shared.id, on: 'success' } })).toThrow(/can’t work together/);
    expect(() => f.change(alice, shared.id, { trigger: { kind: 'after', sentinelId: alone.id, on: 'success' } })).toThrow(/can’t work together/);
    expect(() => f.change(bob, shared.id, { trigger: { kind: 'after', sentinelId: alone.id, on: 'success' } })).toThrow(/no whale/);

    f.lock(after.id);
    f.change(alice, feeds.id, { accounts: 'owner' });
    expect([shared, feeds, after].map((x) => f.s.need(x.id).team ?? false)).toEqual([false, false, false]);
    // She looked at one: the others, which a teammate could change too, wait for her.
    expect([feeds, shared, after].map((x) => f.s.need(x.id).pausedWhy ?? '')).toEqual(['', expect.stringMatching(/Look over/), expect.stringMatching(/Look over/)]);
    for (const x of [shared, after]) f.s.pause(x.id, false);
    f.s.start(feeds.id, 'you');
    await f.ended(after.id, 2);
    expect(f.ran.slice(3).map((r) => r.account)).toEqual([alice.id, alice.id, alice.id]);
  });

  it('a webhook’s address that others knew ends as it’s locked', () => {
    const f = factory();
    const hook = f.make('Hook', [sh('x')], { trigger: { kind: 'webhook' } });
    f.unlock(hook.id);
    const secrets = (f.s as unknown as { secrets: Record<string, string>; signingSecrets: Record<string, string> });
    f.s.rotateSecret(hook.id);
    const known = [secrets.secrets[hook.id], secrets.signingSecrets[hook.id]];
    // Also when nothing starts from it as it's locked: it may be a webhook again later.
    f.change(bob, hook.id, { trigger: { kind: 'manual' } });
    f.lock(hook.id);
    expect(secrets.secrets[hook.id]).not.toBe(known[0]);
    expect(secrets.signingSecrets[hook.id]).not.toBe(known[1]);
  });

  it('one others could change never goes to its owner’s computer until they took it back', async () => {
    const f = factory();
    const one = f.make('One', [sh('x'), { kind: 'measure', name: 'Keep', from: 'previous', metrics: [{ name: 'n' }] }]);
    const clean = await f.s.mover.pack(one.id);
    f.unlock(one.id);
    await expect(f.s.mover.pack(one.id)).rejects.toThrow(/Use My Accounts/);
    f.lock(one.id);
    await expect(f.s.mover.check(one.id)).rejects.toThrow(/Use My Accounts/);
    // A package that says so anyway (another Beluga made it) isn't tried on arrival.
    const mac = factory();
    await expect(mac.s.mover.land({ ...clean, sentinel: { ...clean.sentinel, team: true } }, 'p', 'build-box')).rejects.toThrow(/Use My Accounts/);
    expect(mac.ran).toEqual([]);
    // Nor by a copy of it, hers or a teammate's.
    const copy = runAsAsker(alice, () => f.s.duplicate(one.id));
    await expect(f.s.mover.pack(copy.id)).rejects.toThrow(/Use My Accounts/);
    f.change(alice, one.id, { accounts: 'owner' });
    expect((await f.s.mover.pack(one.id)).sentinel.team).toBeUndefined();
  });

  it('a teammate’s agent hears of no run from before, and one in an unlocked sentinel’s own chat reaches only that one', async () => {
    let chat = '';
    const f = factory({ scope: (m, channel) => (channel === chat ? { kind: 'member', id: `team:${f.s.need('One').id}:${alice.id}`, name: 'One', sentinel: true } : m ? { kind: 'member', id: m, name: m } : 'nobody') });
    const one = f.make('One', [sh('x')]);
    f.make('Hers', [sh('x')]);
    const before = f.s.start(one.id, 'you').id;
    await f.ended(one.id, 1);
    f.unlock(one.id);
    const his = f.s.forRun('ws:bobs', 'self', bob.id)!.tools;
    expect(await his.runs(one.id)).toMatch(/hasn’t run yet/);
    expect([his.list(), his.get(one.id)].join()).not.toMatch(/last run/);
    expect(await f.s.forRun('ws:hers', 'self', alice.id)!.tools.runs(one.id)).toContain(before);
    // She writes in a chat the sentinel made: what a teammate put there can't steer her other sentinels.
    chat = 'ws:run-chat';
    const there = f.s.forRun(chat, 'self', alice.id)!.tools;
    expect(there.list()).toContain('One');
    expect(there.list()).not.toContain('Hers');
    // Once she took it back, what an old chat still holds can't change it.
    f.lock(one.id);
    f.change(alice, one.id, { accounts: 'owner' });
    expect(f.s.forRun(chat, 'self', alice.id)!.tools.list()).not.toContain('One');
    expect(() => there.create({ name: 'New', trigger: { kind: 'manual' }, steps: [] } as never)).toThrow(/makes no others/);
  });

  it('its owner hears of its chats, and an answer about it names no other of theirs', () => {
    const f = factory();
    const one = f.make('One', [sh('x')]);
    const other = f.make('Other', [sh('x')]);
    f.unlock(one.id);
    const id = actorOf(f.s.need(one.id));
    f.store.dispatch({ type: 'projects', projects: [{ ...project('p', 'api'), workspaces: [{ id: 'chat-1', name: 'c', path: '/c', kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id, name: 'One', sentinel: true } }] } as never] });
    expect(askedByOfChannel(f.store.getState() as never, 'ws:chat-1')).toMatchObject({ id: alice.id, name: 'Alice' });
    const answer = { ok: one.id, links: [{ sentinelId: other.id }] };
    const seen = JSON.stringify(answerForMember(f.store.getState(), 'sentinel.update', answer, new Set([one.id, other.id]), [one.id, {}]));
    expect(seen).toContain(one.id);
    expect(seen).not.toContain(other.id);
  });
});

it('an unlocked whale’s own chat, and a thread from it, are open: anyone may have written there; a locked one’s are not', () => {
  const at = (team: boolean): boolean[] => {
    const items = [{ id: 'sn_1', askedBy: alice, ...(team ? { team: true } : {}) }] as unknown as Sentinel[];
    const state = { sentinel: { items }, projects: [{ workspaces: [{ id: 'th', thread: { parent: botChannel('sn_1') } }, { id: 'mine' }] }] };
    return [botChannel('sn_1'), 'ws:th', 'ws:mine'].map((c) => openChatBehind(state, c));
  };
  expect([at(true), at(false)]).toEqual([[true, true, false], [false, false, false]]);
});
