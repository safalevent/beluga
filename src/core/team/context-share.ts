import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Board } from '../board/board.js';
import { MAX_PROJECT_CONTEXT, type ProjectContext } from '../board/model.js';
import { type Action, clean } from '../store.js';
import { repoTag } from './account.js';
import type { TeamMsg } from './protocol.js';
import type { TeamBoards, TeamLink, TeamPart } from './service.js';

/**
 * A teamed project's About This Project (BLG-298): one text for the whole team, the newest edit
 * winning on every Mac. It goes to each teammate when it changes here (yours, or one a teammate
 * sent, so a team of three agrees even where two aren't linked), when a link forms, and when a
 * teammate's Mac comes online (a Mac that couldn't take it before may now). Your own computers keep
 * it in step too, with or without a team (BLG-1910). Nothing to keep of its own: the board keeps the
 * text with when it was written.
 */
const Item = z.object({ text: z.string().max(MAX_PROJECT_CONTEXT), by: z.string().max(80), at: z.number().int().min(0) });
const digest = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 16);
/** The store of one repository's context between your own computers (net/mesh/account-sync.ts). */
export const contextStoreName = (repo: string): string => `context-${repoTag(repo)}`;
const KEY = 'context';

export class TeamContext implements TeamPart {
  /** What each link last got (`at` and text), so an unchanged context isn't sent again. */
  private readonly sent = new Map<string, string>();
  /** The projects your own computers keep in step (BLG-1910), teamed or not: their store, and what was last told. */
  private readonly own = new Map<string, { readonly name: string; readonly off: () => void; told: string }>();

  constructor(
    private readonly team: TeamBoards,
    private readonly board: Board,
  ) {}

  private contextOf(projectId: string): ProjectContext | undefined {
    return this.board.state().projects[projectId]?.context;
  }

  private push(link: TeamLink): void {
    const c = this.contextOf(link.projectId);
    if (!c || this.team.cannot(link.peerId, 'team.context')) return;
    const print = `${c.at}:${c.text}`;
    if (this.sent.get(link.id) === print) return;
    this.sent.set(link.id, print);
    this.team.send(link.peerId, { k: 'context', link: link.id, text: c.text, by: c.by, at: c.at }, `context:${link.id}`);
  }

  // ---- your other computers: a teammate's message reaches one of them, and a change made here only this one

  ownBoards(projects: ReadonlyMap<string, string>): void {
    const account = this.team.deps.mesh.account;
    for (const [projectId, on] of [...this.own]) {
      const repo = projects.get(projectId);
      if (account && repo && contextStoreName(repo) === on.name) continue;
      on.off();
      this.own.delete(projectId);
    }
    if (!account) return;
    for (const [projectId, repo] of projects) {
      if (this.own.has(projectId)) continue;
      const name = contextStoreName(repo);
      const off = account.add({ name, versions: () => this.versions(projectId), items: () => [this.contextOf(projectId) ?? []].flat(), take: (items) => this.take(projectId, items) });
      this.own.set(projectId, { name, off, told: this.versionOf(projectId) });
    }
  }

  private versionOf(projectId: string): string {
    const c = this.contextOf(projectId);
    return c ? `${c.at}.${digest(c.text)}` : '';
  }

  private versions(projectId: string): Map<string, string> {
    const v = this.versionOf(projectId);
    return new Map(v ? [[KEY, v]] : []);
  }

  private take(projectId: string, items: readonly unknown[]): void {
    for (const raw of items) {
      const c = Item.safeParse(raw);
      if (!c.success) continue;
      // The computer it came from tells your teammates. Your own words, as they are there: changed here, the two would never agree.
      const print = `${c.data.at}:${c.data.text}`;
      const links = this.team.repoLinksOf(projectId);
      const before = links.map((l) => [l.id, this.sent.get(l.id)] as const);
      for (const l of links) this.sent.set(l.id, print);
      let set = false;
      try {
        set = this.board.setContext(projectId, c.data.text, c.data.by, { at: c.data.at });
      } catch {
        // The project went meanwhile.
      }
      if (!set) for (const [id, was] of before) if (was === undefined) this.sent.delete(id); else this.sent.set(id, was);
    }
  }

  stop(): void {
    for (const { off } of this.own.values()) off();
    this.own.clear();
  }

  receive(from: string, m: TeamMsg): boolean {
    if (m.k !== 'context') return false;
    const link = this.team.linkById(m.link);
    if (!link || link.peerId !== from) return true;
    // They have this one: no need to send it back.
    this.sent.set(link.id, `${m.at}:${m.text.trim()}`);
    try {
      this.board.setContext(link.projectId, clean(m.text), clean(m.by), { at: m.at });
    } catch {
      // The project went meanwhile.
    }
    return true;
  }

  joined(link: TeamLink): void {
    this.push(link);
  }

  linkUp(peerId: string): void {
    for (const link of this.team.repoLinks()) if (link.peerId === peerId) this.push(link);
  }

  relinked(from: string): void {
    this.sent.delete(from);
  }

  left(link: TeamLink): void {
    this.sent.delete(link.id);
  }

  onAction(action: Action): void {
    if (action.type !== 'board_meta') return;
    for (const link of this.team.repoLinks()) this.push(link);
    for (const [projectId, on] of this.own) {
      const now = this.versionOf(projectId);
      if (now === on.told) continue;
      on.told = now;
      this.team.deps.mesh.account?.changed(on.name, [KEY]);
    }
  }
}
