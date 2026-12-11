import { allTasks } from '../../core/plans/model.js';
import { busyChannels, type DomainState } from '../../core/store.js';
import { familyAtWork, familyIds, handmadeIn, projectFamily, restoreIds } from '../../core/threads/family.js';
import type { Workspace } from '../../workspaces/types.js';
import { reachesProject, type Grant } from '../domain/grant.js';
import type { FamilyMember, FamilyReads } from '../ports/family.js';
import type { Resolved } from './mcp-tools.js';

/**
 * A chat is archived, restored and deleted with its threads, in any project (core/threads/family.ts).
 * So a call on one chat acts on all of them, and the grant and the card must cover all of them.
 */

/** A call's target, and what goes with it: refused when a part is out of the grant, and asked each time when an agent works there. */
export function withFamily(resolved: Resolved, family: readonly FamilyMember[], grant: Grant): Resolved {
  if ('denial' in resolved || !resolved.inScope || !family.length) return resolved;
  // It says nothing of where they are: those projects are not this agent's to know.
  if (!family.every((m) => reachesProject(grant, m.projectId))) return { denial: 'project_denied', message: 'This also takes threads or worktrees in projects that this grant does not reach. Beluga did nothing. A person can do it in Beluga.' };
  const busy = family.filter((m) => m.working).length;
  const n = family.length;
  const says = `${n === 1 ? 'One thread or worktree goes' : `${n} threads and worktrees go`} with it.${busy ? ` ${busy} of them ${busy === 1 ? 'is' : 'are'} at work or ${busy === 1 ? 'waits' : 'wait'} for you, and this stops ${busy === 1 ? 'it' : 'them'}.` : ''}`;
  return { ...resolved, ...(busy ? { mustAsk: true } : {}), detail: [resolved.detail, says].filter(Boolean).join(' ') };
}

/** A plan's home, its tasks' worktrees and the chats that check it: what Beluga archives as the plan goes on or ends. */
export function planChats(state: DomainState, id: string): string[] {
  const plan = state.plans.plans.find((p) => p.id === id);
  if (!plan) return [];
  const tasks = new Set(allTasks(plan.body).flatMap(({ task }) => (task.issueId ? [task.issueId] : [])));
  return [
    ...(plan.home.startsWith('ws:') ? [plan.home.slice(3)] : []),
    ...(plan.review?.chat ? [plan.review.chat] : []),
    ...Object.values(plan.runs ?? {}).flatMap((r) => [r?.checker, r?.agent?.worktree]),
    ...state.board.issues.filter((i) => tasks.has(i.id)).flatMap((i) => i.worktrees),
  ].filter((x): x is string => Boolean(x));
}

/** A sentinel run's conversations and its worktree. */
export function runChats(state: DomainState, id: string): string[] {
  const run = state.sentinel.runs.find((r) => r.id === id);
  if (!run) return [];
  return [...new Set([run.channel, ...run.steps.map((s) => s.channel), run.worktreeId && `ws:${run.worktreeId}`].flatMap((c) => (c?.startsWith('ws:') ? [c.slice(3)] : [])))];
}

export function familyReads(state: () => DomainState): FamilyReads {
  const all = (): Workspace[] => state().projects.flatMap((p) => p.workspaces);
  const members = (ids: readonly string[], not: readonly string[]): FamilyMember[] => {
    const s = state();
    const busy = busyChannels(s.log);
    const waits = new Set(not.flatMap((id) => familyAtWork(s, id).map((w) => w.id)));
    const byId = new Map(all().map((w) => [w.id, w]));
    return [...new Set(ids)]
      .filter((id) => !not.includes(id))
      .flatMap((id) => byId.get(id) ?? [])
      .map((w) => ({ projectId: w.projectId, working: !w.archived && (busy.has(`ws:${w.id}`) || waits.has(w.id)) }));
  };
  return {
    family: (chats, what) => {
      const list = all();
      const archived = (id: string): boolean => Boolean(list.find((w) => w.id === id)?.archived);
      if (what === 'restore') return members(chats.flatMap((id) => restoreIds(list, id)), chats);
      const under = chats.flatMap((id) => familyIds(list, id)).filter((id) => what === 'delete' || !archived(id));
      return members([...under, ...[...chats, ...under].flatMap((id) => handmadeIn(list, id).map((w) => w.id))], chats);
    },
    familyOfProject: (project) => {
      const id = state().projects.find((p) => p.id === project || p.name === project)?.id;
      return id === undefined ? [] : members(projectFamily(all(), id).away, projectFamily(all(), id).tops);
    },
  };
}
