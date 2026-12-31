import type { PrTouch } from '../agent/pr-commands.js';
import { type GitHubRepo, originRepo, parseGitHubRemote, parseRepoSlug, repoSlug } from '../workspaces/github.js';
import type { WorkspaceManager } from '../workspaces/manager.js';
import { type PrOfRepo, prNumberOfRun, prOfRepo } from '../workspaces/pr.js';
import type { ChatPrLink, Project, Workspace } from '../workspaces/types.js';
import { pace } from './power-saver.js';
import type { Store } from './store.js';
import type { ChatPr, PullRequest } from './work-store.js';

/**
 * The existing pull requests a chat works on (BLG-1964): one with no worktree that reviews a pull
 * request, starts its CI or merges it shows that pull request's project, live checks and, once
 * merged, the pipeline on the merge commit. The agent's own commands say which (agent/pr-commands.ts);
 * the links are kept on the chat's record, and what GitHub says about them in the state (`chatPrs`).
 * A worktree's own pull request is the Workbench's (`prs`).
 */

/** The most pull requests a chat keeps: the last ones it worked on. */
export const MAX_CHAT_PRS = 3;

/** The repository a command named (a URL, or [host/]owner/repo), else its folder's origin. */
export function repoOfTouch(touch: PrTouch): GitHubRepo | undefined {
  if (!touch.repo) return originRepo(touch.dir);
  return /^\w+:\/\/|^git@/.test(touch.repo) ? parseGitHubRemote(touch.repo) : parseRepoSlug(touch.repo.split('/').length === 2 ? `github.com/${touch.repo}` : touch.repo);
}

const sameLink = (a: Pick<ChatPrLink, 'repo' | 'number' | 'run'>, b: Pick<ChatPrLink, 'repo' | 'number' | 'run'>): boolean => a.repo.toLowerCase() === b.repo.toLowerCase() && a.number === b.number && a.run === b.run;

/** The links with this one newest: one already there moves to the end, and only the last few stay. */
export const withLink = (links: readonly ChatPrLink[], link: ChatPrLink): readonly ChatPrLink[] => [...links.filter((l) => !sameLink(l, link)), link].slice(-MAX_CHAT_PRS);

/** The project whose origin is that repository; the chat's own first, when several are. */
export function projectOfRepo(projects: readonly Project[], slug: string, own?: string): Project | undefined {
  const of = projects.filter((p) => {
    const repo = p.root && p.origin ? parseGitHubRemote(p.origin) : undefined;
    return repo && repoSlug(repo).toLowerCase() === slug.toLowerCase();
  });
  return of.find((p) => p.id === own) ?? of[0];
}

export interface ChatPrsDeps {
  readonly store: Store;
  readonly manager: Pick<WorkspaceManager, 'list' | 'setChatPrLinks' | 'find'>;
  /** How long until a pull request is worth asking about again (the Workbench's prCadence). Undefined: it is over. */
  readonly cadence: (pr: PullRequest | undefined, now: number) => number | undefined;
  readonly now: () => number;
  /** What GitHub says about it (injected in tests). Undefined: there is no such pull request. */
  readonly look?: (repo: GitHubRepo, number: number) => Promise<PrOfRepo | undefined>;
  readonly numberOfRun?: (repo: GitHubRepo, run: number) => Promise<number | undefined>;
}

export class ChatPrs {
  /** When each link was last asked about. */
  private readonly checked = new Map<string, number>();
  private looking = false;

  constructor(private readonly deps: ChatPrsDeps) {}

  /** Look again at what is due: new, just worked on, or its checks may have moved. */
  async tick(focus = false): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      for (const p of this.deps.manager.list) for (const ws of p.workspaces) if (ws.kind === 'chat' && !ws.archived && ws.chatPrs?.length) await this.chat(ws, focus);
    } finally {
      this.looking = false;
    }
  }

  private due(ws: Workspace, link: ChatPrLink, had: ChatPr | undefined, focus: boolean): boolean {
    const last = this.checked.get(`${ws.id}\0${link.repo}\0${link.number ?? `run ${link.run}`}`);
    // Worked on since (merged just now): GitHub has news.
    if (last === undefined || link.at > last) return true;
    const every = this.deps.cadence(had?.pr, this.deps.now());
    return every !== undefined && this.deps.now() - last >= (focus ? Math.min(every, 5_000) : pace(every, this.deps.store.getState().powerSaving));
  }

  private async chat(ws: Workspace, focus: boolean): Promise<void> {
    const shown = (): readonly ChatPr[] => this.deps.store.getState().chatPrs[ws.id] ?? [];
    for (const link of ws.chatPrs ?? []) {
      const project = projectOfRepo(this.deps.manager.list, link.repo, ws.projectId);
      const repo = parseRepoSlug(link.repo);
      const had = shown().find((c) => c.repo === link.repo && c.pr.number === link.number);
      // Not a project here: there is nothing to show it in (and its pipeline is read through the project).
      if (!project || !repo || !this.due(ws, link, had, focus)) continue;
      this.checked.set(`${ws.id}\0${link.repo}\0${link.number ?? `run ${link.run}`}`, this.deps.now());
      try {
        if (link.number === undefined) {
          await this.settleRun(ws.id, link, repo);
          continue;
        }
        const found = await (this.deps.look ?? prOfRepo)(repo, link.number);
        if (!found) this.relink(ws.id, (links) => links.filter((l) => !sameLink(l, link)));
        else this.show(ws.id, { projectId: project.id, repo: link.repo, into: found.into, pr: found.pr });
      } catch {
        // gh couldn't tell this time: keep what we knew, and ask again later.
      }
    }
  }

  /** An Actions run it started: the link becomes its pull request's, or goes when it belongs to none. */
  private async settleRun(id: string, link: ChatPrLink, repo: GitHubRepo): Promise<void> {
    const number = await (this.deps.numberOfRun ?? prNumberOfRun)(repo, link.run!);
    this.relink(id, (links) => {
      const rest = links.filter((l) => !sameLink(l, link));
      return number === undefined ? rest : withLink(rest, { repo: link.repo, number, at: link.at });
    });
  }

  private relink(id: string, change: (links: readonly ChatPrLink[]) => readonly ChatPrLink[]): void {
    // Read again: the agent may have worked on another one while GitHub answered.
    const links = this.deps.manager.find(id)?.chatPrs ?? [];
    this.deps.manager.setChatPrLinks(id, change(links));
    this.put(id, this.deps.store.getState().chatPrs[id] ?? []);
  }

  private show(id: string, row: ChatPr): void {
    const rest = (this.deps.store.getState().chatPrs[id] ?? []).filter((c) => c.repo !== row.repo || c.pr.number !== row.pr.number);
    this.put(id, [...rest, row]);
  }

  /** The rows in the links' order, without those no longer linked. */
  private put(id: string, rows: readonly ChatPr[]): void {
    const links = this.deps.manager.find(id)?.chatPrs ?? [];
    const next = links.flatMap((l) => rows.filter((c) => c.repo === l.repo && c.pr.number === l.number));
    if (JSON.stringify(next) !== JSON.stringify(this.deps.store.getState().chatPrs[id] ?? [])) this.deps.store.dispatch({ type: 'chat_prs', id, prs: next });
  }
}
