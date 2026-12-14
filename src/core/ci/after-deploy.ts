import type { AfterDeploy, DeleteLoss, Workspace } from '../../workspaces/types.js';
import type { DeployedMark, Store } from '../store.js';
import { deployedText } from '../store.js';
import { type Deploy, type DeployList, deployLive } from './deploy.js';

/**
 * Archive or Delete ▸ When the Deploy Succeeds: after a worktree's pull request merged, Beluga waits
 * for the deploy on its merge commit and then puts the worktree away. A deploy that fails (or is
 * cancelled, or never shows up) keeps it, and its chat says what happened, with Fix Deploy on the Mac.
 * The wish is kept on the worktree's record, so a restart picks the wait up again.
 */

/** How often the wishes are looked at. GitHubCi keeps a live deploy for a few seconds, so this costs little. */
export const AFTER_DEPLOY_EVERY_MS = 15_000;
/** Nothing ran on the merge commit this long after you asked: there's no deploy to wait for. */
export const NOTHING_RAN_MS = 15 * 60_000;
/** A deploy still going after this long: stop waiting (it's stuck, or waits on someone for good). */
export const GIVE_UP_MS = 6 * 60 * 60_000;

export interface AfterDeployDeps {
  readonly store: Store;
  /** Every worktree (WorkspaceManager's), to find the ones that wait. */
  readonly worktrees: () => readonly Workspace[];
  readonly find: (id: string) => Workspace | undefined;
  /** The deploy on a merge commit, with the checks you said not to count set apart. */
  readonly deploy: (projectId: string, sha: string) => Promise<DeployList>;
  readonly setWish: (id: string, wish: AfterDeploy | undefined) => void;
  /** The screens see the worktree's record again. */
  readonly refresh: () => Promise<void> | void;
  readonly archive: (id: string) => Promise<boolean>;
  readonly remove: (id: string) => Promise<boolean>;
  /** What deleting it would drop: a delayed delete never drops work (it archives instead). */
  readonly deleteLoss: (id: string) => Promise<DeleteLoss>;
  /** Its chat is loaded, so a line said there is kept with its history. */
  readonly ensureLoaded: (id: string) => void;
  readonly toast: (text: string, level?: 'info' | 'success' | 'warn' | 'error') => void;
  readonly now?: () => number;
}

export type AfterDeployAnswer = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly message: string };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The stages that failed and count, by name (at most a few). */
const failedNames = (deploy: Deploy): string[] =>
  deploy.stages
    .filter((s) => s.tone === 'failed' && !s.uncounted)
    .map((s) => s.name)
    .slice(0, 4);

export class AfterDeployWatch {
  private readonly settling = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly deps: AfterDeployDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), AFTER_DEPLOY_EVERY_MS);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Ask for it (`then`), or stop asking (undefined). Only for a worktree whose PR merged with a merge commit. */
  async want(id: string, then: AfterDeploy['then'] | undefined): Promise<AfterDeployAnswer> {
    const ws = this.deps.find(id);
    if (!ws || ws.kind !== 'worktree' || ws.archived)
      return {
        ok: false,
        message: 'Only a worktree that’s here can wait for its deploy',
      };
    if (!then) {
      if (!ws.afterDeploy) return { ok: true, message: 'Nothing was waiting for the deploy' };
      this.deps.setWish(id, undefined);
      await this.deps.refresh();
      const message = `${ws.name} won’t be ${ws.afterDeploy.then === 'delete' ? 'deleted' : 'archived'} after the deploy`;
      this.deps.toast(message, 'success');
      return { ok: true, message };
    }
    const pr = this.deps.store.getState().prs[id];
    if (pr?.state !== 'MERGED' || !pr.mergeCommit)
      return {
        ok: false,
        message: 'Its pull request hasn’t merged on GitHub, so there’s no deploy to wait for',
      };
    this.deps.setWish(id, { then, sha: pr.mergeCommit, since: this.now() });
    await this.deps.refresh();
    const message = `${ws.name} is ${then === 'delete' ? 'deleted' : 'archived'} once the deploy passes`;
    this.deps.toast(message, 'success');
    // It may have passed already: look now.
    void this.settle(id);
    return { ok: true, message };
  }

  /** Look at every worktree that waits. */
  async tick(): Promise<void> {
    const waiting = this.deps.worktrees().filter((w) => w.afterDeploy);
    for (const ws of waiting) await this.settle(ws.id);
  }

  /** One worktree's wish against its deploy now. Never twice at once for the same worktree. */
  async settle(id: string): Promise<void> {
    if (this.settling.has(id)) return;
    this.settling.add(id);
    try {
      await this.settleNow(id);
    } catch {
      // GitHub out of reach, or the worktree went meanwhile: the next tick tries again.
    } finally {
      this.settling.delete(id);
    }
  }

  private async settleNow(id: string): Promise<void> {
    const ws = this.deps.find(id);
    const wish = ws?.afterDeploy;
    if (!ws || !wish) return;
    // Archived by hand meanwhile: nothing left to do.
    if (ws.archived) return this.clear(id);
    const list = await this.deps.deploy(ws.projectId, wish.sha);
    const waited = this.now() - wish.since;
    // gh logged out, no network: the next tick tries again, until it's been too long.
    if (list.kind !== 'github') return waited > GIVE_UP_MS ? this.finish(ws, wish, { phase: 'missing', deploys: false }) : undefined;
    const deploy = list.deploy;
    if (!deploy) return waited > NOTHING_RAN_MS ? this.finish(ws, wish, { phase: 'missing', deploys: false }) : undefined;
    if (deployLive(deploy)) return waited > GIVE_UP_MS ? this.finish(ws, wish, { phase: 'cancelled', deploys: deploy.deploys }) : undefined;
    if (deploy.phase === 'failed') {
      const failed = failedNames(deploy);
      const link = deploy.stages.find((s) => s.tone === 'failed' && !s.uncounted)?.url;
      return this.finish(ws, wish, {
        phase: 'failed',
        deploys: deploy.deploys,
        ...(failed.length ? { failed } : {}),
        ...(link ? { link } : {}),
      });
    }
    if (deploy.phase === 'cancelled')
      return this.finish(ws, wish, {
        phase: 'cancelled',
        deploys: deploy.deploys,
      });
    return this.passed(ws, wish, deploy);
  }

  /** It passed: archive or delete it. A delete that would drop work archives it instead. */
  private async passed(ws: Workspace, wish: AfterDeploy, deploy: Deploy): Promise<void> {
    let then = wish.then;
    let kept: string | undefined;
    if (then === 'delete') {
      const loss = await this.deps.deleteLoss(ws.id).catch(() => undefined);
      const lost = !loss
        ? 'Beluga couldn’t tell what deleting it would lose'
        : loss.files || loss.unpushed
          ? `it has ${[loss.files ? plural(loss.files, 'uncommitted file') : '', loss.unpushed ? `${plural(loss.unpushed, 'commit')} pushed nowhere` : ''].filter(Boolean).join(' and ')}`
          : undefined;
      if (lost) {
        then = 'archive';
        kept = lost;
      }
    }
    this.say(ws, {
      phase: 'deployed',
      deploys: deploy.deploys,
      then,
      ...(deploy.liveUrl ? { link: deploy.liveUrl } : {}),
      ...(kept ? { kept } : {}),
    });
    this.deps.setWish(ws.id, undefined);
    await this.deps.refresh();
    if (then === 'delete') await this.deps.remove(ws.id);
    else await this.deps.archive(ws.id);
  }

  /** It didn't pass: the worktree stays, and its chat says why. */
  private async finish(ws: Workspace, wish: AfterDeploy, mark: Pick<DeployedMark, 'phase' | 'deploys' | 'failed' | 'link'>): Promise<void> {
    const said = this.say(ws, { ...mark, then: wish.then });
    await this.clear(ws.id);
    this.deps.toast(said, mark.phase === 'failed' ? 'error' : 'warn');
  }

  private async clear(id: string): Promise<void> {
    this.deps.setWish(id, undefined);
    await this.deps.refresh();
  }

  /** A deploy line in its chat (said once per merge commit: the same id takes its old place). → its words. */
  private say(ws: Workspace, mark: Pick<DeployedMark, 'phase' | 'deploys' | 'failed' | 'link' | 'then' | 'kept'>): string {
    const pr = this.deps.store.getState().prs[ws.id];
    const into = (ws.base ?? 'main').replace(/^origin\//, '');
    const full: DeployedMark = {
      number: pr?.number ?? 0,
      ...(pr?.url ? { url: pr.url } : {}),
      into,
      ...mark,
    };
    const text = deployedText(full);
    this.deps.ensureLoaded(ws.id);
    this.deps.store.dispatch({
      type: 'system',
      id: `deploy:${ws.afterDeploy?.sha ?? pr?.mergeCommit ?? ws.id}`,
      channel: `ws:${ws.id}`,
      text,
      level: mark.phase === 'failed' ? 'error' : mark.phase === 'deployed' ? 'info' : 'warn',
      deployed: full,
    });
    return text;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
