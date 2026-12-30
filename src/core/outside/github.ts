import type { GhRunner, GitHubRepo } from '../../workspaces/github.js';
import { ghTrouble } from '../sentinel/triggers/github.js';
import { MINUTE, isObj, num, startPolling, str, time } from '../sentinel/triggers/types.js';
import { type Connector, type ConnectorDeps, type Heard, OutsideError } from './connector.js';
import { z } from 'zod';
import { type SavedRepo, repoKey } from './files.js';
import { WHALE_WORD } from './model.js';
import { isWhalePost } from '../../shared/outside.js';
import { answerTo, saidToWhale, signed } from './words.js';

/**
 * GitHub, with the sign-in `gh` already has (docs/outside.md): "/whale Pearl …" in a comment on an
 * issue or a pull request, or on a line of one. Each picked repository's newest comments are read once
 * a minute. An answer is posted as you, so it says which whale wrote it.
 */

const EVERY_MS = MINUTE;
/** GitHub's lists lag a little; a comment is taken once anyway. */
const OVERLAP_MS = 2 * MINUTE;
/** A comment older than this gets no answer: the computer was off for long, or somebody edited an old one. */
const OLDEST_MS = 24 * 60 * MINUTE;
const PAGE = 100;
const PAGES = 5;
const THREAD_COMMENTS = 20;
/** Who else may ask: people who belong to the repository. Anyone else on GitHub gets nothing. */
const BELONGS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export type Where = 'issues' | 'pulls';

export interface GitHubDeps extends ConnectorDeps {
  readonly gh: GhRunner;
  /** Your GitHub user id: by this, never by a name. */
  readonly me: { readonly id: string; readonly name: string };
  readonly repos: () => readonly SavedRepo[];
  /** `repo`: files.ts repoKey. */
  readonly saw: (repo: string, where: Where, at: number) => void;
  readonly trouble: (repo: string, words: string | undefined) => void;
}

/** Where an answer goes: the comment it answers, and the thread that one is in. */
const To = z.object({ repo: z.string().max(400), where: z.enum(['issues', 'pulls']), number: z.number().int().positive(), id: z.string().regex(/^\d{1,30}$/), root: z.string().regex(/^\d{1,30}$/).optional() });
type To = z.infer<typeof To>;

const hostArgs = (host: string): string[] => (host === 'github.com' ? [] : ['--hostname', host]);
const pathOf = (r: Pick<SavedRepo, 'owner' | 'repo'>): string => `repos/${r.owner}/${r.repo}`;

async function read(gh: GhRunner, host: string, args: readonly string[]): Promise<unknown> {
  const out = await gh(['api', ...hostArgs(host), ...args]);
  try {
    return JSON.parse(out) as unknown;
  } catch {
    throw new OutsideError('GitHub gave an answer Beluga doesn’t understand');
  }
}

/** Who gh is signed in as. */
export async function whoOnGitHub(gh: GhRunner, host = 'github.com'): Promise<{ readonly id: string; readonly name: string }> {
  const u = await read(gh, host, ['user']).catch((err: unknown) => {
    throw new OutsideError(ghTrouble(err) ?? 'GitHub didn’t answer');
  });
  const id = isObj(u) ? num(u.id) : undefined;
  if (!isObj(u) || id === undefined || !str(u.login)) throw new OutsideError('GitHub gave an answer Beluga doesn’t understand');
  return { id: String(id), name: str(u.login)! };
}

/** Whether anyone can read it. Not known counts as yes. */
export async function isPublic(gh: GhRunner, r: Pick<GitHubRepo, 'host' | 'owner' | 'repo'>): Promise<boolean> {
  const repo = await read(gh, r.host, [pathOf(r)]).catch((err: unknown) => {
    throw new OutsideError(ghTrouble(err) ?? 'GitHub didn’t answer');
  });
  return !(isObj(repo) && repo.private === true);
}

interface Comment {
  readonly id: string;
  readonly node: string;
  readonly number: number;
  readonly body: string;
  readonly user: { readonly id: string; readonly login: string };
  readonly belongs: boolean;
  readonly created: number;
  readonly updated: number;
  readonly url?: string;
  /** On a line of a pull request: the first comment of its thread, and what it is about. */
  readonly root?: string;
  readonly about?: string;
}

/** A person's comment; undefined for a bot's, an app's and nonsense. */
export function commentOf(raw: unknown, where: Where): Comment | undefined {
  if (!isObj(raw) || !isObj(raw.user) || raw.user.type !== 'User') return undefined;
  // An app that acts for a person has that person's id, but the words are the app's.
  if (raw.performed_via_github_app) return undefined;
  const number = num(/\/(\d+)$/.exec(str(where === 'issues' ? raw.issue_url : raw.pull_request_url) ?? '')?.[1]);
  const id = num(raw.id);
  const user = num(raw.user.id);
  if (id === undefined || user === undefined || number === undefined || typeof raw.body !== 'string') return undefined;
  const url = str(raw.html_url);
  return {
    id: String(id),
    node: str(raw.node_id) ?? '',
    number,
    body: raw.body,
    user: { id: String(user), login: str(raw.user.login) ?? 'someone' },
    belongs: BELONGS.has(str(raw.author_association) ?? ''),
    created: time(raw.created_at),
    updated: time(raw.updated_at),
    ...(url ? { url } : {}),
    ...(where === 'pulls' ? { root: String(num(raw.in_reply_to_id) ?? id), about: [str(raw.path), str(raw.diff_hunk)].filter(Boolean).join('\n') } : {}),
  };
}

export class GitHubConnector implements Connector {
  /** Each repository's polling, by project and name. */
  private readonly polls = new Map<string, () => void>();
  private stopped = true;
  /** Comments a whale's answer was seen for: another computer of yours was first. */
  private readonly answered = new Set<string>();

  constructor(private readonly deps: GitHubDeps) {}

  start(): void {
    this.stopped = false;
    this.deps.state('listening');
    this.update();
  }

  update(): void {
    if (this.stopped) return;
    const now = new Map(this.deps.repos().map((r) => [repoKey(r), r]));
    for (const [key, stop] of this.polls) {
      if (now.has(key)) continue;
      stop();
      this.polls.delete(key);
    }
    for (const [key, r] of now) {
      if (this.polls.has(key)) continue;
      this.polls.set(key, startPolling({ trouble: (words) => this.deps.trouble(key, words) }, () => this.look(key), { everyMs: EVERY_MS, failing: 'GitHub didn’t answer' }));
    }
  }

  stop(): void {
    this.stopped = true;
    for (const s of this.polls.values()) s();
    this.polls.clear();
  }

  private async look(key: string): Promise<string | undefined> {
    try {
      for (const where of ['issues', 'pulls'] as const) {
        const repo = this.deps.repos().find((r) => repoKey(r) === key);
        if (!repo || this.stopped) return undefined;
        await this.lookIn(repo, where);
      }
      return undefined;
    } catch (err) {
      const words = ghTrouble(err);
      if (words) return words;
      throw err;
    }
  }

  async lookIn(repo: SavedRepo, where: Where): Promise<void> {
    const { now } = this.deps;
    const from = repo[where];
    // The first look only notes where things are: nothing written before is answered.
    if (from === undefined) return this.deps.saw(repoKey(repo), where, now());
    const since = new Date(from - OVERLAP_MS).toISOString();
    const found: Comment[] = [];
    let newest = from;
    for (let page = 1; page <= PAGES; page++) {
      const got = await read(this.deps.gh, repo.host, [`${pathOf(repo)}/${where}/comments?since=${since}&sort=updated&direction=asc&per_page=${PAGE}&page=${page}`]);
      const list = Array.isArray(got) ? got : [];
      for (const raw of list) {
        newest = Math.max(newest, isObj(raw) ? time(raw.updated_at) : 0);
        const c = commentOf(raw, where);
        if (c) found.push(c);
      }
      if (list.length < PAGE) break;
    }
    for (const c of found) {
      const to = isWhalePost(c.body) ? answerTo(c.body) : undefined;
      if (to) this.answered.add(to);
    }
    if (this.stopped) return;
    for (const c of found) await this.take(repo, where, c);
    this.deps.saw(repoKey(repo), where, newest);
  }

  private async take(repo: SavedRepo, where: Where, c: Comment): Promise<void> {
    if (isWhalePost(c.body) || this.answered.has(c.id) || c.created < this.deps.now() - OLDEST_MS) return;
    const words = saidToWhale(c.body);
    if (words === undefined) return;
    const owner = c.user.id === this.deps.me.id;
    if (!owner && !c.belongs) return;
    // People who look after a repository can edit your comment: then they are not your words any more.
    if (c.updated !== c.created && !(await this.editedByItsWriter(repo, c))) return;
    this.deps.heard(this.heardFrom(repo, where, c, words, owner));
  }

  private async editedByItsWriter(repo: SavedRepo, c: Comment): Promise<boolean> {
    if (!c.node) return false;
    const query = 'query($id:ID!){node(id:$id){... on Comment{editor{__typename ... on User{databaseId}}}}}';
    const got = await read(this.deps.gh, repo.host, ['graphql', '-f', `query=${query}`, '-f', `id=${c.node}`]);
    const node = isObj(got) && isObj(got.data) && isObj(got.data.node) ? got.data.node : undefined;
    if (!node) return false;
    // Changed without an edit (a reaction, a minimize): nobody touched the words.
    if (node.editor === null) return true;
    return isObj(node.editor) && String(num(node.editor.databaseId)) === c.user.id;
  }

  private heardFrom(repo: SavedRepo, where: Where, c: Comment, words: string, owner: boolean): Heard {
    const name = `${repo.owner}/${repo.repo}`;
    const to: To = { repo: repoKey(repo), where, number: c.number, id: c.id, ...(c.root ? { root: c.root } : {}) };
    return {
      key: `${name}:${where}:${c.id}`,
      place: `${name}#${c.number}`,
      said: words,
      who: c.user.login,
      owner,
      where: `${name}#${c.number}`,
      ...(c.url ? { url: c.url } : {}),
      thread: () => this.thread(repo, c),
      how: WHALE_WORD,
      to,
      answered: () => this.hasAnswer(repo, c),
      post: async (text, whale) => {
        if (this.stopped) throw new OutsideError('GitHub is not connected any more');
        await this.postTo(to, text, whale);
      },
    };
  }

  /** The issue or pull request, and what was said in it last. */
  private async thread(repo: SavedRepo, c: Comment): Promise<string | undefined> {
    const at = `${pathOf(repo)}/issues/${c.number}`;
    const issue = await read(this.deps.gh, repo.host, [at]);
    if (!isObj(issue)) return undefined;
    const pages = Math.max(1, Math.ceil((num(issue.comments) ?? 0) / THREAD_COMMENTS));
    const list = await read(this.deps.gh, repo.host, [`${at}/comments?per_page=${THREAD_COMMENTS}&page=${pages}`]);
    const lines = (Array.isArray(list) ? list : []).flatMap((x) => (isObj(x) && String(num(x.id)) !== c.id && typeof x.body === 'string' ? [`${isObj(x.user) ? (str(x.user.login) ?? 'someone') : 'someone'}: ${x.body.slice(0, 2_000)}`] : []));
    return [`#${c.number} ${str(issue.title) ?? ''}`, (str(issue.body) ?? '').slice(0, 4_000), ...lines, ...(c.about ? [`The comment is about:\n${c.about.slice(0, 3_000)}`] : [])].filter(Boolean).join('\n\n');
  }

  /** The thread's comments since this one was written: is a whale's answer to it there? */
  private async hasAnswer(repo: SavedRepo, c: Comment): Promise<boolean> {
    if (this.answered.has(c.id)) return true;
    const since = encodeURIComponent(new Date(c.created).toISOString());
    const at = c.root === undefined ? `${pathOf(repo)}/issues/${c.number}` : `${pathOf(repo)}/pulls/${c.number}`;
    const list = await read(this.deps.gh, repo.host, [`${at}/comments?since=${since}&per_page=${PAGE}`]);
    return Array.isArray(list) && list.some((x) => isObj(x) && typeof x.body === 'string' && isWhalePost(x.body) && answerTo(x.body) === c.id);
  }

  /** Only in a repository you picked: `address` may come from another computer. */
  async postTo(address: unknown, text: string, whale?: string): Promise<void> {
    const c = To.parse(address);
    const repo = this.deps.repos().find((r) => repoKey(r) === c.repo);
    if (!repo) throw new OutsideError('GitHub is not connected any more');
    const body = signed(text, whale, this.deps.me.name, c.id);
    // It may have been made public since you picked it.
    if (!repo.public && (await isPublic(this.deps.gh, repo))) {
      const words = 'It is public now, so nothing was posted. Turn it off and on again to let whales answer there';
      this.deps.trouble(c.repo, words);
      throw new OutsideError(words);
    }
    const to = c.where === 'pulls' ? `${pathOf(repo)}/pulls/${c.number}/comments/${c.root ?? c.id}/replies` : `${pathOf(repo)}/issues/${c.number}/comments`;
    await this.deps.gh(['api', ...hostArgs(repo.host), '-X', 'POST', to, '-f', `body=${body}`]).catch((err: unknown) => {
      throw new OutsideError(ghTrouble(err) ?? 'GitHub didn’t take the answer');
    });
  }
}
