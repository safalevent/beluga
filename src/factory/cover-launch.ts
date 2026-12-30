import { YOUR_COMPUTER } from '../shared/assistant.js';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { coverAgent, ownFactory } from '../core/sentinel/cover.js';
import type { Session } from '../core/session.js';
import { foundHere } from '../core/sentinel/launch.js';
import type { NoticeEvent } from '../core/notify.js';
import type { ModelChoice, Sentinel } from '../core/sentinel/model.js';
import { Sentinels, type SentinelsDeps } from '../core/sentinel/sentinels.js';
import { chosenAgent } from '../core/settings.js';
import type { Store } from '../core/store.js';
import { commandEnv } from '../core/views/sources.js';
import { canonical } from '../net/mesh/files.js';
import { runAsAsker } from '../core/client-context.js';
import { ownWorkOf } from '../machines/own-work.js';
import { installedVersion } from '../core/version.js';
import { CoverHere, attachCoverHere } from './cover-here.js';
import { CoverHome, attachCoverHome, coverHomeOf } from './cover-home.js';
import { WhalePlacesHere, attachPlaces } from './places-here.js';
import { ownerMcpEntries } from '../agent/runtime/claude/owner-mcp.js';
import { sideStore } from './cover-store.js';
import { belugaEnv } from '../core/beluga-env.js';
import { blackbox } from '../core/blackbox/recorder.js';
import { runGhWith } from '../core/issues/gh.js';
import { outsideOf } from '../core/outside/launch.js';
import { slackOf } from '../core/slack/launch.js';
import { SlackWeb } from '../core/slack/web.js';
import { reportsOf, whalesInSlack } from '../core/slack/whales/registry.js';
import { TalkHere } from './talk-here.js';
import { TalkHome, attachTalkHome, attachTalkSwitch } from './talk-home.js';
import { factoryExtensionOf, hostFactoriesOf, memberPolicyOf } from './host.js';
import { askerFor, memberOf } from './sentinel-rule.js';

/** The two ends of a factory that covers for its members' computers, as the daemon starts them (BLG-1810). */

/**
 * On a factory: the standby copies, in a Sentinels of their own made from the factory's own parts
 * (`base`), but on the member's own sign-in only, and with nothing of the factory's people: no chats
 * to wake, no friends to write to, no notices.
 */
export function launchCoverHere(session: Session, base: SentinelsDeps, home: string): () => void {
  const dir = path.join(home, 'factory', 'cover');
  const { store } = base;
  const rootOf = (id: string | undefined): string | undefined => (id ? store.getState().projects.find((p) => p.id === id)?.root : undefined);
  const agents = (peer: string): readonly string[] => factoryExtensionOf(session)?.memberAgents?.(peer) ?? [];
  const place = (): string => hostFactoriesOf(session)[0]?.name ?? 'the factory';
  const { chat: _chat, friends: _friends, wake: _wake, vars: _vars, scheduledHere: _own, planUsed: _plan, desktop: _desktop, stopChat: _stop, unlocked: _unlocked, mayWake: _may, ...rest } = base;
  const here = new CoverHere({
    file: path.join(dir, 'copies.json'),
    engine: (hooks) =>
      new Sentinels({
        ...rest,
        ...hooks,
        store: sideStore(store),
        dir,
        // Its clock is the cover's (cover-here.ts tick).
        tickMs: 0,
        notify: () => undefined,
        as: (s, make) => {
          const by = askerFor(s);
          return runAsAsker(by && { ...by, cover: true }, make);
        },
        scope: (member) => (member ? { kind: 'member', id: member, name: member } : 'nobody'),
        ready: async (s, choice) => {
          const agent = coverAgent(choice);
          const look = factoryExtensionOf(session)?.sentinelModel;
          if (!look) throw new Error('This factory is still starting');
          if (agent !== 'claude' && agent !== 'codex') return { label: choice.model ?? choice.runtime ?? 'Its model', why: `It runs on ${YOUR_COMPUTER} only` };
          return look(memberOf(s), s.id, { ...choice, runsWith: { kind: 'mine', agent } }, memberOf(s));
        },
      }),
    member: (peer) => memberPolicyOf(session)?.isMember(peer) ?? false,
    agents,
    has: (s) => createHash('sha256').update(canonical([s.projectId ?? s.away?.name, Object.keys(commandEnv(rootOf(s.projectId))).sort(), agents(memberOf(s)), programs(), installedVersion()])).digest('base64url').slice(0, 24),
    place,
    planUsed: (peer, agent) => factoryExtensionOf(session)?.memberPlan?.(peer, agent),
    talk: (parts) =>
      new TalkHere({
        ...parts,
        dir: path.join(dir, 'talk'),
        // Only on their own token: never the factory's, or whoever is signed in to gh on it.
        gh: (peer) => {
          const token = factoryExtensionOf(session)?.ownGitHub?.(peer);
          return token ? (args) => runGhWith({ GH_TOKEN: token, GITHUB_TOKEN: '' }, args) : undefined;
        },
        answer: (peer, system, prompt, signal) => {
          const ask = factoryExtensionOf(session)?.answerAs;
          return ask ? ask(peer, { system, prompt, signal }) : Promise.reject(new Error('This factory is still starting'));
        },
        fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
        ...(belugaEnv('LINEAR_API') ? { linearBase: belugaEnv('LINEAR_API')! } : {}),
        web: (token) => new SlackWeb(token),
        log: (line) => blackbox.record('log', `whales talk: ${line}`),
      }),
  });
  attachCoverHere(session, here);
  return () => {
    attachCoverHere(session, undefined);
    here.stop();
  };
}

/** When the folders its programs are in last changed: a program added is a reason to try again. */
function programs(): number[] {
  return (process.env.PATH ?? '').split(path.delimiter).flatMap((dir) => {
    try {
      return [statSync(dir).mtimeMs];
    } catch {
      return [];
    }
  });
}

/** A factory of yours that couldn't cover is asked again after this long. */
const AGAIN_MS = 5 * 60_000;

/** What a computer remembers of the factory that covers for it. */
export const coverFile = (home: string): string => path.join(home, 'sentinel-cover.json');

export interface PlacesHost extends Pick<CoverHomeHost, 'session' | 'store' | 'sentinels' | 'call'> {
  readonly here: () => { readonly id: string; readonly name: string };
  readonly computers: () => ReadonlyArray<{ readonly id: string; readonly name: string; readonly online: boolean }>;
}

/** Your servers' names are read from Claude Code's own files, this often at most. */
const SERVERS_MS = 60_000;

/** On your computer: where your whales run, in your order (places-here.ts). */
export function startPlaces({ session, store, sentinels, call, here, computers }: PlacesHost): WhalePlacesHere {
  const port = sentinels.coverPort();
  let servers: { readonly at: number; readonly names: readonly string[] } | undefined;
  const heard = (id: string) => [...(ownWorkOf(session)?.heardFrom() ?? [])].find(([, h]) => h.dev?.slice(0, 16) === id)?.[1];
  const places = new WhalePlacesHere({
    prefs: () => store.getState().prefs,
    setList: (ids) => void session.setPrefs({ whalePlaces: [...ids] }),
    cover: (id) => {
      const cover = coverHomeOf(session);
      if (!cover) return Promise.reject(new Error('This needs the Beluga app on your own computer.'));
      return cover.choose(id);
    },
    here,
    computers,
    heard,
    factories: () => store.getState().factories ?? [],
    call,
    items: () => sentinels.list(),
    runsOf: port.runsOf,
    lacks: (id) => store.getState().sentinel.lacks?.[id],
    coverView: () => store.getState().sentinel.cover,
    facts: (s) => {
      const project = store.getState().projects.find((p) => p.id === s.projectId);
      return { pick: port.pick(s.id) ?? defaultPick(store, s), has: Object.keys(foundHere(session, port.env(s.projectId, s.id), s.projectId)), own: port.ownVars(s.id), plastic: (id) => plasticIn(store, id), ...(project ? { project: { name: project.name } } : {}) };
    },
    servers: () => {
      const now = Date.now();
      if (!servers || now - servers.at > SERVERS_MS) servers = { at: now, names: ownerMcpEntries([homedir()]).map((e) => e.name) };
      return servers.names;
    },
  });
  attachPlaces(session, places);
  return places;
}

const plasticIn = (store: Store, id: string | undefined): boolean => Boolean(id && store.getState().projects.find((p) => p.id === id)?.plastic);

export interface CoverHomeHost {
  readonly session: Session;
  readonly store: Store;
  readonly sentinels: Sentinels;
  readonly home: string;
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly joined: (factory: string) => boolean;
  readonly computer: () => { readonly id: string; readonly name: string };
  readonly notify: (e: NoticeEvent) => void;
  readonly log?: (line: string) => void;
  /** Your order, and what the factory lacks. */
  readonly places?: WhalePlacesHere;
}

/** On your computer: the factory picked in Settings covers for it. → stop. */
export function startCoverHome({ session, store, sentinels, home, call, joined, computer, notify, log, places }: CoverHomeHost): () => void {
  const port = sentinels.coverPort();
  const sync = sentinels.syncPort();
  const talk: TalkHome = new TalkHome({
    file: path.join(home, 'sentinel-talk.json'),
    now: Date.now,
    factory: () => store.getState().prefs.coverFactory ?? '',
    factories: () => store.getState().factories ?? [],
    joined,
    call,
    computer: () => computer().id,
    whales: () => sentinels.list(),
    outside: () => outsideOf(session),
    slack: () => whalesInSlack(session),
    slackApp: () => slackOf(session)?.forTalk(),
    reports: () => reportsOf(session),
    tellable: (run) => sentinels.tellable(run),
    saidThere: (m, place) => sentinels.saidThere(m, place),
    took: () => sentinels.tookHere(),
    tookThere: (keys) => sentinels.tookThere(keys),
    has: (ask) => sentinels.tookOutside(ask),
    hear: (ask) => sentinels.heardOutside(ask),
    flush: () => port.flush(),
    awaits: () => coverHomeOf(session)?.awaits() ?? false,
    ...(log ? { log } : {}),
  });
  const cover = new CoverHome({
    port,
    file: coverFile(home),
    factory: () => store.getState().prefs.coverFactory ?? '',
    // Turned off by hand, it stays off: no factory comes back by itself.
    setFactory: (id) => void session.setPrefs({ coverFactory: id, coverAuto: id !== '' }),
    factories: () => store.getState().factories ?? [],
    joined,
    call,
    computer,
    projectRef: (id) => sync.projectRef(id),
    pick: (s) => defaultPick(store, s),
    lacks: (id) => store.getState().sentinel.lacks?.[id],
    plastic: (id) => plasticIn(store, id),
    ...(places ? { factoryFirst: places.factoryFirst, elsewhereOnly: places.elsewhereOnly, missing: places.missing } : {}),
    tz: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    others: () => [...(ownWorkOf(session)?.heardFrom() ?? [])].map(([id, h]) => ({ id, sentinels: h.sentinels, tells: h.covers === true })),
    notify,
    talk,
    ...(log ? { log } : {}),
  });
  attachCoverHome(session, cover);
  attachTalkHome(session, talk);
  attachTalkSwitch(session, (on) => talk.set(on, () => (cover.changed(), cover.beat())));
  port.heldChanged();
  // Your own factory does it without being asked to (cover.ts ownFactory), until you turn it off (coverAuto).
  let trying = false;
  const byItself = (): void => {
    const { prefs, factories, sentinel } = store.getState();
    if (trying || prefs.coverFactory || prefs.coverAuto === false || !sentinel.items.length) return;
    const id = ownFactory(factories ?? []);
    const name = factories?.find((f) => f.id === id)?.name;
    if (!id || !name) return;
    trying = true;
    void cover
      .choose(id)
      .then(() => notify({ kind: 'done', tag: 'sentinel', title: `${name} keeps your whales going`, body: 'When all your computers are off, your factory runs them. You can change this at the end of the Pod page.', key: `sentinel-cover-on:${id}`, quiet: true }))
      .catch((err: unknown) => log?.(`sentinel cover: ${name} doesn't cover yet: ${err instanceof Error ? err.message : String(err)}`))
      // Not at every change of the state when it says no.
      .finally(() => setTimeout(() => (trying = false), AGAIN_MS).unref());
  };
  // What a copy is made of changed: the sentinels, their numbers, what is on their minds. And the pick, or a factory that came back.
  // What the factory has, for what may go there: looked at now and then, and what goes follows it.
  const looks = (): void => void places?.look().then((asked) => asked && cover.changed(), () => undefined);
  const looking = setInterval(looks, 60_000);
  looking.unref();
  queueMicrotask(looks);
  let seen: readonly unknown[] = [];
  let had: unknown;
  const off = store.subscribe(() => {
    const { sentinel, factories, prefs } = store.getState();
    const now = [sentinel.items, sentinel.metrics, sentinel.chats, prefs.whalePlaces];
    if (now.some((x, i) => x !== seen[i])) cover.changed();
    const talks = [factories?.find((f) => f.id === prefs.coverFactory)?.online, prefs.coverFactory];
    const turned = talks.some((x, i) => x !== seen[now.length + i]);
    seen = [...now, ...talks];
    if (turned) queueMicrotask(() => void cover.beat());
    if (factories !== had) queueMicrotask(byItself);
    had = factories;
  });
  return () => {
    off();
    clearInterval(looking);
    attachPlaces(session, undefined);
    cover.stop();
    attachCoverHome(session, undefined);
    attachTalkHome(session, undefined);
    attachTalkSwitch(session, undefined);
    port.heldChanged();
    port.show(undefined);
  };
}

/** Your default agent for a sentinel's steps that name none, as a run here would take it. */
function defaultPick(store: Store, s: Sentinel): ModelChoice {
  const { prefs, projects } = store.getState();
  const agent = chosenAgent(prefs, projects.find((p) => p.id === s.projectId)?.name);
  const model = agent.model ?? (agent.runtime === 'claude' ? prefs.model : undefined);
  return { runtime: agent.runtime, ...(model ? { model } : {}), ...(prefs.effort ? { effort: prefs.effort } : {}) };
}
