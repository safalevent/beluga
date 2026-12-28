import { ownWorkOf } from '../../machines/own-work.js';
import { type Feature, cannotTake } from '../../net/mesh/features.js';
import { gatewayOf } from '../gateway/registry.js';
import { NotAllowedHere } from '../gateway/serve.js';
import { belugaHome } from '../home.js';
import { runGhCli } from '../issues/gh.js';
import { networkOfIfOn, watchNetwork } from '../network.js';
import { syncable } from '../sentinel/account-sync.js';
import { botOf } from '../sentinel/bot.js';
import { NEEDED_YES, type Sentinels, type SentinelsDeps } from '../sentinel/sentinels.js';
import type { Session } from '../session.js';
import { onPath } from '../sign-in-script.js';
import type { Store } from '../store.js';
import { trustOf } from '../trust.js';
import { friendSharesOf } from './launch.js';
import { WhaleMsg } from './protocol.js';
import { WHALE_CHANNEL, Whales, attachWhales, whalesOf } from './whales.js';

/** Whales shared with friends, for the daemon (whales.ts): beside Sentinel for as long as it runs, over the network whenever that is on. */

const FEATURE: Feature = 'share.whale';
const FEATURES: readonly Feature[] = [FEATURE, 'share.whale.clone'];

/** What Sentinels asks about a friend's whale here (SentinelsDeps). Until this part is up, one of a friend's waits. */
export function sharedWhaleDeps(session: Session): Required<Pick<SentinelsDeps, 'held' | 'sharedIn'>> {
  const whales = (): Whales | undefined => whalesOf(session);
  return {
    held: (s) => whales()?.held(s) ?? s.friend !== undefined,
    sharedIn: {
      stays: (s) => (whales() ? whales()!.stays(s) : 'Sharing starts in a moment'),
      told: (s) => whales()?.told(s) ?? (s.friend ? s : undefined),
      tz: (id) => whales()?.tz(id),
      lacked: (s, run, why) => whales()?.lacked(s, run, why),
      tapped: (id, choice) => whales()?.tapped(id, choice),
      agent: async ({ sentinel: s, prompt, projectId, workspaceId, signal, tools }) => {
        const gateway = gatewayOf(session);
        if (!gateway || !s.friend) throw new Error('A friend’s whale needs the Beluga network for its agent steps: turn it on in Settings › People & access');
        const project = projectId ? session.store.getState().projects.find((p) => p.id === projectId)?.name : undefined;
        const worktree = workspaceId ? session.workspaces?.manager.find(workspaceId)?.path : undefined;
        if (workspaceId && !worktree) throw new Error('Its worktree is gone');
        try {
          return await gateway.runHere({ from: s.friend.id, ask: prompt, summary: s.name, via: botOf(s).name, ...(project ? { project } : {}), ...(worktree ? { worktree } : {}), tools: { sentinelTools: tools.sentinel, dashboardTools: tools.dashboard }, signal });
        } catch (err) {
          if (err instanceof NotAllowedHere) throw new Error(`${NEEDED_YES}: ${err.message}`);
          throw err;
        }
      },
    },
  };
}

export function launchWhales({ session, store, sentinels, demo }: { readonly session: Session; readonly store: Store; readonly sentinels: Sentinels; readonly demo: boolean }): () => void {
  const sync = sentinels.syncPort();
  const mesh = () => networkOfIfOn(session);
  const st = () => store.getState();
  const whales = new Whales({
    dir: demo ? null : belugaHome(),
    self: () => mesh()?.peerId ?? st().self?.peerId ?? 'me',
    port: sentinels.whalePort(),
    projectRef: (id) => sync.projectRef(id),
    findProject: (ref) => sync.findProject(ref),
    online: () => mesh() !== undefined && friendSharesOf(session) !== undefined,
    isFriend: (p) => mesh()?.isFriend(p) ?? false,
    isLinked: (p) => mesh()?.isLinked(p) ?? false,
    nameFor: (p) => mesh()?.nameFor(p) ?? st().remembered[p]?.name ?? 'A friend',
    trust: (p) => trustOf(st(), p),
    // One that says nothing of itself is from before this: it isn't sent one.
    names: () => [st().self?.name, st().network.self?.name].filter((n): n is string => Boolean(n)),
    cannot: (p, feature = 'share.whale') => {
      const m = mesh();
      if (!m) return 'Sharing a whale needs the Beluga network: turn it on in Settings › People & access';
      const name = m.nameFor(p);
      const info = m.belugaOf(p);
      return info ? cannotTake(name, info, feature, m.isLinked(p)) : `Beluga hasn’t met ${name}’s computer yet. Try again when ${name} is online`;
    },
    send: (to, m, opts) => friendSharesOf(session)?.sendWhale(to, m, opts) ?? false,
    pass: (payload) => mesh()?.sendOwn(WHALE_CHANNEL, payload) ?? 0,
    others: () => (mesh()?.ownDevices() ?? []).some((d) => !d.self),
    vars: { of: (id) => session.env.sentinelVars(id), set: (id, name, value) => session.env.setSentinelVar(id, name, value), pod: () => session.env.podVars() },
    elsewhere: (id) => {
      const s = sentinels.get(id);
      const { cover } = st().sentinel;
      if (cover && cover.state !== 'cant' && !cover.waits?.some((w) => w.id === id)) return true;
      if (!s || !syncable(s)) return false;
      // One that changes something goes to nobody while another computer of yours may have it, linked now or not.
      const own = (mesh()?.ownDevices() ?? []).some((d) => !d.self);
      return s.access === 'look' ? [...(ownWorkOf(session)?.heardFrom() ?? [])].some(([, h]) => h.sentinels.includes(id)) : own;
    },
    look: async ({ programs, github }) => {
      const missing = programs.filter((p) => !onPath(p));
      const signedIn = github && !missing.includes('gh') ? await runGhCli(['auth', 'status']).then(() => true, () => false) : false;
      return { programs: missing, github: signedIn };
    },
    tz: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    show: (shares) => store.dispatch({ type: 'fshare_whales', whales: shares }),
    notify: (e) => session.notifier.notify(e),
    ...(demo ? { tickMs: 2_000 } : {}),
    log: (line) => console.warn(line),
  });
  attachWhales(session, whales);
  const offs = [
    sentinels.onRunEnd((s, run) => whales.ran(s, run)),
    sentinels.onChange((c) => {
      if (!c.removed) whales.onLocal(c.ids);
    }),
    // Deleted, or moved to another computer.
    store.onAction((a) => {
      if (a.type === 'sentinel_remove') queueMicrotask(() => whales.removed(a.id));
    }),
    watchNetwork(session, (service) => {
      if (!service) return;
      const { mesh: m } = service;
      const linked = (p: string): void => whales.linked(p);
      const own = (o: { readonly channel: string; readonly payload: unknown }): void => {
        if (o.channel === WHALE_CHANNEL) whales.receivePassed(o.payload, (raw) => { const got = WhaleMsg.safeParse(raw); return got.success ? got.data : undefined; });
      };
      m.on('link', linked);
      m.on('own', own);
      m.offer(FEATURES, true);
    }),
  ];
  whales.start();
  return () => {
    for (const off of offs) off();
    mesh()?.offer(FEATURES, false);
    attachWhales(session, undefined);
    whales.stop();
  };
}
