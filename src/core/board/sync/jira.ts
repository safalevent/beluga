import type { IssueStatus, Priority } from '../model.js';
import { type JiraCredentials, parseJiraKey } from '../../../shared/tracker-keys.js';
import { adfToMarkdown, markdownToAdf } from './adf.js';
import { type FetchLike, type IssueFields, type Provider, type RemoteIssue, type RemotePerson, type RemoteTeam, SyncError } from './provider.js';

/**
 * Jira Cloud, through its REST API (v3) with your email and an Atlassian API token (Basic auth).
 * A Jira project is the "team" a board syncs with. The token goes in the Authorization header and
 * nowhere else, and errors carry Beluga's words, never Jira's. Like Linear, Jira can't call us
 * back, so autosync asks what changed lately; JQL counts in minutes, so the look goes back a few
 * minutes more than needed and what didn't change since is left out.
 */

export { JIRA_KEY_URL, jiraKeyProblem } from '../../../shared/tracker-keys.js';

export interface JiraOptions {
  readonly fetch?: FetchLike;
  /** Where the API is instead of the site (BELUGA_JIRA_API, for a fake Jira). */
  readonly base?: string;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  /** Pages of 100 per look (a project with more changes catches up over a few syncs). */
  readonly maxPages?: number;
  readonly now?: () => number;
}

/** A first look brings open issues, and those changed in the last this-many minutes (14 days). */
const FIRST_LOOK_MINUTES = 14 * 24 * 60;
/** A later look goes back this much further than the last change seen (two clocks, minute steps). */
const SLACK_MINUTES = 5;
const DEFAULTS = { timeoutMs: 20_000, maxRetries: 3, maxPages: 10 };
const FIELDS = ['summary', 'description', 'status', 'priority', 'labels', 'duedate', 'parent', 'updated', 'issuetype'];
const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---- statuses and priorities

interface JiraStatus {
  readonly name: string;
  readonly statusCategory?: { readonly key?: string };
}

const isReview = (name: string): boolean => /review|qa\b|testing/i.test(name);
const isCanceled = (name: string): boolean => /cancel|won.?t|reject|declin|duplicate|obsolete|invalid/i.test(name);

/** A Jira status as the board's: by its category (to do, in progress, done), then its name. */
export function statusFromJira(status: JiraStatus): IssueStatus {
  switch (status.statusCategory?.key) {
    case 'new':
      return /backlog|triage|idea/i.test(status.name) ? 'backlog' : 'todo';
    case 'indeterminate':
      return isReview(status.name) ? 'in_review' : 'in_progress';
    case 'done':
      return isCanceled(status.name) ? 'canceled' : 'done';
    default:
      return 'backlog';
  }
}

const TO_JIRA: Readonly<Record<Priority, string | undefined>> = { urgent: 'Highest', high: 'High', medium: 'Medium', low: 'Low', none: undefined };

/** A Jira priority (its default set, or the older Blocker…Trivial one) as the board's. */
export function priorityFromJira(name: string | undefined): Priority {
  const n = (name ?? '').toLowerCase();
  if (/highest|blocker|critical|urgent/.test(n)) return 'urgent';
  if (/high|major/.test(n)) return 'high';
  if (/medium|normal/.test(n)) return 'medium';
  if (/low|minor|trivial/.test(n)) return 'low';
  return 'none';
}

interface Transition {
  readonly id: string;
  readonly to: JiraStatus;
}

/** The way to a board status from where the issue is: the first transition landing on it, else one in its category. */
export function transitionFor(transitions: readonly Transition[], status: IssueStatus): Transition | undefined {
  const want: IssueStatus = status === 'in_plan' ? 'in_review' : status;
  const exact = transitions.find((t) => statusFromJira(t.to) === want);
  if (exact) return exact;
  const category: Record<IssueStatus, string> = { backlog: 'new', todo: 'new', in_progress: 'indeterminate', in_review: 'indeterminate', in_plan: 'indeterminate', done: 'done', canceled: 'done' };
  return transitions.find((t) => t.to.statusCategory?.key === category[want]);
}

// ---- issues

interface RawIssue {
  id: string;
  key: string;
  fields: {
    summary?: string | null;
    description?: unknown;
    status?: JiraStatus | null;
    priority?: { name?: string } | null;
    labels?: string[] | null;
    duedate?: string | null;
    parent?: { id?: string } | null;
    updated?: string | null;
    issuetype?: { subtask?: boolean; hierarchyLevel?: number } | null;
  };
}

/** "2026-11-29T10:00:00.000+0000" (Jira's offsets have no colon) → ms. */
export const jiraTime = (at: string | null | undefined): number => (at ? Date.parse(at.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) || 0 : 0);

/** A board label as Jira takes it (no spaces). */
const jiraLabel = (label: string): string => label.trim().replace(/\s+/g, '-');

interface IssueType {
  readonly id: string;
  readonly name: string;
  readonly subtask?: boolean;
  readonly hierarchyLevel?: number;
}

/** Fields a Jira screen may not have: a create or change goes without them rather than not at all. */
const OPTIONAL = new Set(['priority', 'labels', 'duedate', 'parent', 'description']);

export class JiraProvider implements Provider {
  readonly kind = 'jira' as const;
  private readonly creds: JiraCredentials;
  private readonly types = new Map<string, { readonly list: readonly IssueType[]; readonly at: number }>();

  constructor(
    key: string,
    private readonly opts: JiraOptions = {},
  ) {
    const creds = parseJiraKey(key);
    if (!creds) throw new SyncError('auth', 'This Jira key isn’t whole: connect again with the site, email and token.');
    this.creds = creds;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private get site(): string {
    return this.creds.site;
  }

  async teams(): Promise<{ readonly workspace?: string; readonly teams: readonly RemoteTeam[] }> {
    await this.call('GET', '/rest/api/3/myself', undefined, { authCheck: true });
    const teams: RemoteTeam[] = [];
    for (let startAt = 0, page = 0; page < 10; page++) {
      const data = (await this.call('GET', `/rest/api/3/project/search?maxResults=100&orderBy=name&startAt=${startAt}`)) as { values?: Array<{ id: string; key: string; name: string }>; isLast?: boolean };
      const values = data.values ?? [];
      teams.push(...values.map((p) => ({ id: String(p.id), key: p.key, name: p.name })));
      if (data.isLast !== false || !values.length) break;
      startAt += values.length;
    }
    return { workspace: new URL(this.site).hostname, teams };
  }

  /** Who can be given the project's issues: Jira has no plainer list of a project's people. */
  async people(projectId: string): Promise<readonly RemotePerson[]> {
    const me = (await this.call('GET', '/rest/api/3/myself')) as { accountId?: string };
    const out: RemotePerson[] = [];
    for (let page = 0; page < 5; page++) {
      const list = (await this.call('GET', `/rest/api/3/user/assignable/search?project=${encodeURIComponent(projectId)}&maxResults=100&startAt=${page * 100}`)) as Array<{ accountId: string; displayName?: string; active?: boolean; accountType?: string }>;
      out.push(...list.filter((u) => u.active !== false && u.accountId !== me.accountId && (u.accountType ?? 'atlassian') === 'atlassian').map((u) => ({ id: u.accountId, name: u.displayName || 'Someone' })));
      if (list.length < 100) break;
    }
    return out;
  }

  async changed(projectId: string, since: number | undefined): Promise<readonly RemoteIssue[]> {
    const project = `project = ${Number(projectId) ? projectId : `"${projectId.replace(/["\\]/g, '')}"`}`;
    const minutes = since === undefined ? FIRST_LOOK_MINUTES : Math.max(1, Math.ceil((this.now() - since) / 60_000)) + SLACK_MINUTES;
    const jql = since === undefined ? `${project} AND (statusCategory != Done OR updated >= "-${minutes}m") ORDER BY updated ASC` : `${project} AND updated >= "-${minutes}m" ORDER BY updated ASC`;
    const out: RemoteIssue[] = [];
    let token: string | undefined;
    for (let page = 0; page < (this.opts.maxPages ?? DEFAULTS.maxPages); page++) {
      const data = (await this.call('POST', '/rest/api/3/search/jql', { jql, fields: FIELDS, maxResults: 100, ...(token ? { nextPageToken: token } : {}) })) as { issues?: RawIssue[]; nextPageToken?: string | null; isLast?: boolean };
      out.push(...(data.issues ?? []).map((raw) => this.toRemote(raw)));
      if (data.isLast !== false || !data.nextPageToken) break;
      token = data.nextPageToken;
    }
    return out.filter((i) => since === undefined || i.updatedAt > since).sort((a, b) => a.updatedAt - b.updatedAt);
  }

  async create(projectId: string, fields: IssueFields): Promise<RemoteIssue> {
    const type = await this.typeFor(projectId, fields.parent);
    const made = (await this.withoutRefused((f) => this.call('POST', '/rest/api/3/issue', { fields: { project: { id: projectId }, issuetype: { id: type.id }, ...f } }), this.input(fields))) as { id?: string };
    if (!made?.id) throw new SyncError('remote', 'Jira didn’t create the issue.');
    const issue = await this.get(made.id);
    // Made in the project's first status: moved on to the task's.
    if (issue.status !== fields.status) return (await this.moveTo(made.id, fields.status)) ?? issue;
    return issue;
  }

  async update(_projectId: string, id: string, fields: Partial<IssueFields>): Promise<RemoteIssue> {
    const input = this.input(fields);
    if (Object.keys(input).length) await this.withoutRefused((f) => this.call('PUT', `/rest/api/3/issue/${encodeURIComponent(id)}`, { fields: f }), input);
    if (fields.status !== undefined) {
      const moved = await this.moveTo(id, fields.status);
      if (moved) return moved;
    }
    return this.get(id);
  }

  private async get(id: string): Promise<RemoteIssue> {
    const raw = (await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(id)}?fields=${FIELDS.join(',')}`)) as RawIssue;
    return this.toRemote(raw);
  }

  /** Through the workflow to a board status, when the issue isn't there yet → the issue after; undefined: no way there. */
  private async moveTo(id: string, status: IssueStatus): Promise<RemoteIssue | undefined> {
    const now = await this.get(id);
    if (now.status === status || (status === 'in_plan' && now.status === 'in_review')) return now;
    const data = (await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(id)}/transitions`)) as { transitions?: Transition[] };
    const way = transitionFor(data.transitions ?? [], status);
    if (!way) return undefined;
    await this.call('POST', `/rest/api/3/issue/${encodeURIComponent(id)}/transitions`, { transition: { id: way.id } });
    return this.get(id);
  }

  /** The fields as Jira's: the description as a document, labels without spaces, a priority by its name. */
  private input(f: Partial<IssueFields>): Record<string, unknown> {
    const input: Record<string, unknown> = {};
    if (f.title !== undefined) input.summary = f.title.slice(0, 255);
    if (f.description !== undefined) input.description = f.description.trim() ? markdownToAdf(f.description) : null;
    if (f.priority !== undefined && TO_JIRA[f.priority]) input.priority = { name: TO_JIRA[f.priority] };
    if (f.labels !== undefined) input.labels = [...new Set(f.labels.map(jiraLabel).filter(Boolean))];
    if ('due' in f) input.duedate = f.due ?? null;
    if ('parent' in f && f.parent) input.parent = { id: f.parent };
    return input;
  }

  /** A create or change; fields Jira turns down (not on the project's screen) are left out and it's tried once more. */
  private async withoutRefused(send: (fields: Record<string, unknown>) => Promise<unknown>, fields: Record<string, unknown>): Promise<unknown> {
    try {
      return await send(fields);
    } catch (err) {
      const refused = err instanceof RefusedFields ? err.fields.filter((k) => OPTIONAL.has(k) && k in fields) : [];
      if (!refused.length) throw err instanceof RefusedFields ? new SyncError('remote', 'Jira turned the change down.') : err;
      const rest = Object.fromEntries(Object.entries(fields).filter(([k]) => !refused.includes(k)));
      try {
        return await send(rest);
      } catch (again) {
        throw again instanceof RefusedFields ? new SyncError('remote', 'Jira turned the change down.') : again;
      }
    }
  }

  /** The issue type a new issue gets: a sub-task under a standard issue, else a Task (or the project's first standard type). */
  private async typeFor(projectId: string, parent: string | undefined): Promise<IssueType> {
    const list = await this.issueTypes(projectId);
    const standard = list.filter((t) => !t.subtask && (t.hierarchyLevel ?? 0) === 0);
    const task = standard.find((t) => /^task$/i.test(t.name)) ?? standard[0] ?? list.find((t) => !t.subtask);
    if (parent) {
      const raw = (await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(parent)}?fields=issuetype`)) as RawIssue;
      const level = raw.fields.issuetype?.hierarchyLevel ?? (raw.fields.issuetype?.subtask ? -1 : 0);
      const sub = list.find((t) => t.subtask);
      if (level === 0 && sub) return sub;
    }
    if (!task) throw new SyncError('remote', 'This Jira project has no issue type Beluga can make.');
    return task;
  }

  private async issueTypes(projectId: string): Promise<readonly IssueType[]> {
    const kept = this.types.get(projectId);
    if (kept && this.now() - kept.at < 10 * 60_000) return kept.list;
    const data = (await this.call('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(projectId)}/issuetypes?maxResults=100`)) as { issueTypes?: IssueType[]; values?: IssueType[] };
    const list = (data.issueTypes ?? data.values ?? []).map((t) => ({ id: String(t.id), name: t.name, ...(t.subtask ? { subtask: true } : {}), ...(typeof t.hierarchyLevel === 'number' ? { hierarchyLevel: t.hierarchyLevel } : {}) }));
    this.types.set(projectId, { list, at: this.now() });
    return list;
  }

  private toRemote(raw: RawIssue): RemoteIssue {
    const f = raw.fields ?? {};
    return {
      id: String(raw.id),
      key: raw.key,
      url: `${this.site}/browse/${encodeURIComponent(raw.key)}`,
      title: f.summary ?? '',
      description: adfToMarkdown(f.description),
      status: statusFromJira(f.status ?? { name: '' }),
      priority: priorityFromJira(f.priority?.name),
      ...(f.duedate ? { due: f.duedate } : {}),
      labels: [...new Set((f.labels ?? []).map((l) => l.toLowerCase()))],
      ...(f.parent?.id ? { parent: String(f.parent.id) } : {}),
      updatedAt: jiraTime(f.updated),
    };
  }

  /** One REST call, retried when Jira is busy or down (1s, 2s, 4s, or as long as it asks). */
  private async call(method: string, path: string, body?: unknown, how: { readonly authCheck?: boolean } = {}): Promise<unknown> {
    const doFetch = this.opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const sleep = this.opts.sleep ?? sleepMs;
    const retries = this.opts.maxRetries ?? DEFAULTS.maxRetries;
    const auth = `Basic ${Buffer.from(`${this.creds.email}:${this.creds.token}`).toString('base64')}`;
    for (let attempt = 0; ; attempt++) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await doFetch(`${this.opts.base ?? this.site}${path}`, {
          method,
          headers: { authorization: auth, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULTS.timeoutMs),
        });
      } catch {
        if (attempt < retries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new SyncError('offline', 'Couldn’t reach Jira. Beluga tries again in a minute.');
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 401 || (res.status === 403 && how.authCheck)) throw new SyncError('auth', 'Jira doesn’t accept this email and token (the token was revoked, or copied only in part). Connect again.');
      if (res.status === 403) throw new SyncError('remote', 'Jira doesn’t let this account do that in the project.');
      if (res.status === 404 && how.authCheck) throw new SyncError('auth', 'There’s no Jira at that site. Check its name.');
      if (res.status === 429) throw new SyncError('rate_limited', 'Jira asked Beluga to slow down. It tries again later.');
      if (res.status >= 500) throw new SyncError('remote', 'Jira had a problem answering. Beluga tries again later.');
      if (res.status === 204) return {};
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        data = undefined;
      }
      if (res.status === 400) {
        const errors = (data as { errors?: Record<string, unknown> } | undefined)?.errors;
        throw new RefusedFields(errors && typeof errors === 'object' ? Object.keys(errors) : []);
      }
      if (res.status >= 400 || data === undefined) throw new SyncError('remote', 'Jira turned the request down.');
      return data;
    }
  }
}

/** Jira said no to some fields of a create or change (its 400, by field name): that task's problem, not the sync's. */
class RefusedFields extends SyncError {
  constructor(readonly fields: readonly string[]) {
    super('remote', 'Jira turned the change down.');
    this.name = 'RefusedFields';
  }
}
