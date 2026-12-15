import { describe, expect, it } from 'vitest';
import { RefTable } from '../src/companion/files.js';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { PHONE } from '../src/companion/coverage.js';
import { COMPANION_PROTO, ConvSummary, ConvView, HomeView, PhoneComputer, SINCE } from '../src/companion/protocol.js';
import { type OneYouHere, type ViewContext, convView, homeView, workView } from '../src/companion/views.js';
import { Store, initialState } from '../src/core/store.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { oneYouHere } from '../src/machines/one-you-phone.js';
import { phoneComputers } from '../src/machines/phones.js';
import { generateIdentity } from '../src/net/crypto.js';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';

/**
 * The phone shows all of one you on every device (BLG-1352, protocol 1.69): peers in Your
 * Computers, the copy notice in Needs You, who asked for work with Take Over Here, messages waiting
 * for an offline computer, and the account with its signed-out state. Each reads as absent against
 * an older Mac, and nothing secret goes: never the account file, its passphrase or a path.
 */

const ASKER = { kind: 'device' as const, id: '0123456789abcdef', name: 'MacBook Air' };

function ctx(oneYou?: OneYouHere): ViewContext {
  let n = 0;
  return { refs: new RefTable(() => `ref${String(n++).padStart(5, '0')}`), mac: { name: 'Studio', version: '0.9.0' }, ...(oneYou ? { oneYou: () => oneYou } : {}) };
}

function storeWithAsked(): Store {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'app', root: '/code/app', base: 'main', workspaces: [{ id: 'asked', name: 'fix-login-redirect', kind: 'worktree', askedBy: ASKER }, { id: 'mine', name: 'mine', kind: 'worktree' }] }] as never });
  return store;
}

const HERE: OneYouHere = {
  copy: { from: 'Kayra’s iMac' },
  account: { signedIn: true, name: 'Kayra', kept: 2 },
  waiting: [{ id: '11111111-1111-4111-8111-111111111111', computer: 'build-box', text: 'Also retry when the webhook answers 503.', at: 5 }],
};

describe('the phone protocol grew for one you (1.69)', () => {
  it('has its SINCE entry, within the current minor', () => {
    expect(SINCE.oneYou).toBe(69);
    expect(COMPANION_PROTO.minor).toBeGreaterThanOrEqual(SINCE.oneYou);
  });

  it('the phone may Take Over Here, Cancel a waiting message and answer the copy; never the account', () => {
    for (const m of ['workspaces.takeOver', 'machines.outbox.cancel', 'machines.copy.makeMine', 'machines.copy.startFresh'] as const) expect(PHONE[m], m).toBe('phone');
    for (const m of ['account.save', 'account.signIn', 'account.signOut', 'account.status', 'machines.copy.keepHere'] as const) expect(PHONE[m], m).toBe('mac');
  });
});

describe('Home', () => {
  it('carries the copy notice once as Needs You, the account and the waiting messages', () => {
    const home = HomeView.parse(homeView(storeWithAsked().getState(), ctx(HERE)));
    const copies = home.needsYou.filter((n) => n.kind === 'copy');
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ id: 'copy:held', title: 'This Beluga was copied from Kayra’s iMac' });
    expect(copies[0]!.actions.map((a) => a.method)).toEqual(['machines.copy.makeMine', 'machines.copy.startFresh']);
    expect(home.account).toEqual({ signedIn: true, name: 'Kayra', kept: 2 });
    expect(home.waiting).toEqual([{ id: HERE.waiting![0]!.id, computer: 'build-box', text: 'Also retry when the webhook answers 503.', at: 5 }]);
  });

  it('signed out, it says so without a name; nothing secret is in it', () => {
    const home = HomeView.parse(homeView(storeWithAsked().getState(), ctx({ account: { signedIn: false, name: 'Kayra', kept: 1 } })));
    expect(home.account).toEqual({ signedIn: false, kept: 1 });
    const sent = JSON.stringify(home);
    expect(sent).not.toMatch(/passphrase|\.beluga|account-file|identity/i);
  });

  it('from an older Mac none of it is there, and the view still reads', () => {
    const raw = homeView(storeWithAsked().getState(), ctx());
    expect(raw.account).toBeUndefined();
    expect(raw.waiting).toBeUndefined();
    expect(raw.needsYou.some((n) => n.kind === 'copy')).toBe(false);
    const { account: _a, waiting: _w, ...older } = HomeView.parse(homeView(storeWithAsked().getState(), ctx(HERE)));
    expect(HomeView.safeParse(older).success).toBe(true);
  });
});

describe('asked work', () => {
  it('Work and the conversation say who asked; it is watch-only until Take Over Here', () => {
    const state = storeWithAsked().getState();
    const rows = workView(state, ctx()).projects.flatMap((p) => p.conversations);
    expect(rows.find((c) => c.topic === 'conv:ws:asked')?.askedBy).toBe('MacBook Air');
    expect(rows.find((c) => c.topic === 'conv:ws:mine')?.askedBy).toBeUndefined();
    const conv = ConvView.parse(convView(state, ctx(), 'conv:ws:asked'));
    expect(conv).toMatchObject({ askedBy: 'MacBook Air', canSend: false });
    expect(ConvView.parse(convView(state, ctx(), 'conv:ws:mine')).askedBy).toBeUndefined();
  });

  it('an approval in asked work arrives as Needs You once, on the computer it runs on', () => {
    const store = storeWithAsked();
    store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Allow a command?', detail: 'npm test', channel: 'ws:asked', askedAt: 1, timeoutMs: 60_000 } as never });
    const home = HomeView.parse(homeView(store.getState(), ctx(HERE)));
    expect(home.needsYou.filter((n) => n.id === 'approval:a1')).toHaveLength(1);
    expect(home.needsYou.filter((n) => n.kind === 'copy')).toHaveLength(1);
  });

  it('an older phone reads a row without askedBy', () => {
    const row = workView(storeWithAsked().getState(), ctx()).projects[0]!.conversations.find((c) => c.topic === 'conv:ws:asked')!;
    const { askedBy: _a, ...older } = row;
    expect(ConvSummary.safeParse(older).success).toBe(true);
  });
});

describe('Your Computers on the phone', () => {
  it('a peer says so; a computer does not; an older phone drops the flag', () => {
    const me = generateIdentity();
    const set = new DeviceSet({ file: path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-phone-peer-')), 'device-set.json'), keys: deviceKeys(newSeed()), identity: me });
    set.appCert('Studio', 'macos', { peer: true });
    const k = deviceKeys(newSeed());
    const peer = set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'MacBook Air', platform: 'macos', role: 'app' }, { peer: true });
    const b = deviceKeys(newSeed());
    const box = set.issue({ device: hex(b.device.publicKey), link: hex(b.link.publicKey), box: hex(b.box.publicKey), name: 'build-box', platform: 'linux', role: 'computer' });
    const rec = (cert: typeof peer, name: string) => ({ cert, address: 'a'.repeat(64), relays: [], name, pairedAt: 1 });
    const list = phoneComputers([rec(peer, 'MacBook Air'), rec(box, 'build-box')]);
    expect(list.find((c) => c.name === 'MacBook Air')?.peer).toBe(true);
    expect(list.find((c) => c.name === 'build-box')).not.toHaveProperty('peer');
    for (const c of list) expect(PhoneComputer.safeParse(c).success).toBe(true);
    expect(PhoneComputer.omit({ peer: true }).parse(list[0])).not.toHaveProperty('peer');
  });
});

describe('reading it off the daemon', () => {
  it('reads the copy, the waiting messages by computer name, and no account where the daemon keeps none', () => {
    const session = {};
    const machines = {
      list: () => [{ id: 'de30a1c0ffee0002', name: 'build-box' }],
      outbox: { list: (id: string) => (id === 'de30a1c0ffee0002' ? [{ id: 'w1', channel: 'ws:x', text: 'hi', at: 3 }] : []) },
    };
    const here = oneYouHere(session, machines as never);
    expect(here).toEqual({ waiting: [{ id: 'w1', computer: 'build-box', text: 'hi', at: 3 }] });
  });
});
