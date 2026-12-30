import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { PlanOpSchema } from '../../ipc/plans-api.js';
import type { PlanOp } from '../plans/edit.js';
import { type Plan, type PlanBody, planPlaces, planTitle, shownBody } from '../plans/model.js';
import { clean } from '../store.js';
import type { Action } from '../store.js';
import type { MyPlanShare, PlanReview, PlanReviewKind, SharedPlan, TeamState } from './model.js';
import { canon } from './crdt.js';
import { SharedPlanSchema, type TeamMsg } from './protocol.js';
import type { TeamBoards, TeamLink, TeamPart, TeamRoute } from './service.js';

/**
 * Plan drafts shared with teammates (BLG-225). A plan stays yours until you share it (its •••
 * › Share Plan with Team). Teammates then see its draft (or what was approved) read-only, with its
 * milestones and tasks, and can comment, suggest changes (the plan's own edit ops) or approve.
 * You're notified, and apply a suggestion in one click (it goes in as your edit). Every change to
 * the plan reaches them as it happens; Stop Sharing takes it back. A plan across several repositories
 * goes to your teammates on any of them.
 *
 * What teammates share with you is your account's (BLG-1910): their message reaches one computer of
 * yours, and the `team-plans` store (net/mesh/account-sync.ts) brings it to the others, by repository.
 * A computer without that repository keeps it for the rest, and shows nothing. Yours stay where the
 * plan is, and reviews go to that computer (`route`).
 *
 * File: `team-plans.json` (what you share and its reviews, and what teammates share with you).
 */

export interface PlanShareDeps {
  /** Your edit to a plan (plans.edit: the same as editing its outline). */
  readonly edit: (planId: string, ops: readonly PlanOp[]) => void;
  readonly dir: string | null;
}

const newId = (): string => `rv_${randomBytes(9).toString('base64url')}`;
const keyOf = (owner: string, id: string): string => `${owner}/${id}`;
const MAX_REVIEWS = 200;
/** Plans no longer shared are remembered this long, so a computer that was away doesn't bring one back. */
const GONE_MS = 90 * 24 * 3_600_000;
export const PLANS_STORE = 'team-plans';

/** A teammate's plan as your computers keep it: `repo` says which project it's about, on each of them. */
interface Received extends SharedPlan {
  /** Missing: from before BLG-1910, only this computer's until its owner sends it again. */
  readonly repo?: string;
  /** When you last reviewed it. Not its owner's word (`updatedAt`): it never beats one that it's no longer shared. */
  readonly reviewedAt?: number;
}

const Item = z.discriminatedUnion('k', [
  z.object({ k: z.literal('p'), owner: z.string().min(1).max(200), ownerName: z.string().max(80), repo: z.string().min(1).max(400), at: z.number().int().min(0), rv: z.number().int().min(0).optional(), plan: SharedPlanSchema }),
  z.object({ k: z.literal('x'), owner: z.string().min(1).max(200), id: z.string().min(1).max(60), at: z.number().int().min(0) }),
]);
const digestOf = (v: unknown): string => createHash('sha256').update(canon(v)).digest('base64url').slice(0, 16);

export class TeamPlans implements TeamPart {
  private shares: Record<string, MyPlanShare> = {};
  private received: Record<string, Received> = {};
  /** Plans no longer shared with you, and when that was. */
  private gone: Record<string, number> = {};
  private off: (() => void) | undefined;
  /** What each teammate last got of a plan (so an unchanged plan isn't sent again). */
  private readonly sent = new Map<string, string>();

  constructor(
    private readonly team: TeamBoards,
    private readonly deps: PlanShareDeps,
  ) {
    this.load();
    const account = team.deps.mesh.account;
    if (account) this.off = account.add({ name: PLANS_STORE, versions: () => this.versions(), items: (keys) => this.items(keys), take: (items) => this.take(items) });
  }

  stop(): void {
    this.off?.();
  }

  /** A teammate's plan that's known to be no longer shared. */
  isGone(owner: string, id: string): boolean {
    return this.gone[keyOf(owner, id)] !== undefined;
  }

  /** The project here a teammate's plan is about (none: its repository isn't on this computer). */
  private projectOf(p: Received): string | undefined {
    return p.repo ? this.team.projectFor(p.repo) : p.projectId;
  }

  // ------------------------------------------------------------------ your other computers

  /** A time after what's known of this plan (a clock that only goes up, whichever computer hears of it). */
  private after(key: string): number {
    return Math.max(this.team.now(), (this.received[key]?.updatedAt ?? 0) + 1, (this.gone[key] ?? 0) + 1);
  }

  private changed(key: string): void {
    this.save();
    this.team.deps.mesh.account?.changed(PLANS_STORE, [key]);
  }

  private itemOf(p: Received): z.input<typeof Item> | undefined {
    if (!p.repo) return undefined;
    const plan = { id: p.id, title: p.title, body: p.body, rev: p.rev, status: p.status, reviews: p.reviews.map((r) => ({ ...r })) };
    return { k: 'p', owner: p.owner, ownerName: p.ownerName, repo: p.repo, at: p.updatedAt, ...(p.reviewedAt ? { rv: p.reviewedAt } : {}), plan: plan as unknown as z.input<typeof SharedPlanSchema> };
  }

  private items(keys: readonly string[]): unknown[] {
    return keys.flatMap((key): unknown[] => {
      const p = this.received[key];
      if (p) return [this.itemOf(p) ?? []].flat();
      const at = this.gone[key];
      const cut = key.indexOf('/');
      return at === undefined ? [] : [{ k: 'x', owner: key.slice(0, cut), id: key.slice(cut + 1), at }];
    });
  }

  private versions(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, p] of Object.entries(this.received)) {
      const item = this.itemOf(p);
      if (item) out.set(key, `${p.updatedAt}.${digestOf(item)}`);
    }
    for (const [key, at] of Object.entries(this.gone)) out.set(key, `${at}.x`);
    return out;
  }

  /** What another computer of yours heard: the later word wins; at the same time, no longer shared, then the larger. */
  private take(raw: readonly unknown[]): void {
    const taken: string[] = [];
    for (const one of raw) {
      const parsed = Item.safeParse(one);
      if (!parsed.success) continue;
      const i = parsed.data;
      const key = keyOf(i.owner, i.k === 'p' ? i.plan.id : i.id);
      const had = this.received[key];
      const goneAt = this.gone[key];
      if (i.k === 'x') {
        if (i.at <= (goneAt ?? -1) || i.at < (had?.updatedAt ?? 0)) continue;
        delete this.received[key];
        this.gone[key] = i.at;
      } else {
        if (i.at <= (goneAt ?? -1) || i.at < (had?.updatedAt ?? 0)) continue;
        const next: Received = { ...(i.plan as unknown as Pick<SharedPlan, 'id' | 'title' | 'body' | 'rev' | 'status' | 'reviews'>), owner: i.owner, ownerName: i.ownerName, repo: i.repo, projectId: '', updatedAt: i.at, ...(i.rv ? { reviewedAt: i.rv } : {}) };
        const later = (i.rv ?? 0) - (had?.reviewedAt ?? 0);
        if (had && i.at === had.updatedAt && (later < 0 || (later === 0 && digestOf(this.itemOf(next)) <= digestOf(this.itemOf(had) ?? '')))) continue;
        delete this.gone[key];
        this.received[key] = next;
      }
      taken.push(key);
    }
    if (!taken.length) return;
    this.save();
    this.team.deps.mesh.account?.changed(PLANS_STORE, taken);
    this.team.publish();
  }

  private plan(id: string): Plan | undefined {
    return this.team.deps.store.getState().plans.plans.find((p) => p.id === id);
  }

  /** The teammates on any of a plan's repositories, each once (through the first one you share with them). */
  private linksOf(plan: Plan): TeamLink[] {
    const links = planPlaces(plan).flatMap((p) => this.team.repoLinksOf(p));
    return links.filter((l, i) => links.findIndex((x) => x.peerId === l.peerId) === i);
  }

  // ------------------------------------------------------------------ yours

  /** Share Plan with Team (on), or Stop Sharing (off). */
  share(planId: string, on: boolean): void {
    const plan = this.plan(planId);
    if (!plan) throw new Error('That plan isn’t here any more');
    if (!on) {
      const had = this.shares[planId];
      if (!had) return;
      for (const link of this.linksOf(plan)) if (had.peers.includes(link.peerId)) this.team.send(link.peerId, { k: 'plan_gone', link: link.id, id: planId }, `plan:${planId}`);
      delete this.shares[planId];
      this.save();
      this.team.publish();
      this.team.deps.toast?.(`Stopped sharing “${planTitle(plan)}” with your team`, 'success');
      return;
    }
    const links = this.linksOf(plan);
    if (!links.length) throw new Error('None of its projects is worked on as a team yet: team up with a friend on a repository of it first');
    if (!shownBody(plan)) throw new Error('There’s nothing in this plan to share yet');
    const able = links.filter((l) => !this.team.cannot(l.peerId, 'team.plans'));
    if (!able.length) throw new Error(this.team.cannot(links[0]!.peerId, 'team.plans')!);
    this.shares[planId] = { planId, peers: able.map((l) => l.peerId), reviews: this.shares[planId]?.reviews ?? [] };
    this.save();
    this.push(plan, true);
    this.team.publish();
    const missed = links.filter((l) => !able.includes(l)).map((l) => this.team.cannot(l.peerId, 'team.plans')!);
    this.team.deps.toast?.(missed.length ? missed[0]! : `Shared “${planTitle(plan)}” with ${able.map((l) => this.team.nameOf(l.peerId)).join(', ')}`, missed.length ? 'warn' : 'success');
  }

  /** Put a teammate's suggested changes into the plan (as your edit). */
  apply(planId: string, reviewId: string): void {
    const review = this.reviewOf(planId, reviewId);
    if (review.kind !== 'suggest' || !review.ops?.length) throw new Error('That isn’t a suggested change');
    if (review.settled) throw new Error(review.settled === 'applied' ? 'That change is in already' : 'You set that one aside');
    const ops = review.ops.flatMap((o) => {
      const r = PlanOpSchema.safeParse(o);
      return r.success ? [r.data as PlanOp] : [];
    });
    if (!ops.length) throw new Error('Nothing in that suggestion can be applied');
    this.deps.edit(planId, ops);
    this.settle(planId, reviewId, 'applied');
  }

  /** Set a suggestion aside. */
  dismiss(planId: string, reviewId: string): void {
    this.reviewOf(planId, reviewId);
    this.settle(planId, reviewId, 'dismissed');
  }

  private reviewOf(planId: string, reviewId: string): PlanReview {
    const r = this.shares[planId]?.reviews.find((x) => x.id === reviewId);
    if (!r) throw new Error('That review isn’t here any more');
    return r;
  }

  private settle(planId: string, reviewId: string, how: 'applied' | 'dismissed'): void {
    const share = this.shares[planId]!;
    this.shares[planId] = { ...share, reviews: share.reviews.map((r) => (r.id === reviewId ? { ...r, settled: how } : r)) };
    this.save();
    const plan = this.plan(planId);
    if (plan) this.push(plan, false);
    this.team.publish();
  }

  /** The plan as it is now, to every teammate it's shared with (only when it changed for them). */
  private push(plan: Plan, force: boolean): void {
    const share = this.shares[plan.id];
    const body = shownBody(plan);
    if (!share || !body) return;
    const head = { id: plan.id, title: planTitle(plan).slice(0, 200), rev: plan.draftRev, status: plan.status, reviews: share.reviews.slice(-MAX_REVIEWS) as PlanReview[] };
    for (const link of this.linksOf(plan)) {
      if (!share.peers.includes(link.peerId)) continue;
      const msg = { ...head, body: wire(body, link.projectId) };
      const sig = JSON.stringify(msg);
      const k = `${link.peerId}:${plan.id}`;
      if (!force && this.sent.get(k) === sig) continue;
      this.sent.set(k, sig);
      this.team.send(link.peerId, { k: 'plan', link: link.id, plan: msg as Extract<TeamMsg, { k: 'plan' }>['plan'] }, `plan:${plan.id}`);
    }
  }

  // ------------------------------------------------------------------ theirs

  /** Your word on a plan a teammate shared: a comment, an approval, or changes you suggest. */
  review(owner: string, planId: string, input: { readonly kind: PlanReviewKind; readonly text?: string; readonly ops?: readonly unknown[] }): PlanReview {
    const plan = this.received[keyOf(owner, planId)];
    if (!plan) throw new Error('That plan isn’t shared with you any more');
    const link = this.team.repoLinksOf(this.projectOf(plan) ?? '').find((l) => l.peerId === owner);
    if (!link) throw new Error('You’re no longer a team with them');
    const text = input.text?.trim().slice(0, 8000);
    if (input.kind === 'comment' && !text) throw new Error('Nothing to say');
    if (input.kind === 'suggest' && !input.ops?.length) throw new Error('Suggest at least one change');
    const ops = input.kind === 'suggest' ? (input.ops ?? []).filter((o) => PlanOpSchema.safeParse(o).success) : undefined;
    if (input.kind === 'suggest' && !ops?.length) throw new Error('Those changes don’t fit the plan');
    const review: PlanReview = { id: newId(), by: this.team.self, name: this.selfName(), kind: input.kind, ...(text ? { text } : {}), ...(ops ? { ops } : {}), rev: plan.rev, at: this.team.now() };
    this.team.send(owner, { k: 'review', link: link.id, plan: planId, review: { id: review.id, kind: review.kind, ...(text ? { text } : {}), ...(ops ? { ops: [...ops] } : {}), rev: review.rev, at: review.at } });
    // Shown at once here; the owner's next copy has it for everyone.
    const key = keyOf(owner, planId);
    this.received[key] = { ...plan, reviews: [...plan.reviews, review].slice(-MAX_REVIEWS), reviewedAt: Math.max(this.team.now(), (plan.reviewedAt ?? 0) + 1) };
    this.changed(key);
    this.team.publish();
    return review;
  }

  private selfName(): string {
    const st = this.team.deps.store.getState();
    return st.network.self?.name ?? st.self?.name ?? 'Your teammate';
  }

  // ------------------------------------------------------------------ TeamPart

  /** A review is for the computer of yours that shares the plan (BLG-1484). */
  route(_from: string, m: TeamMsg): TeamRoute | undefined {
    if (m.k !== 'review') return undefined;
    return this.shares[m.plan] ? 'here' : 'siblings';
  }

  receive(from: string, m: TeamMsg): boolean {
    if (m.k !== 'plan' && m.k !== 'plan_gone' && m.k !== 'review') return false;
    const link = this.team.linkById(m.link);
    if (!link || link.peerId !== from) return true;
    if (m.k === 'plan') this.onPlan(link, m.plan);
    else if (m.k === 'plan_gone') this.forget(from, m.id);
    else this.onReview(link, m.plan, m.review);
    return true;
  }

  private onPlan(link: TeamLink, p: Extract<TeamMsg, { k: 'plan' }>['plan']): void {
    const key = keyOf(link.peerId, p.id);
    const before = this.received[key];
    const ownerName = this.team.nameOf(link.peerId);
    this.received[key] = {
      owner: link.peerId,
      ownerName,
      id: p.id,
      projectId: link.projectId,
      repo: link.repo,
      title: clean(p.title),
      body: p.body as unknown as PlanBody,
      rev: p.rev,
      status: p.status,
      reviews: p.reviews.map((r) => ({ ...r, name: clean(r.name), ...(r.text ? { text: clean(r.text) } : {}) })),
      updatedAt: this.after(key),
    };
    delete this.gone[key];
    this.changed(key);
    this.team.publish();
    if (!before) this.team.deps.notify?.({ kind: 'needsYou', tag: 'plan', title: `${ownerName} shared the plan “${clean(p.title)}” with you`, body: 'Read it, comment or suggest changes. Its owner approves it.', need: `team-plan:${link.peerId}:${p.id}`, key: `team-plan:${link.peerId}:${p.id}` });
  }

  private forget(owner: string, id: string): void {
    const key = keyOf(owner, id);
    // Noted even when it isn't here: another computer of yours may still have it to pass on.
    this.drop(key);
    this.changed(key);
    this.team.publish();
  }

  private drop(key: string): void {
    this.gone[key] = this.after(key);
    delete this.received[key];
  }

  private onReview(link: TeamLink, planId: string, r: Extract<TeamMsg, { k: 'review' }>['review']): void {
    const share = this.shares[planId];
    const plan = this.plan(planId);
    if (!share || !plan || !planPlaces(plan).includes(link.projectId) || !share.peers.includes(link.peerId)) return;
    if (share.reviews.some((x) => x.id === r.id)) return;
    const name = this.team.nameOf(link.peerId);
    const review: PlanReview = { ...r, ...(r.text ? { text: clean(r.text) } : {}), by: link.peerId, name, at: this.team.now() };
    this.shares[planId] = { ...share, reviews: [...share.reviews, review].slice(-MAX_REVIEWS) };
    this.save();
    this.push(plan, false);
    this.team.publish();
    const title = planTitle(plan);
    const what = r.kind === 'approve' ? `${name} approved “${title}”` : r.kind === 'suggest' ? `${name} suggests ${r.ops?.length === 1 ? 'a change' : `${r.ops?.length ?? 0} changes`} to “${title}”` : `${name} commented on “${title}”`;
    this.team.deps.notify?.({ kind: r.kind === 'suggest' ? 'needsYou' : 'people', tag: 'plan', title: what, body: r.text?.slice(0, 200) ?? (r.kind === 'suggest' ? 'Apply it in one click on the plan’s page.' : ''), plan: planId, ...(r.kind === 'suggest' ? { need: `team-suggest:${r.id}` } : {}), key: `team-review:${r.id}` });
  }

  joined(link: TeamLink, fresh: boolean): void {
    // From before BLG-1910: its project here says which repository it's about, and your other computers get it.
    for (const [key, p] of Object.entries(this.received)) {
      if (p.repo || p.owner !== link.peerId || p.projectId !== link.projectId) continue;
      this.received[key] = { ...p, repo: link.repo };
      this.changed(key);
    }
    if (!fresh) return;
    // A new teammate gets the plans already shared with the team.
    for (const share of Object.values(this.shares)) {
      const plan = this.plan(share.planId);
      if (!plan || !planPlaces(plan).includes(link.projectId) || share.peers.includes(link.peerId) || this.team.cannot(link.peerId, 'team.plans')) continue;
      this.shares[share.planId] = { ...share, peers: [...share.peers, link.peerId] };
      this.push(plan, true);
    }
    this.save();
  }

  movePeer(from: string, to: string): void {
    const by = (r: PlanReview): PlanReview => (r.by === from ? { ...r, by: to } : r);
    let changed = false;
    for (const [id, s] of Object.entries(this.shares)) {
      if (!s.peers.includes(from) && !s.reviews.some((r) => r.by === from)) continue;
      this.shares[id] = { ...s, peers: [...new Set(s.peers.map((p) => (p === from ? to : p)))], reviews: s.reviews.map(by) };
      changed = true;
    }
    const moved: string[] = [];
    for (const [key, p] of Object.entries(this.received)) {
      if (p.owner !== from) continue;
      const next = keyOf(to, p.id);
      if ((this.received[next]?.updatedAt ?? -1) < p.updatedAt && this.gone[next] === undefined) this.received[next] = { ...p, owner: to, reviews: p.reviews.map(by) };
      this.drop(key);
      moved.push(key, next);
    }
    if (!changed && !moved.length) return;
    this.save();
    if (moved.length) this.team.deps.mesh.account?.changed(PLANS_STORE, moved);
  }

  left(link: TeamLink): void {
    for (const [id, share] of Object.entries(this.shares)) if (share.peers.includes(link.peerId)) this.shares[id] = { ...share, peers: share.peers.filter((p) => p !== link.peerId) };
    // Still a team, only not on this computer any more (its project went): your other computers keep the plan.
    const on = this.team.account.byId(link.id) !== undefined;
    const gone = on ? [] : Object.entries(this.received).filter(([, p]) => p.owner === link.peerId && (p.repo ? p.repo === link.repo : p.projectId === link.projectId)).map(([key]) => key);
    for (const key of gone) this.drop(key);
    this.save();
    if (gone.length) this.team.deps.mesh.account?.changed(PLANS_STORE, gone);
  }

  onAction(action: Action): void {
    if (action.type === 'plan_put' && this.shares[action.plan.id]) this.push(action.plan, false);
    if (action.type === 'plan_remove' && this.shares[action.id]) {
      const share = this.shares[action.id]!;
      for (const link of this.team.repoLinks()) if (share.peers.includes(link.peerId)) this.team.send(link.peerId, { k: 'plan_gone', link: link.id, id: action.id }, `plan:${action.id}`);
      delete this.shares[action.id];
      this.save();
      this.team.publish();
    }
  }

  view(): Partial<TeamState> {
    const plans = Object.values(this.received).flatMap(({ repo, reviewedAt: _rv, ...p }): SharedPlan[] => {
      const projectId = this.projectOf({ ...p, ...(repo ? { repo } : {}) });
      return projectId ? [{ ...p, projectId }] : [];
    });
    return { plans, planShares: { ...this.shares } };
  }

  // ------------------------------------------------------------------ the file

  private load(): void {
    if (!this.deps.dir) return;
    const saved = readJson(path.join(this.deps.dir, 'team-plans.json')) as { shares?: unknown; received?: unknown; gone?: unknown } | undefined;
    if (Array.isArray(saved?.shares)) this.shares = Object.fromEntries((saved.shares as MyPlanShare[]).filter((s) => s && typeof s.planId === 'string').map((s) => [s.planId, s]));
    if (Array.isArray(saved?.received)) this.received = Object.fromEntries((saved.received as Received[]).filter((p) => p && typeof p.owner === 'string' && typeof p.id === 'string').map((p) => [keyOf(p.owner, p.id), p]));
    const since = this.team.now() - GONE_MS;
    if (saved?.gone && typeof saved.gone === 'object') this.gone = Object.fromEntries(Object.entries(saved.gone).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > since));
  }

  private save(): void {
    if (!this.deps.dir) return;
    try {
      writeJson(path.join(this.deps.dir, 'team-plans.json'), { shares: Object.values(this.shares), received: Object.values(this.received), gone: this.gone });
    } catch {
      // Best effort.
    }
  }
}

/**
 * A plan body as it travels: the same, without anything undefined. A task that runs in the project it's
 * shared through names none, as before every task had one: a project's id means nothing on another Mac.
 */
function wire(body: PlanBody, project: string): PlanBody {
  const milestones = body.milestones.map((m) => ({ ...m, tasks: m.tasks.map((t) => (t.project === project ? { ...t, project: undefined } : t)) }));
  return JSON.parse(JSON.stringify({ ...body, milestones })) as PlanBody;
}
