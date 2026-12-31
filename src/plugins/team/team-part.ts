import { z } from 'zod';
import type { Action } from '../../core/store.js';
import { type PluginMsg, TeamMsg } from '../../core/team/protocol.js';
import type { OwnMessage } from '../../core/team/service-types.js';
import type { TeamBoards, TeamLink, TeamPart, TeamRoute } from '../../core/team/service.js';
import type { LineLink, PluginTeams, TeamLine } from './plugin-teams.js';
import { whenPluginTeams } from './registry.js';

/**
 * Plugins' place in a project's team (core/team/service.ts): it hands the team's links to
 * `PluginTeams` while the network is on, and their messages. Only a repository's team: teammates
 * through a tracker may not have the same project.
 */

/** Between your own computers: a word of the moment a teammate sent to one of them. */
const CH_LIVE = 'plugin-live';
const OwnLive = z.object({ repo: z.string().max(400), from: z.string().max(200), m: TeamMsg });

const isPluginMsg = (m: TeamMsg): m is PluginMsg => m.k.startsWith('plug_');
const lineLink = (l: TeamLink): LineLink => ({ id: l.id, peerId: l.peerId, projectId: l.projectId });

export class PluginTeamPart implements TeamPart {
  private readonly line: TeamLine;

  private plugins: PluginTeams | undefined;
  private own: ReadonlyMap<string, string> = new Map();
  private readonly offWait: () => void;
  private readonly offOwn: () => void;

  /** `session`: whose plugins; they may start after the team does. */
  constructor(
    private readonly team: TeamBoards,
    session: object,
  ) {
    const { mesh } = team.deps;
    this.line = {
      get self() {
        return team.self;
      },
      get mine() {
        return team.mine;
      },
      get device() {
        return team.device;
      },
      links: (project) => team.repoLinksOf(project).map(lineLink),
      linkById: (id) => {
        const l = team.linkById(id);
        return l && lineLink(l);
      },
      mates: (project) => team.membersOf(project).filter((m) => !team.tasksOnlyMate(project, m.peerId)).map((m) => ({ peerId: m.peerId, name: team.nameOf(m.peerId) })),
      isLinked: (peer) => mesh.isLinked(peer),
      can: (peer) => Boolean(mesh.belugaOf(peer)?.can.includes('team.plugins')),
      send: (peer, m, key) => team.send(peer, m, key),
      live: (peer, m) => team.sendLive(peer, m),
      toOwn: (project, from, m) => {
        const repo = team.repoOf(project);
        if (repo) mesh.sendOwn?.(CH_LIVE, { repo, from, m });
      },
      get account() {
        return mesh.account;
      },
    };
    const onOwn = (msg: OwnMessage): void => {
      const live = msg.channel === CH_LIVE ? OwnLive.safeParse(msg.payload) : undefined;
      const project = live?.success ? team.projectFor(live.data.repo) : undefined;
      if (live?.success && project && live.data.m.k === 'plug_live') this.plugins?.onLive(live.data.from, project, live.data.m, true);
    };
    mesh.on('own', onOwn);
    this.offOwn = () => void mesh.off('own', onOwn);
    this.offWait = whenPluginTeams(session, (plugins) => {
      this.plugins = plugins;
      plugins.attach(this.line);
      plugins.ownBoards(this.own);
      for (const l of team.repoLinks()) plugins.linkUp(lineLink(l));
    });
  }

  joined(link: TeamLink): void {
    this.plugins?.linkUp(lineLink(link));
  }

  left(link: TeamLink): void {
    this.plugins?.linkGone(lineLink(link));
  }

  linkUp(peerId: string): void {
    for (const l of this.team.repoLinks()) if (l.peerId === peerId) this.plugins?.linkUp(lineLink(l));
  }

  canMore(peerId: string): void {
    this.linkUp(peerId);
  }

  ownBoards(projects: ReadonlyMap<string, string>): void {
    this.own = projects;
    this.plugins?.ownBoards(projects);
  }

  movePeer(from: string, to: string): void {
    this.plugins?.movePeer(from, to);
  }

  /** Another computer of yours may be the one that shares this plugin. */
  route(_from: string, m: TeamMsg, link: TeamLink): TeamRoute | undefined {
    // (A word of the moment comes here, and goes on to your others from here.)
    return isPluginMsg(m) && m.k !== 'plug_live' && !this.plugins?.takes(m, link.projectId) ? 'siblings' : undefined;
  }

  receive(from: string, m: TeamMsg): boolean {
    if (!isPluginMsg(m)) return false;
    const link = this.team.linkById(m.link);
    if (link && link.peerId === from) this.plugins?.receive(from, lineLink(link), m);
    return true;
  }

  /** Someone came or went. */
  onAction(action: Action): void {
    if (action.type === 'net_summary') this.plugins?.publish();
  }

  view(): Record<string, never> {
    // The team changed (someone joined, a name): so may what is shown about plugins.
    this.plugins?.publish();
    return {};
  }

  stop(): void {
    this.offOwn();
    this.offWait();
    this.plugins?.detach(this.line);
  }
}
