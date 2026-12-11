import { type Plan, type PlanAlong, type PlanBody, type PlanMainMerge, type PlanPr, type PlanPublished, filedUnder, planProjects } from './model.js';

/**
 * How a plan was kept while it had a project of its own: `projectId`, the tasks that named no project
 * ran there, and that project's pull request and the rest sat on the plan itself. Saved plans, plans
 * of another computer and of an older Beluga are read from that (fromLegacy), and every plan still
 * carries those fields (withLegacy), so going back to an older Beluga, or moving a plan to a computer
 * that runs one, finds its plans. Nothing here reads them otherwise. Browser-safe.
 */

interface LegacyFields {
  readonly projectId?: string;
  readonly pr?: PlanPr;
  readonly published?: PlanPublished;
  readonly shippedBefore?: readonly number[];
  readonly mainMerge?: PlanMainMerge;
}

/** What `projectId` says for a plan with no project at all (an older Beluga needs one: its Chats). */
const NONE = 'chats';

/** A plan as saved or sent, whichever Beluga wrote it → as this one keeps it. Given one of its own, the same plan. */
export function fromLegacy(saved: Plan): Plan {
  const { projectId, pr, published, shippedBefore, mainMerge, ...plan } = saved as Plan & LegacyFields;
  const main = projectId && projectId !== NONE ? projectId : undefined;
  if (!main) return { ...plan, perRepo: true };
  // An approved task always ran somewhere: in that project, when it named none. A draft's is asked about, unless it's from before that.
  const body = plan.body && withProject(plan.body, main);
  const draft = plan.perRepo ? plan.draft : plan.draft && withProject(plan.draft, main);
  // An older Beluga writes these on the plan, whatever `along` says: they're the newer ones.
  const state: PlanAlong = { ...(pr ? { pr } : {}), ...(published ? { published } : {}), ...(shippedBefore ? { shippedBefore } : {}), ...(mainMerge ? { mainMerge } : {}) };
  const had = plan.along?.[main];
  // A plan in one repo said it only on the plan.
  const shipped = plan.shipped && !had?.shipped && planProjects({ ...plan, ...(body ? { body } : {}) }).every((p) => p === main) ? { shipped: plan.shipped } : {};
  const along = Object.keys({ ...state, ...shipped }).length ? { ...plan.along, [main]: { ...had, ...state, ...shipped } } : plan.along;
  return {
    ...plan,
    ...(body ? { body } : {}),
    ...(draft ? { draft } : {}),
    ...(along ? { along } : {}),
    ...(plan.perRepo ? {} : { defaultProject: main, ...(body ? { board: main } : {}) }),
    perRepo: true,
  };
}

/** The plan with what an older Beluga looks for on it, brought up to date. */
export function withLegacy(now: Plan): Plan {
  const { projectId: _p, pr: _r, published: _u, shippedBefore: _b, mainMerge: _m, ...plan } = now as Plan & LegacyFields;
  const projectId = filedUnder(plan) ?? NONE;
  const a = plan.along?.[projectId];
  const fields: LegacyFields = { projectId, ...(a?.pr ? { pr: a.pr } : {}), ...(a?.published ? { published: a.published } : {}), ...(a?.shippedBefore ? { shippedBefore: a.shippedBefore } : {}), ...(a?.mainMerge ? { mainMerge: a.mainMerge } : {}) };
  return { ...plan, ...fields };
}

const withProject = (body: PlanBody, project: string): PlanBody => ({ ...body, milestones: body.milestones.map((m) => ({ ...m, tasks: m.tasks.map((t) => (t.project ? t : { ...t, project })) })) });
