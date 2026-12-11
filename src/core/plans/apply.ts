import type { Board } from '../board/board.js';
import { criteria, criterionLine } from '../board/criteria.js';
import { labelsFor } from '../board/labels.js';
import { type Actor, type Assignee, type BriefSection, type Issue, boardOf, isOpen, isOwnBoard, reposOf } from '../board/model.js';
import { PlanError } from './edit.js';
import { type Plan, type PlanBody, type PlanTask, allTasks, diffBodies, filedUnder, milestoneDeps, taskById, tasksWithoutProject } from './model.js';

/**
 * Approving a plan: its draft goes on the board. New tasks are made (in the plan's milestone, its
 * sub-tasks and blockers wired up), tasks that changed are rewritten (ticks kept), and tasks taken
 * out are canceled. Tasks of milestones that can be worked on now (what they build on has passed)
 * are Ready (todo); the others wait in the Backlog. Started work keeps its status, unless the plan now
 * has it wait on work that isn't finished: then it's Ready again, waiting for that. New tasks go on
 * `boardId` (the plan's board, see planBoard), wherever they run. → the plan as approved, each task with its board task.
 */

export interface ApplyActors {
  readonly by: Actor;
  readonly me: Assignee;
}

export interface Applied {
  readonly body: PlanBody;
  readonly summary: string;
}

/** Approving failed partway: the board tasks made so far (plan task id → board task id), so a retry doesn't make them again. */
export class ApplyError extends Error {
  constructor(
    message: string,
    readonly linked: ReadonlyMap<string, string>,
  ) {
    super(message);
  }
}

/** A blocker in one of these is out of the way (In Review counts: the plan builds on it from there). */
const FINISHED_STATUS: ReadonlySet<string> = new Set(['in_review', 'in_plan', 'done', 'canceled']);

const inPlanSet = (board: Board, issue: Issue, labels: readonly string[]): string[] => {
  const set = new Set(labelsFor(board.state(), boardOf(issue)).map((l) => l.name));
  return labels.map((l) => l.toLowerCase()).filter((l) => set.has(l) || issue.labels.includes(l));
};

/**
 * Who does a board task the plan takes in (or changes) is the plan's call. A task of the board
 * is often yours only as its owner (a worktree's task is assigned to you), and a task given to a
 * person never gets a worktree: it would come back to you as a decision card to click Done on, with
 * nothing built. So a task the plan gives Claude stops being yours, and one it gives you becomes
 * yours. Someone else's stays theirs, and nothing changes while the plan keeps who does it.
 */
function assignFor(task: PlanTask, issue: Issue, me: Assignee, changed: boolean): { readonly assignee?: Assignee | null } {
  if (!changed) return {};
  const mine = issue.assignee?.id === me.id;
  if (task.assignee === 'me') return mine ? {} : { assignee: me };
  return mine ? { assignee: null } : {};
}

/** Why a draft can't be approved yet: the tasks with no repo, by name (undefined: each has one). */
export function unplaced(body: PlanBody | undefined): string | undefined {
  const tasks = tasksWithoutProject(body);
  if (!tasks.length) return undefined;
  const names = tasks.slice(0, 6).map((t) => `“${t.title}”`).join(', ') + (tasks.length > 6 ? ` and ${tasks.length - 6} more` : '');
  return `${names} ${tasks.length === 1 ? 'has no project to run in' : 'have no project to run in'}: pick one for ${tasks.length === 1 ? 'it' : 'each'} first (Runs In, in the task’s ••• menu in the List), or tell the plan’s agent where ${tasks.length === 1 ? 'it goes' : 'they go'}`;
}

/** At most this much of a plan's title names the board made for it. */
const MAX_BOARD_NAME = 48;

/**
 * The board a plan's tasks go on: the one it has (kept when it gains a repo: its board covers that one
 * too from then on, and nobody's other tasks move), or where its epics went when you deleted that one. Else, for one repo, that repo's; for several, one
 * that covers them all: the one covering the fewest others, or a new one named from the plan.
 */
export function planBoard(plan: Plan, board: Board): string {
  const { projects } = board.state();
  if (plan.board && (!isOwnBoard(plan.board) || projects[plan.board])) return plan.board;
  const epic = plan.epics && board.get(plan.epics.plan);
  if (epic) return boardOf(epic);
  const body = plan.draft ?? plan.body;
  return boardFor(allTasks(body).flatMap((t) => (t.task.project ? [t.task.project] : [])), body?.title, board) ?? filedUnder(plan) ?? '';
}

/** The board for work in these repos (see planBoard): a new one is named `title`. None for no repo. */
export function boardFor(projectIds: readonly string[], title: string | undefined, board: Board): string | undefined {
  const { projects } = board.state();
  const repos = [...new Set(projectIds)];
  if (repos.length < 2) return repos[0];
  const fits = Object.keys(projects)
    .map((id) => ({ id, covers: reposOf({ projects }, id) }))
    .filter((b) => repos.every((r) => b.covers.includes(r)))
    .sort((a, b) => a.covers.length - b.covers.length || Number(isOwnBoard(b.id)) - Number(isOwnBoard(a.id)));
  return fits[0]?.id ?? board.createBoard({ name: (title || 'Plan').slice(0, MAX_BOARD_NAME).trim(), repos });
}

export function applyDraft(plan: Plan, board: Board, actors: ApplyActors, boardId: string): Applied {
  const linked = new Map<string, string>();
  try {
    return applyInto(plan, board, actors, linked, boardId);
  } catch (err) {
    throw new ApplyError(err instanceof Error ? err.message : String(err), linked);
  }
}

function applyInto(plan: Plan, board: Board, actors: ApplyActors, linked: Map<string, string>, boardId: string): Applied {
  const draft = plan.draft;
  if (!draft) throw new PlanError('There are no changes to approve');
  if (!draft.milestones.length || !allTasks(draft).length) throw new PlanError('The plan has no tasks yet: ask your agent to write it first');
  const missing = unplaced(draft);
  if (missing) throw new PlanError(missing);
  const diff = diffBodies(plan.body, draft);
  const passed = (id: string): boolean => Boolean(plan.runs[id]?.passedAt);
  const waiting = new Set(draft.milestones.filter((m) => !passed(m.id) && !milestoneDeps(draft, m).every(passed)).map((m) => m.id));
  const issueOf = new Map<string, Issue>();
  // Tasks already on the board (still there) keep their board task.
  for (const { task } of allTasks(draft)) {
    const issue = task.issueId ? board.get(task.issueId) : undefined;
    if (issue) issueOf.set(task.id, issue);
  }

  // 1. Make or rewrite every task.
  for (const { task, milestone } of allTasks(draft)) {
    const link = { id: plan.id, milestone: milestone.id, task: task.id };
    const fresh = waiting.has(milestone.id) ? 'backlog' : 'todo';
    // Yours is assigned to you; Claude's is no one's (a task is for a person, BLG-278): who's on it shows while it runs.
    const assignee = task.assignee === 'me' ? actors.me : undefined;
    const existing = issueOf.get(task.id);
    if (!existing) {
      const made = board.create(
        {
          // It sits on the plan's board, and runs in its own repo (BLG-1183).
          projectId: task.project!,
          ...(boardId !== task.project ? { board: boardId } : {}),
          title: task.title,
          status: fresh,
          ...(assignee ? { assignee } : {}),
          ...(task.priority ? { priority: task.priority } : {}),
          ...(task.estimate ? { estimate: task.estimate } : {}),
          ...(task.labels?.length ? { labels: task.labels } : {}),
          brief: briefOf(task),
          plan: link,
        },
        actors.by,
        'plan',
      );
      issueOf.set(task.id, made);
      linked.set(task.id, made.id);
      continue;
    }
    // Only what the plan itself changed is written: edits made on the board (by you or a task's Claude) stay.
    const old = taskById(plan.body, task.id);
    const moved = !old || allTasks(plan.body).find((t) => t.task.id === task.id)?.milestone.id !== milestone.id;
    const notStarted = existing.status === 'todo' || existing.status === 'backlog';
    // Canceled on the board stays canceled, unless the plan takes it back in.
    const revived = existing.status === 'canceled' && diff.added.includes(task.id);
    const differs = <K extends keyof PlanTask>(key: K): boolean => !old || JSON.stringify(old[key]) !== JSON.stringify(task[key]);
    board.update(
      existing.id,
      {
        ...assignFor(task, existing, actors.me, differs('assignee')),
        ...(old && differs('title') ? { title: task.title } : {}),
        ...(task.priority && differs('priority') ? { priority: task.priority } : {}),
        ...(task.estimate && differs('estimate') ? { estimate: task.estimate } : {}),
        // Claude wrote the plan: its labels come from the project's set (and any the task already had).
        ...(task.labels && old && differs('labels') ? { labels: inPlanSet(board, existing, task.labels) } : {}),
        // Moved to another project before it started: it runs there from now on (it stays on its board).
        ...(notStarted && task.project !== existing.projectId ? { projectId: task.project! } : {}),
        ...((notStarted && moved && existing.status !== fresh) || revived ? { status: fresh } : {}),
      },
      actors.by,
    );
    board.setPlan(existing.id, link, actors.by);
    const now = board.need(existing.id);
    const brief = briefOf(task, now.brief.acceptance);
    const was = old ? briefOf(old, now.brief.acceptance) : {};
    for (const section of ['goal', 'context', 'acceptance'] as const) {
      const text = brief[section] ?? '';
      // A task taken in from the board keeps its own brief where it has one.
      const changed = old ? text !== (was[section] ?? '') : !now.brief[section];
      if (text && changed && text !== (now.brief[section] ?? '')) board.editBrief(existing.id, section, text, actors.by, { reason: 'the plan changed' });
    }
  }

  // 2. Sub-tasks and blockers (all tasks exist now). Blockers from outside the plan are left alone.
  const planIssues = new Set([...issueOf.values()].map((i) => i.id));
  for (const { task } of allTasks(draft)) {
    const issue = board.need(issueOf.get(task.id)!.id);
    // A sub-task is on its parent's board: one taken in from another board stays on its own.
    const above = task.parent ? board.get(issueOf.get(task.parent)?.id ?? '') : undefined;
    const parent = above && boardOf(above) === boardOf(issue) ? above.id : undefined;
    if ((parent ?? undefined) !== issue.parent && (parent || (issue.parent && planIssues.has(issue.parent)))) board.update(issue.id, { parent: parent ?? null }, actors.by);
    const want = new Set(task.blockedBy.map((b) => issueOf.get(b)?.id).filter((x): x is string => Boolean(x)));
    const added = [...want].filter((id) => !issue.blockedBy.includes(id));
    for (const id of added) board.relate(issue.id, 'blocked_by', id, true, actors.by);
    for (const id of issue.blockedBy) if (planIssues.has(id) && !want.has(id)) board.relate(issue.id, 'blocked_by', id, false, actors.by);
    // Under way, and now made to wait on work that isn't finished (a task split, its rest moved after the new parts): back
    // to Ready, so it waits for that work. Left In Progress, whoever does it sits on a task it can't finish, and a
    // milestone's one agent never moves on to the work it waits on.
    if (issue.status === 'in_progress' && added.some((id) => !FINISHED_STATUS.has(board.get(id)?.status ?? 'done'))) board.update(issue.id, { status: 'todo' }, actors.by);
  }

  // 3. Taken out of the plan: canceled if unfinished, and no longer the plan's.
  const kept = new Set(allTasks(draft).map((t) => t.task.id));
  for (const { task } of allTasks(plan.body)) {
    if (kept.has(task.id) || !task.issueId) continue;
    const issue = board.get(task.issueId);
    if (!issue) continue;
    if (isOpen(issue.status) && issue.status !== 'in_review') board.update(issue.id, { status: 'canceled' }, actors.by);
    board.setPlan(issue.id, undefined, actors.by, 'took this out of the plan');
  }

  const body: PlanBody = {
    ...draft,
    milestones: draft.milestones.map((m) => ({ ...m, tasks: m.tasks.map((t) => ({ ...t, issueId: issueOf.get(t.id)!.id })) })),
  };
  const n = allTasks(body).length;
  const summary = plan.body
    ? [diff.added.length ? `${diff.added.length} new` : '', diff.changed.length ? `${diff.changed.length} changed` : '', diff.removed.length ? `${diff.removed.length} taken out` : ''].filter(Boolean).join(', ') || 'milestones changed'
    : `${body.milestones.length} ${body.milestones.length === 1 ? 'milestone' : 'milestones'}, ${n} ${n === 1 ? 'task' : 'tasks'}`;
  return { body, summary };
}

/** A plan task's brief on the board (`ticked`: the board's checklist now, whose ticks stay). */
export function briefOf(task: PlanTask, ticked?: string): Partial<Record<BriefSection, string>> {
  // Ticks and reasons (deferred, not done) stay with their criterion.
  const now = new Map(criteria(ticked).map((c) => [c.text, c]));
  const acceptance = task.acceptance.map((a) => criterionLine(now.get(a) ?? { text: a, state: 'open' })).join('\n');
  return {
    ...(task.goal ? { goal: task.goal } : {}),
    ...(task.context ? { context: task.context } : {}),
    ...(acceptance ? { acceptance } : {}),
  };
}

/** A milestone's tasks come out of the Backlog (what it builds on passed). */
export function openMilestone(plan: Plan, milestoneId: string, board: Board, by: Actor): void {
  const m = plan.body?.milestones.find((x) => x.id === milestoneId);
  for (const t of m?.tasks ?? []) {
    const issue = t.issueId ? board.get(t.issueId) : undefined;
    if (issue?.status === 'backlog') board.update(issue.id, { status: 'todo' }, by);
  }
}
