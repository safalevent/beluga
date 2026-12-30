import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { LINEAR_API } from '../board/sync/linear.js';
import { MINUTE, isObj, startPolling, str, time } from '../sentinel/triggers/types.js';
import { type Connector, type ConnectorDeps, OutsideError, type WebFetch, call } from './connector.js';
import { WHALE_WORD } from './model.js';
import { isWhalePost } from '../../shared/outside.js';
import { answerId, markedId, saidToWhale, signed } from './words.js';

/**
 * Linear, with your own API key (docs/outside.md): "/whale Pearl …" in a comment on an issue. The
 * newest comments you can see are read once a minute. An answer is posted as you, in the same thread.
 */

const OVERLAP_MS = 2 * MINUTE;
const OLDEST_MS = 24 * 60 * MINUTE;
const PAGE = 50;
const PAGES = 5;

export interface LinearDeps extends ConnectorDeps {
  readonly fetch: WebFetch;
  readonly key: string;
  readonly me: { readonly id: string; readonly name: string };
  readonly since: () => number | undefined;
  readonly saw: (at: number) => void;
  readonly base?: string;
}

async function ask(o: Pick<LinearDeps, 'fetch' | 'key' | 'base'>, query: string, variables: Record<string, unknown>, again: boolean, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const { status, body } = await call(o.base ?? LINEAR_API, { fetch: o.fetch, name: 'Linear', headers: { authorization: o.key }, body: { query, variables }, again, signal });
  const errors = isObj(body) && Array.isArray(body.errors) ? body.errors : [];
  const kinds = JSON.stringify(errors.map((e) => (isObj(e) ? e.extensions : undefined))).toLowerCase();
  if (kinds.includes('ratelimited')) throw new OutsideError('Linear asked Beluga to slow down');
  if (status === 401 || status === 403 || kinds.includes('authentication')) throw new OutsideError('Linear doesn’t accept this key: it was revoked, or copied only in part', true);
  if (errors.length || !isObj(body) || !isObj(body.data)) throw new OutsideError('Linear turned the request down');
  return body.data;
}

/** Whose key it is. */
export async function whoOnLinear(o: Pick<LinearDeps, 'fetch' | 'key' | 'base'>): Promise<{ readonly id: string; readonly name: string; readonly workspace?: string }> {
  const d = await ask(o, 'query Me { viewer { id displayName } organization { name } }', {}, true);
  const id = isObj(d.viewer) ? str(d.viewer.id) : undefined;
  if (!id || !isObj(d.viewer)) throw new OutsideError('Linear gave an answer Beluga doesn’t understand');
  const workspace = isObj(d.organization) ? str(d.organization.name) : undefined;
  return { id, name: str(d.viewer.displayName) ?? 'You', ...(workspace ? { workspace } : {}) };
}

const COMMENTS = `query Comments($since: DateTimeOrDuration!, $after: String) {
  comments(first: ${PAGE}, after: $after, orderBy: createdAt, filter: { createdAt: { gt: $since } }) {
    nodes { id body createdAt url user { id displayName active guest app } botActor { id } externalUser { id } parent { id } issue { id identifier } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const THREAD = 'query Thread($id: String!) { issue(id: $id) { title description comments(last: 15) { nodes { id body createdAt user { displayName } } } } }';
const REPLIES = 'query Replies($id: String!) { comment(id: $id) { children(first: 50) { nodes { id } } } }';
const POST = 'mutation Answer($input: CommentCreateInput!) { commentCreate(input: $input) { success } }';

/** Where an answer goes: the comment it answers, its issue, and the first comment of the thread. */
const To = z.object({ id: z.string().min(1).max(80), issue: z.string().min(1).max(80), root: z.string().min(1).max(80) });
type To = z.infer<typeof To>;

interface Comment {
  readonly id: string;
  readonly body: string;
  readonly created: number;
  readonly url?: string;
  readonly user: { readonly id: string; readonly name: string; readonly belongs: boolean };
  readonly issue: { readonly id: string; readonly key: string };
  readonly root: string;
}

/** A person's comment on an issue; undefined for a bot's, an app's, one from another service, and nonsense. */
export function linearCommentOf(raw: unknown): Comment | undefined {
  if (!isObj(raw) || !isObj(raw.user) || !isObj(raw.issue) || raw.botActor || raw.externalUser || raw.user.app !== false) return undefined;
  const id = str(raw.id);
  const user = str(raw.user.id);
  const issue = str(raw.issue.id);
  if (!id || !user || !issue || typeof raw.body !== 'string') return undefined;
  const url = str(raw.url);
  return {
    id,
    body: raw.body,
    created: time(raw.createdAt),
    ...(url ? { url } : {}),
    user: { id: user, name: str(raw.user.displayName) ?? 'Someone', belongs: raw.user.active === true && raw.user.guest === false },
    issue: { id: issue, key: str(raw.issue.identifier) ?? 'an issue' },
    root: (isObj(raw.parent) ? str(raw.parent.id) : undefined) ?? id,
  };
}

export class LinearConnector implements Connector {
  private off?: () => void;
  private stopping = new AbortController();

  constructor(private readonly deps: LinearDeps) {}

  start(): void {
    this.stopping = new AbortController();
    this.deps.state('connecting');
    this.off = startPolling({ trouble: (words) => this.deps.state(words ? 'error' : 'listening', words) }, () => this.lookOrSay(), { everyMs: MINUTE, failing: 'Linear didn’t answer' });
  }

  stop(): void {
    this.off?.();
    this.stopping.abort();
  }

  private async lookOrSay(): Promise<string | undefined> {
    try {
      await this.look();
      return undefined;
    } catch (err) {
      if (err instanceof OutsideError && err.fatal) return err.message;
      throw err;
    }
  }

  async look(): Promise<void> {
    const { deps } = this;
    const from = deps.since();
    if (from === undefined) return deps.saw(deps.now());
    const since = new Date(Math.max(from - OVERLAP_MS, deps.now() - OLDEST_MS)).toISOString();
    const found: Comment[] = [];
    let newest = from;
    let after: string | undefined;
    for (let page = 0; page < PAGES; page++) {
      const d = await ask(deps, COMMENTS, { since, after }, true, this.stopping.signal);
      const list = isObj(d.comments) && Array.isArray(d.comments.nodes) ? d.comments.nodes : [];
      for (const raw of list) {
        newest = Math.max(newest, isObj(raw) ? time(raw.createdAt) : 0);
        const c = linearCommentOf(raw);
        if (c) found.push(c);
      }
      const info = isObj(d.comments) && isObj(d.comments.pageInfo) ? d.comments.pageInfo : {};
      after = info.hasNextPage === true ? str(info.endCursor) : undefined;
      if (!after) break;
    }
    if (this.stopping.signal.aborted) return;
    // Newest first, as Linear gives them: taken in the order they were written.
    for (const c of found.sort((a, b) => a.created - b.created)) this.take(c);
    deps.saw(newest);
  }

  private take(c: Comment): void {
    if (isWhalePost(c.body, c.id)) return;
    const words = saidToWhale(c.body);
    const owner = c.user.id === this.deps.me.id;
    if (words === undefined || (!owner && !c.user.belongs)) return;
    const to: To = { id: c.id, issue: c.issue.id, root: c.root };
    this.deps.heard({
      key: c.id,
      place: c.issue.id,
      said: words,
      who: c.user.name,
      owner,
      where: c.issue.key,
      ...(c.url ? { url: c.url } : {}),
      thread: () => this.thread(c),
      how: WHALE_WORD,
      to,
      answered: () => this.hasAnswer(c),
      // One answer to a comment, with an id of its own: Linear itself takes it once.
      post: (text, whale) => this.send(to, answerId(c.id), text, whale),
    });
  }

  private async hasAnswer(c: Comment): Promise<boolean> {
    const d = await ask(this.deps, REPLIES, { id: c.root }, true, this.stopping.signal);
    const nodes = isObj(d.comment) && isObj(d.comment.children) && Array.isArray(d.comment.children.nodes) ? d.comment.children.nodes : [];
    return nodes.some((x) => isObj(x) && x.id === answerId(c.id));
  }

  async postTo(address: unknown, text: string, whale?: string): Promise<void> {
    // Beside what was said there already ("when your computer is back").
    await this.send(To.parse(address), markedId(randomUUID()), text, whale);
  }

  private async send(to: To, id: string, text: string, whale?: string): Promise<void> {
    const input = { id, issueId: to.issue, parentId: to.root, body: signed(text, whale, this.deps.me.name), doNotSubscribeToIssue: true };
    const d = await ask(this.deps, POST, { input }, false, this.stopping.signal);
    if (!isObj(d.commentCreate) || d.commentCreate.success !== true) throw new OutsideError('Linear didn’t take the answer');
  }

  private async thread(c: Comment): Promise<string | undefined> {
    const { issue } = await ask(this.deps, THREAD, { id: c.issue.id }, true, this.stopping.signal);
    if (!isObj(issue)) return undefined;
    const nodes = isObj(issue.comments) && Array.isArray(issue.comments.nodes) ? issue.comments.nodes.filter(isObj) : [];
    const lines = nodes.filter((x) => x.id !== c.id && typeof x.body === 'string').map((x) => `${isObj(x.user) ? (str(x.user.displayName) ?? 'Someone') : 'Someone'}: ${String(x.body).slice(0, 2_000)}`);
    return [`${c.issue.key} ${str(issue.title) ?? ''}`, (str(issue.description) ?? '').slice(0, 4_000), ...lines].filter(Boolean).join('\n\n');
  }
}
