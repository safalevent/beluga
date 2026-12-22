import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeFrame } from '../src/ipc/protocol.js';
import { MachineDoor } from '../src/machines/door.js';
import { type AskCard, FactoryAsks } from '../src/machines/factory-asks.js';
import { FactoryChats, TURN_MS, TypedWords } from '../src/machines/factory-chats.js';
import type { Machines } from '../src/machines/machines.js';
import type { ComputerAnswer, ComputerWant } from '../src/shared/computer-ask.js';
import { waitFor } from './helpers.js';

/** What a factory's agent gets of this computer (BLG-1701): this computer decides, whatever the factory says. */

const BOX = '0123456789abcdef';
const CHAT = 'ws:chat-1';
const kept = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, BELUGA_HOME: process.env.BELUGA_HOME };
let base: string;
let home: string;
let shop: string;
let other: string;
let now: number;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-asks-')));
  home = path.join(base, 'home');
  shop = path.join(home, 'code', 'shop');
  other = path.join(home, 'code', 'other');
  now = 1_000_000;
  Object.assign(process.env, { HOME: home, USERPROFILE: home, BELUGA_HOME: path.join(home, '.beluga') });
  const files: Record<string, string> = {
    [path.join(shop, 'src', 'a.ts')]: 'const token = next();\n',
    [path.join(shop, '.env')]: 'KEY=1',
    [path.join(shop, 'prod.env')]: 'KEY=1',
    [path.join(shop, 'server.pem')]: 'x',
    [path.join(shop, '.git', 'config')]: 'url = https://x:pw@h',
    [path.join(shop, 'notes.txt')]: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\nok',
    [path.join(shop, 'big.txt')]: 'é'.repeat(200_000),
    [path.join(other, 'b.ts')]: 'b',
    [path.join(other, 'c.ts')]: 'c',
    [path.join(home, '.ssh', 'id_ed25519')]: 'KEY',
    [path.join(home, '.beluga', 'settings.json')]: '{}',
    [path.join(home, 'Desktop', 'plan.md')]: 'plan',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
});

afterEach(() => {
  for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  rmSync(base, { recursive: true, force: true });
});

function computer(answer: 'yes' | 'no' | 'project' | 'never' = 'no') {
  const chats = new FactoryChats(path.join(base, 'chats.json'), () => now);
  chats.said(BOX, CHAT, [shop]);
  const cards: AskCard[] = [];
  const ran: { command: string; cwd: string }[] = [];
  const say = { answer };
  const asks = new FactoryAsks({
    chats,
    projects: () => [
      { name: 'shop', root: shop },
      { name: 'other', root: other },
    ],
    factoryName: () => 'lucebox',
    ask: (card, signal) => {
      cards.push(card);
      if (say.answer !== 'never') return Promise.resolve(say.answer);
      return new Promise((r) => signal.addEventListener('abort', () => r('no'), { once: true }));
    },
    file: path.join(base, 'always.json'),
    home,
    answerMs: 60_000,
    run: async (command, cwd) => {
      ran.push({ command, cwd });
      return { exitCode: 0, output: 'GITHUB_TOKEN=abc ok', truncated: false, timedOut: false, ms: 1 };
    },
  });
  let n = 0;
  const ask = (want: ComputerWant, at: { chat?: string; factory?: string } = {}): Promise<ComputerAnswer> =>
    new Promise((done) => asks.port(at.factory ?? BOX).heard(`r${++n}`, { chat: at.chat ?? CHAT, want }, { ack: () => undefined, answer: done }));
  const read = (p: string, project?: string): Promise<ComputerAnswer> => ask({ kind: 'read', path: p, ...(project ? { project } : {}) });
  const run = (command: string, project = 'shop'): Promise<ComputerAnswer> => ask({ kind: 'run', command, project });
  return { asks, chats, cards, ran, say, ask, read, run };
}

describe('sent without asking', () => {
  it('the projects’ names and git status, and a file of a project this chat mentioned', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: other });
    const c = computer();
    // Looking at a repository runs nothing it says to run.
    execFileSync('git', ['config', 'core.fsmonitor', `touch '${path.join(base, 'ran')}'; false`], { cwd: other });
    const list = await c.ask({ kind: 'projects' });
    expect(existsSync(path.join(base, 'ran'))).toBe(false);
    expect(list.text).toContain('shop (mentioned in this chat)');
    expect(list.text).toMatch(/other: .*main, 2 changed/);
    // Source code stays as it is.
    expect(await c.read('src/a.ts', 'shop')).toEqual({ state: 'sent', text: 'const token = next();\n' });
    const big = await c.read('big.txt');
    expect(big.state).toBe('sent');
    expect(Buffer.byteLength(big.text)).toBeLessThan(140 * 1024);
    // A folder lists no secret.
    expect((await c.read('.', 'shop')).text.split('\n')).toEqual(['big.txt', 'notes.txt', 'src/']);
    expect(c.cards).toHaveLength(0);
  });
});

describe('never sent, and never asked', () => {
  it('secrets, by name, by path and through a link, in a file or a command', async () => {
    symlinkSync(path.join(home, '.ssh'), path.join(shop, 'docs'), 'junction');
    const linked = process.platform === 'win32' ? [] : ['readme.md'];
    for (const l of linked) symlinkSync(path.join(home, '.ssh', 'id_ed25519'), path.join(shop, l));
    for (const n of ['.env~', '.env_local', 'id_rsa.bak', '_netrc']) writeFileSync(path.join(shop, n), 'x');
    const c = computer('yes');
    const paths = ['.env', '.env~', '.env_local', 'id_rsa.bak', '_netrc', 'prod.env', 'server.pem', '.git/config', 'docs/id_ed25519', '../../.ssh/id_ed25519', '~/.ssh/id_ed25519', '~/.beluga/settings.json', path.join(home, '.ssh'), ...linked];
    for (const p of paths) expect([p, (await c.read(p, 'shop')).state]).toEqual([p, 'refused']);
    const commands = ['cat .env', 'cat "$HOME/.ssh/id_ed25519"', 'cat ~/.beluga/settings.json', 'cp server.pem x.txt', 'gh auth token', 'cat docs/../../../.ssh/config', 'cat docs/config', 'cat .ENVRC', "cat .e''nv", 'cat ~/.ss*/id*', 'cat .en?', 'cat $X', ...linked.map((l) => `cat ${l}`)];
    for (const cmd of commands) expect([cmd, (await c.run(cmd)).state]).toEqual([cmd, 'refused']);
    expect(c.cards).toHaveLength(0);
    expect(c.ran).toHaveLength(0);
  });

  it('a command that hides what it is', async () => {
    const c = computer('yes');
    for (const cmd of ['ls\nrm -rf x', 'ls \u202e x', 'ls\u200b', `ls${' '.repeat(40)}; rm x`]) expect((await c.run(cmd)).state).toBe('refused');
    expect(c.cards).toHaveLength(0);
  });
});

describe('asks', () => {
  it('for a file of a mentioned project that looks like it holds a secret, with no Always, and leaves known keys out', async () => {
    const files: Record<string, string> = { 'terraform.tfvars': 'x', 'secrets.yml': 'x', 'service-account.json': '{}', 'config.ts': 'const password = "hunter2hunter2";' };
    for (const [n, text] of Object.entries(files)) writeFileSync(path.join(shop, n), text);
    const c = computer('project');
    const names = [...Object.keys(files), 'notes.txt'];
    for (const n of names) expect((await c.read(n)).text).not.toContain('PRIVATE KEY');
    expect(c.cards.map((x) => [path.basename(x.detail), x.project])).toEqual(names.map((n) => [n, undefined]));
    expect(c.asks.always()).toEqual([]);
  });

  it('for another file, with the real path; a path out of the mentioned project is another file', async () => {
    symlinkSync(other, path.join(shop, 'vendor'), 'junction');
    const c = computer('no');
    expect((await c.read('../other/b.ts', 'shop')).state).toBe('declined');
    expect((await c.read('vendor/c.ts', 'shop')).state).toBe('declined');
    expect(c.cards.map((x) => x.detail)).toEqual([path.join(other, 'b.ts'), `${path.join(other, 'c.ts')}\n(asked for as ${path.join(shop, 'vendor', 'c.ts')})`]);
    // Declined: not asked again for the same message, asked again for the next one.
    await c.read('../other/b.ts', 'shop');
    expect(c.cards).toHaveLength(2);
    now += 1;
    c.chats.said(BOX, CHAT, []);
    c.say.answer = 'yes';
    expect(await c.read('../other/b.ts', 'shop')).toEqual({ state: 'sent', text: 'b' });
    // Outside any project there is no Always.
    await c.read('~/Desktop/plan.md');
    expect(c.cards.at(-1)!.project).toBeUndefined();
  });

  it('Always covers that project’s files, or that one plain command there, for that factory', async () => {
    const c = computer('project');
    await c.read('b.ts', 'other');
    await c.run('npm test');
    expect(c.ran).toEqual([{ command: 'npm test', cwd: shop }]);
    c.say.answer = 'no';
    expect((await c.read('c.ts', 'other')).state).toBe('sent');
    const again = await c.run('npm test');
    expect(again.state).toBe('sent');
    expect(again.text).not.toContain('abc');
    for (const [cmd, project] of [['npm test -- --x', 'shop'], ['npm test; id', 'shop'], ['npm test', 'other']] as const) expect((await c.run(cmd, project)).state).toBe('declined');
    // More than one plain command never offers it.
    expect(c.cards.find((x) => x.detail === 'npm test; id')!.project).toBeUndefined();
    c.chats.said('ffffffffffffffff', CHAT, []);
    expect((await c.ask({ kind: 'run', command: 'npm test', project: 'shop' }, { factory: 'ffffffffffffffff' })).state).toBe('declined');
    for (const a of c.asks.always()) c.asks.forget(a.id);
    expect((await c.run('npm test')).state).toBe('declined');
  });
});

describe('only for a chat you wrote in from here', () => {
  it('not another chat or factory, not long after, and not after Stop', async () => {
    const c = computer('yes');
    expect((await c.ask({ kind: 'projects' }, { chat: 'ws:other' })).state).toBe('not_here');
    expect((await c.ask({ kind: 'projects' }, { factory: 'ffffffffffffffff' })).state).toBe('not_here');
    now += TURN_MS + 1;
    expect((await c.read('src/a.ts')).state).toBe('not_here');
    c.chats.said(BOX, CHAT, []);
    // Kept across a restart, mentions too.
    expect(new FactoryChats(path.join(base, 'chats.json'), () => now).turn(BOX, CHAT)?.mentioned).toEqual([shop]);
    c.say.answer = 'never';
    const waiting = c.run('npm test');
    await waitFor(() => c.cards.length === 1);
    c.asks.stopped(BOX, CHAT);
    expect((await waiting).state).toBe('declined');
    expect((await c.read('src/a.ts')).state).toBe('not_here');
    expect(c.ran).toHaveLength(0);
    // Nor does the factory open it again, by naming it as the chat other words of yours started.
    c.chats.made(BOX, CHAT, [other]);
    expect((await c.read('src/a.ts')).state).toBe('not_here');
    c.chats.said(BOX, CHAT, []);
    c.asks.stopped(BOX);
    expect((await c.read('src/a.ts')).state).toBe('not_here');
  });

  it('a mention is only what you typed, in the one message it went in', () => {
    const typed = new TypedWords(() => now);
    typed.note([shop], 'in @shop  fix it');
    expect(typed.take('About “@shop”: explain this')).toEqual([]);
    expect(typed.take('@claude in @shop fix it')).toEqual([shop]);
    expect(typed.take('@claude in @shop fix it')).toEqual([]);
    typed.note([shop], 'in @shop fix it');
    now += 11 * 60_000;
    expect(typed.take('in @shop fix it')).toEqual([]);
  });

  it('few cards wait at once, one message takes only so much, and a lost link takes its cards back', async () => {
    const c = computer('never');
    const three = ['a', 'b', 'c'].map((x) => c.run(`echo ${x}`));
    await waitFor(() => c.cards.length === 3);
    // The same words for a file that is there and one that isn't: nothing to learn from them.
    expect(await c.read('~/Desktop/plan.md')).toEqual(await c.read('~/Desktop/none.md'));
    expect((await c.run('echo d')).state).toBe('refused');
    c.asks.port(BOX).gone();
    expect((await Promise.all(three)).map((a) => a.state)).toEqual(['declined', 'declined', 'declined']);
    let last = await c.read('src/a.ts');
    for (let i = 0; i < 200 && last.state === 'sent'; i++) last = await c.read('src/a.ts');
    expect(last.state).toBe('refused');
    // One still waiting from that message doesn't give the next one's agent more, nor the other way round.
    now += 1;
    c.chats.said(BOX, CHAT, []);
    const old = c.run('echo old');
    await waitFor(() => c.cards.length === 4);
    now += 1;
    c.chats.said(BOX, CHAT, []);
    for (let i = 0; i < 200; i++) await c.read('src/a.ts');
    c.asks.port(BOX).stop('r-none');
    c.asks.port(BOX).gone();
    await old;
    expect((await c.read('src/a.ts')).state).toBe('refused');
  });

  it('the record is what this computer’s screens sent to a factory: words, a new chat, Stop', async () => {
    const link = Object.assign(new EventEmitter(), { isOpen: true, out: 0, send() { this.out++; }, close() { this.isOpen = false; } });
    const screen = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send() {}, close() {} });
    const machines = { book: { get: () => ({ name: 'lucebox', kind: 'factory' }) }, drives: () => true, openLink: async () => link } as unknown as Machines;
    const heard: string[] = [];
    const door = new MachineDoor(machines, { onSaid: (_f, chat, words, made) => void heard.push(`${chat} ${words}${made ? ' (made)' : ''}`), onStopped: (_f, chat) => void heard.push(`stop ${chat ?? 'all'}`) });
    door.open(BOX, screen as never, { t: 'hello', token: 't', caps: [] } as never);
    await waitFor(() => link.out === 1);
    link.emit('message', encodeFrame({ t: 'welcome', clientId: 'x', version: '1', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 }));
    const call = (id: string, method: string, args: unknown[]): void => void screen.emit('message', Buffer.from(encodeFrame({ t: 'call', id, method, args } as never)), false);
    call('1', 'session.submit', ['in @shop fix it', { channel: 'ws:a' }]);
    call('2', 'workspaces.startChat', ['chats', 'look at @shop']);
    // An answer to nothing you sent makes no chat yours.
    link.emit('message', encodeFrame({ t: 'result', id: '9', ok: true, value: { id: 'evil' } }));
    link.emit('message', encodeFrame({ t: 'result', id: '2', ok: true, value: { id: 'b' } }));
    // Stop counts also while the link is down.
    link.isOpen = false;
    call('3', 'host.stopRun', ['ws:a']);
    call('4', 'session.stopAgent', []);
    expect(heard).toEqual(['ws:a in @shop fix it', 'ws:b look at @shop (made)', 'stop ws:a', 'stop all']);
    door.closeAll('done');
  });
});
