import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { belugaEnv } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';
import { DEMO_FACTORY_CODE, DEMO_FACTORY_LINK, DEMO_FACTORY_WAIT_CODE, DEMO_FACTORY_PEOPLE, DEMO_PC, type OneYouScene, demoFactory } from './demo.js';
import type { FactoryHost } from '../factory/host.js';
import { type Access, type FactoryView, type SetupChecklist, type ItemRef, type Owned, type QueueItem, type Role, type Runner, type RunsWith, mayChangeRole, normalizeJoin } from '../shared/factory.js';
import { FactoryAway } from '../shared/factory-away.js';
import { DemoSentinels } from './demo-sentinels.js';
import type { UpdateAnswer } from './versions.js';
import { YOUR_COMPUTER } from '../shared/assistant.js';

/**
 * BELUGA_DEMO_SCENE=one-you (BLG-1351): one you on every device in the demo. Your MacBook Air is a
 * peer that asked for work here, a message waits for the build-box, and this Beluga was copied from
 * another Mac (src/demo.ts seedDemoOneYou). The build-box goes offline once `demo-offline` is in the
 * demo's home: an e2e spec writes it after opening its conversation, as when a computer sleeps.
 */
export const oneYouScene = (): boolean => belugaEnv('DEMO_SCENE') === 'one-you';

export const DEMO_OFFLINE_FILE = 'demo-offline';

/** The demo's factory while that file is there: its text may be why (shared/factory-away.ts), else it says Reconnecting. */
function demoAway(view: FactoryView): FactoryView {
  const file = path.join(belugaHome(), DEMO_OFFLINE_FILE);
  if (!existsSync(file)) return view;
  const why = FactoryAway.safeParse(readFileSync(file, 'utf8').trim());
  return { ...view, online: false, reconnecting: true, ...(why.success ? { away: why.data } : {}) };
}
/** Your Windows PC runs an older Beluga once `demo-pc-older` is in the demo's home (BLG-1433): Update It plays out there. */
export const DEMO_PC_OLDER_FILE = 'demo-pc-older';

/** When Update It was asked of the demo's PC (it plays out from then). */
let pcUpdateAt: number | undefined;

/** The scene as it is now, for demoMachines; undefined outside it. */
export function oneYouNow(): OneYouScene | undefined {
  if (!oneYouScene()) return undefined;
  const older = existsSync(path.join(belugaHome(), DEMO_PC_OLDER_FILE));
  return { offline: existsSync(path.join(belugaHome(), DEMO_OFFLINE_FILE)), ...(older ? { pcOlder: true, ...(pcUpdateAt !== undefined ? { pcUpdateAt } : {}) } : {}) };
}

/** Update It on a demo device: the PC on an older Beluga starts its update; anything else has none to do. */
export function demoUpdate(id: string, now = Date.now()): UpdateAnswer {
  const scene = oneYouNow();
  if (id !== DEMO_PC || !scene?.pcOlder) return { state: 'unsupported', running: [], message: 'That computer is up to date.' };
  pcUpdateAt ??= now;
  return { state: 'updating', running: [], message: 'Kayra’s PC is updating; it’s back in a minute.' };
}

// ---- the demo's factory (BLG-1521): the demo starts in no factory; the code or link from Theo joins build-box.

type FactoryCall = Parameters<FactoryHost['call']>;

/** A demo factory that answers like a real one, kept in memory for one demo run. `workspaceOf`: the demo's own chat or worktree by name. */
/** `onChange`: told the factories after each call, so the demo's state has them (its bell shows Mia's knock: BLG-1572). */
/** `started` (BLG-1544): work begun there with a Runs With joins its queue, running, as yours. */
export function demoFactoryHost(now: () => number = Date.now, workspaceOf?: (name: string) => string | undefined, onChange?: (factories: readonly FactoryView[]) => void): FactoryHost & { readonly started: (key: string, runsWith: RunsWith, what: string) => void; readonly sentinelCall: (method: string, args: readonly unknown[]) => unknown } {
  let joined: FactoryView | undefined;
  let asked = 0;
  let updateLooks = 0;
  let setup: SetupChecklist | undefined;
  const need = (id: unknown): FactoryView => {
    if (!joined || id !== joined.id) throw new Error('You aren’t in that factory.');
    return joined;
  };
  const sameItem = (a: ItemRef, b: ItemRef): boolean => a.kind === b.kind && a.id === b.id;
  const withItem = (view: FactoryView, ref: ItemRef, change: (owned: Owned) => Owned): FactoryView => ({
    ...view,
    items: view.items.map((it) => (sameItem(it.item, ref) ? { ...it, owned: change(it.owned) } : it)),
  });
  // A board task on a plan: claimed by someone, or nobody's again.
  const withTask = (view: FactoryView, key: string, by: string | undefined): FactoryView => ({
    ...view,
    items: view.items.map((it) => (it.tasks?.some((t) => t.key === key) ? { ...it, tasks: it.tasks.map((t) => (t.key !== key ? t : by ? { ...t, claimedBy: by } : { key: t.key, title: t.title })) } : it)),
  });
  const renumber = (queue: readonly QueueItem[]): QueueItem[] => {
    let n = 0;
    return queue.map((q) => (q.state === 'queued' ? { ...q, position: ++n } : q));
  };
  const you = DEMO_FACTORY_PEOPLE.you;
  // Its sentinels (demo-sentinels.ts): your page's copies come from here.
  const sentinels = new DemoSentinels(
    now,
    (key) => joined?.items.find((it) => it.item.id === key)?.owned.access ?? 'private',
    () => onChange?.(list()),
  );

  const call = (method: FactoryCall[0], args: FactoryCall[1]): unknown => {
    const [id, a, b, c] = args as [string, unknown, unknown, unknown];
    switch (method) {
      case 'factory.join': {
        const typed = normalizeJoin(String(args[0]));
        // An invite that asks an admin first: as the factory answers, until the demo's admin lets you in.
        if (typed && 'code' in typed && typed.code === DEMO_FACTORY_WAIT_CODE && !joined && ++asked < 3) return { ok: false, error: 'You asked to join build-box. An admin there lets you in; then join again with the same link.' };
        const ok = typed && ('code' in typed ? typed.code === DEMO_FACTORY_CODE || typed.code === DEMO_FACTORY_WAIT_CODE : typed.link === DEMO_FACTORY_LINK);
        if (!ok) return { ok: false, error: 'That code doesn’t open a factory. Check it with whoever sent it.' };
        joined ??= lockedIfAsked(demoFactory(now(), workspaceOf), now());
        return { ok: true, factory: joined };
      }
      case 'factory.leave':
        need(id);
        joined = undefined;
        return { ok: true };
      case 'factory.invite':
        need(id);
        return { link: DEMO_FACTORY_LINK, code: DEMO_FACTORY_CODE, expires: now() + 7 * 24 * 3_600_000 };
      case 'factory.requests.approve':
      case 'factory.requests.decline': {
        const view = need(id);
        const asked = view.requests.find((r) => r.peerId === a);
        if (!asked) throw new Error('That request was already answered.');
        const members = method === 'factory.requests.approve' ? [...view.members, { peerId: asked.peerId, name: asked.name, role: 'member' as const, online: true, running: 0, queued: 0 }] : view.members;
        joined = { ...view, members, requests: view.requests.filter((r) => r !== asked) };
        return { ok: true };
      }
      case 'factory.members.setRole': {
        const view = need(id);
        if (!mayChangeRole(view, a as string, b as Role)) throw new Error('A factory keeps at least one admin.');
        joined = { ...view, members: view.members.map((m) => (m.peerId === a ? { ...m, role: b as Role } : m)), ...(a === you ? { you: { ...view.you, role: b as Role } } : {}) };
        return { ok: true };
      }
      case 'factory.members.remove': {
        const view = need(id);
        joined = { ...view, members: view.members.filter((m) => m.peerId !== a) };
        return { ok: true };
      }
      case 'factory.rename':
        joined = { ...need(id), name: a as string };
        return { ok: true };
      case 'factory.setIcon':
        joined = { ...need(id), icon: a as string };
        return { ok: true };
      case 'factory.access.set':
        joined = withItem(need(id), a as ItemRef, (o) => ({ ...o, access: b as Access, letIn: (c as string[] | undefined) ?? o.letIn }));
        return joined.items.find((it) => it.item.kind === (a as ItemRef).kind && it.item.id === (a as ItemRef).id)?.owned ?? { ok: true };
      case 'factory.follow':
      case 'factory.unfollow':
        need(id);
        sentinels.follow(a as string, method === 'factory.follow');
        return { ok: true };
      case 'factory.claim':
        joined = (a as ItemRef).kind === 'task' ? withTask(need(id), (a as ItemRef).id, you) : withItem(need(id), a as ItemRef, (o) => ({ ...o, owner: you, access: 'claimed' }));
        return { ok: true };
      case 'factory.release':
        joined = (a as ItemRef).kind === 'task' ? withTask(need(id), (a as ItemRef).id, undefined) : withItem(need(id), a as ItemRef, (o) => ({ ...o, access: 'open' }));
        return { ok: true };
      case 'factory.knock':
        need(id);
        return { ok: true };
      case 'factory.knock.answer': {
        const view = need(id);
        const ref = a as ItemRef;
        const from = b as string;
        const answered = { ...view, knocks: view.knocks.filter((k) => !(sameItem(k.item, ref) && k.from === from)) };
        joined = c ? withItem(answered, ref, (o) => ({ ...o, letIn: [...new Set([...o.letIn, from])] })) : answered;
        return { ok: true };
      }
      // Unattended work and Take Over (BLG-1541): the switch is kept on the item; Take Over resumes, its last ending cleared.
      case 'factory.unattended.set': {
        const view = need(id);
        const set = b as { on: boolean; draftPr?: boolean };
        joined = { ...view, items: view.items.map((it) => (it.item.id === a ? { ...it, unattended: set.on, ...(set.draftPr !== undefined ? { draftPr: set.draftPr } : {}) } : it)) };
        return undefined;
      }
      case 'factory.takeOver': {
        const view = need(id);
        joined = { ...view, items: view.items.map((it) => (it.item.id === a ? (({ ended: _e, ...rest }) => ({ ...rest, ...(rest.yours ? { yours: { ...rest.yours, runsWith: b as RunsWith } } : { unattended: false, runsWith: b as RunsWith }) }))(it) : it)) };
        return { mode: 'resume', runsWith: b };
      }
      case 'factory.item.ending':
        return need(id).items.find((it) => it.item.id === a)?.ended ? { ...need(id).items.find((it) => it.item.id === a)!.ended, at: Date.now(), questions: [], refused: [] } : null;
      case 'factory.drop.set':
      case 'factory.drop.mine': {
        const view = need(id);
        const drop = view.drop ?? { on: false, mine: false, isolation: 'systemd' as const };
        joined = { ...view, drop: method === 'factory.drop.set' ? { ...drop, on: a === true, ...(a === true ? { address: 'd'.repeat(64) } : {}) } : { ...drop, mine: a === true } };
        return undefined;
      }
      case 'factory.drop.newAddress': {
        const view = need(id);
        joined = { ...view, drop: { ...(view.drop ?? { on: true, mine: false, isolation: 'systemd' as const }), address: 'e'.repeat(64) } };
        return 'e'.repeat(64);
      }
      case 'factory.upkeep.set':
        joined = { ...need(id), upkeep: a as FactoryView['upkeep'] };
        return undefined;
      case 'factory.update': {
        // Update from the app (BLG-1651): one build on this Mac; sending takes a few looks, then it restarts on it.
        const view = need(id);
        const step = (a ?? { kind: 'stable' }) as { kind: string; path?: string };
        if (step.kind === 'builds') return [{ path: '/Users/you/Projects/beluga/pre-out/beluga-server-pre-linux-x64.tar.gz', name: 'beluga-server-pre-linux-x64.tar.gz', size: 72_000_000, at: now() - 4 * 60_000, channel: 'pre', arch: 'x64' }];
        if (step.kind === 'check') return { state: 'idle', words: 'Beluga 3.16.0 is out.', version: view.version, latest: '3.16.0', newer: true };
        if (step.kind === 'status') {
          updateLooks++;
          if (updateLooks < 3) return { state: 'sending', words: 'Sending beluga-server-pre-linux-x64.tar.gz…', progress: updateLooks / 3 };
          if (updateLooks < 4) return { state: 'restarting', words: 'Installing it; Beluga there restarts by itself on the new version.', from: view.version };
          return { state: 'done', words: `Updated: Beluga ${view.version}-pre runs there now (it was ${view.version}).`, version: `${view.version}-pre`, from: view.version };
        }
        updateLooks = 0;
        return { state: step.kind === 'file' ? 'sending' : 'restarting', words: step.kind === 'file' ? 'Sending beluga-server-pre-linux-x64.tar.gz…' : 'Installing the latest release; Beluga there restarts by itself.', progress: 0 };
      }
      case 'factory.connect':
        setTimeout(() => {
          rmSync(path.join(belugaHome(), DEMO_OFFLINE_FILE), { force: true });
          onChange?.(list());
        }, 3_000).unref?.();
        return {};
      case 'factory.repair': {
        // Its Beluga stopped (the demo-offline file): the terminal says what a repair does, and it's back a moment later.
        const view = need(id);
        if (a) {
          setTimeout(() => {
            rmSync(path.join(belugaHome(), DEMO_OFFLINE_FILE), { force: true });
            onChange?.(list());
          }, 5_000).unref?.();
        }
        return { host: `${view.name}.tail1234.ts.net`, command: 'echo "An update broke off halfway. Putting the version from before back..."; sleep 1; echo "Starting Beluga..."; sleep 1; echo "Beluga is running."' };
      }
      case 'factory.task.doHere': {
        // Do It on My Mac: yours, done on this computer (the demo makes no worktree).
        joined = withTask(need(id), String(a), you);
        joined = { ...joined, items: joined.items.map((it) => (it.tasks ? { ...it, tasks: it.tasks.map((t) => (t.key === a ? { ...t, on: YOUR_COMPUTER, state: 'in_progress' as const } : t)) } : it)) };
        return { ok: true };
      }
      case 'factory.queue.list':
        return need(id).queue;
      case 'factory.queue.move': {
        const view = need(id);
        const moving = view.queue.find((q) => q.id === a && q.state === 'queued');
        if (!moving) throw new Error('That isn’t waiting in the queue.');
        const waiting = view.queue.filter((q) => q.state === 'queued' && q !== moving);
        const to = Math.min((b as number) - 1, waiting.length);
        const queue = [...view.queue.filter((q) => q.state !== 'queued'), ...waiting.slice(0, to), moving, ...waiting.slice(to)];
        joined = { ...view, queue: renumber(queue) };
        return joined.queue;
      }
      case 'factory.queue.cancel': {
        const view = need(id);
        joined = { ...view, queue: renumber(view.queue.filter((q) => q.id !== a)) };
        return joined.queue;
      }
      case 'factory.queue.limits':
        joined = { ...need(id), limits: a as FactoryView['limits'] };
        return { ok: true };
      case 'factory.setup.status':
        need(id);
        setup ??= demoSetup(now());
        return setup;
      // Set Up's steps (BLG-1672): each changes the checklist, so its sheet shows what happened.
      case 'factory.setup.install':
      case 'factory.setup.addProject':
      case 'factory.setup.setVariable':
      case 'factory.setup.importEnv': {
        need(id);
        const changed = setupStep(setup ?? demoSetup(now()), method, args, now());
        setup = changed.setup;
        return changed.answer;
      }
      case 'factory.runners.add': {
        const view = need(id);
        const add = a as { kind: string; endpoint?: string; model?: string; port?: number };
        if (add.kind === 'local' && add.endpoint && add.model) {
          joined = { ...view, runners: [...view.runners, { id: `local-${view.runners.length + 1}`, kind: 'local', endpoint: add.endpoint, model: add.model, label: add.model }] };
        } else if (add.kind === 'server' && add.port) {
          const servers = (view.modelServers ?? []).filter((x) => x.port !== add.port);
          joined = { ...view, modelServers: [...servers, { port: add.port, kind: 'openai', models: [], named: true, needsKey: false, hasKey: false }] };
        }
        return { ok: true };
      }
      case 'factory.slack.connect':
        joined = { ...need(id), slack: { connected: true, team: 'Acme' } };
        return { ok: true };
      case 'factory.slack.disconnect':
        joined = { ...need(id), slack: { connected: false } };
        return { ok: true };
      case 'factory.runners.remove': {
        const view = need(id);
        // The factory's own sign-in: signed out, still listed; anything else goes.
        joined = { ...view, runners: view.runners.flatMap((r): Runner[] => (r.id !== a ? [r] : r.kind === 'subscription' ? [{ id: r.id, kind: r.kind, agent: r.agent, label: r.label, signedIn: false }] : [])) };
        // A named port (Forget port …): its server goes from the list.
        if (typeof a === 'string' && a.startsWith('server-')) joined = { ...joined, modelServers: (joined.modelServers ?? []).filter((x) => `server-${x.port}` !== a) };
        return { ok: true };
      }
      case 'factory.github.signIn':
        // The demo's GitHub takes the code by itself a moment later.
        setTimeout(() => {
          if (!joined) return;
          joined = { ...joined, you: { ...joined.you, git: { ...joined.you.git, github: true, needed: false } } };
          onChange?.(list());
        }, 6_000).unref?.();
        return { url: 'https://github.com/login/device', code: 'WDJB-MJHT' };
      case 'factory.github.signOut':
        joined = { ...need(id), you: { ...need(id).you, git: { ...need(id).you.git, github: false } } };
        return { ok: true };
      case 'factory.git.identity':
        joined = { ...need(id), you: { ...need(id).you, git: { github: false, ...need(id).you.git, ...(a as { name: string; email: string }) } } };
        return { ok: true };
      case 'factory.signIn.remove': {
        const view = need(id);
        // BLG-1646: the target says whose account: yours goes; the factory's own is signed out and stays listed.
        const accounts = view.you.accounts?.map((x) => (x.agent !== a ? x : b === 'factory' ? { ...x, ...(x.factory ? { factory: { label: x.factory.label, signedIn: false } } : {}) } : (({ mine: _m, ...rest }) => rest)(x)));
        joined = { ...view, you: { ...view.you, signIns: b === 'factory' ? view.you.signIns : view.you.signIns.filter((s) => s !== a), ...(accounts ? { accounts } : {}) } };
        return { ok: true };
      }
      default:
        need(id);
        return { ok: true };
    }
  };
  const list = (): FactoryView[] => (joined ? [{ ...demoAway(joined), sentinels: { rev: sentinels.rev() } }] : []);
  return {
    list,
    ownsUpdate: true,
    sentinelCall: (method, args) => sentinels.call(method, args),
    started: (key, runsWith, what) => {
      if (!joined) return;
      const item: QueueItem = { id: `q-${key}`.slice(0, 64), what: what.slice(0, 400) || 'New chat', owner: you, runsWith, state: 'running', position: 0, at: now() };
      joined = { ...joined, queue: [item, ...joined.queue.filter((q) => q.id !== item.id)] };
      onChange?.(list());
    },
    call: (method, args) => {
      const out = call(method, args);
      onChange?.(list());
      return out;
    },
  };
}

/** The demo factory's Set Up checklist (BLG-1590): most of it ready, gh missing, one project with its variable names. */
function demoSetup(at: number): SetupChecklist {
  return {
    lines: [
      { id: 'tools', state: 'missing', words: 'gh is missing: install it to open pull requests from here.' },
      { id: 'signIns', state: 'ok', words: 'Claude Max of its own; each member can add their own sign-in.' },
      { id: 'models', state: 'ok', words: 'qwen3-coder:30b answers on Ollama.' },
      { id: 'projects', state: 'ok', words: 'bob-api and landing are ready.' },
      { id: 'slack', state: 'unknown', words: 'Not connected. Optional.' },
    ],
    tools: [
      { id: 'git', label: 'git', there: true },
      { id: 'node', label: 'Node.js', there: true },
      { id: 'gh', label: 'GitHub CLI (gh)', there: false },
    ],
    projects: [
      { id: 'bob-api', name: 'bob-api', variables: ['DATABASE_URL', 'STRIPE_SECRET_KEY'] },
      { id: 'landing', name: 'landing', variables: [] },
    ],
    adding: [],
    history: [{ at: at - 2 * 3_600_000, by: 'Theo', what: 'Added bob-api' }],
  };
}

/** One Set Up step on the demo's checklist (BLG-1672): what the factory answers, and the checklist after it. */
function setupStep(list: SetupChecklist, method: string, args: readonly unknown[], at: number): { readonly setup: SetupChecklist; readonly answer: unknown } {
  const [, a, b] = args as [string, string, string];
  const said = (what: string): SetupChecklist['history'] => [...list.history, { at, by: 'You', what }];
  const withVars = (project: string, names: readonly string[]): SetupChecklist['projects'] => list.projects.map((p) => (p.id !== project ? p : { ...p, variables: [...new Set([...p.variables, ...names])] }));
  switch (method) {
    case 'factory.setup.install': {
      const tools = list.tools.map((t) => (t.id === a ? { ...t, there: true } : t));
      const lines = list.lines.map((l) => (l.id === 'tools' && tools.every((t) => t.there) ? { ...l, state: 'ok' as const, words: 'Every tool is there.' } : l));
      return { setup: { ...list, tools, lines, history: said(`Installed ${a}`) }, answer: { state: 'installed', why: `${a} is installed.` } };
    }
    case 'factory.setup.addProject': {
      const name = a.replace(/\.git$/, '').split('/').pop() || a;
      return { setup: { ...list, adding: [...list.adding, { id: `add-${list.adding.length + 1}`, origin: a, state: 'cloning', words: `Cloning ${name}…` }], history: said(`Added ${name}`) }, answer: { ok: true } };
    }
    case 'factory.setup.setVariable':
      return { setup: { ...list, projects: withVars(a, [b]), history: said(`Set ${b} on ${a}`) }, answer: { ok: true } };
    default: {
      const names = String(b ?? '')
        .split('\n')
        .map((line) => line.split('=')[0]!.trim())
        .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
      return { setup: { ...list, projects: withVars(a, names), history: said(`Set ${names.join(', ')} on ${a}`) }, answer: names };
    }
  }
}

/**
 * BELUGA_DEMO_SCENE=factory-locked (BLG-1595): the same build-box, locked at the device to a company's
 * Tailscale, so the lock's read-only line shows in its Settings pane, Upkeep and the phone.
 */
function lockedIfAsked(view: FactoryView, at: number): FactoryView {
  if (belugaEnv('DEMO_SCENE') !== 'factory-locked') return view;
  return { ...view, lock: { state: 'locked', require: 'tailscale', domains: ['example.com'], tailnet: 'example.com', since: at - 3 * 24 * 3_600_000, address: 'build-box.tail1234.ts.net:7437', tailscale: 'up' } };
}

