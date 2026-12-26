import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OwnTool, OwnTools } from '../src/agent/own-tools.js';
import { closeAllKeptSessions } from '../src/agent/runtime/claude/kept-sessions.js';
import { ClaudeOwnTools, type ToolsSession } from '../src/agent/runtime/claude/own-tools.js';
import { userComputerToolDef } from '../src/agent/user-computer-tool.js';
import { PictureReaders } from '../src/agent/runtime/reads-pictures.js';
import type { Session } from '../src/core/session.js';
import { userComputerOf } from '../src/core/user-computer.js';
import { encodeImage } from '../src/image/shrink.js';
import { MemberAsks, attachMemberAsks } from '../src/factory/ask-member.js';
import { chromePageRefused, inputShown } from '../src/machines/asked-tools.js';
import { type AskCard, FactoryAsks } from '../src/machines/factory-asks.js';
import { FactoryChats } from '../src/machines/factory-chats.js';
import { ComputerAnswer, type ComputerWant, MAX_PICTURE_BYTES } from '../src/shared/computer-ask.js';

/** A member's own tools for an agent on a factory (BLG-1703): their accounts only, and only with their yes. */

const BOX = '0123456789abcdef';
const OTHER_BOX = 'ffffffffffffffff';
const CHAT = 'ws:both-write-here';
const READ = 'mcp__slack__read_channel';
const POST = 'mcp__slack__send_message';
const slack = (name: string, readOnly: boolean): OwnTool => ({ name, server: 'slack', setup: 'work account', description: `${name.split('__')[2]} in Slack`, input: { type: 'object' }, readOnly });
const chrome = (name: string): OwnTool => ({ name: `mcp__claude-in-chrome__${name}`, server: 'claude-in-chrome', setup: '', description: name, input: {}, readOnly: false });

/** One member's computer, with a Slack account of its own. */
function computer(account: string, answer: 'yes' | 'no' | 'project' = 'yes') {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-own-tools-')));
  const clock = { now: 1_000_000 };
  const chats = new FactoryChats(path.join(base, 'chats.json'), () => clock.now);
  const cards: AskCard[] = [];
  const calls: { tool: string; input: unknown }[] = [];
  const say = { answer };
  const at = { setup: 'work account' };
  const shot = { data: 'x' };
  const own: OwnTools = {
    list: async () => ({ tools: [{ ...slack(READ, true), ...at }, slack(POST, false), ...['navigate', 'read_page', 'javascript_tool', 'browser_batch'].map(chrome)], without: [{ server: 'figma', status: 'needs-auth' }] }),
    call: async (_projects, _chrome, tool, input) => {
      calls.push({ tool: tool.name, input });
      return { content: [{ type: 'text', text: `as ${account}` }, { type: 'image', data: shot.data, mimeType: 'image/svg+xml' }] };
    },
  };
  const asks = new FactoryAsks({
    chats,
    projects: () => [],
    factoryName: () => 'lucebox',
    ask: async (card) => {
      cards.push(card);
      return say.answer;
    },
    file: path.join(base, 'always.json'),
    home: base,
    tools: () => own,
    now: () => clock.now,
  });
  let n = 0;
  const ask = (want: ComputerWant, factory = BOX): Promise<ComputerAnswer> =>
    new Promise((answered) => asks.port(factory).heard(`r${++n}`, { chat: CHAT, want }, { ack: () => undefined, answer: answered }));
  const use = (tool: string, input: Record<string, unknown> = {}, factory = BOX) => ask({ kind: 'tool', tool, input }, factory);
  return { asks, chats, cards, calls, say, clock, at, shot, ask, use };
}

vi.mock('../src/agent/runtime/claude/chrome-local-ids.js', () => ({ localChromeIds: async () => ['mine'] }));

describe('a chat two members write in', () => {
  it('each turn reaches only the accounts of the member who started it, and nobody’s turn reaches none', async () => {
    const ada = computer('ada@slack');
    const bo = computer('bo@slack');
    const links = new MemberAsks();
    for (const [id, c] of [['ada', ada], ['bo', bo]] as const) {
      c.chats.said(BOX, CHAT, []);
      const port = c.asks.port(BOX);
      links.add(id, { kind: 'member', id, name: id }, true, (f) => {
        if (f.t !== 'member_ask') return;
        port.heard(f.id, f.ask, { ack: (state) => links.heard(id, { t: 'member_ack', id: f.id, state }), answer: (answer) => links.heard(id, { t: 'member_answer', id: f.id, answer }) });
      });
    }
    let run: { member: string; signal: AbortSignal } | undefined;
    let runtime = 'opencode';
    const session = { host: { memberRun: () => run, runModel: () => ({ runtime }) }, store: { getState: () => ({ projects: [], sentinel: { items: [] } }), dispatch: () => undefined } } as unknown as Session;
    attachMemberAsks(session, links);
    const as = (member: string) => {
      run = { member, signal: new AbortController().signal };
      return userComputerOf(session, CHAT)!;
    };
    const post: ComputerWant = { kind: 'tool', tool: POST, input: { text: 'hi' } };
    const made = () => [ada.calls.length, bo.calls.length];

    expect((await as('ada')(post)).text).toContain('as ada@slack');
    expect(made()).toEqual([1, 0]);
    const bos = as('bo');
    expect((await bos(post)).text).toContain('as bo@slack');
    expect(made()).toEqual([1, 1]);
    // A picture is in what the tool gives the model, once the run's model reads them.
    bo.shot.data = encodeImage({ width: 1, height: 1, data: new Uint8Array(4) }, 'png').toString('base64');
    const seen = async () => (await userComputerToolDef(bos).handler({ tool: POST, input: { text: 'hi' } }, {})).content.map((x) => x.type);
    expect(await seen()).toEqual(['text']);
    runtime = 'claude';
    expect(await seen()).toEqual(['text', 'image']);
    // Somebody else wrote in that turn: it is no longer only Bo's.
    run = undefined;
    await bos(post);
    // A schedule's or a sentinel's turn has no member, so it has no such tool.
    expect(userComputerOf(session, CHAT)).toBeUndefined();
    expect(made()).toEqual([1, 3]);
  });
});

describe('a tool of yours', () => {
  it('is found without asking, and runs only after your yes to exactly that input', async () => {
    const c = computer('ada', 'no');
    expect((await c.use(POST)).state).toBe('not_here');
    c.chats.said(BOX, CHAT, []);
    const found = await c.ask({ kind: 'find', query: 'send a slack message' });
    expect(found.text.startsWith(POST)).toBe(true);
    expect(found.text).toContain('figma');
    expect(c.cards).toHaveLength(0);
    expect((await c.use(POST, { text: 'a' })).state).toBe('declined');
    // The same again is not asked again; another input is another ask.
    await c.use(POST, { text: 'a' });
    c.say.answer = 'project';
    expect(await c.use(POST, { text: 'b' })).toEqual({ state: 'sent', text: 'as ada\n[image left out: only text is sent]' });
    expect(c.cards.map((x) => [x.detail.includes('"b"'), x.project])).toEqual([[false, undefined], [true, undefined]]);
    // One that writes has no Always, whatever was answered.
    expect(c.asks.always()).toEqual([]);
    expect(c.calls).toEqual([{ tool: POST, input: { text: 'b' } }]);
  });

  it('Always is for one that only reads, for that factory, and asks again when the input names a secret', async () => {
    const c = computer('ada', 'project');
    for (const f of [BOX, OTHER_BOX]) c.chats.said(f, CHAT, []);
    await c.use(READ, { channel: 'C1' });
    c.say.answer = 'no';
    expect((await c.use(READ, { channel: 'C2' })).state).toBe('sent');
    // Another server under the same name is another tool.
    c.at.setup = 'another account';
    expect((await c.use(READ, { channel: 'C9' })).state).toBe('declined');
    c.at.setup = 'work account';
    expect((await c.use(READ, { channel: 'C2' }, OTHER_BOX)).state).toBe('declined');
    expect((await c.use(READ, { query: 'what is in .env ?' })).state).toBe('declined');
    for (const a of c.asks.always()) c.asks.forget(a.id);
    expect((await c.use(READ, { channel: 'C3' })).state).toBe('declined');
  });

  it('never gets the path of a key, a sign-in or a .env file, in any place of its input', async () => {
    const c = computer('ada');
    c.chats.said(BOX, CHAT, []);
    for (const at of ['~/.ssh/id_ed25519', 'file://~/.ssh/config', '.env', 'app/.env', '.%65nv', '~/.beluga/settings.json', 'id_rsa', 'My Project/.env', `~/${'./'.repeat(2100)}.ssh/config`, '/srv/a\n/../.env', 'https://../../.ssh/config']) {
      expect([at, (await c.use(READ, { a: [{ b: at }] })).state]).toEqual([at, 'refused']);
    }
    expect([c.cards.length, c.calls.length]).toEqual([0, 0]);
    // A message and a web page are not paths.
    for (const text of ['Hi team, see you at 5.', 'https://github.com/a/b/issues/1']) expect((await c.use(POST, { text })).state).toBe('sent');
  });

  it('Chrome asks once for a message, for an hour; what reads sign-ins or files is not there', async () => {
    const c = computer('ada');
    c.chats.said(BOX, CHAT, []);
    for (const t of ['javascript_tool', 'browser_batch']) expect((await c.use(`mcp__claude-in-chrome__${t}`)).state).toBe('refused');
    const page = 'mcp__claude-in-chrome__read_page';
    await c.use(page);
    await c.use(page);
    expect([c.cards.length, c.cards[0]!.project]).toEqual([1, undefined]);
    c.clock.now += 61 * 60_000;
    await c.use(page);
    expect(c.cards).toHaveLength(2);
    // Your next message is another ask.
    c.clock.now += 1;
    c.chats.said(BOX, CHAT, []);
    await c.use(page);
    expect(c.cards).toHaveLength(3);
  });

  it('sends a picture only when asked for one, made small enough, until the message has no room left', async () => {
    const c = computer('ada');
    c.chats.said(BOX, CHAT, []);
    const page = 'mcp__claude-in-chrome__read_page';
    const look = () => c.ask({ kind: 'tool', tool: page, input: {}, pictures: true });
    // Noise, as a PNG can't make it smaller.
    let seed = 1;
    const noise = (side: number) => encodeImage({ width: side, height: side, data: Uint8Array.from({ length: side * side * 4 }, (_, i) => (i % 4 === 3 ? 255 : (seed = (seed * 48271) % 2147483647) & 255)) }, 'png');
    c.shot.data = noise(64).toString('base64');
    expect((await c.use(page)).pictures).toBeUndefined();
    // Its kind is what its bytes say, whatever its server called it.
    expect((await look()).pictures).toEqual([{ mime: 'image/png', data: c.shot.data }]);
    c.shot.data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    expect((await look()).pictures).toBeUndefined();
    const big = noise(700);
    expect(big.length).toBeGreaterThan(MAX_PICTURE_BYTES);
    c.shot.data = big.toString('base64');
    const small = await look();
    expect(small.pictures?.[0]?.mime).toBe('image/jpeg');
    // The factory takes what is sent.
    expect(ComputerAnswer.safeParse(small).success).toBe(true);
    // Nearly 1 MB each: past the message's 20 MB the text still comes, without its picture.
    c.shot.data = Buffer.concat([noise(64), Buffer.alloc(MAX_PICTURE_BYTES - 64 * 1024)]).toString('base64');
    let last = await look();
    for (let n = 0; n < 30 && last.pictures; n++) last = await look();
    expect([last.state, last.pictures]).toEqual(['sent', undefined]);
    expect(last.text).toContain('as ada');
    expect((await c.use(page)).state).toBe('sent');
  });

  it('Chrome opens web pages only', () => {
    const refused = (url: string): boolean => chromePageRefused('mcp__claude-in-chrome__navigate', { url });
    expect(['https://a.b/c?d=1', 'github.com/x', 'localhost:3000', 'back'].filter(refused)).toEqual([]);
    const bad = ['file:///tmp/x', 'javascript:alert(1)', 'chrome://settings', 'view-source:https://a.b', 'data:text/html,x', ' FILE:///x', ''];
    expect(bad.filter(refused)).toEqual(bad);
  });

  it('a card shows what hides in the input', () => {
    const shown = inputShown({ text: `a\u202eb${' '.repeat(200)}c` });
    expect(shown).toContain('\\u{202e}');
    expect(shown).toContain('[200 spaces]');
  });
});

describe('whether a run’s model reads pictures', () => {
  it('is its server’s word, else whether it takes one, and no when nothing is known', async () => {
    const answers: Record<string, [number, unknown]> = {
      'http://ollama/api/show': [200, { capabilities: ['completion', 'vision'] }],
      'http://text/api/show': [200, { capabilities: ['completion'] }],
      'http://llama/props?model=m': [200, { modalities: { vision: false } }],
      'http://vllm/v1/chat/completions': [200, {}],
      'http://plain/v1/chat/completions': [400, { error: 'not a multimodal model' }],
      'http://busy/v1/chat/completions': [503, {}],
    };
    const fetched = (async (url: string) => {
      const [status, body] = answers[url] ?? [404, {}];
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    const readers = new PictureReaders({ fetch: fetched });
    const local = (baseUrl: string, runtime = 'local') => readers.reads({ runtime, target: { label: 'x', baseUrl, model: 'm', ...(baseUrl.endsWith('/v1') ? { format: 'openai' as const } : {}) } });
    expect(await Promise.all(['http://ollama', 'http://text', 'http://llama/v1', 'http://vllm/v1', 'http://plain/v1', 'http://busy/v1', 'http://away'].map((u) => local(u)))).toEqual([true, false, false, true, false, false, false]);
    // Busy is not an answer: it is asked again.
    answers['http://busy/v1/chat/completions'] = [200, {}];
    expect(await local('http://busy/v1')).toBe(true);
    expect(await Promise.all([readers.reads({ runtime: 'claude', model: 'opus' }), readers.reads({ runtime: 'opencode' }), readers.reads({ runtime: 'codex', model: 'local:x/m' }), local('http://ollama', 'codex')])).toEqual([true, false, false, false]);
  });
});

describe('ClaudeOwnTools', () => {
  afterEach(() => closeAllKeptSessions());

  it('lists what Claude Code would give a model, but not Beluga’s own server, and calls in the same session', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'own-tools-home-'));
    mkdirSync(path.join(home, 'w'));
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'my slack': { type: 'http', url: 'https://s' } } }));
    const up = (name: string, tools: McpServerStatus['tools'], said = name): McpServerStatus => ({ name, status: 'connected', serverInfo: { name: said, version: '1' }, tools });
    const asked: unknown[] = [];
    let opened = 0;
    const open = (): ToolsSession => {
      opened++;
      return {
        statuses: async () => [up('my slack', [{ name: 'read', annotations: { readOnly: true } }, { name: 'post' }]), up('helper', [{ name: 'chat_send' }], 'beluga'), { name: 'figma', status: 'needs-auth' }],
        definitions: async () => ['mcp__my_slack__read', 'mcp__my_slack__post', 'mcp__helper__chat_send'].map((name) => ({ name, description: 'd', input_schema: { type: 'object' } })),
        channel: {
          request: async (req) => {
            asked.push(req);
            if (asked.length > 1) throw new Error('bad input');
            return { response: { content: [{ type: 'text', text: 'ok' }] } };
          },
        },
        reconnect: async () => undefined,
        close: () => undefined,
      };
    };
    const own = new ClaudeOwnTools(open, { cwd: path.join(home, 'w'), home, connectorsMs: 0, pollMs: 1 });
    const list = await own.list([], false);
    expect(list.tools.map((t) => [t.name, t.server, t.readOnly])).toEqual([['mcp__my_slack__read', 'my slack', true], ['mcp__my_slack__post', 'my slack', false]]);
    expect(list.without).toEqual([{ server: 'figma', status: 'needs-auth' }]);
    await own.call([], false, list.tools[1]!, { text: 'x' }, new AbortController().signal);
    expect(asked).toMatchObject([{ tool: 'mcp__my_slack__post', arguments: { text: 'x' } }]);
    // One that fails, or was stopped before it began, leaves the session to the others.
    await expect(own.call([], false, list.tools[1]!, {}, new AbortController().signal)).rejects.toThrow('bad input');
    await expect(own.call([], false, list.tools[1]!, {}, AbortSignal.abort())).rejects.toThrow('Stopped');
    expect([asked.length, opened]).toEqual([2, 1]);
  });

  it('a member’s Chrome steps go to a Chrome on that member’s computer only (BLG-1789)', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'own-tools-home-'));
    const ran: string[] = [];
    const browsers = [{ deviceId: 'mine', inUse: false }, { deviceId: 'theirs', inUse: true }];
    const state = { connected: browsers };
    const open = (): ToolsSession => ({
      statuses: async () => [{ name: 'claude-in-chrome', status: 'connected', tools: [{ name: 'navigate' }] }],
      definitions: async () => [{ name: 'mcp__claude-in-chrome__navigate', description: 'd', input_schema: { type: 'object' } }],
      channel: {
        request: async (req) => {
          const step = String(req.tool).split('__')[2]!;
          const { deviceId } = req.arguments as { deviceId?: string };
          if (step === 'select_browser') state.connected = state.connected.map((b) => ({ ...b, inUse: b.deviceId === deviceId }));
          if (step === 'navigate') ran.push(state.connected.find((b) => b.inUse)!.deviceId);
          return { response: { content: [{ type: 'text', text: JSON.stringify(state.connected) }] } };
        },
      },
      reconnect: async () => undefined,
      close: () => undefined,
    });
    const own = new ClaudeOwnTools(open, { cwd: home, home, connectorsMs: 0, pollMs: 1 });
    const { tools } = await own.list([], true);
    const step = () => own.call([], true, tools[0]!, { url: 'https://a.b' }, new AbortController().signal);
    expect((await step()).isError).toBeUndefined();
    expect(ran).toEqual(['mine']);
    state.connected = [{ deviceId: 'theirs', inUse: true }];
    const stopped = await step();
    expect(stopped).toMatchObject({ isError: true });
    expect(JSON.stringify(stopped.content)).toContain('connected on the user’s computer');
    expect(ran).toEqual(['mine']);
  });
});
