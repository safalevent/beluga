import { YOUR_COMPUTER } from '../shared/assistant.js';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import { coverAgent } from '../core/sentinel/cover.js';
import type { Session } from '../core/session.js';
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
import { CoverHome, attachCoverHome } from './cover-home.js';
import { sideStore } from './cover-store.js';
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

/** What a computer remembers of the factory that covers for it. */
export const coverFile = (home: string): string => path.join(home, 'sentinel-cover.json');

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
}

/** On your computer: the factory picked in Settings covers for it. → stop. */
export function startCoverHome({ session, store, sentinels, home, call, joined, computer, notify, log }: CoverHomeHost): () => void {
  const port = sentinels.coverPort();
  const sync = sentinels.syncPort();
  const cover = new CoverHome({
    port,
    file: coverFile(home),
    factory: () => store.getState().prefs.coverFactory ?? '',
    setFactory: (id) => void session.setPrefs({ coverFactory: id }),
    factories: () => store.getState().factories ?? [],
    joined,
    call,
    computer,
    projectRef: (id) => sync.projectRef(id),
    pick: (s) => defaultPick(store, s),
    plastic: (id) => Boolean(id && store.getState().projects.find((p) => p.id === id)?.plastic),
    tz: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    others: () => [...(ownWorkOf(session)?.heardFrom() ?? [])].map(([id, h]) => ({ id, sentinels: h.sentinels, tells: h.covers === true })),
    notify,
    ...(log ? { log } : {}),
  });
  attachCoverHome(session, cover);
  port.heldChanged();
  // What a copy is made of changed: the sentinels, their numbers, what is on their minds. And the pick, or a factory that came back.
  let seen: readonly unknown[] = [];
  const off = store.subscribe(() => {
    const { sentinel, factories, prefs } = store.getState();
    const now = [sentinel.items, sentinel.metrics, sentinel.chats];
    if (now.some((x, i) => x !== seen[i])) cover.changed();
    const talks = [factories?.find((f) => f.id === prefs.coverFactory)?.online, prefs.coverFactory];
    const turned = talks.some((x, i) => x !== seen[now.length + i]);
    seen = [...now, ...talks];
    if (turned) queueMicrotask(() => void cover.beat());
  });
  return () => {
    off();
    cover.stop();
    attachCoverHome(session, undefined);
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
