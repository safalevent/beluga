import { describe, expect, it } from 'vitest';
import type { AgentBackend } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { runAsAsker } from '../src/core/client-context.js';
import { Store, initialState } from '../src/core/store.js';
import { MemberAsks, memberAsksOf } from '../src/factory/ask-member.js';
import { goesOnFor } from '../src/factory/member-turn.js';
import type { DaemonFrame } from '../src/ipc/protocol.js';
import type { AskPort } from '../src/machines/factory-asks.js';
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
    const port = (who: string): AskPort => ({
      heard: (_id, ask, reply) => {
        heard.push(`${who} ${(ask as { chat: string }).chat}`);
        reply.ack('working');
        reply.answer({ state: 'sent', text: `from ${who}` });
      },
      stop: () => undefined,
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
    await alice.stop();
    await waitFor(() => box.server.feed.size === 1, 20_000);
    expect((await asks.ask({ member: alice.identity.peerId, chat: 'ws:1', want })).state).toBe('offline');
  }, 120_000);
});
