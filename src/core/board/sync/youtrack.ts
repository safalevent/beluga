import { type YouTrackCredentials, parseYouTrackKey } from '../../../shared/tracker-keys.js';
import { type FetchLike, type IssueFields, type Provider, type RemoteIssue, type RemotePerson, type RemoteTeam, SyncError } from './provider.js';
import { type FieldSet, type IssueField, customFieldsFor, pickFields, readFields } from './youtrack-fields.js';

/**
 * YouTrack, in the cloud or on a server of your own, through its REST API and a permanent token. A
 * YouTrack project is the "team" a board syncs with; its fields are its own (youtrack-fields.ts).
 * The token goes in the Authorization header and nowhere else, and errors carry Beluga's words.
 *
 * Tags are the board's labels, but a tag is its owner's: others see it only when it's shared. A
 * private one would look removed on a teammate's computer, so only shared tags count as labels, and
 * one made here is shared with the project's team.
 */

export { YOUTRACK_KEY_URL, youTrackKeyProblem } from '../../../shared/tracker-keys.js';

export interface YouTrackOptions {
  readonly fetch?: FetchLike;
  /** Where YouTrack is instead of the address typed (BELUGA_YOUTRACK_API, for a fake one). */
  readonly base?: string;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  readonly now?: () => number;
}

/** A first look brings open issues, and those changed in the last this-many ms. */
const FIRST_LOOK_MS = 14 * 24 * 3600_000;
const PAGE = 100;
/** Pages per look: a first one stops early (the newest), a later one goes back to the last change seen. */
const FIRST_PAGES = 10;
const LATER_PAGES = 50;
const META_MS = 10 * 60_000;
const DEFAULTS = { timeoutMs: 20_000, maxRetries: 3 };
const TAG = 'id,name,readSharingSettings(permittedGroups(id))';
const ISSUE = `id,idReadable,summary,description,updated,tags(${TAG}),parent(issues(id)),customFields(name,$type,value(name,isResolved))`;
const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface RawTag {
  readonly id: string;
  readonly name?: string;
  readonly readSharingSettings?: { readonly permittedGroups?: readonly { readonly id: string }[] | null } | null;
}

interface RawIssue {
  readonly id: string;
  readonly idReadable: string;
  readonly summary?: string | null;
  readonly description?: string | null;
  readonly updated?: number | null;
  readonly tags?: readonly RawTag[] | null;
  readonly parent?: { readonly issues?: readonly { readonly id: string }[] | null } | null;
  readonly customFields?: readonly IssueField[] | null;
}

interface RawField {
  readonly $type?: string;
  readonly canBeEmpty?: boolean;
  readonly field?: { readonly name?: string; readonly fieldType?: { readonly id?: string } | null } | null;
  readonly bundle?: { readonly values?: ReadonlyArray<{ readonly name: string; readonly isResolved?: boolean; readonly archived?: boolean; readonly ordinal?: number }> | null } | null;
}

interface Meta {
  readonly key: string;
  /** The project team's group, to share a tag with. */
  readonly group?: string;
  readonly fields: FieldSet;
  readonly at: number;
}

const isShared = (t: RawTag): boolean => Boolean(t.readSharingSettings?.permittedGroups?.length);
const labelOf = (t: RawTag): string => (t.name ?? '').trim().toLowerCase();

export class YouTrackProvider implements Provider {
  readonly kind = 'youtrack' as const;
  private readonly creds: YouTrackCredentials;
  private readonly metas = new Map<string, Meta>();
  private subtask: string | undefined;

  constructor(
    key: string,
    private readonly opts: YouTrackOptions = {},
  ) {
    const creds = parseYouTrackKey(key);
    if (!creds) throw new SyncError('auth', 'This YouTrack key isn’t whole: connect again with the address and token.');
    this.creds = creds;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  async teams(): Promise<{ readonly workspace?: string; readonly teams: readonly RemoteTeam[] }> {
    const me = (await this.call('GET', '/users/me?fields=id,login,guest', undefined, { authCheck: true })) as { id?: string; guest?: boolean };
    if (!me.id || me.guest) throw new SyncError('auth', 'YouTrack doesn’t accept this token (it was removed, or copied only in part). Connect again.');
    const all = await this.pages<{ id: string; shortName: string; name: string; archived?: boolean }>('/admin/projects?fields=id,shortName,name,archived', 10);
    const teams = all.filter((p) => !p.archived).map((p) => ({ id: p.id, key: p.shortName, name: p.name }));
    return { workspace: new URL(this.creds.site).host, teams: teams.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async people(projectId: string): Promise<readonly RemotePerson[]> {
    const me = (await this.call('GET', '/users/me?fields=id')) as { id?: string };
    const all = await this.pages<{ id: string; login?: string; fullName?: string; banned?: boolean; guest?: boolean }>(`/admin/projects/${encodeURIComponent(projectId)}/team/users?fields=id,login,fullName,banned,guest`, 5);
    return all.filter((u) => u.id !== me.id && !u.banned && !u.guest).map((u) => ({ id: u.id, name: u.fullName || u.login || 'Someone' }));
  }

  async changed(projectId: string, since: number | undefined): Promise<readonly RemoteIssue[]> {
    const { key } = await this.meta(projectId);
    // Newest first, back to the last change seen: a date in a search would be read in the account's own time zone.
    const recent = await this.newest(`project: {${key}} sort by: updated desc`, since ?? this.now() - FIRST_LOOK_MS, since === undefined ? FIRST_PAGES : LATER_PAGES);
    const open = since === undefined ? await this.newest(`project: {${key}} #Unresolved sort by: updated desc`, 0, FIRST_PAGES) : [];
    const byId = new Map([...open, ...recent].map((i) => [i.id, i]));
    return [...byId.values()].sort((a, b) => a.updatedAt - b.updatedAt);
  }

  private async newest(query: string, after: number, maxPages: number): Promise<RemoteIssue[]> {
    const out: RemoteIssue[] = [];
    for (let page = 0; page < maxPages; page++) {
      const list = (await this.call('GET', `/issues?query=${encodeURIComponent(query)}&fields=${ISSUE}&$top=${PAGE}&$skip=${page * PAGE}`)) as RawIssue[];
      const issues = list.map((raw) => this.toRemote(raw));
      out.push(...issues.filter((i) => i.updatedAt > after));
      if (list.length < PAGE || issues.some((i) => i.updatedAt <= after)) break;
    }
    return out;
  }

  async create(projectId: string, f: IssueFields): Promise<RemoteIssue> {
    const meta = await this.meta(projectId);
    const base = { project: { id: projectId }, summary: f.title, description: f.description };
    const customFields = customFieldsFor(meta.fields, { status: f.status, priority: f.priority, ...(f.due ? { due: f.due } : {}), ...(f.estimate ? { estimate: f.estimate } : {}) });
    const made = (await this.withFields((fields) => this.call('POST', `/issues?fields=${ISSUE}`, { ...base, ...fields }, { once: true }), customFields)) as Partial<RawIssue>;
    if (!made?.id || !made.idReadable) throw new SyncError('remote', 'YouTrack didn’t create the issue.');
    // The issue is there from here on: whatever fails now, it's linked, or the next sync would make it again.
    const { id } = made;
    let issue = this.toRemote(made as RawIssue);
    try {
      if (f.labels.length) await this.optional(() => this.setTags(id, meta, f.labels));
      if (f.parent) await this.optional(() => this.setParent(id, f.parent));
      issue = await this.get(id);
    } catch (err) {
      if (!(err instanceof SyncError)) throw err;
    }
    return issue;
  }

  async update(projectId: string, id: string, f: Partial<IssueFields>): Promise<RemoteIssue> {
    const meta = await this.meta(projectId);
    const base = { ...(f.title !== undefined ? { summary: f.title } : {}), ...(f.description !== undefined ? { description: f.description } : {}) };
    const customFields = customFieldsFor(meta.fields, f);
    if (Object.keys(base).length || customFields.length) await this.withFields((fields) => this.call('POST', `/issues/${encodeURIComponent(id)}?fields=id`, { ...base, ...fields }), customFields, Object.keys(base).length > 0);
    if (f.labels !== undefined) await this.setTags(id, meta, f.labels);
    if ('parent' in f) await this.optional(() => this.setParent(id, f.parent));
    return this.get(id);
  }

  /** A create or change; when YouTrack turns its custom fields down (a workflow's rule), once more without them. */
  private async withFields(send: (fields: { customFields?: readonly IssueField[] }) => Promise<unknown>, customFields: readonly IssueField[], orWithout = true): Promise<unknown> {
    try {
      return await send(customFields.length ? { customFields } : {});
    } catch (err) {
      if (!(err instanceof Refused) || !customFields.length || !orWithout) throw err;
      return send({});
    }
  }

  /** A part of a change YouTrack may turn down on its own (a permission): the rest stands. */
  private async optional(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof SyncError) || err.code !== 'remote') throw err;
    }
  }

  private async get(id: string): Promise<RemoteIssue> {
    return this.toRemote((await this.call('GET', `/issues/${encodeURIComponent(id)}?fields=${ISSUE}`)) as RawIssue);
  }

  // ---- tags

  /** The issue's shared tags as these labels. Private tags on it are someone's own: never touched. */
  private async setTags(id: string, meta: Meta, labels: readonly string[]): Promise<void> {
    const at = `/issues/${encodeURIComponent(id)}/tags`;
    const now = ((await this.pages<RawTag>(`${at}?fields=${TAG}`, 3))).filter(isShared);
    const want = new Set(labels.map((l) => l.toLowerCase()));
    for (const t of now) if (!want.has(labelOf(t))) await this.optional(async () => void (await this.call('DELETE', `${at}/${encodeURIComponent(t.id)}`)));
    const has = new Set(now.map(labelOf));
    for (const name of want) {
      if (has.has(name)) continue;
      await this.optional(async () => {
        const tag = await this.tagFor(name, meta);
        if (tag) await this.call('POST', `${at}?fields=id`, { id: tag });
      });
    }
  }

  /** The shared tag with this name, made (and shared with the project's team) when there's none. */
  private async tagFor(name: string, meta: Meta): Promise<string | undefined> {
    const found = await this.pages<RawTag>(`/tags?query=${encodeURIComponent(name)}&fields=${TAG}`, 3);
    const there = found.find((t) => isShared(t) && labelOf(t) === name);
    if (there) return there.id;
    if (!meta.group) return undefined;
    const permittedGroups = [{ id: meta.group }];
    const made = (await this.call('POST', `/tags?fields=${TAG}`, { name, readSharingSettings: { permittedGroups }, tagSharingSettings: { permittedGroups } })) as RawTag;
    return isShared(made) ? made.id : undefined;
  }

  // ---- parents

  private async setParent(id: string, parent: string | undefined): Promise<void> {
    const type = await this.subtaskType();
    if (!type) return;
    // "t": this issue's side of Subtask, "subtask of".
    const at = `/issues/${encodeURIComponent(id)}/links/${type}t/issues`;
    const raw = (await this.call('GET', `/issues/${encodeURIComponent(id)}?fields=parent(issues(id))`)) as RawIssue;
    const now = raw.parent?.issues?.[0]?.id;
    if (now === parent) return;
    if (now) await this.call('DELETE', `${at}/${encodeURIComponent(now)}`);
    if (parent) await this.call('POST', `${at}?fields=id`, { id: parent });
  }

  private async subtaskType(): Promise<string | undefined> {
    this.subtask ??= (await this.pages<{ id: string; name?: string }>('/issueLinkTypes?fields=id,name', 2)).find((t) => /^subtask$/i.test(t.name ?? ''))?.id;
    return this.subtask;
  }

  // ---- the project

  /** The project's key, team and fields: asked once every ten minutes. */
  private async meta(projectId: string): Promise<Meta> {
    const kept = this.metas.get(projectId);
    if (kept && this.now() - kept.at < META_MS) return kept;
    const at = `/admin/projects/${encodeURIComponent(projectId)}`;
    const project = (await this.call('GET', `${at}?fields=id,shortName,team(id)`)) as { shortName?: string; team?: { id?: string } | null };
    if (!project.shortName) throw new SyncError('remote', 'YouTrack didn’t say which project this is.');
    const raw = await this.pages<RawField>(`${at}/customFields?fields=$type,canBeEmpty,field(name,fieldType(id)),bundle(values(name,isResolved,archived,ordinal))`, 3);
    const fields = pickFields(
      raw.flatMap((f) =>
        f.field?.name && f.field.fieldType?.id
          ? [{ name: f.field.name, type: f.field.fieldType.id, canBeEmpty: f.canBeEmpty === true, machine: /StateMachine/.test(f.$type ?? ''), values: [...(f.bundle?.values ?? [])].filter((v) => !v.archived).sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0)).map((v) => ({ name: v.name, isResolved: v.isResolved === true })) }]
          : [],
      ),
    );
    const meta: Meta = { key: project.shortName, ...(project.team?.id ? { group: project.team.id } : {}), fields, at: this.now() };
    this.metas.set(projectId, meta);
    return meta;
  }

  private toRemote(raw: RawIssue): RemoteIssue {
    const parent = raw.parent?.issues?.[0]?.id;
    return {
      id: raw.id,
      key: raw.idReadable,
      url: `${this.creds.site}/issue/${encodeURIComponent(raw.idReadable)}`,
      title: raw.summary ?? '',
      description: raw.description ?? '',
      ...readFields(raw.customFields ?? []),
      labels: [...new Set((raw.tags ?? []).filter(isShared).map(labelOf).filter(Boolean))],
      ...(parent ? { parent } : {}),
      updatedAt: raw.updated ?? 0,
    };
  }

  // ---- REST

  /** A whole list, a page at a time (YouTrack gives 42 of most things unless asked). */
  private async pages<T>(path: string, max: number): Promise<T[]> {
    const out: T[] = [];
    for (let page = 0; page < max; page++) {
      const list = (await this.call('GET', `${path}&$top=${PAGE}&$skip=${page * PAGE}`)) as T[];
      if (!Array.isArray(list)) break;
      out.push(...list);
      if (list.length < PAGE) break;
    }
    return out;
  }

  /** One REST call, retried when YouTrack is busy or down (1s, 2s, 4s, or as long as it asks). */
  private async call(method: string, path: string, body?: unknown, how: { readonly authCheck?: boolean; /** Never sent twice: no answer may still mean it was done. */ readonly once?: boolean } = {}): Promise<unknown> {
    const doFetch = this.opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const sleep = this.opts.sleep ?? sleepMs;
    const retries = this.opts.maxRetries ?? DEFAULTS.maxRetries;
    for (let attempt = 0; ; attempt++) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await doFetch(`${this.opts.base ?? this.creds.site}/api${path}`, {
          method,
          headers: { authorization: `Bearer ${this.creds.token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULTS.timeoutMs),
        });
      } catch {
        if (attempt < retries && !how.once) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new SyncError('offline', 'Couldn’t reach YouTrack. Beluga tries again in a minute.');
      }
      if ((res.status === 429 || (res.status >= 500 && !how.once)) && attempt < retries) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 401 || (res.status === 403 && how.authCheck)) throw new SyncError('auth', 'YouTrack doesn’t accept this token (it was removed, or copied only in part). Connect again.');
      if (res.status === 404 && how.authCheck) throw new SyncError('auth', 'There’s no YouTrack at that address. Check it, with the path it’s under.');
      if (res.status === 403) throw new SyncError('remote', 'YouTrack doesn’t let this account do that in the project.');
      if (res.status === 429) throw new SyncError('rate_limited', 'YouTrack asked Beluga to slow down. It tries again later.');
      if (res.status >= 500) throw new SyncError('remote', 'YouTrack had a problem answering. Beluga tries again later.');
      if (res.status === 400) throw new Refused();
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        data = undefined;
      }
      // A web page instead of an answer: the address is some other site.
      if (data === undefined && how.authCheck) throw new SyncError('auth', 'There’s no YouTrack at that address. Check it, with the path it’s under.');
      if (res.status >= 400) throw new SyncError('remote', 'YouTrack turned the request down.');
      // Deleting answers with nothing.
      if (data === undefined && method === 'GET') throw new SyncError('remote', 'YouTrack turned the request down.');
      return data ?? {};
    }
  }
}

/** YouTrack said no to what a change says (its 400): that task's problem, not the sync's. */
class Refused extends SyncError {
  constructor() {
    super('remote', 'YouTrack turned the change down.');
    this.name = 'Refused';
  }
}
