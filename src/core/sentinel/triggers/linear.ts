import { isWhalePost } from '../../../shared/outside.js';
import { SyncError } from '../../board/sync/provider.js';
import { LINEAR_VARIABLE, type LinearTrigger } from './kinds.js';
import { runAt } from './own-doing.js';
import { MINUTE, type TriggerContext, type TriggerDeps, type TriggerEvent, clip, isObj, remember, startPolling, str, time } from './types.js';

/**
 * Linear (docs/sentinel.md §1), asked every 2 minutes with the key the project's board syncs with,
 * else $LINEAR_API_KEY. *Assigned* and *mentioned* are Linear's own notifications to you, so what you
 * did yourself is never one; *a new issue* is one made since; *a state* comes from each changed
 * issue's history, so one that moved on again before the look still counts. The cursor is the newest
 * time and the ids seen; the first look fires nothing.
 */

export interface LinearCursor {
  readonly since: number;
  readonly seen: readonly string[];
}

export const LINEAR_EVERY_MS = 2 * MINUTE;
const OVERLAP_MS = 5 * MINUTE;
export const NO_LINEAR_KEY = `Connect this project’s board to Linear (Tasks › Sync), or put ${LINEAR_VARIABLE} in Settings › Environment`;

const ISSUE = 'id identifier title url description priorityLabel createdAt state{name} team{key} assignee{name} creator{id name}';
export const NOTIFICATIONS = `query WhaleNotifications($filter: NotificationFilter) { viewer { id } notifications(first: 50, filter: $filter) { nodes { id type category createdAt actor { name } botActor { name } ... on IssueNotification { comment { id body url } issue { ${ISSUE} } } } } }`;
export const NEW_ISSUES = `query WhaleIssues($filter: IssueFilter) { viewer { id } issues(first: 50, orderBy: createdAt, filter: $filter) { nodes { ${ISSUE} } } }`;
export const MOVED_ISSUES = `query WhaleMoves($filter: IssueFilter) { viewer { id } issues(first: 50, orderBy: updatedAt, filter: $filter) { nodes { ${ISSUE} history(first: 20) { nodes { id createdAt fromState { name } toState { name } actor { id name } } } } } }`;

/** Linear's own category of a notification; being taken off an issue is an assignment to it too. */
const isFor = (what: 'assigned' | 'mentioned', n: Record<string, unknown>): boolean => (what === 'mentioned' ? n.category === 'mentions' : n.category === 'assignments' && !/unassigned/i.test(str(n.type) ?? ''));

type Call = (name: string, query: string, variables: Record<string, unknown>) => Promise<unknown>;
interface Item {
  readonly id: string;
  readonly at: number;
  /** Done with your own account. */
  readonly yours?: boolean;
  readonly event: TriggerEvent;
}

const nodes = (v: unknown): Record<string, unknown>[] => (isObj(v) && Array.isArray(v.nodes) ? v.nodes.filter(isObj) : []);
const named = (v: unknown): string | undefined => (isObj(v) ? str(v.name) : undefined);
const teamOf = (issue: Record<string, unknown>): string | undefined => (isObj(issue.team) ? str(issue.team.key) : undefined);
const same = (a: string | undefined, b: string): boolean => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
const issueOf = (i: Record<string, unknown>) => ({ key: str(i.identifier), title: str(i.title) ?? '', url: str(i.url), description: clip(str(i.description) ?? '', 2000), priority: str(i.priorityLabel), state: named(i.state), team: teamOf(i), assignee: named(i.assignee), author: named(i.creator) });

async function found(t: LinearTrigger, since: number, call: Call): Promise<Item[]> {
  const after = { gt: new Date(since).toISOString() };
  const team = t.team?.trim();
  const { what } = t;
  if (what === 'assigned' || what === 'mentioned') {
    const data = await call('WhaleNotifications', NOTIFICATIONS, { filter: { createdAt: after } });
    return nodes(isObj(data) ? data.notifications : undefined).flatMap((n): Item[] => {
      const issue = isObj(n.issue) ? n.issue : undefined;
      if (isObj(n.comment) && isWhalePost(str(n.comment.body) ?? '', str(n.comment.id))) return [];
      if (!isFor(what, n) || !issue || typeof n.id !== 'string' || (team && !same(teamOf(issue), team))) return [];
      const by = named(n.actor) ?? named(n.botActor);
      const it = issueOf(issue);
      const comment = isObj(n.comment) ? { body: clip(str(n.comment.body) ?? '', 2000), url: str(n.comment.url) } : undefined;
      const summary = t.what === 'assigned' ? `Linear: ${it.key} was assigned to you${by ? ` by ${by}` : ''}: ${it.title}` : `Linear: ${by ?? 'someone'} mentioned you in ${it.key}: ${comment?.body || it.title}`;
      return [{ id: n.id, at: time(n.createdAt), event: { summary: clip(summary, 140), payload: { event: t.what, by, ...(comment ? { comment } : {}), issue: it } } }];
    });
  }
  const inTeam = team ? { team: { key: { eqIgnoreCase: team } } } : {};
  if (t.what === 'new-issue') {
    const data = await call('WhaleIssues', NEW_ISSUES, { filter: { createdAt: after, ...inTeam } });
    const me = isObj(data) && isObj(data.viewer) ? data.viewer.id : undefined;
    return nodes(isObj(data) ? data.issues : undefined).flatMap((i): Item[] => {
      const it = issueOf(i);
      return typeof i.id === 'string' ? [{ id: i.id, at: time(i.createdAt), yours: isObj(i.creator) && i.creator.id === me, event: { summary: clip(`Linear: ${it.key} opened: ${it.title}`, 140), payload: { event: 'new-issue', issue: it } } }] : [];
    });
  }
  const data = await call('WhaleMoves', MOVED_ISSUES, { filter: { updatedAt: after, ...inTeam } });
  const me = isObj(data) && isObj(data.viewer) ? data.viewer.id : undefined;
  return nodes(isObj(data) ? data.issues : undefined).flatMap((i) =>
    nodes(i.history).flatMap((h): Item[] => {
      const to = named(h.toState);
      if (!to || typeof h.id !== 'string' || time(h.createdAt) <= since || (t.state?.trim() && !same(to, t.state))) return [];
      const it = issueOf(i);
      const by = named(h.actor);
      return [{ id: h.id, at: time(h.createdAt), yours: isObj(h.actor) && h.actor.id === me, event: { summary: clip(`Linear: ${it.key} moved to ${to}: ${it.title}`, 140), payload: { event: 'state', from: named(h.fromState), to, by, issue: it } } }];
    }),
  );
}

/** One look against the cursor: what's new fires, oldest first. The first look fires nothing. */
export async function lookLinear(t: LinearTrigger, cursor: LinearCursor | undefined, call: Call, now: number, behind?: (at: number) => TriggerEvent['from']): Promise<{ readonly events: TriggerEvent[]; readonly cursor: LinearCursor }> {
  const items = await found(t, (cursor?.since ?? now) - OVERLAP_MS, call);
  const newest = items.reduce((m, i) => Math.max(m, i.at), 0);
  const ids = items.map((i) => i.id);
  if (!cursor) return { events: [], cursor: { since: newest || now, seen: remember([], ids) } };
  const seen = new Set(cursor.seen);
  const events = items
    .filter((i) => !seen.has(i.id))
    .sort((a, b) => a.at - b.at)
    .map((i): TriggerEvent => {
      const from = i.yours ? behind?.(i.at) : undefined;
      return from ? { ...i.event, from } : i.event;
    });
  return { events, cursor: { since: Math.max(cursor.since, newest), seen: remember(cursor.seen, ids) } };
}

export function startLinear(t: LinearTrigger, ctx: TriggerContext<LinearCursor>, deps: TriggerDeps): () => void {
  const now = deps.now ?? Date.now;
  return startPolling(
    ctx,
    async () => {
      const { projectId, id } = ctx.sentinel;
      const synced = projectId && !ctx.sentinel.friend ? deps.linearKey?.(projectId) : undefined;
      const key = synced ?? deps.env?.(projectId, id)[LINEAR_VARIABLE]?.trim();
      if (!key) return NO_LINEAR_KEY;
      const linear = deps.linear;
      if (!linear) return 'Linear needs the Beluga app';
      try {
        const { events, cursor } = await lookLinear(t, ctx.cursor(), (name, query, variables) => linear(key, name, query, variables), now(), (at) => runAt(deps.store.getState(), id, at, now()));
        ctx.save(cursor);
        for (const e of events) ctx.fire(e);
        return undefined;
      } catch (err) {
        if (err instanceof SyncError && err.code === 'auth') return synced ? 'Linear doesn’t accept the key this project’s board syncs with: connect it again in Tasks › Sync' : `Linear doesn’t accept ${LINEAR_VARIABLE}: make a new key in Linear and put it in Settings › Environment`;
        throw err;
      }
    },
    { everyMs: LINEAR_EVERY_MS, failing: 'Linear didn’t answer' },
  );
}
