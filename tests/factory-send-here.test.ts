import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type AskCard, FactoryAsks } from '../src/machines/factory-asks.js';
import { FactoryChats } from '../src/machines/factory-chats.js';
import type { ComputerAnswer, ComputerWant } from '../src/shared/computer-ask.js';

/** What a factory's agent sends to this computer (BLG-1747): a branch to push, a file, and one yes for a message's commands. */

const BOX = '0123456789abcdef';
const CHAT = 'ws:chat-1';
let base: string;
let home: string;
let shop: string;
let theirs: string;
let origin: string;
let now: number;
const g = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=Berca', ...args], { cwd: dir, encoding: 'utf8' }).trim();

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-send-')));
  home = path.join(base, 'home');
  [origin, shop, theirs] = [path.join(base, 'origin.git'), path.join(home, 'shop'), path.join(base, 'theirs')] as const;
  now = 1_000_000;
  mkdirSync(path.join(home, 'Downloads'), { recursive: true });
  g(base, 'init', '-q', '--bare', '-b', 'main', origin);
  g(base, 'clone', '-q', origin, theirs);
  g(theirs, 'checkout', '-q', '-b', 'main');
  g(theirs, 'commit', '-q', '--allow-empty', '-m', 'start');
  g(theirs, 'push', '-q', 'origin', 'main');
  g(base, 'clone', '-q', origin, shop);
  // Origin moves on after this computer last fetched it.
  g(theirs, 'commit', '-q', '--allow-empty', '-m', 'newer');
  g(theirs, 'push', '-q', 'origin', 'main');
  g(theirs, 'checkout', '-q', '-b', 'fix');
  mkdirSync(path.join(theirs, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(theirs, '.github', 'workflows', 'ci.yml'), 'on: push\n');
  g(theirs, 'add', '-A');
  writeFileSync(path.join(theirs, 'key.txt'), 'k');
  g(theirs, 'add', '-A');
  g(theirs, 'commit', '-q', '-m', 'fix the login\u202e');
  g(theirs, 'rm', '-q', 'key.txt');
  g(theirs, 'commit', '-q', '-m', 'clean up');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function computer(answer: 'yes' | 'no' | 'message') {
  const chats = new FactoryChats(path.join(base, 'chats.json'), () => now);
  chats.said(BOX, CHAT, [shop]);
  const cards: AskCard[] = [];
  const ran: string[] = [];
  const say = { answer, before: (): void => undefined };
  const asks = new FactoryAsks({
    chats,
    projects: () => [{ name: 'shop', root: shop, base: 'origin/main' }, { name: 'other', root: theirs }],
    factoryName: () => 'lucebox',
    ask: async (card) => (cards.push(card), say.before(), say.answer),
    file: path.join(base, 'always.json'),
    home,
    now: () => now,
    run: async (command) => (ran.push(command), { exitCode: 0, output: '', truncated: false, timedOut: false, ms: 1 }),
  });
  let n = 0;
  const ask = (want: ComputerWant): Promise<ComputerAnswer> => new Promise((done) => asks.port(BOX).heard(`r${++n}`, { chat: CHAT, want }, { ack: () => undefined, answer: done }));
  return { asks, chats, cards, ran, say, ask };
}
const bundle = (...refs: string[]): string => {
  const file = path.join(base, 'b.bundle');
  g(theirs, 'bundle', 'create', file, ...refs);
  return readFileSync(file).toString('base64');
};
const onOrigin = (): string[] => g(origin, 'for-each-ref', '--format=%(refname:short)').split('\n');

describe('a branch to push', () => {
  it('one card shows its real commits and files; yes pushes exactly that, and the project stays as it was', async () => {
    const c = computer('no');
    const want = { kind: 'branch', branch: 'fix', bundle: bundle('fix', '^origin/main') } as const;
    const before = g(shop, 'for-each-ref', 'refs/heads');
    expect((await c.ask(want)).state).toBe('declined');
    expect(onOrigin()).toEqual(['main']);
    c.chats.said(BOX, CHAT, []);
    now += 1;
    c.chats.said(BOX, CHAT, []);
    c.say.answer = 'yes';
    expect((await c.ask(want)).state).toBe('sent');
    const card = c.cards.at(-1)!;
    expect(card.detail).toContain('Berca: fix the login');
    expect(card.detail).toContain('.github/workflows/ci.yml');
    expect(card.detail).not.toMatch(/\u202e/);
    // Taken back by the second commit, and pushed all the same.
    expect(card.detail).toContain('key.txt');
    expect(card.why).toMatch(/workflows/);
    expect(card.project).toBeUndefined();
    expect(g(origin, 'rev-parse', 'fix')).toBe(g(theirs, 'rev-parse', 'fix'));
    expect(g(shop, 'for-each-ref', 'refs/heads')).toBe(before);
  });

  it('names its authors through the project’s own .mailmap', async () => {
    const c = computer('no');
    const email = g(theirs, 'log', '-1', '--format=%ae', 'fix').trim();
    writeFileSync(path.join(shop, '.mailmap'), `Berca Joined <${email}>\n`);
    g(shop, 'add', '.mailmap');
    g(shop, 'commit', '-q', '-m', 'mailmap');
    await c.ask({ kind: 'branch', branch: 'fix', bundle: bundle('fix', '^origin/main') });
    expect(c.cards.at(-1)!.detail).toContain('Berca Joined: fix the login');
  });

  it('never the default branch, never another branch than the one named, never over what origin has', async () => {
    const c = computer('yes');
    g(theirs, 'branch', '-f', 'extra', 'fix');
    for (const want of [
      { branch: 'main', bundle: bundle('fix') },
      { branch: 'fix', bundle: bundle('extra') },
      { branch: 'fix', bundle: bundle('fix', 'extra') },
      { branch: '--mirror', bundle: bundle('fix') },
      { branch: 'fix', bundle: Buffer.from('not a bundle').toString('base64') },
    ]) expect((await c.ask({ kind: 'branch', ...want })).state).toBe('refused');
    // A default branch of another name, which this clone was never told.
    g(theirs, 'push', '-q', 'origin', 'main:refs/heads/develop');
    g(origin, 'symbolic-ref', 'HEAD', 'refs/heads/develop');
    g(shop, 'remote', 'set-head', 'origin', '-d');
    g(theirs, 'branch', 'develop', 'fix');
    expect((await c.ask({ kind: 'branch', branch: 'develop', bundle: bundle('develop') })).state).toBe('refused');
    expect(c.cards).toEqual([]);
    // Somebody pushed other work there meanwhile.
    g(theirs, 'push', '-q', 'origin', 'main~1:refs/heads/fix');
    const old = g(theirs, 'commit-tree', '-m', 'theirs', 'main^{tree}', '-p', 'main');
    g(theirs, 'push', '-q', '-f', 'origin', `${old}:refs/heads/fix`);
    const said = await c.ask({ kind: 'branch', branch: 'fix', bundle: bundle('refs/heads/fix') });
    expect(said.state).toBe('refused');
    expect(g(origin, 'rev-parse', 'fix')).toBe(old);
  });
});

describe('a file', () => {
  const save = (name: string, to?: string, project?: string): ComputerWant => ({ kind: 'save', name, data: Buffer.from('hi').toString('base64'), ...(to ? { to } : {}), ...(project ? { project } : {}) });

  it('goes to Downloads or a project’s folder after a yes, never over another one', async () => {
    const c = computer('yes');
    mkdirSync(path.join(shop, 'docs'));
    expect((await c.ask(save('a.md'))).state).toBe('sent');
    expect(readFileSync(path.join(home, 'Downloads', 'a.md'), 'utf8')).toBe('hi');
    expect((await c.ask(save('a.md', 'docs', 'shop'))).state).toBe('sent');
    expect((await c.ask(save('a.md'))).state).toBe('refused');
    // One that appears while the card waits stays too.
    c.say.before = () => writeFileSync(path.join(home, 'Downloads', 'b.md'), 'mine');
    expect((await c.ask(save('b.md'))).state).toBe('refused');
    expect(readFileSync(path.join(home, 'Downloads', 'b.md'), 'utf8')).toBe('mine');
  });

  it('is refused, with no card, for a hidden or secret name, another folder, or a link out', async () => {
    const c = computer('yes');
    symlinkSync(base, path.join(shop, 'out'));
    mkdirSync(path.join(shop, '.husky'));
    for (const want of [save('.zshrc'), save('../x'), save('prod.env'), save('id_ed25519'), save('pre-commit', '.husky', 'shop'), save('config', '.git', 'shop'), save('x', '../..', 'shop'), save('x', 'out', 'shop'), save('x', '/tmp'), save('a\u202egnp.exe'), save('report.pdf        .command')]) expect((await c.ask(want)).state).toBe('refused');
    expect(c.cards).toEqual([]);
    expect(existsSync(path.join(base, 'x'))).toBe(false);
  });
});

it('Allow for this message covers that project’s commands, until an hour, Stop or the next message; never a secret', async () => {
  const c = computer('message');
  const run = (command: string, project = 'shop'): Promise<ComputerAnswer> => c.ask({ kind: 'run', command, project });
  await run('git status; git log');
  await run('npm test');
  expect(c.cards).toHaveLength(1);
  expect((await run('cat .env')).state).toBe('refused');
  await run('ls', 'other');
  expect(c.cards).toHaveLength(2);
  now += 61 * 60_000;
  await run('ls');
  expect(c.cards).toHaveLength(3);
  c.chats.said(BOX, CHAT, []);
  await run('ls');
  expect(c.cards).toHaveLength(4);
  c.asks.stopped(BOX, CHAT);
  expect((await run('ls')).state).toBe('not_here');
});
