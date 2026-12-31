import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions, type SubscriptionsDeps } from '../src/core/subscriptions.js';
import type { UsageUpdate } from '../src/agent/usage.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { MAIN_SUBSCRIPTION } from '../src/shared/subscriptions.js';

const T0 = 1_800_000_000_000;

function world() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
  const records = new Map<string, Partial<Workspace>>([['a', {}], ['b', {}]]);
  const show = (): void => store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [...records].map(([id, r]) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, ...r })) } as unknown as Project] });
  show();
  const card: Array<{ agent: string; update: UsageUpdate }> = [];
  const ran: Array<{ what: string; runtime: string; env: Readonly<Record<string, string>> | undefined }> = [];
  const signedIn = new Map<string, boolean>();
  const emails = new Map<string, string | undefined>();
  const gone: string[] = [];
  const made: string[] = [];
  let ok = true;
  let kept: string | undefined;
  let stuck = false;
  let held: string[] | undefined;
  let whileAsked: (() => unknown) | undefined;
  let whileSigningOut: (() => unknown) | undefined;
  const deps: SubscriptionsDeps = {
    store,
    setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
    record: (id) => records.get(id),
    setRecord: (id, subscription) => {
      records.set(id, { ...records.get(id), subscription });
      show();
    },
    card: (agent, update) => void card.push({ agent: agent.runtime, update }),
    status: async (runtime, env) => {
      await whileAsked?.();
      const key = env?.().DIR ?? `${runtime}:main`;
      const ready = signedIn.get(key) ?? true;
      // One set to undefined didn't answer.
      return { state: ready ? 'ready' : 'signed_out', models: [], ...(emails.has(key) && !emails.get(key) ? {} : { email: (ready && emails.get(key)) || null }) };
    },
    signIn: async (runtime, _id, env) => (ran.push({ what: 'sign in', runtime, env }), true),
    signOut: async (runtime, env) => {
      ran.push({ what: 'sign out', runtime, env });
      await whileSigningOut?.();
      return ok;
    },
    home: {
      env: (runtime, id) => {
        made.push(`${runtime}:${id}`);
        return { env: { DIR: `${runtime}:${id}` }, ...(kept ? { kept: { at: kept } } : {}), ...(held ? { stuck: held } : {}) };
      },
      remove: (runtime, id) => {
        if (stuck) throw new Error('nothing was deleted');
        gone.push(`${runtime}:${id}`);
        return kept ? { at: kept, servers: `${kept}/mcp.json` } : undefined;
      },
    },
    now: () => T0,
  };
  const desk = new Subscriptions(deps);
  return { store, desk, deps, hold: (names: string[]) => (held = names), records, card, ran, signedIn, emails, gone, made, failSignOut: () => (ok = false), keep: (at: string) => (kept = at), stick: () => (stuck = true), signingOut: (f: () => unknown) => (whileSigningOut = f), asked: (f: () => unknown) => (whileAsked = f), prefs: () => store.getState().prefs.subscriptions, lines: (channel: string) => store.getState().log.filter((l) => l.channel === channel && l.type === 'system') };
}

describe('your subscriptions', () => {
  it('with only your first one, nothing is made, linked, set or put aside, whatever you do', async () => {
    const w = world();
    const never = (): never => {
      throw new Error('no folder is needed');
    };
    const only = new Subscriptions({ ...w.deps, home: { env: never, remove: never } });
    expect([only.chosen('claude', { channel: 'ws:a' }), only.defaultEnv('claude'), only.envIn('codex', 'ws:a'), only.each('codex')]).toEqual(['main', undefined, undefined, ['main']]);
    only.use('claude', 'main', 'chat')();
    only.usage('claude', 'main', { plan: 'max' });
    only.ended('claude', 'main');
    only.ended('claude', 'main', { kind: 'signed_out', detail: '' });
    await only.check();
    await only.signIn('claude', 'main');
    expect(w.ran).toEqual([{ what: 'sign in', runtime: 'claude', env: undefined }]);
    expect(w.store.getState().inbox).toEqual([]);
  });

  it('adding one signs it in with the provider’s own sign-in, in its own folder', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    expect(id).toMatch(/^sub-[0-9a-f]{8}$/);
    expect(w.ran).toEqual([{ what: 'sign in', runtime: 'claude', env: { DIR: `claude:${id}` } }]);
    expect(w.desk.chosen('claude', { channel: 'ws:a' })).toBe(MAIN_SUBSCRIPTION);
    // Signing the first one in again: as always, nothing set.
    await w.desk.signIn('claude', MAIN_SUBSCRIPTION);
    expect(w.ran.at(-1)).toEqual({ what: 'sign in', runtime: 'claude', env: undefined });
  });

  it('a pick is that chat’s alone, and null follows the default again', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    w.desk.pick('ws:a', 'claude', id);
    w.desk.pick('mac:1', 'claude', id);
    expect([w.desk.chosen('claude', { channel: 'ws:a' }), w.desk.chosen('claude', { channel: 'ws:b' }), w.desk.chosen('claude', { channel: 'mac:1' }), w.desk.chosen('claude')]).toEqual([id, 'main', id, 'main']);
    w.desk.pick('ws:a', 'claude', null);
    expect(w.desk.chosen('claude', { channel: 'ws:a' })).toBe('main');
    expect(() => w.desk.pick('ws:a', 'claude', 'sub-99999999')).toThrow();
  });

  it('a thread takes its parent chat’s pick, from a chat with no record too', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    w.desk.pick('mac:1', 'claude', id);
    w.desk.followPick('ws:a', 'mac:1');
    w.desk.followPick('ws:b', 'mac:2');
    expect([w.desk.chosen('claude', { channel: 'ws:a' }), w.desk.chosen('claude', { channel: 'ws:b' })]).toEqual([id, 'main']);
  });

  it('removing one signs it out, and says so in the chats that used it', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Secret Client');
    w.desk.pick('ws:a', 'claude', id);
    w.desk.setDefault('claude', id);
    await w.desk.remove('claude', id);
    expect(w.ran.at(-1)).toMatchObject({ what: 'sign out', env: { DIR: `claude:${id}` } });
    expect(w.gone).toEqual([`claude:${id}`]);
    expect(w.desk.chosen('claude', { channel: 'ws:a' })).toBe('main');
    expect(w.records.get('a')?.subscription).toBeUndefined();
    expect(w.lines('ws:a')).toHaveLength(1);
    expect(w.lines('ws:b')).toHaveLength(0);
  });

  it('never removes the first, one a chat is working on, or one it couldn’t sign out', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    await expect(w.desk.remove('claude', MAIN_SUBSCRIPTION)).rejects.toThrow();
    w.desk.pick('ws:a', 'claude', id);
    const done = w.desk.use('claude', id, 'chat');
    // What it started on counts, whatever the chat has picked since.
    w.desk.pick('ws:a', 'claude', null);
    await expect(w.desk.remove('claude', id)).rejects.toThrow(/working/);
    done();
    w.desk.pick('ws:a', 'claude', id);
    w.failSignOut();
    await expect(w.desk.remove('claude', id)).rejects.toThrow();
    expect(w.gone).toEqual([]);
    expect(w.desk.chosen('claude', { channel: 'ws:a' })).toBe(id);
  });
});

describe('removing one', () => {
  it('waits for a call of Beluga’s own to end, and nothing new starts on it meanwhile', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    const other = await w.desk.add('claude', 'Other');
    const done = w.desk.use('claude', id, 'call');
    const removing = w.desk.remove('claude', id);
    await Promise.resolve();
    expect(w.ran.some((r) => r.what === 'sign out')).toBe(false);
    expect(() => w.desk.use('claude', id, 'chat')).toThrow(/being removed/);
    expect(w.desk.each('claude')).not.toContain(id);
    w.desk.use('claude', other, 'chat')();
    let refused = '';
    w.signingOut(() => {
      try {
        w.desk.use('claude', id, 'chat');
      } catch (err) {
        refused = String(err);
      }
    });
    done();
    await removing;
    expect(refused).toMatch(/being removed/);
    expect(w.gone).toEqual([`claude:${id}`]);
  });

  it('keeps it when something made in its folder can’t be moved out, and says where something was put aside', async () => {
    const w = world();
    const id = await w.desk.add('claude', 'Work');
    w.stick();
    await expect(w.desk.remove('claude', id)).rejects.toThrow(/nothing was deleted/);
    expect(w.prefs().claude?.extra).toHaveLength(1);
    const ok = world();
    const other = await ok.desk.add('claude', 'Secret Client');
    ok.keep('/kept/claude-1');
    expect(ok.store.getState().inbox).toEqual([]);
    await ok.desk.remove('claude', other);
    const notes = ok.store.getState().inbox.map((n) => `${n.title} ${n.body}`);
    // Once as it's made ready to sign out, once as its folder goes.
    expect(notes.filter((n) => n.includes('/kept/claude-1'))).toHaveLength(2);
    expect(notes.filter((n) => n.includes('/kept/claude-1/mcp.json'))).toHaveLength(1);
    expect(notes.join()).not.toContain('Secret Client');
  });
});

describe('what is known of each', () => {
  it('whether it is signed in: one that isn’t is never asked for its usage', async () => {
    const w = world();
    const [one, two] = [await w.desk.add('claude', 'One'), await w.desk.add('claude', 'Two')];
    w.signedIn.set(`claude:${one}`, false);
    await w.desk.check();
    expect(w.desk.each('claude')).toEqual(['main', two]);
    w.desk.ended('claude', two, { kind: 'signed_out', detail: '' });
    expect(w.desk.each('claude')).toEqual(['main']);
  });

  it('whose account it is, for Claude and for Codex: the one it has now, none once signed out or not said', async () => {
    const w = world();
    const [work, codex] = [await w.desk.add('claude'), await w.desk.add('codex')];
    const emails = (): Array<string | undefined> => ['claude:main', `claude:${work}`, 'codex:main', `codex:${codex}`].map((key) => w.store.getState().subscriptionState[key]?.email);
    for (const [key, email] of [['claude:main', 'a@example.com'], [`claude:${work}`, 'b@example.com'], ['codex:main', 'c@example.com'], [`codex:${codex}`, 'd@example.com']] as const) w.emails.set(key, email);
    await w.desk.check();
    expect(emails()).toEqual(['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
    // Signed in to another account outside Beluga, signed out, and on an API key (it says no email).
    w.emails.set('claude:main', 'z@example.com');
    w.signedIn.set(`claude:${work}`, false);
    w.emails.delete('codex:main');
    await w.desk.check();
    expect(emails()).toEqual(['z@example.com', undefined, undefined, 'd@example.com']);
    // One that didn't answer (a busy computer) keeps the account last heard.
    w.emails.set('claude:main', undefined);
    await w.desk.check();
    expect(emails()[0]).toBe('z@example.com');
    // A run that was refused as signed out.
    w.desk.ended('codex', codex, { kind: 'signed_out', detail: '' });
    expect(emails()[3]).toBeUndefined();
  });
});

describe('your MCP sign-ins on an added subscription', () => {
  it('are brought over before it’s used, at most every few seconds, never for your first one, and a failure stops nothing', async () => {
    const w = world();
    let t = T0;
    const shared: string[] = [];
    let fail = false;
    const desk = new Subscriptions({
      ...w.deps,
      now: () => t,
      home: {
        ...w.deps.home,
        share: async (runtime, id) => {
          shared.push(`${runtime}:${id}`);
          if (fail) throw new Error('Keychain locked');
        },
      },
    });
    const id = await desk.add('claude', 'Work');
    await desk.ready('claude', 'main');
    expect(shared).toEqual([]);
    await Promise.all([desk.ready('claude', id), desk.ready('claude', id)]);
    expect(shared).toEqual([`claude:${id}`]);
    t += 1_000;
    await desk.ready('claude', id);
    expect(shared).toHaveLength(1);
    t += 10_000;
    fail = true;
    await expect(desk.ready('claude', id)).resolves.toBeUndefined();
    expect(shared).toHaveLength(2);
    await expect(desk.ready('claude', 'sub-ffffffff')).resolves.toBeUndefined();
    expect(shared).toHaveLength(2);
  });
});
