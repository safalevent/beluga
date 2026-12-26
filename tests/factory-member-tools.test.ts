import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentPlace, AgentRunInput, ChatTools, ThreadTools } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { MacAssistant, listWork } from '../src/core/assistant/assistant.js';
import { PRIVATE_TITLE } from '../src/core/chat-links/private-title.js';
import { byYourHand, takeYourHand } from '../src/core/by-hand.js';
import { chatHits, chatRows } from '../src/core/chat-links/transcript.js';
import { currentAsker, runAsAsker } from '../src/core/client-context.js';
import { selfControlParts } from '../src/core/session-parts.js';
import { ThreadService } from '../src/core/threads/service.js';
import { actsBook } from '../src/factory/acts-book.js';
import { runViewOf } from '../src/factory/run-view.js';
import type { LogItem } from '../src/core/store.js';
import type { BodyOf } from '../src/protocol.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * The tools of an agent on a factory, for its members (factory/run-view.ts): a run reaches the chats that
 * the member it acts for sees and may write in, by the rules their app has. Alice is the factory's admin;
 * Bob and Carol are members.
 */

const net = useFactoryNet();

const BOBS = 'chat-0000000a';
const CAROLS = 'chat-0000000b';
const OPEN = 'chat-0000000c';
const CLAIMED = 'chat-0000000d';
const SECRET = 'chat-0000000e';
const LET_IN = 'chat-0000000f';
const SECRET_TREE = 'wt-0000000000ee';
const NOWHERE = 'chat-0000dead';

type Who = { readonly id: string; readonly name: string };
const asker = (w: Who, extra: object = {}) => ({ kind: 'member' as const, id: w.id, name: w.name, ...extra });
const item = (id: string, name: string, by: Who | undefined, extra: object = {}) => ({ id, name, kind: 'chat', projectId: 'p1', projectRoot: '/tmp/app', path: `/tmp/app-${id}`, createdAt: Date.now() + 60_000, external: false, ...(by ? { askedBy: asker(by) } : {}), ...extra });
const said = (id: string, text: string): LogItem => ({ id: `m-${id}`, type: 'chat', channel: `ws:${id}`, from: 'x', name: 'Someone', text, ts: 5000, byAgent: false }) as LogItem;
const data = (text: string): { chats: Array<{ ref: string; title: string }> } => JSON.parse(/<chat_data>\n([\s\S]*)\n<\/chat_data>/.exec(text)![1]!);
const refusal = (work: () => unknown): Promise<string> => Promise.resolve().then(work).then(() => 'allowed', (e: Error) => e.message);

interface Turn {
  readonly channel: string;
  readonly prompt: string;
  /** Whose what the run makes is (client-context.ts). */
  readonly asker: string | undefined;
  readonly tools: ChatTools;
  readonly threads: ThreadTools;
  /** Work done as one of the run's tools does it. */
  readonly within: <T>(work: () => T) => T;
  readonly end: (answer?: string) => void;
}

async function scene() {
  const { box, alice: a, bob: b } = await net.factoryWithTwo();
  const c = await net.install('Carol');
  await c.machines.joinFactory((await box.factory!.invite()).link);
  const [alice, bob, carol] = [a, b, c].map((x) => ({ id: x.identity.peerId, name: x.name })) as [Who, Who, Who];
  const { store } = box;
  const self = box.identity.peerId;
  const done: string[] = [];
  const turns: Turn[] = [];
  /** Work done as a tool of each agent terminal does it. */
  const terminals: Array<<T>(work: () => T) => T> = [];

  const session = Object.assign(box.session, { selfId: self });
  const spaces = () => store.getState().projects.flatMap((p) => p.workspaces);
  const started: Array<{ readonly channel: string; readonly member: string | undefined }> = [];
  const threads = new ThreadService({
    store,
    selfId: () => self,
    projects: () => store.getState().projects,
    find: (id: string) => spaces().find((w) => w.id === id),
    setThread: () => undefined,
    newChat: async (_p: string, title: string, o: { thread: unknown }) => (put(item('chat-0000aaaa', title, carol, { thread: o.thread })), spaces().find((w) => w.id === 'chat-0000aaaa')),
    followPick: () => undefined,
    ask: (_prompt: string, channel: string, _id: string, o: { member: string | undefined }) => void started.push({ channel, member: o.member }),
    stopRun: () => undefined,
    archive: async (id: string) => (done.push(`archive ${id}`), true),
    canSteer: () => true,
    terminalDriving: () => false,
    hasMacChat: () => true,
  } as never);
  net.cleanup(() => threads.stop());
  const ctl = {
    askEndSummary: async () => undefined,
    merge: async (id: string) => (done.push(`merge ${id}`), { ok: true }),
    renameByAgent: async (_id: string, name: string) => name,
    archive: async (id: string) => (done.push(`archive ${id}`), true),
    restore: async (id: string) => void done.push(`restore ${id}`),
    restoreForMessage: async (id: string) => void done.push(`restore ${id}`),
    remove: async (id: string) => (done.push(`remove ${id}`), true),
    deleteLoss: async () => ({ files: 0, unpushed: 0 }),
  };
  Object.assign(session, { setAutopilot: (ch: string, on: boolean) => void done.push(`autopilot ${ch} ${on}`) });
  const newHost = (): AgentHost => new AgentHost({
    store,
    selfId: () => self,
    send: ((body: { kind: string }) => {
      if (body.kind !== 'agent_event') return true;
      const e = body as unknown as BodyOf<'agent_event'>;
      store.dispatch({ type: 'agent_event', owner: self, requestId: e.requestId, requester: e.requester, event: e.event, text: e.text, ts: Date.now(), channel: e.channel, ...(e.fromChat ? { fromChat: e.fromChat } : {}) } as never);
      return true;
    }) as never,
    agent: () => ({
      terminal: async () => (terminals.push(AsyncLocalStorage.snapshot()), {}) as never,
      run: (input: AgentRunInput) =>
        new Promise<string>((resolve, reject) => {
          input.signal.addEventListener('abort', () => reject(new Error('stopped')));
          input.onSteer?.(Object.assign(() => true, { status: () => ({ lastEventAt: Date.now(), between: false }) }) as never);
          turns.push({ channel: input.channel!, prompt: input.prompt, asker: currentAsker()?.id, tools: input.chatTools!, threads: input.threadTools!, within: AsyncLocalStorage.snapshot(), end: (answer = 'done') => resolve(answer) });
        }),
    }),
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true, canSee: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place: (channel: string) => ({ cwd: `/tmp/${channel}`, additionalDirectories: [], autoEdit: true, onSession: () => undefined }) as unknown as AgentPlace, ensureLoaded: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined, savedHistory: () => undefined, manager: { list: [] } } as never,
    runView: (channel, acts) => runViewOf(session, channel, acts),
    threads: (channel, acts, view) => threads.forRun(channel, acts, view),
    actsKept: actsBook(box.dir, () => 1),
    ...selfControlParts(session as never, ctl as never),
    settleAfterRun: (channel) => void done.push(`settle ${channel}`),
  });
  let host!: AgentHost;
  /** Beluga starts (again): what it knew only in memory is gone. */
  const boot = (): void => {
    host = newHost();
    host.attachTurns((channel, member, goesOn) => member ?? goesOn ?? box.factory!.policy.owned!(channel.slice(3))?.owner);
    Object.assign(session, { host });
  };
  store.dispatch({ type: 'prefs', prefs: { agentThreads: true } } as never);
  boot();

  const put = (...more: object[]): void =>
    store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp/app', base: 'main', workspaces: [
      item(BOBS, 'bob notes', bob),
      item(CAROLS, 'carol notes', carol),
      item(OPEN, 'open chat', carol),
      item(CLAIMED, 'watched chat', carol),
      item(SECRET, 'layoffs plan', carol),
      item(SECRET_TREE, 'layoffs-tree', carol, { kind: 'worktree', branch: 'beluga/layoffs-tree' }),
      item(LET_IN, 'let in chat', carol),
      ...more,
    ] }] } as never);
  put();
  store.dispatch({ type: 'projects_loaded' } as never);
  const access = box.factory!.access;
  const set = (id: string, to: 'open' | 'claimed' | 'private', letIn: string[] = []) => access.set(store.getState(), alice.id, true, { kind: 'chat', id }, to, letIn);
  set(OPEN, 'open');
  set(CLAIMED, 'claimed');
  set(LET_IN, 'private', [bob.id]);
  for (const id of [BOBS, CAROLS, OPEN, CLAIMED, SECRET, LET_IN]) store.dispatch({ type: 'history', channel: `ws:${id}`, items: [said(id, `the quince is in ${id}`)] } as never);

  const next = async (channel: string, from: number): Promise<Turn> => {
    await waitFor(() => turns.slice(from).some((t) => t.channel === `ws:${channel}`));
    return turns.slice(from).find((t) => t.channel === `ws:${channel}`)!;
  };
  /** A message that waits in the chat, or starts its turn. `hand`: from their app. */
  const queue = async (who: Who | undefined, channel: string, hand = true, extra: object = {}): Promise<string> => {
    const requestId = randomUUID();
    await runAsAsker(who && asker(who), async () => {
      if (who && hand) host.markYours(requestId);
      await host.onAgentRequest(self, { kind: 'agent_request', requestId, prompt: 'go', viaAgent: false, channel: `ws:${channel}`, urgent: false, plan: false, ...extra });
    });
    return requestId;
  };
  /** A member writes in a chat from their app (undefined: Beluga itself sends its agent on) → the turn it starts. */
  const ask = async (who: Who | undefined, channel: string, hand = true): Promise<Turn> => {
    const from = turns.length;
    await queue(who, channel, hand);
    return next(channel, from);
  };
  const ref = (id: string): string => `${self}/ws:${id}`;
  const titles = async (t: Turn): Promise<string[]> => data(await t.tools.list({})).chats.map((x) => x.title).sort();
  const viewIn = (channel: string) => host.viewIn(channel);
  return { box, store, get host() { return host; }, boot, viewIn, self, alice, bob, carol, done, turns, terminals, started, queue, ask, next, ref, titles, set, put, session };
}

const BOB_SEES = ['bob notes', 'let in chat', 'open chat', 'watched chat'];

describe('an agent’s tools on a factory', () => {
  it('finds, reads and searches what its member sees; another’s private chat is as one that does not exist', async () => {
    const t = await scene();
    const turn = await t.ask(t.bob, BOBS);
    expect(await t.titles(turn)).toEqual(BOB_SEES);
    const found = await turn.tools.search('quince', {});
    expect(data(found).chats.map((c) => c.title).sort()).toEqual(['let in chat', 'open chat', 'watched chat']);
    expect(await turn.tools.read(t.ref(CLAIMED), {})).toContain('the quince is in');
    for (const id of [SECRET, CAROLS]) expect(await refusal(() => turn.tools.read(t.ref(id), {}))).toBe(await refusal(() => turn.tools.read(t.ref(NOWHERE), {})));
    expect(await refusal(() => turn.tools.read(t.ref(SECRET), {}))).toMatch(/^not_found:/);
    expect(await turn.tools.list({ query: 'layoffs' })).not.toContain(SECRET);

    // The same chat, another member: what a run sees follows who it works for. An admin sees each chat, as in the app.
    turn.end();
    const open = await t.ask(t.carol, OPEN);
    expect(await t.titles(open)).toEqual(['carol notes', 'layoffs plan', 'layoffs-tree', 'let in chat', 'open chat', 'watched chat']);
    open.end();
    expect(await t.titles(await t.ask(t.alice, OPEN))).toContain('bob notes');
  }, 60_000);

  it('a chat made private, or a member removed, during the run is gone at the next call', async () => {
    const t = await scene();
    const turn = await t.ask(t.bob, OPEN);
    t.set(CLAIMED, 'private');
    expect(await t.titles(turn)).toEqual(['bob notes', 'let in chat', 'open chat']);
    runAsAsker(asker(t.alice), () => t.box.factory!.remove(t.bob.id));
    // Let in nowhere now; his own chat went to the admin, for the team to see.
    expect(await t.titles(turn)).toEqual(['bob notes', 'open chat']);
  }, 60_000);

  it('writes only where its member may, waits only on what they see, and keeps a private title to itself', async () => {
    const t = await scene();
    const turn = await t.ask(t.bob, BOBS);
    const same = await refusal(() => turn.tools.send(t.ref(NOWHERE), 'hi', {}));
    expect(await refusal(() => turn.tools.send(t.ref(SECRET), 'hi', {}))).toBe(same);
    expect(same).toMatch(/^not_found:/);
    expect(await refusal(() => turn.tools.send(t.ref(CLAIMED), 'hi', {}))).toMatch(/^view_only:/);

    const from = t.turns.length;
    const { message_id } = JSON.parse(await turn.tools.send(t.ref(OPEN), `see worktree:${SECRET_TREE}`, {})) as { message_id: string };
    const there = await t.next(OPEN, from);
    // Everyone reads the open chat: the name of Bob's private one, or of a worktree he can't see, isn't said there.
    expect(there.prompt).toContain(PRIVATE_TITLE);
    expect(there.prompt).not.toMatch(/bob notes|layoffs/);
    // Bob's agent sent it, so it acts for Bob there, in Carol's chat too.
    expect(await t.titles(there)).toEqual(BOB_SEES);
    there.end(`seen in ${SECRET}`);
    // As read_chat gives it, with no word of a chat he can't see.
    expect(JSON.parse(await turn.tools.wait(message_id, 20))).toMatchObject({ state: 'answered', answer: 'seen in private' });

    // Bob's agent sent from the open chat to his own: Carol's next run there can't wait on it.
    const again = await t.ask(t.bob, OPEN);
    turn.end();
    await t.host.idle(`ws:${BOBS}`);
    const sent = JSON.parse(await again.tools.send(t.ref(BOBS), 'hi', {})) as { message_id: string };
    again.end();
    const carols = await t.ask(t.carol, OPEN);
    expect(await refusal(() => carols.tools.wait(sent.message_id, 0))).toBe(await refusal(() => carols.tools.wait('nope', 0)));
  }, 60_000);

  it('merges, switches, puts away and settles only what its member may', async () => {
    const t = await scene();
    const tree = 'wt-0000000000bb';
    const shared = 'wt-0000000000cc';
    const kid = 'chat-000000bb';
    const thread = { parent: `ws:${tree}`, parentTitle: 'x', root: `ws:${tree}`, depth: 1, task: 'x', startedAt: 1, owed: [] };
    t.put(item(tree, 'bob-tree', t.bob, { kind: 'worktree' }), item(shared, 'shared-tree', t.carol, { kind: 'worktree' }));
    t.set(shared, 'open');
    const { tools, end } = await t.ask(t.bob, BOBS);
    for (const [does, missing] of [
      [(r: string) => tools.merge!(r, {}), 'layoffs-tree'],
      [(r: string) => tools.archive!(r, {}), 'layoffs plan'],
      [(r: string) => tools.remove!(r, {}), 'layoffs plan'],
      [(r: string) => tools.restore!(r), SECRET],
      [(r: string) => tools.autopilot!(true, r), t.ref(SECRET)],
    ] as const) expect((await refusal(() => does(missing))).replaceAll(missing, 'X')).toBe((await refusal(() => does(NOWHERE))).replaceAll(NOWHERE, 'X'));
    // An open one of Carol's: seen, and hers.
    expect(await refusal(() => tools.merge!(shared, {}))).toMatch(/another member/);
    expect(await refusal(() => tools.autopilot!(true, t.ref(OPEN)))).toMatch(/another member/);
    expect(await refusal(() => tools.archive!(shared, {}))).toMatch(/another member/);
    expect(t.done).toEqual([]);
    await tools.merge!(tree, {});
    await tools.autopilot!(true, t.ref(LET_IN));
    tools.settle();
    expect(t.done).toEqual([`merge ${tree}`, `autopilot ws:${LET_IN} true`, `settle ws:${BOBS}`]);
    // Someone's private thread under his worktree would go with it: refused, and not named.
    t.put(item(tree, 'bob-tree', t.bob, { kind: 'worktree' }), item(kid, 'hidden thread', t.carol, { thread }));
    t.set(kid, 'private');
    const why = await refusal(() => tools.archive!(tree, {}));
    expect(why).toMatch(/The user can do it in the app/);
    expect(why).not.toMatch(/hidden thread/);
    end();
    // In a chat that isn't his, he doesn't settle it either.
    const open = await t.ask(t.bob, OPEN);
    expect(await refusal(() => open.tools.settle())).toMatch(/another member/);
  }, 60_000);

  it('a run nobody wrote goes on for the member it worked for, and for nobody once two of them are in it', async () => {
    const t = await scene();
    (await t.ask(t.bob, OPEN)).end();
    const on = await t.ask(undefined, OPEN);
    expect(await t.titles(on)).toEqual(BOB_SEES);
    // Carol answers a question of that run: her words are in it now.
    t.store.dispatch({ type: 'question_add', question: { qid: 'q1', channel: `ws:${OPEN}`, requestId: 'r', question: { kind: 'question', questions: [] }, askedAt: 1 } } as never);
    runAsAsker(asker(t.carol), () => t.host.answeredBy('q1'));
    expect(await t.titles(on)).toEqual(['open chat', 'watched chat']);
    on.end();
    expect(await t.titles(await t.ask(undefined, OPEN))).toEqual(['open chat', 'watched chat']);
    // A thread that a run starts works for whom the run does.
    await on.threads.start({ task: 'look', where: 'read' });
    expect(t.started.at(-1)!.member).toBeUndefined();
    await (await t.ask(t.bob, BOBS)).threads.start({ task: 'look', where: 'read' });
    expect(t.started.at(-1)!.member).toBe(t.bob.id);
  }, 60_000);

  it('a thread’s turn acts for whom it was started, also after a restart; a sentinel’s for its owner; an unlocked one’s for nobody', async () => {
    const t = await scene();
    const kid = 'chat-000000b1';
    const old = 'chat-000000b2';
    const watch = 'chat-000000b3';
    const team = 'chat-000000b4';
    const thread = { parent: `ws:${OPEN}`, parentTitle: 'open chat', root: `ws:${OPEN}`, depth: 1, task: 'x', startedAt: 1, owed: [] };
    t.put(
      item(kid, 'a thread', t.carol, { thread: { ...thread, actsFor: t.bob.id } }),
      item(old, 'an old thread', t.carol, { thread }),
      item(watch, 'watcher', undefined, { askedBy: asker(t.bob, { sentinel: true }) }),
      item(team, 'team watcher', undefined, { askedBy: { kind: 'member', id: `team:sn-1:${t.bob.id}`, name: 'Team', sentinel: true } }),
    );
    // Carol's chat, and so her worktree, but Bob's run started it.
    expect(await t.titles(await t.ask(undefined, kid))).not.toContain('carol notes');
    expect(await t.titles(await t.ask(undefined, watch))).toContain('bob notes');
    for (const id of [old, team]) {
      const seen = await t.titles(await t.ask(undefined, id));
      expect(seen).not.toContain('carol notes');
      expect(seen).not.toContain('bob notes');
      expect(seen).toContain('open chat');
    }
  }, 60_000);

  it('a message that waited behind another member’s turn runs as its own writer: what its agent makes is theirs', async () => {
    const t = await scene();
    const carols = await t.ask(t.carol, OPEN);
    const from = t.turns.length;
    await t.queue(t.bob, OPEN);
    // However many requests come meanwhile.
    for (let i = 0; i < 600; i++) (t.host.noteActs(`other-${i}`, undefined), runAsAsker(asker(t.alice), () => t.host.markYours(`theirs-${i}`)));
    carols.end();
    const bobs = await t.next(OPEN, from);
    expect([carols.asker, bobs.asker]).toEqual([t.carol.id, t.bob.id]);
    expect(await t.titles(bobs)).toEqual(BOB_SEES);
  }, 60_000);

  it('goes on for the same member after a restart, and never for another', async () => {
    const t = await scene();
    const bobs = await t.ask(t.bob, BOBS);
    const from = t.turns.length;
    // Bob's agent wrote last in Carol's chat: that run was for Bob, whoever's chat it is.
    await bobs.tools.send(t.ref(OPEN), 'look', {});
    (await t.next(OPEN, from)).end();
    await t.host.idle(`ws:${OPEN}`);
    t.boot();
    expect(await t.titles(await t.ask(undefined, OPEN))).toEqual(BOB_SEES);
  }, 60_000);

  it('a message that isn’t marked as a member’s own acts for nobody when it isn’t theirs whose work goes on', async () => {
    const t = await scene();
    (await t.ask(t.carol, OPEN)).end();
    await t.host.idle(`ws:${OPEN}`);
    const clicked = await t.ask(t.bob, OPEN, false);
    expect(await t.titles(clicked)).toEqual(['open chat', 'watched chat']);
    // It asks as nobody too, not as whoever's request happened to be handled.
    expect(clicked.asker).toBe('nobody');
    clicked.end();
    await t.host.idle(`ws:${OPEN}`);
    // Named by who sends it (a Slack mention): it acts for them.
    const from = t.turns.length;
    const requestId = randomUUID();
    t.host.noteActs(requestId, t.bob.id);
    await t.host.onAgentRequest(t.self, { kind: 'agent_request', requestId, prompt: 'go', viaAgent: false, channel: `ws:${OPEN}`, urgent: false, plan: false });
    expect(await t.titles(await t.next(OPEN, from))).toEqual(BOB_SEES);
  }, 60_000);

  it('a terminal opened as another member’s run starts leaves that run as it is', async () => {
    const t = await scene();
    t.store.dispatch({ type: 'prefs', prefs: { scratchFolder: true } } as never);
    const from = t.turns.length;
    const opening = refusal(() => runAsAsker(asker(t.carol), () => t.host.terminalLaunch(`ws:${OPEN}`, {} as never)));
    const bobs = await t.queue(t.bob, OPEN).then(() => t.next(OPEN, from));
    expect(await opening).not.toBe('allowed');
    const at = t.turns.length;
    await bobs.tools.send(t.ref(BOBS), 'look', {});
    const there = await t.next(BOBS, at);
    expect(await t.titles(there)).toEqual(BOB_SEES);
    // In a chat where nothing runs it opens, and what goes on there after it is hers.
    bobs.end();
    await t.host.idle(`ws:${OPEN}`);
    await runAsAsker(asker(t.carol), () => byYourHand('fix the login', () => t.host.terminalLaunch(`ws:${OPEN}`, {} as never)));
    expect(await t.titles(await t.ask(undefined, OPEN))).toContain('carol notes');
    // What its tools send on is never the words she typed herself.
    expect(t.terminals.at(-1)!(() => takeYourHand('fix the login'))).toBe(false);
  }, 60_000);

  it('a sentinel’s chat where another member wrote last doesn’t go on for its owner', async () => {
    const t = await scene();
    const watch = 'chat-000000b3';
    t.put(item(watch, 'watcher', undefined, { askedBy: asker(t.bob, { sentinel: true }) }));
    t.set(watch, 'open');
    (await t.ask(t.carol, watch)).end();
    expect(await t.titles(await t.ask(undefined, watch))).not.toContain('bob notes');
  }, 60_000);

  it('the thread tools leave out a thread the member can’t see, and end only what is theirs', async () => {
    const t = await scene();
    const [hidden, shown, kid] = ['chat-000000b1', 'chat-000000b2', 'chat-000000b3'];
    const thread = (parent: string) => ({ parent: `ws:${parent}`, parentTitle: 'x', root: `ws:${OPEN}`, depth: 1, task: 'the quince task', startedAt: 1, owed: [], outcome: { state: 'done', summary: 'the quince answer', at: 2, delivered: true } });
    t.put(item(hidden, 'hidden thread', t.carol, { thread: thread(OPEN) }), item(shown, 'carol thread', t.carol, { thread: thread(OPEN) }));
    t.set(hidden, 'private');
    const { threads } = await t.ask(t.bob, OPEN);
    expect(await threads.status({})).toMatch(/carol thread/);
    expect(await threads.status({})).not.toMatch(/hidden thread/);
    const none = (await refusal(() => threads.status({ id: NOWHERE }))).replace(NOWHERE, 'X');
    for (const does of [() => threads.status({ id: hidden }), () => threads.message({ id: hidden, text: 'hi' }), () => threads.archive({ id: hidden }), () => threads.stop({ id: hidden }), () => threads.remove({ id: hidden })]) expect((await refusal(does)).replace(hidden, 'X')).toBe(none);
    for (const does of [() => threads.archive({ id: shown }), () => threads.stop({ id: shown })]) expect(await refusal(does)).toMatch(/another member/);
    // What goes with it counts too, and isn't named.
    t.put(item(shown, 'bob thread', t.bob, { thread: thread(OPEN) }), item(kid, 'hidden kid', t.carol, { thread: thread(shown) }));
    t.set(kid, 'private');
    expect(await refusal(() => threads.archive({ id: shown }))).toMatch(/The user can do it in the app/);
    expect(t.done).toEqual([]);
  }, 60_000);

  it('archive_worktree finds what the member sees, and never takes or names a hidden thread', async () => {
    const t = await scene();
    const tree = 'wt-0000000000bb';
    const kid = 'chat-000000bb';
    const mac = new MacAssistant({ store: t.store, dir: path.join(t.box.dir, 'mac'), selfId: () => t.self, viewIn: t.viewIn, archiveWorktree: async (id: string) => (t.done.push(`archive ${id}`), true) } as never);
    t.put(item(tree, 'bob-tree', t.bob, { kind: 'worktree' }), item(kid, 'hidden thread', t.carol, { thread: { parent: `ws:${tree}`, parentTitle: 'x', root: `ws:${tree}`, depth: 1, task: 'x', startedAt: 1, owed: [] } }));
    t.set(kid, 'private');
    const { within } = await t.ask(t.bob, BOBS);
    const archive = (worktree: string) => within(() => mac.tools(`ws:${BOBS}`).archiveWorktree({ worktree, confirmed: true }));
    const why = await refusal(() => archive(tree));
    expect(why).toMatch(/The user can do it in the app/);
    expect(why).not.toMatch(/hidden thread/);
    expect((await refusal(() => archive('layoffs-tree'))).replace('layoffs-tree', 'X')).toBe((await refusal(() => archive('nope'))).replace('nope', 'X'));
    expect(t.done).toEqual([]);
    t.put(item(tree, 'bob-tree', t.bob, { kind: 'worktree' }));
    await archive(tree);
    expect(t.done).toEqual([`archive ${tree}`]);
  }, 60_000);

  it('list_work and the board’s names leave another’s private work out', async () => {
    const t = await scene();
    const turn = await t.ask(t.bob, BOBS);
    const view = turn.within(() => t.viewIn(`ws:${BOBS}`))!;
    // Asked by no run (a terminal's leftover, a timer): what nobody may see.
    expect(listWork(t.viewIn(`ws:${OPEN}`)!.state())).not.toMatch(/bob notes|layoffs|carol notes/);
    const work = listWork(view.state());
    expect(work).toContain('watched chat');
    expect(work).not.toMatch(/layoffs|carol notes/);
    expect(view.asMember(() => t.box.factory!.view()).items.map((i) => i.title).sort()).toEqual(BOB_SEES);
    turn.end();
  }, 60_000);

  it('a list and a search make the member’s state one time, however many chats there are', async () => {
    const t = await scene();
    t.put(...Array.from({ length: 1000 }, (_, i) => item(`chat-1${String(i).padStart(7, '0')}`, `chat ${i}`, i % 4 ? t.carol : t.bob)));
    const view = runViewOf(t.session, `ws:${BOBS}`, () => t.bob.id)!;
    let made = 0;
    const deps = { state: () => (made++, view.state()), requester: t.self, here: `ws:${BOBS}`, chain: () => ({ chainId: 'c', hop: 0 }), only: view.sees };
    const at = performance.now();
    expect(chatRows(deps, { limit: 200 })).toHaveLength(200);
    expect(made).toBe(1);
    expect(chatHits(deps, 'quince', {})).toHaveLength(3);
    expect(made).toBe(2);
    if (process.env.PERF) console.log('ms', performance.now() - at);
  }, 60_000);

  it('a computer that is no factory has no view: its runs see all of its owner’s chats', () => {
    expect(runViewOf({ store: { getState: () => ({}) as never } }, 'ws:x', () => undefined)).toBeUndefined();
  });
});
