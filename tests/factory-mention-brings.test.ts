import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Session } from '../src/core/session.js';
import { AccessBook, memberRefuses } from '../src/factory/access.js';
import { encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import { mentionedProjects } from '../src/machines/bring-mentioned.js';
import { MachineDoor } from '../src/machines/door.js';
import type { Machines } from '../src/machines/machines.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { projectsTagged } from '../src/shared/bring.js';
import { TerminalManager } from '../src/terminal/index.js';
import { waitFor } from './helpers.js';

/**
 * A message to a factory's agent that @mentions a project of the sender's computer: the project gets
 * there first (a real clone, from a folder standing in for GitHub), then the agent works on it in
 * the same chat.
 */

const ADA = 'ada-peer-id-0123456789';
const keys = deriveKeys(generateSecret());
const kept = { BELUGA_HOME: process.env.BELUGA_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-bring-')));
  // The factory's own home: its projects folder is made in it.
  Object.assign(process.env, { BELUGA_HOME: path.join(base, 'beluga-home'), HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home') });
  mkdirSync(path.join(base, 'home'));
  terminals = new TerminalManager();
  hub = await startHub({ keys });
}, 30_000);

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** acme/<name> on "GitHub", and a copy of it in `dir` whose origin is its GitHub address. */
function repo(name: string, dir: string): string {
  const remote = path.join(base, 'github', `${name}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--bare', '-q', '-b', 'main');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'push', '-q', remote, 'main');
  git(dir, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

const ASK = 'in @transkribe change a little thing in the readme';

describe('a factory chat that @mentions a project of the sender’s computer', () => {

  it('a member who may not write in the chat brings nothing: the call is refused before it runs', () => {
    const book = new AccessBook(path.join(base, 'access.json'));
    const ws = { id: 'chat-0a1b2c3d', askedBy: { kind: 'member', id: 'bo-peer-id-0123456789', name: 'Bo' } };
    const state = { projects: [{ id: 'chats', workspaces: [ws] }] } as never;
    book.set(state, 'bo-peer-id-0123456789', false, { kind: 'chat', id: ws.id }, 'claimed');
    const args = [ASK, { channel: `ws:${ws.id}`, bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git' }] }];
    expect(memberRefuses(state, book, { method: 'session.submit', args, peer: ADA, admin: false })).toBeDefined();
  });
});

describe('what the sender’s computer says', () => {
  it('only projects the words tag', () => {
    const names = ['transkribe', 'app', 'mia'];
    expect(projectsTagged('in @Transkribe: fix it, @app.', names)).toEqual(['transkribe', 'app']);
    expect(projectsTagged('transkribe, a@app, @app/src, @app.js, `@app`, @mia', names, ['mia'])).toEqual([]);
  });

  it('goes with the message to a factory, in order, with no password; never to another computer', async () => {
    const mine = repo('transkribe', path.join(base, 'mac', 'transkribe'));
    git(mine, 'remote', 'set-url', 'origin', 'https://x:SECRET@github.com/acme/transkribe.git');
    const offer = { id: '11111111-1111-4111-8111-111111111111', project: { id: '22222222-2222-4222-8222-222222222222', root: 'a'.repeat(40) }, tip: 'b'.repeat(40) };
    const followed: string[] = [];
    const sent = async (kind?: 'factory'): Promise<unknown[][]> => {
      const link = Object.assign(new EventEmitter(), { isOpen: true, out: [] as string[], send(t: string) { this.out.push(t); }, close() { this.isOpen = false; } });
      const screen = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send() {}, close() {} });
      const machines = { book: { get: () => ({ name: 'lucebox', ...(kind ? { kind } : {}) }) }, drives: () => true, openLink: async () => link } as unknown as Machines;
      const door = new MachineDoor(machines, { mentioned: (t) => mentionedProjects(t, { projects: () => [{ name: 'transkribe', root: mine }], friends: () => [], offer: async () => ({ offer }) }), offered: (id, ids) => followed.push(id, ...ids), offerEnv: async (_id, ws) => ({ state: 'asked', sent: [], missing: [ws] }), places: (t, on) => (t.includes('@ThisMac') ? [{ tag: 'ThisMac', id: 'here', name: on, kind: 'computer', online: true }] : []) });
      door.open('0123456789abcdef', screen as never, { t: 'hello', token: 't', caps: [] } as never);
      await waitFor(() => link.out.length === 1);
      link.emit('message', encodeFrame({ t: 'welcome', clientId: 'x', version: '1', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 }));
      const say = (id: string, method: string, args: unknown[]): void => void screen.emit('message', Buffer.from(encodeFrame({ t: 'call', id, method, args } as never)), false);
      say('1', 'workspaces.startChat', ['chats', ASK]);
      say('2', 'session.submit', ['then this', { channel: 'ws:a' }]);
      say('3', 'session.submit', ['on @ThisMac', { channel: 'ws:a' }]);
      const calls = (): unknown[][] => link.out.map((t) => parseClientFrame(t)).flatMap((x) => (x?.t === 'call' ? [[...x.args]] : []));
      await waitFor(() => calls().length === 3);
      // Its .env files: this daemon says it answers for them, and does, to a factory alone; the screen never hears it.
      link.emit('message', encodeFrame({ t: 'cap_call', id: 'c1', cap: 'offerEnv', args: ['wt-1', false] }));
      const frames = () => link.out.map((t) => parseClientFrame(t));
      await waitFor(() => frames().some((x) => x?.t === 'cap_result'));
      expect(frames().find((x) => x?.t === 'cap_result')).toMatchObject(kind ? { ok: true, value: { state: 'asked', missing: ['wt-1'] } } : { ok: false });
      expect(JSON.parse(link.out[0]!)).toMatchObject({ t: 'hello', caps: kind ? ['offerEnv'] : [] });
      door.closeAll('done');
      return calls();
    };
    // A place goes with the words to any computer, as it's known here.
    const place = ['on @ThisMac', { channel: 'ws:a', places: [{ tag: 'ThisMac', id: 'here', name: '0123456789abcdef', kind: 'computer', online: true }] }];
    expect(await sent('factory')).toEqual([['chats', ASK, null, { bring: [{ name: 'transkribe', origin: 'https://github.com/acme/transkribe.git', offer }] }], ['then this', { channel: 'ws:a' }], place]);
    // Only now, and only that factory, is asked whether it needs it.
    expect(followed).toEqual(['0123456789abcdef', offer.id]);
    expect(await sent()).toEqual([['chats', ASK], ['then this', { channel: 'ws:a' }], place]);
    expect(followed).toHaveLength(2);
  });
});
