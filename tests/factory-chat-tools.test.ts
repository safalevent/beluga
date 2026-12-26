import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentPlace, AgentRunInput, ChatTools } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { MAX_CHAIN_MESSAGES, MAX_HOPS, MAX_PAIR_MESSAGES } from '../src/core/chat-links/guard.js';
import type { LogItem, Store } from '../src/core/store.js';
import type { FactoryChats } from '../src/core/chat-links/factories.js';
import { actsBook } from '../src/factory/acts-book.js';
import { serveFactoryChats } from '../src/factory/chats-here.js';
import { factoryChatsThere } from '../src/factory/chats-there.js';
import { runViewOf } from '../src/factory/run-view.js';
import { turnByOf } from '../src/factory/turns.js';
import type { BodyOf, ChatOrigin } from '../src/protocol.js';
import { useFactoryNet } from './factory-net.js';
import { currentAsker, runAsAsker } from '../src/core/client-context.js';
import { waitFor } from './helpers.js';

/**
 * The chat tools of a member's own agent, on the chats of a factory: a real link between a member's
 * Beluga and the factory's, which decides each call with the rules it has for that member's app.
 */

const net = useFactoryNet();

const MINE = 'chat-0000000a';
const CLAIMED = 'chat-0000000b';
const OPEN = 'chat-0000000c';
const VIEW_ONLY = 'chat-0000000d';
const SECRET = 'chat-0000000e';
const LET_IN = 'chat-0000000f';
const SOURCE = 'chat-000000aa';
/** Another factory's peer id. */
const FAR = 'f'.repeat(32);

type Install = Awaited<ReturnType<typeof net.install>>;
const by = (who: Install) => ({ kind: 'member', id: who.identity.peerId, name: who.name });
const chat = (id: string, name: string, askedBy?: unknown, extra: object = {}) => ({ id, name, kind: 'chat', projectId: 'chats', projectRoot: '/c', path: `/c/${id}`, createdAt: Date.now() + 60_000, ...(askedBy ? { askedBy } : {}), ...extra });
const said = (channel: string, text: string): LogItem => ({ id: `m-${channel}`, type: 'chat', channel, from: 'x', name: 'Someone', text, ts: 5000, byAgent: false }) as LogItem;

/** An agent host on an install: its agent keeps each prompt, and answers when told (or at once). */
function hostOn(at: Install, answers = true, factoryChats: FactoryChats = factoryChatsThere(at.session)) {
  const prompts: Array<{ channel: string; prompt: string; asker: string | undefined }> = [];
  const tools = new Map<string, ChatTools>();
  const finish = new Map<string, (text: string) => void>();
  const store: Store = at.store;
  const self = at.identity.peerId;
  const send = (body: { kind: string } & Record<string, unknown>): boolean => {
    if (body.kind !== 'agent_event') return true;
    const e = body as unknown as BodyOf<'agent_event'>;
    store.dispatch({ type: 'agent_event', owner: self, requestId: e.requestId, requester: e.requester, event: e.event, text: e.text, ts: Date.now(), channel: e.channel, ...(e.fromChat ? { fromChat: e.fromChat } : {}) });
    return true;
  };
  const host: AgentHost = new AgentHost({
    store,
    selfId: () => self,
    send: send as never,
    agent: () => ({
      run: (input: AgentRunInput) => {
        prompts.push({ channel: input.channel!, prompt: input.prompt, asker: currentAsker()?.id });
        if (input.chatTools) tools.set(input.channel!, input.chatTools);
        if (answers) return Promise.resolve(`done in ${input.channel}`);
        return new Promise<string>((resolve, reject) => {
          finish.set(input.channel!, resolve);
          input.signal.addEventListener('abort', () => reject(new Error('stopped')));
          input.onSteer?.(Object.assign(() => true, { status: () => ({ lastEventAt: Date.now(), between: false }) }) as never);
        });
      },
    }),
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true, canSee: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    workspaces: { place: (channel: string) => ({ cwd: `/c/${channel}`, additionalDirectories: [], autoEdit: true, onSession: () => undefined }) as unknown as AgentPlace, savedHistory: () => undefined, ensureLoaded: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
    factoryChats,
    runView: (channel, acts) => runViewOf(at.session, channel, acts),
    actsKept: actsBook(at.dir, () => 1),
  });
  Object.assign(at.session, { host, selfId: self });
  return { host, prompts, tools, finish };
}

const data = <T>(text: string): T => JSON.parse(/<chat_data>\n([\s\S]*)\n<\/chat_data>/.exec(text)![1]!) as T;
interface Listed { readonly chats: Array<{ ref: string; title: string; factory?: string; canSend?: boolean }>; readonly notRead?: Array<{ factory: string; why: string }> }

/** A factory, Alice (its admin) and Bob, with chats of both; Bob's own agent is at work in a chat on his computer. */
async function scene(opts: { answers?: boolean; older?: boolean; elsewhere?: FactoryChats } = {}) {
  const { box, alice, bob, fid } = await net.factoryWithTwo();
  const there = hostOn(box, opts.answers ?? true, opts.elsewhere);
  if (!opts.older) serveFactoryChats(box.session as never);
  box.store.dispatch({ type: 'projects', projects: [{ id: 'chats', name: 'Chats', root: '/c', workspaces: [
    chat(MINE, 'test chat', by(bob)),
    chat(CLAIMED, 'claimed chat'),
    chat(OPEN, 'open chat', by(alice)),
    chat(VIEW_ONLY, 'watched chat', by(alice)),
    chat(SECRET, 'layoffs plan', by(alice)),
    chat(LET_IN, 'let in chat', by(alice)),
  ] }] } as never);
  const access = box.factory!.access;
  const state = () => box.store.getState();
  access.claim(state(), bob.identity.peerId, false, { kind: 'chat', id: CLAIMED });
  access.set(state(), alice.identity.peerId, true, { kind: 'chat', id: OPEN }, 'open');
  access.set(state(), alice.identity.peerId, true, { kind: 'chat', id: VIEW_ONLY }, 'claimed');
  access.set(state(), alice.identity.peerId, true, { kind: 'chat', id: LET_IN }, 'private', [bob.identity.peerId]);
  for (const id of [MINE, OPEN, VIEW_ONLY, SECRET]) box.store.dispatch({ type: 'history', channel: `ws:${id}`, items: [said(`ws:${id}`, `the quince is in ${id}`)] });
  bob.store.dispatch({ type: 'projects', projects: [{ id: 'chats', name: 'Chats', root: '/c', workspaces: [chat(SOURCE, 'my source chat')] }] } as never);
  bob.store.dispatch({ type: 'projects_loaded' } as never);
  box.store.dispatch({ type: 'projects_loaded' } as never);
  const here = hostOn(bob, false);
  const start = async (origin?: Partial<ChatOrigin>): Promise<ChatTools> => {
    void here.host.onAgentRequest(bob.identity.peerId, { kind: 'agent_request', requestId: randomUUID(), prompt: 'go', viaAgent: false, channel: `ws:${SOURCE}`, urgent: false, plan: false, ...(origin ? { origin: { ref: `${bob.identity.peerId}/ws:chat-000000bb`, title: 'x', agent: { runtime: 'claude', label: 'Claude' }, chainId: 'c1', hop: 1, messageId: 'm0', ...origin } } : {}) });
    await waitFor(() => here.tools.has(`ws:${SOURCE}`));
    return here.tools.get(`ws:${SOURCE}`)!;
  };
  await waitFor(() => bob.store.getState().factories?.some((f) => f.online && (opts.older || f.chats)));
  const ref = (id: string): string => `${box.identity.peerId}/ws:${id}`;
  return { box, alice, bob, fid, there, here, start, ref, access };
}

describe('the chat tools on a factory’s chats', () => {
  it('finds, reads and searches what the member sees, and nothing of another member’s private chat', async () => {
    const t = await scene();
    const tools = await t.start();
    const listed = data<Listed>(await tools.list({}));
    const there = listed.chats.filter((c) => c.factory);
    expect(there.map((c) => [c.title, c.factory, c.canSend]).sort()).toEqual([
      ['claimed chat', 'build-box', true],
      ['let in chat', 'build-box', true],
      ['open chat', 'build-box', true],
      ['test chat', 'build-box', true],
      ['watched chat', 'build-box', false],
    ]);
    expect(listed.chats.some((c) => c.title === 'my source chat' && !c.factory)).toBe(true);
    expect(there.find((c) => c.title === 'test chat')!.ref).toBe(t.ref(MINE));

    expect(await tools.read(t.ref(VIEW_ONLY), {})).toContain(`the quince is in`);
    const found = await tools.search('quince', {});
    expect(found).toContain('watched chat');
    expect(`${JSON.stringify(listed)}${found}`).not.toMatch(/layoffs|chat-0000000e/);
    // A chat that isn't loaded is searched in its saved words, and those name the private one: not a word to find it by.
    Object.assign(t.box.session, { workspaces: { savedHistory: (id: string) => (id === CLAIMED ? [said(`ws:${id}`, `the kiwi went to ${SECRET}`)] : []), ensureLoaded: () => undefined, conversationOf: () => undefined } });
    expect(data<Listed>(await tools.search('kiwi', {})).chats.map((c) => c.title)).toEqual(['claimed chat']);
    expect(data<Listed>(await tools.search('0000000e', {})).chats.map((c) => c.title)).not.toContain('claimed chat');
    // A private chat and one that isn't there have the same answer.
    const why = (id: string) => Promise.resolve().then(() => tools.read(t.ref(id), {})).then(() => '', (e: Error) => e.message);
    expect(await why(SECRET)).toMatch(/^not_found:/);
    expect(await why(SECRET)).toBe(await why('chat-0000dead'));
  }, 60_000);

  it('sends to each chat the member writes in, as an agent and on their account, and refuses the rest', async () => {
    const t = await scene();
    const tools = await t.start();
    for (const id of [MINE, CLAIMED, OPEN, LET_IN]) {
      const receipt = JSON.parse(await tools.send(t.ref(id), 'please look', { reply: 'wanted' })) as { message_id: string };
      const answer = JSON.parse(await tools.wait(receipt.message_id, 20)) as { state: string; answer: string };
      expect(answer).toMatchObject({ state: 'answered', answer: `done in ws:${id}` });
      const { prompt } = t.there.prompts.find((p) => p.channel === `ws:${id}`)!;
      expect(prompt).toContain('An agent wrote it, not your user');
      // Alice is an admin, so she sees them all: the title of Bob's own chat stays his.
      expect(prompt).not.toContain('my source chat');
      // It is no message of Bob's own hand: what only that unlocks stays shut.
      expect(turnByOf(t.box.session, `ws:${id}`)).not.toBe(t.bob.identity.peerId);
    }
    // The words name another member's private chat by its id: refused, as from the app.
    await expect(tools.send(t.ref(MINE), `see worktree:${SECRET}`, {})).rejects.toThrow(/^names_hidden:/);
    await expect(tools.send(t.ref(VIEW_ONLY), 'hi', {})).rejects.toThrow(/^view_only:.*build-box/);
    const refused = (id: string) => tools.send(t.ref(id), 'hi', {}).then(() => '', (e: Error) => e.message);
    expect(await refused(SECRET)).toMatch(/^not_found:/);
    expect(await refused(SECRET)).toBe(await refused('chat-0000dead'));
    expect(t.there.prompts.map((p) => p.channel)).not.toContain(`ws:${VIEW_ONLY}`);
    expect(t.there.prompts.map((p) => p.channel)).not.toContain(`ws:${SECRET}`);
  }, 60_000);

  it('gives the agent there no way to the member’s computer, and one answer to two sends with one id', async () => {
    const t = await scene({ answers: false });
    const tools = await t.start();
    const both = await Promise.all([1, 2].map(() => tools.send(t.ref(VIEW_ONLY), 'hi', { requestId: 'same' }).then(() => 'sent', (e: Error) => e.message)));
    expect(both[0]).toMatch(/^view_only:/);
    expect(both[1]).toBe(both[0]);
    // What asks the member's computer goes by memberRun: their own message started the run, and only theirs.
    await tools.send(t.ref(MINE), 'please look', {});
    await waitFor(() => t.there.finish.has(`ws:${MINE}`));
    expect(t.there.host.memberRun(`ws:${MINE}`)).toBeUndefined();
    t.there.finish.get(`ws:${MINE}`)!('done');
    await t.there.host.idle(`ws:${MINE}`);
    t.there.finish.clear();
    // Nor when it joins a run that their own message started.
    await runAsAsker(by(t.bob) as never, async () => {
      const requestId = randomUUID();
      t.there.host.markYours(requestId);
      await t.there.host.onAgentRequest(t.box.identity.peerId, { kind: 'agent_request', requestId, prompt: 'mine', viaAgent: false, channel: `ws:${MINE}`, urgent: false, plan: false });
    });
    await waitFor(() => t.there.finish.has(`ws:${MINE}`));
    expect(t.there.host.memberRun(`ws:${MINE}`)?.member).toBe(t.bob.identity.peerId);
    expect(JSON.parse(await tools.send(t.ref(MINE), 'and this', { mode: 'steer' }))).toMatchObject({ delivery: 'steered' });
    expect(t.there.host.memberRun(`ws:${MINE}`)).toBeUndefined();
  }, 60_000);

  it('keeps an answer from a member who lost sight of the chat', async () => {
    const t = await scene({ answers: false });
    const tools = await t.start();
    const { message_id } = JSON.parse(await tools.send(t.ref(LET_IN), 'please look', {})) as { message_id: string };
    t.access.set(t.box.store.getState(), t.alice.identity.peerId, true, { kind: 'chat', id: LET_IN }, 'private', []);
    await waitFor(() => t.there.finish.has(`ws:${LET_IN}`));
    t.there.finish.get(`ws:${LET_IN}`)!('the secret answer');
    await expect(tools.wait(message_id, 5)).rejects.toThrow(/^not_found:/);
  }, 60_000);

  it('holds the hop, chain and rate limits across the link', async () => {
    const t = await scene();
    const deep = await t.start({ hop: MAX_HOPS });
    await expect(deep.send(t.ref(MINE), 'again', {})).rejects.toThrow(/^hop_limit:/);

    const u = await scene();
    const tools = await u.start();
    // Another member is in this chat: the rate limits of a shared chat hold, and the factory counts them.
    for (let i = 0; i < MAX_PAIR_MESSAGES; i++) await tools.wait((JSON.parse(await tools.send(u.ref(OPEN), `n${i}`, {})) as { message_id: string }).message_id, 20);
    await expect(tools.send(u.ref(OPEN), 'one more', {})).rejects.toThrow(/^pair_rate:/);
    // His own has none, but the chain ends.
    for (let i = MAX_PAIR_MESSAGES; i < MAX_CHAIN_MESSAGES; i++) await tools.wait((JSON.parse(await tools.send(u.ref(MINE), `m${i}`, {})) as { message_id: string }).message_id, 20);
    await expect(tools.send(u.ref(MINE), 'too many', {})).rejects.toThrow(/^chain_limit:/);
  }, 90_000);

  it('names a factory that is offline: nothing is sent, and the local chats are still listed', async () => {
    const t = await scene();
    const tools = await t.start();
    const sentBefore = t.there.prompts.length;
    await t.box.stop();
    await waitFor(() => t.bob.store.getState().factories?.every((f) => !f.online));
    await expect(tools.send(t.ref(MINE), 'hi', { requestId: 'r1' })).rejects.toThrow(/^offline:.*build-box/);
    expect(t.there.prompts.length).toBe(sentBefore);
    const listed = data<Listed>(await tools.list({}));
    expect(listed.chats.map((c) => c.title)).toEqual(['my source chat']);
    expect(listed.notRead).toEqual([{ factory: 'build-box', why: expect.stringContaining('offline') }]);
  }, 60_000);

  it('says that an older factory needs an update', async () => {
    const t = await scene({ older: true });
    const tools = await t.start();
    await expect(tools.send(t.ref(MINE), 'hi', {})).rejects.toThrow(/^factory_older:.*build-box/);
    expect(data<Listed>(await tools.list({})).notRead).toEqual([{ factory: 'build-box', why: expect.stringContaining('older') }]);
  }, 60_000);

  it('the run a send starts there acts for the member who sent it, whoever’s chat it is in', async () => {
    const asked: string[] = [];
    // The factory's own user is in a factory too: no member's run reaches it.
    const elsewhere: FactoryChats = { places: () => [{ id: 'far', owner: FAR, name: 'far-box', state: 'online' }], call: async (_place, method) => (asked.push(method), { chats: [] }) as never };
    const t = await scene({ answers: false, elsewhere });
    const tools = await t.start();
    const titles = async (): Promise<string[]> => data<Listed>(await t.there.tools.get(`ws:${OPEN}`)!.list({})).chats.map((c) => c.title).sort();
    const bobSees = ['claimed chat', 'let in chat', 'open chat', 'test chat', 'watched chat'];
    const alices = async (): Promise<void> => {
      t.there.finish.delete(`ws:${OPEN}`);
      await runAsAsker(by(t.alice) as never, async () => {
        const requestId = randomUUID();
        t.there.host.markYours(requestId);
        await t.there.host.onAgentRequest(t.box.identity.peerId, { kind: 'agent_request', requestId, prompt: 'mine', viaAgent: false, channel: `ws:${OPEN}`, urgent: false, plan: false });
      });
      await waitFor(() => t.there.finish.has(`ws:${OPEN}`));
    };
    const end = async (answer: string): Promise<void> => (t.there.finish.get(`ws:${OPEN}`)!(answer), t.there.host.idle(`ws:${OPEN}`));

    // Alice, whose chat it is, had the last turn, and hers sees her private chat.
    await alices();
    expect(await titles()).toContain('layoffs plan');
    await end('done');
    t.there.finish.clear();
    const { message_id } = JSON.parse(await tools.send(t.ref(OPEN), 'what is going on here?', {})) as { message_id: string };
    await waitFor(() => t.there.finish.has(`ws:${OPEN}`));
    expect(t.there.prompts.at(-1)!.asker).toBe(t.bob.identity.peerId);
    expect(await titles()).toEqual(bobSees);
    const run = t.there.tools.get(`ws:${OPEN}`)!;
    expect(await run.search('quince', {})).not.toMatch(/layoffs|chat-0000000e/);
    const why = (work: () => unknown) => Promise.resolve().then(work).then(() => 'allowed', (e: Error) => e.message);
    for (const does of [(id: string) => run.read(t.ref(id), {}), (id: string) => run.send(t.ref(id), 'hi', {})]) {
      expect(await why(() => does(SECRET))).toMatch(/^not_found:/);
      expect(await why(() => does(SECRET))).toBe(await why(() => does('chat-0000dead')));
    }
    expect(await why(() => run.send(`${FAR}/ws:chat-00000001`, 'hi', {}))).toMatch(/^not_found:/);
    expect(asked).toEqual([]);
    // Its answer reaches Bob as his app would show it.
    await end(`it began in ${SECRET}`);
    expect(JSON.parse(await tools.wait(message_id, 20))).toMatchObject({ state: 'answered', answer: 'it began in private' });

    // Into a turn of Alice's, it leaves that turn to neither of them.
    await alices();
    await tools.send(t.ref(OPEN), 'and this', { mode: 'steer' });
    expect(await titles()).not.toContain('layoffs plan');
    expect(await titles()).not.toContain('test chat');
  }, 60_000);
});
