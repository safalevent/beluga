import { keepFriendOffer } from '../friend-offers.js';
import type { GitHubRepo } from '../../workspaces/github.js';
import type { NoticeEvent } from '../notify.js';
import { type NetworkService, watchNetwork } from '../network.js';
import { teamRelayOf, watchTeamRelay } from './account.js';
import type { Store } from '../store.js';
import { TeamBoards, type TeamDeps, type TeamPart } from './service.js';

/**
 * Team boards for the daemon (core/team/service.ts): whenever the network is on here (this computer is
 * the hub for your account's team-ups), and while another computer of yours is you, as its satellite
 * for this computer's projects (account.ts, BLG-1476). Started with the board (core/board/launch.ts),
 * which hands over what the parts need.
 */

const services = new WeakMap<object, TeamBoards>();

/** This session's team boards, or undefined while the network is off. */
export const teamOf = (session: object): TeamBoards | undefined => services.get(session);

/** This session's team boards, or a clear error while the network is off. */
export function needTeam(session: object): TeamBoards {
  const service = services.get(session);
  if (!service) throw new Error('Team boards need the Beluga network: turn it on in Settings › Network');
  return service;
}

export interface TeamHost {
  readonly session: object;
  readonly store: Store;
  /** Where its files live; null: memory only (the demo). */
  readonly dir: string | null;
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  readonly plasticOf?: TeamDeps['plasticOf'];
  readonly notify: (e: NoticeEvent) => void;
  readonly toast: (text: string, level: 'info' | 'success' | 'warn' | 'error') => void;
  /** The parts for one run of the service (board sync, plans…), made fresh each time the network starts. */
  readonly parts: (team: TeamBoards) => readonly TeamPart[];
}

export function launchTeam(host: TeamHost): () => void {
  const { session, store } = host;
  let current: TeamBoards | undefined;
  /** What the running service is for: the network here (the hub), or the satellite of another computer of yours. */
  let runsFor: object | undefined;
  /** This computer's id among your devices when it started (it can come after the network does). */
  let runsHere: string | undefined;
  let net: NetworkService | undefined;
  let offSource = (): void => undefined;
  const apply = (): void => {
    const relay = teamRelayOf(session);
    const sat = net ? undefined : relay?.satellite();
    const want = net ?? sat;
    const here = relay?.here();
    if (want === runsFor && here === runsHere) return;
    current?.stop();
    services.delete(session);
    current = undefined;
    runsFor = want;
    runsHere = here;
    if (!want) return;
    const service = net;
    const team = new TeamBoards({
      store,
      mesh: service ? service.mesh : sat!,
      dir: host.dir,
      repoOf: host.repoOf,
      ...(host.plasticOf ? { plasticOf: host.plasticOf } : {}),
      notify: host.notify,
      toast: host.toast,
      ...(here ? { here } : {}),
      ...(sat ? { satellite: sat } : {}),
      ...(service ? { onFriendAsk: (ask: Parameters<typeof keepFriendOffer>[1]) => keepFriendOffer({ store, notify: host.notify }, ask, service.mesh) } : {}),
    });
    for (const part of host.parts(team)) team.use(part);
    // A teammate's identity moved (BLG-1477): their links and roster lines follow them. On the hub
    // only: your other computers take the new ids with the hub's next state (BLG-1476).
    if (service) {
      const onMoved = (m: { readonly from: string; readonly to: string }): void => team.movePeer(m.from, m.to);
      service.mesh.on('moved', onMoved);
      const stop = team.stop.bind(team);
      team.stop = () => {
        service.mesh.off('moved', onMoved);
        stop();
      };
    }
    current = team;
    services.set(session, team);
    void team.start();
  };
  // Another computer of yours being you comes and goes with the device link (machines/team-relay.ts, BLG-1476).
  const watchSource = (): void => {
    offSource();
    offSource = teamRelayOf(session)?.onChange(apply) ?? ((): void => undefined);
    apply();
  };
  const offWatch = watchTeamRelay(session, watchSource);
  offSource = teamRelayOf(session)?.onChange(apply) ?? ((): void => undefined);
  const off = watchNetwork(session, (service) => {
    net = service;
    apply();
  });
  return () => {
    off();
    offWatch();
    offSource();
    current?.stop();
    services.delete(session);
  };
}
