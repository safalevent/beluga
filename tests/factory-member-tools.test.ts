import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentPlace, AgentRunInput, ChatTools, ThreadTools } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { PRIVATE_TITLE } from '../src/core/chat-links/private-title.js';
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
});
