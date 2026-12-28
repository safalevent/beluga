import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { ChatClaude, type ChatClaudePolicy } from '../../src/core/chat/claude.js';
import { type ChatAnswerRequest, EARLIER_MAX, earlierPage, earlierText, parseRequest } from '../../src/core/chat/claude-prompt.js';
import { parseExtras } from '../../src/net/mesh/extras.js';
import { ChatFiles } from '../../src/core/chat/files.js';
import { retireMainChannel } from '../../src/core/chat/main-channel.js';
import type { TrustLevel } from '../../src/core/trust.js';
import type { MessageView } from '../../src/net/mesh/views.js';
import { type Crowd, type Person, befriend, crowd, settle } from '../mesh/helpers.js';

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const id = (p: Person): string => p.identity.peerId;

interface Rig {
  readonly claude: ChatClaude;
  readonly asked: ChatAnswerRequest[];
  readonly files: ChatFiles;
  stop(): void;
}

/** Someone's computer answering when their Claude is asked (with a fake Claude that says who it is). */
function rig(p: Person, opts: { policy?: ChatClaudePolicy; trust?: TrustLevel; answer?: (req: ChatAnswerRequest) => Promise<string> } = {}): Rig {
  const asked: ChatAnswerRequest[] = [];
  const files = new ChatFiles({ mesh: p.mesh, dir: path.join(p.dir, 'chat-files') });
  const claude = new ChatClaude({
    mesh: p.mesh,
    files,
    answer: async (req) => {
      asked.push(req);
      return opts.answer ? opts.answer(req) : `${p.name}'s take`;
    },
    policy: () => opts.policy ?? 'everyone',
    trustOf: () => opts.trust ?? 'ask',
    handledFile: path.join(p.dir, 'chat-claude.json'),
  });
  return {
    claude,
    asked,
    files,
    stop: () => {
      claude.stop();
      files.stop();
    },
  };
}

const answers = (p: Person, conversation: string, askId: string): MessageView[] => p.mesh.conversation(conversation).filter((m) => m.claude?.for === askId);

describe('Claudes in chats', () => {

  it('follow your setting: only you, people you trust, nobody you blocked; asks are answered once', async () => {
    const [ann, bob] = await Promise.all([net.add('ann2'), net.add('bob2')]);
    await befriend(ann, bob);
    const conv = `dm:${id(ann)}`;
    let policy: ChatClaudePolicy = 'off';
    let trust: TrustLevel = 'ask';
    const b = rig(bob, {});
    b.claude.stop();
    let friend = true;
    const claude = new ChatClaude({ mesh: bob.mesh, answer: async () => 'ok', policy: () => policy, trustOf: () => trust, isFriend: () => friend });
    const view = (text: string, extra: Partial<MessageView> = {}): MessageView => ({ id: `m${Math.random()}`, conversation: conv, from: id(ann), name: 'ann2', text, ts: Date.now(), mine: false, ask: { to: 'all' }, ...extra });
    expect(claude.verdict(view('hi', { ask: undefined }))).toBe('not asked');
    expect(claude.verdict(view('q'))).toBe('not allowed');
    policy = 'trusted';
    expect(claude.verdict(view('q'))).toBe('not allowed');
    trust = 'trusted';
    expect(claude.verdict(view('q'))).toBe('answer');
    trust = 'blocked';
    policy = 'everyone';
    expect(claude.verdict(view('q'))).toBe('not allowed');
    trust = 'ask';
    expect(claude.verdict(view('q', { ts: Date.now() - 11 * 60_000 }))).toBe('stale');
    expect(claude.verdict(view('q', { ask: { to: ['someone-else-xxxxxxxxxxxxxxxxxxxxx'] } }))).toBe('not asked');
    expect(claude.verdict(view('a Claude answer', { claude: { for: 'x' } }))).toBe('not asked');
    // Someone in a channel who isn't your friend needs your trust.
    friend = false;
    expect(claude.verdict(view('q'))).toBe('not allowed');
    trust = 'trusted';
    expect(claude.verdict(view('q'))).toBe('answer');
    trust = 'ask';
    friend = true;
    // Your own asks always go to your Claude.
    policy = 'off';
    expect(claude.verdict(view('mine', { from: id(bob), mine: true }))).toBe('answer');
    claude.stop();

    // Answered once, even if the message comes again after a restart.
    const once = rig(bob);
    const ask = ann.mesh.sendDm(id(bob), 'what time is it?', { ask: { to: [id(bob)] } });
    await settle(() => answers(ann, conv.replace(id(ann), id(bob)), ask.id).length === 1);
    once.stop();
    const again = rig(bob);
    expect(again.claude.verdict(bob.mesh.conversation(conv).find((m) => m.id === ask.id)!)).toBe('answered');
    again.stop();
    b.files.stop();
  });
});

describe('a short window, and reading further back (BLG-428)', () => {
  const msg = (i: number, extra: Partial<MessageView> = {}): MessageView => ({ id: `m${i}`, conversation: 'dm:bob', from: 'p', name: 'bob', text: `message ${i}`, ts: Date.UTC(2026, 0, 1, 10, 0, i), mine: false, ...extra });
  const many = (n: number, extra: (i: number) => Partial<MessageView> = () => ({})): MessageView[] => Array.from({ length: n }, (_, i) => msg(i, extra(i)));

  it('read_earlier pages back from the window to the start, in the history’s format, without locked messages', () => {
    const list = many(100, (i) => (i === 50 ? { status: 'locked', text: 'sealed' } : {}));
    const first = earlierPage(list, 'kay');
    // Just before the window (the window is the latest 12: 88..99), 20 by default.
    expect(first.lines).toHaveLength(20);
    expect(first.lines.at(-1)).toMatch(/^\[\d\d:\d\d\] bob: message 87$/);
    expect(first.lines[0]).toContain('message 68');
    expect(first.more).toBe(true);
    expect(first.next).toBe('m68');
    expect(earlierText(first)).toContain('before: "m68"');
    // Page on until the start; every readable message once, the locked one never.
    const seen = [...first.lines];
    let page = first;
    while (page.more) {
      page = earlierPage(list, 'kay', { before: page.next!, limit: 50 });
      expect(page.lines.length).toBeLessThanOrEqual(EARLIER_MAX);
      seen.unshift(...page.lines);
    }
    expect(seen).toHaveLength(87);
    expect(seen.join('\n')).not.toContain('sealed');
    expect(seen[0]).toContain('message 0');
    expect(earlierText(page)).toContain('start of the conversation');
    // A limit over the most is held to it; a time works as `before` too.
    expect(earlierPage(list, 'kay', { before: 'm99', limit: 500 }).lines).toHaveLength(EARLIER_MAX);
    expect(earlierPage(list, 'kay', { before: list[10]!.ts }).lines).toHaveLength(10);
    // An id that isn't this conversation's gives nothing.
    expect(earlierPage(list, 'kay', { before: 'someone-elses' })).toEqual({ lines: [], more: false });
  });
});

describe('what needs the owner’s computer', () => {
  it('takes the request line off the answer, with the needs it knows', () => {
    expect(parseRequest('Sure, I can grab it as a request.\n[[request needs=files, screen, wings: Send me your desktop wallpaper]]')).toEqual({ text: 'Sure, I can grab it as a request.', request: { ask: 'Send me your desktop wallpaper', needs: ['files', 'screen'] } });
    expect(parseRequest('[[request: Run the tests]]')).toEqual({ text: 'Sending it to my owner’s computer as a request.', request: { ask: 'Run the tests' } });
    // Only at the end, and only that shape.
    expect(parseRequest('Use [[request: x]] like this, then go on.')).toEqual({ text: 'Use [[request: x]] like this, then go on.' });
  });

  it('travels with the answer, and anything malformed is dropped', () => {
    expect(parseExtras({ claude: { for: 'm1', request: { ask: 'Send me the wallpaper', needs: ['files', 'files'] } } })).toEqual({ claude: { for: 'm1', request: { ask: 'Send me the wallpaper', needs: ['files'] } } });
    expect(parseExtras({ claude: { for: 'm1', request: { ask: 'x', needs: ['root'] } } })).toBeUndefined();
    expect(parseExtras({ claude: { for: 'm1' } })).toEqual({ claude: { for: 'm1' } });
    // The repo it runs in (BLG-1454); a malformed one is dropped alone.
    expect(parseExtras({ claude: { for: 'm1', request: { ask: 'x', project: 'flyer' } } })).toEqual({ claude: { for: 'm1', request: { ask: 'x', project: 'flyer' } } });
    expect(parseExtras({ claude: { for: 'm1', request: { ask: 'x', project: 7 } } })).toEqual({ claude: { for: 'm1', request: { ask: 'x' } } });
  });

  it('a friend naming a task: the answer reads it, and its request runs in the task’s repo (BLG-1454)', async () => {
    const [ann, bob] = await Promise.all([net.add('ann12'), net.add('bob12')]);
    await befriend(ann, bob);
    const conv = `dm:${id(ann)}`;
    const asked: ChatAnswerRequest[] = [];
    const seen: Array<readonly string[]> = [];
    const claude = new ChatClaude({
      mesh: bob.mesh,
      answer: async (req) => (asked.push(req), 'On its way.\n[[request: Read FLY-42 and explain it]]'),
      policy: () => 'everyone',
      trustOf: () => 'trusted',
      namedTasks: (text, peers) => (seen.push(peers), text.includes('@FLY-42') ? { note: '<task key="FLY-42">Title: Proxy 401s</task>', project: 'flyer' } : undefined),
    });
    const ask = ann.mesh.post(`dm:${id(bob)}`, '@FLY-42 why does it matter?', { ask: { to: [id(bob)] } });
    await settle(() => answers(bob, conv, ask.id).length === 1);
    expect(asked[0]!.prompt).toContain('Title: Proxy 401s');
    expect(seen[0]).toEqual([id(ann)]);
    expect(answers(bob, conv, ask.id)[0]!.claude?.request).toEqual({ ask: 'Read FLY-42 and explain it', project: 'flyer' });
    claude.stop();
  });
});

describe('the old main channel (BLG-1038)', () => {

  it('someone away when it closes hears it the next time your Macs meet', async () => {
    const [fay, gus] = await Promise.all([net.add('fay4'), net.add('gus4')]);
    await befriend(fay, gus);
    const gid = fay.mesh.createGroup('fay4’s friends', [id(gus)]).id;
    await settle(() => gus.group(gid)?.active);
    await gus.stop();
    expect(retireMainChannel(fay.mesh, gid)).toBe('closed');
    await gus.start();
    await settle(() => !gus.group(gid));
  });

  it('a channel someone else made is theirs to close: it stays', async () => {
    const [dan, eve] = await Promise.all([net.add('dan4'), net.add('eve4')]);
    await befriend(dan, eve);
    const gid = dan.mesh.createGroup('dan4’s friends', [id(eve)]).id;
    await settle(() => eve.group(gid)?.active);
    expect(retireMainChannel(eve.mesh, gid)).toBe('kept');
    expect(eve.group(gid)?.active).toBe(true);
  });
});

describe('acting from any chat (BLG-207)', () => {
  it('you asking your own Claude is a real turn with its tools in that chat; a friend asking it stays toolless', async () => {
    const [ann, bob] = await Promise.all([net.add('ann7'), net.add('bob7')]);
    await befriend(ann, bob);
    const conv = `dm:${id(bob)}`;
    const turns: Array<{ conversation: string; prompt: string }> = [];
    const asked: ChatAnswerRequest[] = [];
    const claude = new ChatClaude({
      mesh: ann.mesh,
      answer: async (req) => (asked.push(req), 'no tools here'),
      act: async (conversation, prompt) => (turns.push({ conversation, prompt }), 'Asked bob’s Claude; its card is in your chat.'),
      policy: () => 'everyone',
      trustOf: () => 'ask',
    });
    const mine = ann.mesh.post(conv, 'ask bob for the build log', { ask: { to: [id(ann)] } });
    await settle(() => answers(ann, conv, mine.id).length === 1);
    expect(answers(ann, conv, mine.id)[0]!.text).toBe('Asked bob’s Claude; its card is in your chat.');
    expect(turns).toHaveLength(1);
    expect(turns[0]!.conversation).toBe(conv);
    expect(turns[0]!.prompt).toContain('you have your tools here');
    expect(turns[0]!.prompt).toContain('ask bob for the build log');
    expect(turns[0]!.prompt).not.toContain('You have no tools in this chat');
    expect(asked).toHaveLength(0);
    // Bob asks ann's Claude: the toolless answer, as before.
    const theirs = bob.mesh.post(`dm:${id(ann)}`, 'what is ann up to?', { ask: { to: [id(ann)] } });
    await settle(() => answers(ann, conv, theirs.id).length === 1);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.system).toContain('You have no tools in this chat');
    expect(turns).toHaveLength(1);
    // A result coming back for a request it made here carries on in the chat, answering your last message.
    claude.continueWith(conv, '[beluga] bob’s Claude replied (task t_abcdefghijk)');
    await settle(() => turns.length === 2);
    await settle(() => answers(ann, conv, mine.id).length === 2);
    claude.stop();
  });
});
