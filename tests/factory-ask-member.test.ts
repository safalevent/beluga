import { describe, expect, it } from 'vitest';
import type { AgentBackend } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Store, initialState } from '../src/core/store.js';
import { MemberAsks, memberAsksOf } from '../src/factory/ask-member.js';
import { goesOnFor } from '../src/factory/member-turn.js';
import type { DaemonFrame } from '../src/ipc/protocol.js';
import { type AskPort, FactoryAsks } from '../src/machines/factory-asks.js';
import { NOT_KNOWN } from '../src/shared/computer-ask.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/** The factory's side of asking a member's computer (BLG-1701): only that member's, told at once when it is away. */

const member = (id: string) => ({ kind: 'member', id, name: id }) as const;
const want = { kind: 'projects' } as const;

describe('a request goes to the computer of the run’s member', () => {
  it('and to no other; only the link asked may answer', async () => {
    const asks = new MemberAsks({ ackMs: 60_000 });
    const sent: Record<string, DaemonFrame[]> = { ada: [], bo: [] };
    for (const who of ['ada', 'bo']) asks.add(who, member(who), true, (f) => void sent[who]!.push(f));
    const answer = asks.ask({ member: 'ada', chat: 'ws:1', want });
    const id = (sent.ada![0] as { id: string }).id;
    asks.heard('bo', { t: 'member_answer', id, answer: { state: 'sent', text: 'forged' } });
    asks.heard('ada', { t: 'member_answer', id, answer: { state: 'sent', text: 'mine' } });
    expect(await answer).toEqual({ state: 'sent', text: 'mine' });
    expect(sent.bo).toEqual([]);
  });

  it('asleep, gone, too old, and stopped each answer without waiting for it', async () => {
    const asks = new MemberAsks({ ackMs: 5 });
    const sent: DaemonFrame[] = [];
    const lastId = (): string => (sent.at(-1) as { id: string }).id;
    expect((await asks.ask({ member: 'ada', chat: 'ws:1', want })).state).toBe('offline');
    asks.add('l', member('ada'), true, (f) => void sent.push(f));
    expect((await asks.ask({ member: 'ada', chat: 'ws:1', want })).state).toBe('offline');
    const stop = new AbortController();
    const waiting = asks.ask({ member: 'ada', chat: 'ws:1', want, signal: stop.signal });
    asks.heard('l', { t: 'member_ack', id: lastId(), state: 'asking' });
    stop.abort();
    expect((await waiting).state).toBe('declined');
    expect(sent.at(-1)!.t).toBe('member_ask_stop');
    const lost = asks.ask({ member: 'ada', chat: 'ws:1', want });
    asks.heard('l', { t: 'member_ack', id: lastId(), state: 'working' });
    asks.remove('l');
    expect((await lost).state).toBe('offline');
    asks.add('l', member('ada'), false, () => undefined);
    expect((await asks.ask({ member: 'ada', chat: 'ws:1', want })).state).toBe('old');
  });
});

describe('whose run it is', () => {
  function host() {
    const runs: { end: () => void }[] = [];
    const agent: AgentBackend = {
      run: (input) => {
        input.onSteer?.((() => true) as never);
        return new Promise((r) => runs.push({ end: () => r('ok') }));
      },
    };
    const store = new Store(initialState('room', 'auto'));
    const h = new AgentHost({
      store,
      selfId: () => 'me',
      send: (() => true) as never,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
    });
    const ask = (id: string, urgent = false): Promise<void> => h.onAgentRequest('me', { kind: 'agent_request', requestId: id, prompt: 'hi', viaAgent: false, channel: 'room', urgent, plan: false });
    /** As their screen's message comes in through the door. */
    const says = (who: string, id: string, urgent = false): Promise<void> =>
      runAsAsker(member(who), () => {
        h.markYours(id);
        return ask(id, urgent);
      });
    return { h, store, runs, ask, says };
  }

  it('the member whose message started it, until somebody else’s message joins it', async () => {
    const t = host();
    await t.says('ada', 'r1');
    await waitFor(() => t.runs.length === 1);
    expect(t.h.memberRun('room')?.member).toBe('ada');
    await t.says('ada', 'r2', true);
    expect(t.h.memberRun('room')?.member).toBe('ada');
    await t.says('bo', 'r3', true);
    expect(t.h.memberRun('room')).toBeUndefined();
    // Nor does it come back with their next words in that turn.
    await t.says('ada', 'r4', true);
    expect(t.h.memberRun('room')).toBeUndefined();
  });

  it('until somebody else answers its question', async () => {
    const t = host();
    await t.says('ada', 'r1');
    await waitFor(() => t.runs.length === 1);
    t.store.dispatch({ type: 'question_add', question: { qid: 'q1', channel: 'room', owner: 'me', question: { kind: 'questions', questions: [] }, picked: {} } } as never);
    runAsAsker(member('ada'), () => t.h.answeredBy('q1'));
    expect(t.h.memberRun('room')?.member).toBe('ada');
    runAsAsker(member('bo'), () => t.h.answeredBy('q1'));
    expect(t.h.memberRun('room')).toBeUndefined();
  });

  it('the turn after work_in_project goes on for the same member; what an agent sends on is nobody’s', async () => {
    const t = host();
    await t.says('ada', 'r1');
    await waitFor(() => t.runs.length === 1);
    // Sent on by the agent, in Ada's call: not Ada's own words.
    await runAsAsker(member('ada'), () => goesOnFor('ada', 'ws:elsewhere', () => t.ask('r2')));
    t.runs[0]!.end();
    await waitFor(() => t.runs.length === 2);
    expect(t.h.memberRun('room')).toBeUndefined();
    await goesOnFor('bo', 'room', () => t.ask('r3'));
    t.runs[1]!.end();
    await waitFor(() => t.runs.length === 3);
    expect(t.h.memberRun('room')?.member).toBe('bo');
  });
});

const net = useFactoryNet();

describe('over the member’s one link', () => {
  it('asks Alice’s computer and not Bob’s, and says so when hers goes', async () => {
    const heard: string[] = [];
    const given = new Map<string, () => void>();
    const port = (who: string): AskPort => ({
      heard: (id, ask, reply) => {
        if ('mention' in (ask as object)) {
          given.set(id, () => (heard.push(`${who} starts`), reply.answer({ state: 'sent', text: '' })));
          return reply.ack('working');
        }
        heard.push(`${who} ${(ask as { chat: string }).chat}`);
        reply.ack('working');
        reply.answer({ state: 'sent', text: `from ${who}` });
      },
      stop: () => undefined,
      go: (id) => given.get(id)?.(),
      gone: () => undefined,
    });
    const box = await net.install('build-box', { factory: true });
    const alice = await net.install('Alice', { asks: port('Alice') });
    const bob = await net.install('Bob', { asks: port('Bob') });
    await alice.machines.joinFactory((await box.factory!.invite()).link);
    await bob.machines.joinFactory((await box.factory!.invite()).code);
    await waitFor(() => box.server.feed.size === 2, 20_000);
    const asks = memberAsksOf(box.session)!;
    expect(await asks.ask({ member: alice.identity.peerId, chat: 'ws:1', want })).toEqual({ state: 'sent', text: 'from Alice' });
    expect(heard).toEqual(['Alice ws:1']);
    expect(await asks.mention(alice.identity.peerId, { mention: { team: 'T1', channel: 'C1', ts: '10.0', user: 'UALICE' } })).toBe('taken');
    expect(heard).toEqual(['Alice ws:1', 'Alice starts']);
    await alice.stop();
    await waitFor(() => box.server.feed.size === 1, 20_000);
    expect((await asks.ask({ member: alice.identity.peerId, chat: 'ws:1', want })).state).toBe('offline');
  }, 120_000);
});

describe('a Slack mention offered to its author’s computer (BLG-1783)', () => {
  const ask = { mention: { team: 'T1', channel: 'C1', ts: '10.0', user: 'UADA' } };
  /** A computer's real side of the link (FactoryAsks), its frames both ways held until `flush`ed or let through. */
  function computer(asks: MemberAsks, link: string, starts: string[], opts: { held?: boolean; fails?: boolean } = {}) {
    const port = new FactoryAsks({
      chats: { turn: () => undefined, stopped: () => undefined, forget: () => undefined },
      projects: () => [],
      factoryName: () => 'box',
      ask: async () => 'no',
      file: '/nowhere',
      mention: () => async () => {
        if (opts.fails) throw new Error('Slack is down');
        starts.push(link);
      },
    }).port('box');
    const late: Array<() => void> = [];
    const back = (go: () => void): void => void (opts.held ? late.push(go) : go());
    asks.add(link, member('ada'), true, (f) => {
      if (f.t === 'member_ask') port.heard(f.id, f.ask, { ack: (state) => back(() => asks.heard(link, { t: 'member_ack', id: f.id, state })), answer: (answer) => back(() => asks.heard(link, { t: 'member_answer', id: f.id, answer })) });
      if (f.t === 'member_ask_go') port.go!(f.id);
      if (f.t === 'member_ask_stop') port.stop(f.id);
    });
    return { late, port };
  }

  it('starts there once it is given, and never when it answers too late', async () => {
    const starts: string[] = [];
    const asks = new MemberAsks({ ackMs: 200 });
    computer(asks, 'awake', starts);
    expect(await asks.mention('ada', ask)).toBe('taken');
    expect(starts).toEqual(['awake']);
    asks.remove('awake');
    const slow = computer(asks, 'slow', starts, { held: true });
    expect(await asks.mention('ada', ask)).toBe('none');
    // Its answer comes now: the factory has the mention, so nothing starts there.
    for (const go of slow.late) go();
    await new Promise((r) => setImmediate(r));
    expect(starts).toEqual(['awake']);
  });

  it('is unsure once given to a computer that fails, and old for one that doesn’t know mentions', async () => {
    const asks = new MemberAsks({ ackMs: 200 });
    computer(asks, 'fails', [], { fails: true });
    expect(await asks.mention('ada', ask)).toBe('unsure');
    asks.remove('fails');
    asks.add('older', member('ada'), true, (f) => void (f.t === 'member_ask' && queueMicrotask(() => asks.heard('older', { t: 'member_answer', id: f.id, answer: { state: 'refused', text: NOT_KNOWN } }))));
    expect(await asks.mention('ada', ask)).toBe('old');
  });

  it('waits a moment for a computer that is linking again', async () => {
    const starts: string[] = [];
    const asks = new MemberAsks({ ackMs: 30_000 });
    const said = asks.mention('ada', ask);
    computer(asks, 'back', starts);
    expect(await said).toBe('taken');
  });
});
