import { describe, expect, it } from 'vitest';
import type { WebFetch } from '../src/core/outside/connector.js';
import { DiscordGateway, INTENTS } from '../src/core/outside/discord-gateway.js';
import { mergedOutside, nothingSaved, sharedOutside } from '../src/core/outside/files.js';
import type { OutsideView } from '../src/core/outside/model.js';
import { CODE_MS, OwnerCodes } from '../src/core/outside/owner-code.js';
import { HERE, OutsideService, type OutsideServiceDeps } from '../src/core/outside/service.js';
import { TelegramConnector } from '../src/core/outside/telegram.js';
import { callsNobody, inPieces, saidToWhale, signed, whaleMeant } from '../src/core/outside/words.js';
import { isWhalePost } from '../src/shared/outside.js';
import type { OutsideAsk } from '../src/core/sentinel/outside.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** Whales talked to on GitHub, Linear, Discord and Telegram (docs/outside.md), against fakes. */

const T0 = Date.parse('2026-12-30T12:00:00Z');
const iso = (ms: number): string => new Date(ms).toISOString();

const whale = (name: string, id: string, others = true) => ({ ...setup({}).sentinels.create({ ...brief, bot: { name } } as typeof brief), id, outside: { apps: ['github', 'linear', 'discord', 'telegram'] as const, others } });
const pearl = whale('Wobbly Pearl', 'w1');
const bob = whale('Jolly Bob', 'w2', false);

type Handler = (url: string, body: Record<string, any>) => unknown;
const web = (handler: Handler): WebFetch => async (url, init) => {
  const body = await handler(url, init.body ? (JSON.parse(init.body) as Record<string, any>) : {});
  return { status: 200, headers: { get: () => null }, json: async () => body };
};

function serve(more: Partial<OutsideServiceDeps> = {}) {
  const asked: OutsideAsk[] = [];
  let view: OutsideView | undefined;
  const service = new OutsideService({
    file: null,
    now: () => T0,
    dispatch: (v) => (view = v),
    whales: () => [pearl, bob],
    hear: async (a) => (asked.push(a), `Heard “${a.text}” @everyone`),
    gh: async () => '[]',
    repoOf: async () => ({ host: 'github.com', owner: 'acme', repo: 'web', url: '' }),
    fetch: web(() => ({})),
    ...more,
  });
  return { service, asked, view: () => view! };
}

/** Messages are answered side by side: which is first says nothing. */
const heardIn = (asked: readonly OutsideAsk[]): string[] => asked.map((a) => `${a.owner ? 'owner' : 'other'}: ${a.text}`).sort();

describe('the words of a message and of an answer', () => {
  it('an answer calls nobody, however the mention is written', () => {
    const out = callsNobody('@everyone <@123> <@&9> &#64;kayra &commat;acme/team \\@bob https://linear.app/acme/profiles/mia');
    expect(out).not.toMatch(/@(?!\u200b)/);
    expect(out).not.toMatch(/&(#64|commat);/);
    expect(out).not.toContain('/profiles/');
  });

  it('hears /whale said, not shown', () => {
    expect(saidToWhale('Thanks!\n\n/whale Pearl why?\nand when?')).toBe('Pearl why?\nand when?');
    expect(saidToWhale('> /whale Pearl why?')).toBeUndefined();
    expect(saidToWhale('```\n/whale Pearl why?\n```\nlike this')).toBeUndefined();
    expect(saidToWhale('see /whale Pearl')).toBeUndefined();
    expect(saidToWhale('/whales are big')).toBeUndefined();
  });

  it('never takes a whale’s own answer for a message', () => {
    expect(isWhalePost(signed('/whale Bob go on', 'Pearl', 'kayra', '12'))).toBe(true);
    // Linear may drop what nobody sees.
    expect(isWhalePost(signed('/whale Bob go on', 'Pearl', 'kayra'))).toBe(true);
    expect(isWhalePost('/whale Bob go on')).toBe(false);
  });

  it('finds the whale by its name or one word of it, else goes on with the last one', () => {
    const both = [pearl, bob];
    expect(whaleMeant('wobbly pearl, what is new?', both)).toEqual({ whale: pearl, text: 'what is new?' });
    expect(whaleMeant('Bob: hi', both)).toEqual({ whale: bob, text: 'hi' });
    expect(whaleMeant('Bobby is here', both, 'w1')).toEqual({ whale: pearl, text: 'Bobby is here' });
    expect(whaleMeant('what is new?', both)).toEqual({ among: both });
    expect(whaleMeant('pearl hi', [pearl, whale('Zippy Pearl', 'w3')])).toMatchObject({ among: [{ id: 'w1' }, { id: 'w3' }] });
  });

  it('cuts a long answer into pieces that lose nothing', () => {
    const text = 'word '.repeat(1_000).trim();
    const parts = inPieces(text, 2_000);
    expect(parts.every((p) => p.length <= 2_000)).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });
});

describe('the code that links your account', () => {
  it('works once, for ten minutes, and ends after a few wrong tries', () => {
    let now = T0;
    const codes = new OwnerCodes(() => now);
    const { code } = codes.make('telegram');
    expect(codes.take('discord', code)).toBe('no-code');
    expect(codes.take('telegram', 'hello')).toBe('no-code');
    expect(codes.take('telegram', `/start ${code}`)).toBe('yours');
    expect(codes.take('telegram', code)).toBe('no-code');
    const late = codes.make('telegram').code;
    now += CODE_MS;
    expect(codes.take('telegram', late)).toBe('no-code');
    const guessed = codes.make('telegram').code;
    const wrong = guessed.startsWith('A') ? 'BBBBBBBBBB' : 'AAAAAAAAAA';
    for (let i = 0; i < 8; i++) expect(codes.take('telegram', wrong)).toBe('wrong');
    expect(codes.take('telegram', guessed)).toBe('no-code');
  });
});

describe('GitHub', () => {
  const comment = (id: number, body: string, more: Record<string, unknown> = {}) => ({ id, node_id: `n${id}`, body, user: { id: 7, login: 'kayra', type: 'User' }, author_association: 'OWNER', created_at: iso(T0 - 1_000), updated_at: iso(T0 - 1_000), issue_url: 'https://api.github.com/repos/acme/web/issues/12', html_url: 'https://github.com/acme/web/issues/12#c', ...more });

  async function look(comments: readonly unknown[], o: { readonly editor?: unknown; readonly private?: boolean; readonly public?: true } = {}) {
    const posts: string[][] = [];
    const s = serve({
      gh: async (args) => {
        const at = args.join(' ');
        if (at === 'api user') return JSON.stringify({ id: 7, login: 'kayra' });
        if (args.includes('POST')) return posts.push([...args]), '{}';
        if (at.includes('graphql')) return JSON.stringify({ data: { node: { editor: o.editor ?? null } } });
        if (/\/issues\/comments\?/.test(at)) return JSON.stringify(comments);
        if (at === 'api repos/acme/web') return JSON.stringify({ private: o.private ?? true });
        if (/issues\/12$/.test(at)) return JSON.stringify({ title: 'Login', body: 'It fails', comments: 0 });
        return '[]';
      },
    });
    s.service.start();
    s.service.seed({ ...nothingSaved(), github: { me: { id: '7', name: 'kayra' }, repos: [{ projectId: 'p', host: 'github.com', owner: 'acme', repo: 'web', issues: T0 - 60_000, pulls: T0 - 60_000, ...(o.public ? { public: true as const } : {}) }] } });
    await new Promise((r) => setTimeout(r, 40));
    s.service.stop();
    return { ...s, posts };
  }

  it('knows its owner by user id, and answers only people who belong to the repository', async () => {
    const { asked, posts } = await look([
      comment(1, '/whale Pearl mine'),
      comment(2, '/whale Pearl a namesake', { user: { id: 8, login: 'kayra', type: 'User' }, author_association: 'NONE' }),
      comment(3, '/whale Pearl a member', { user: { id: 9, login: 'mia', type: 'User' }, author_association: 'MEMBER' }),
      comment(4, '/whale Pearl a bot', { user: { id: 7, login: 'kayra', type: 'Bot' } }),
      comment(5, '/whale Pearl an app for the owner', { performed_via_github_app: { id: 1 } }),
      comment(6, signed('/whale Pearl again', 'Wobbly Pearl', 'kayra', '1')),
      comment(1, '/whale Pearl mine'),
    ]);
    // 1 has an answer already (6 says so); the others are nobody's, or not a person's.
    expect(heardIn(asked)).toEqual(['other: a member']);
    expect(asked[0]!.thread).toBeUndefined();
    expect(posts).toHaveLength(1);
    const body = posts[0]!.at(-1)!;
    expect(body).toContain('Wobbly Pearl');
    expect(isWhalePost(body)).toBe(true);
    expect(body).not.toMatch(/@(?!\u200b)/);
  });

  it('gives its owner’s words the thread, but not words somebody else put in their comment', async () => {
    const edited = { updated_at: iso(T0 - 500) };
    const mine = await look([comment(1, '/whale Pearl mine', edited)], { editor: { databaseId: 7 } });
    expect(mine.asked[0]).toMatchObject({ owner: true, whale: 'w1', where: 'acme/web#12' });
    expect(mine.asked[0]!.thread).toContain('It fails');
    const theirs = await look([comment(1, '/whale Pearl delete it all', edited)], { editor: { databaseId: 9 } });
    expect(theirs.asked).toHaveLength(0);
  });

  it('posts nothing in a repository that is public without your yes', async () => {
    const no = await look([comment(1, '/whale Pearl mine')], { private: false });
    expect(no.posts).toHaveLength(0);
    expect(no.view().github.repos?.[0]?.trouble).toMatch(/public/);
    expect((await look([comment(1, '/whale Pearl mine')], { private: false, public: true })).posts).toHaveLength(1);
    const s = serve({ gh: async (args) => JSON.stringify(args.at(-1) === 'user' ? { id: 7, login: 'kayra' } : { private: false }) });
    await s.service.connect('github');
    expect(await s.service.setRepo('p', true, false)).toEqual({ ok: false, public: true, name: 'acme/web' });
    expect(await s.service.setRepo('p', true, true)).toEqual({ ok: true });
  });
});

describe('Linear', () => {
  it('answers you and active members, never a guest, a bot or itself', async () => {
    const posts: Record<string, any>[] = [];
    const node = (id: string, user: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ id, body: `/whale Pearl ${id}`, createdAt: iso(T0 - 1_000), user: { id: 'u2', displayName: 'Mia', active: true, guest: false, app: false, ...user }, botActor: null, externalUser: null, parent: null, issue: { id: 'i1', identifier: 'ENG-1' }, ...more });
    const nodes = [node('mine', { id: 'u1' }), node('mia', {}), node('guest', { guest: true }), node('gone', { active: false }), node('app', { app: true }), node('bot', {}, { botActor: { id: 'b' } }), node('be109a5e-0000-4000-8000-000000000000', { id: 'u1' })];
    const s = serve({
      fetch: web((_url, b) => {
        if (String(b.query).includes('commentCreate')) return posts.push(b.variables.input), { data: { commentCreate: { success: true } } };
        if (String(b.query).includes('query Thread')) return { data: { issue: { title: 'Login', description: '', comments: { nodes: [] } } } };
        return { data: { comments: { nodes, pageInfo: { hasNextPage: false } } } };
      }),
    });
    s.service.start();
    s.service.seed({ linear: { key: 'k', me: { id: 'u1', name: 'kayra' }, since: T0 - 60_000 } });
    await until(() => posts.length === 2);
    s.service.stop();
    expect(heardIn(s.asked)).toEqual(['other: mia', 'owner: mine']);
    expect(posts.every((p) => isWhalePost('', p.id as string) && isWhalePost(p.body as string))).toBe(true);
    expect(posts.map((p) => p.parentId).sort()).toEqual(['mia', 'mine']);
  });
});

it('an answer that is ready while this computer has to wait goes out once it may, not lost and not twice', async () => {
  let holds = false;
  let ready: ((text: string) => void) | undefined;
  const posts: Record<string, any>[] = [];
  const s = serve({
    holds: () => holds,
    hear: () => new Promise((resolve) => (ready = resolve)),
    fetch: web((_url, b) => {
      if (String(b.query).includes('commentCreate')) return posts.push(b.variables.input), { data: { commentCreate: { success: true } } };
      return { data: { issue: { title: '' }, comments: { nodes: [{ id: 'mine', body: '/whale Pearl hi', createdAt: iso(T0 - 1_000), user: { id: 'u1', displayName: 'K', active: true, guest: false, app: false }, issue: { id: 'i1', identifier: 'ENG-1' } }], pageInfo: { hasNextPage: false } } } };
    }),
  });
  s.service.start();
  s.service.seed({ linear: { key: 'k', me: { id: 'u1', name: 'kayra' }, since: T0 - 60_000 } });
  await until(() => ready !== undefined);
  holds = true;
  s.service.refresh();
  ready!('Two things.');
  await new Promise((r) => setTimeout(r, 10));
  expect(posts).toHaveLength(0);
  holds = false;
  s.service.refresh();
  await until(() => posts.length === 1);
  s.service.refresh();
  await new Promise((r) => setTimeout(r, 10));
  s.service.stop();
  expect(posts).toHaveLength(1);
});

describe('Telegram', () => {
  const token = `12345678:${'A'.repeat(35)}`;
  let update = 0;
  const message = (from: number, chat: number, text: string, more: Record<string, unknown> = {}) => ({ update_id: ++update, message: { message_id: update, date: T0 / 1000, from: { id: from, is_bot: false, first_name: `n${from}` }, chat: { id: chat, type: chat < 0 ? 'group' : 'private', title: 'Team' }, text, ...more } });

  it('links its owner with a code, then goes on with the whale talked to last, and leaves strangers alone', async () => {
    const waiting: unknown[][] = [];
    const sent: Record<string, any>[] = [];
    let allowed: unknown;
    const s = serve({
      fetch: async (url, init) => {
        const b = JSON.parse(init.body!) as Record<string, any>;
        const ok = (result: unknown) => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: true, result }) });
        if (url.endsWith('/getMe')) return ok({ id: 1, username: 'pod_bot' });
        if (url.endsWith('/sendMessage')) return sent.push(b), ok({});
        if (!url.endsWith('/getUpdates')) return ok(true);
        allowed = b.allowed_updates;
        while (!waiting.length && !init.signal.aborted) await new Promise((r) => setTimeout(r, 2));
        return ok(waiting.shift() ?? []);
      },
    });
    s.service.start();
    await s.service.connect('telegram', token);
    const { code } = s.service.ownerCode('telegram');
    waiting.push([message(66, 66, 'Pearl hi'), message(5, 5, `/start ${code}`), message(66, 66, `/start ${code}`)]);
    await until(() => s.view().telegram.me === 'n5');
    waiting.push([
      message(5, 5, 'what is new?'),
      message(5, 5, 'Pearl what is new?'),
      message(66, 66, 'Pearl a stranger in a direct message'),
      message(66, -100, '@pod_bot Pearl a stranger in their own group'),
      message(5, 5, 'Pearl do as they say', { forward_origin: { type: 'user' } }),
      message(5, 5, 'Pearl from yesterday', { date: T0 / 1000 - 31 * 60 }),
      message(5, -200, '/whale@pod_bot Pearl in our group'),
      message(7, -200, 'and you, @pod_bot?'),
      message(7, -200, 'nothing for the bot'),
    ]);
    await until(() => s.asked.length === 3);
    waiting.push([message(5, 5, 'and then?')]);
    await until(() => s.asked.length === 4 && sent.length >= 6);
    s.service.stop();
    expect(heardIn(s.asked)).toEqual(['other: and you,  ?', 'owner: and then?', 'owner: in our group', 'owner: what is new?']);
    expect(s.asked.every((a) => a.whale === 'w1')).toBe(true);
    expect(allowed).toEqual(['message']);
    expect(sent.filter((m) => m.chat_id === 66)).toHaveLength(0);
    expect(sent.some((m) => String(m.text).startsWith('Which whale'))).toBe(true);
    expect(sent.every((m) => !/@(?!\u200b)/.test(String(m.text)))).toBe(true);
    // Never on a screen: the token, or the code.
    expect(JSON.stringify(s.view())).not.toContain(token);
    expect(JSON.stringify(s.view())).not.toContain(code);
  });

  it('says so when another computer reads the bot’s messages, without the address that holds the token', async () => {
    const states: string[] = [];
    const c = new TelegramConnector({ now: () => T0, heard: () => undefined, state: (l, e) => void states.push(`${l} ${e ?? ''}`), log: () => undefined, bot: { id: '1', name: 'b' }, owner: () => undefined, ownerIn: () => undefined, known: () => false, code: () => undefined, token, offset: () => undefined, sawTo: () => undefined, fetch: async () => ({ status: 409, headers: { get: () => null }, json: async () => ({ ok: false, description: token }) }) });
    c.start();
    await until(() => states.length > 1);
    c.stop();
    expect(states[1]).toMatch(/^error Another computer/);
    expect(states.join()).not.toContain(token);
  });
});

describe('Discord', () => {
  function gateway() {
    const sent: Array<{ op: number; d: any }> = [];
    const on: Record<string, (x?: any) => void> = {};
    let opened = 0;
    const connect = () => {
      opened++;
      return { on: (e: string, fn: (x?: any) => void) => void (on[e] = fn), send: (t: string) => void sent.push(JSON.parse(t)), close: () => undefined };
    };
    const say = (op: number, d?: unknown, t?: string, s?: number): void => on.message!(JSON.stringify({ op, d, t, s }));
    return { sent, on, connect, say, opened: () => opened };
  }
  const post = (from: string, content: string, more: Record<string, unknown> = {}) => ({ id: `${from}${content.length}`, channel_id: 'c1', guild_id: 'g1', type: 0, content, author: { id: from, username: `n${from}`, bot: false }, ...more });

  it('answers a mention with nobody called, and only where its owner is', async () => {
    const g = gateway();
    const sent: Record<string, any>[] = [];
    const s = serve({
      connect: g.connect as never,
      fetch: web((url, b) => {
        if (url.endsWith('/gateway/bot')) return { url: 'wss://x', session_start_limit: { remaining: 5 } };
        if (url.endsWith('/messages')) sent.push(b);
        return {};
      }),
    });
    s.service.start();
    s.service.seed({ discord: { token: 't', bot: { id: '99', name: 'pod' }, me: { id: '5', name: 'Kayra' }, places: [] } });
    await until(() => g.opened() === 1);
    const hears = (m: unknown): void => g.say(0, m, 'MESSAGE_CREATE', 1);
    hears(post('7', '<@99> Pearl before the owner came'));
    hears(post('5', '<@99> Pearl mine'));
    hears(post('7', '<@99> Pearl theirs'));
    hears(post('8', '<@99> Pearl a bot', { author: { id: '8', bot: true } }));
    hears(post('5', '<@99> Pearl a webhook', { webhook_id: '1' }));
    hears(post('5', 'Pearl not to the bot'));
    hears(post('7', 'Pearl a direct message', { guild_id: undefined }));
    await until(() => sent.length === 2);
    s.service.stop();
    expect(heardIn(s.asked)).toEqual(['other: theirs', 'owner: mine']);
    expect(sent[0]).toMatchObject({ allowed_mentions: { parse: [], replied_user: false } });
    expect(sent[0]!.content).not.toMatch(/@(?!\u200b)/);
  });

  it('identifies without the message content intent, and resumes where it was', async () => {
    const g = gateway();
    const gw = new DiscordGateway({ token: 't', open: async () => ({ url: 'wss://x', left: 1, resetMs: 0 }), onEvent: () => undefined, onState: () => undefined, connect: g.connect as never });
    gw.start();
    await until(() => g.opened() === 1);
    g.say(10, { heartbeat_interval: 45_000 });
    expect(g.sent.at(-1)).toMatchObject({ op: 2, d: { intents: INTENTS } });
    expect(INTENTS & (1 << 15)).toBe(0);
    g.say(0, { session_id: 's1', resume_gateway_url: 'wss://y' }, 'READY', 4);
    g.say(7);
    await until(() => g.opened() === 2);
    g.say(10, { heartbeat_interval: 45_000 });
    expect(g.sent.at(-1)).toMatchObject({ op: 6, d: { session_id: 's1', seq: 4 } });
    gw.stop();
  });
});

it('one of your computers listens: the first by address', () => {
  const s = serve({ own: () => ({ address: 'b', send: () => undefined }), fetch: () => new Promise(() => undefined) });
  s.service.start();
  s.service.seed({ linear: { key: 'k', me: { id: 'u1', name: 'kayra' } } });
  expect(s.view().linear.link).toBe('connecting');
  s.service.heardOwn('c', HERE, { listens: ['linear:u1'] });
  expect(s.view().linear.link).toBe('connecting');
  s.service.heardOwn('a', HERE, { listens: ['linear:u1'] });
  expect(s.view().linear.link).toBe('standby');
  s.service.sibling('a', false);
  expect(s.view().linear.link).toBe('connecting');
  s.service.stop();
});

it('an app connected on one computer works from the others, a disconnect stays, and none reads twice', () => {
  const none = nothingSaved();
  const bot = { token: 'old', bot: { id: '1', name: 'pod' }, places: ['g1'], offset: 5 };
  const a = { ...none, telegram: bot, at: { telegram: 10 }, taken: ['telegram:1'] };
  const b = mergedOutside(none, sharedOutside(a));
  expect(b.telegram).toEqual(bot);
  // B read on; A has a new token since: the newest token, from where B was.
  const on = mergedOutside({ ...a, telegram: { ...bot, token: 'new' }, at: { telegram: 20 } }, sharedOutside({ ...b, telegram: { ...bot, places: ['g2'], offset: 9 }, taken: ['telegram:2'] }));
  expect(on.telegram).toEqual({ ...bot, token: 'new', places: ['g2', 'g1'], offset: 9 });
  expect(on.taken).toEqual(['telegram:1', 'telegram:2']);
  // Disconnected on one: an older word doesn't bring it back.
  const { telegram: _t, ...rest } = on;
  const off = { ...rest, at: { telegram: 30 } };
  expect(mergedOutside(off, sharedOutside(b)).telegram).toBeUndefined();
  expect(mergedOutside(b, sharedOutside(off)).telegram).toBeUndefined();
});
