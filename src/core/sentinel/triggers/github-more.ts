import { isWhalePost } from '../../../shared/outside.js';
import type { GhRunner, GitHubRepo } from '../../../workspaces/github.js';
import type { GitHubTrigger } from '../model.js';
import { type Found, GitHubTrouble, OVERLAP_MS, type Seen, api, defaultBranch, graph, issueOf, labelsOf, login, objects, repoName, repoPath, signedIn } from './github-api.js';
import { clip, isObj, num, str, time } from './types.js';

/**
 * What people do on GitHub, and how a pull request goes (docs/sentinel.md §1): comments, mentions,
 * reviews, pushes, labels, checks, conflicts, merges and security alerts. One call a look for most
 * (GraphQL where the REST lists would take one for each pull request). Each payload says who wrote it.
 */

export interface Before {
  readonly since: number;
  readonly states?: Readonly<Record<string, string>>;
}

const BODY_MAX = 2000;
const STATES_KEPT = 300;
/** Without what GitHub hides: bots keep marks for themselves in HTML comments. */
const shown = (body: unknown): string => (str(body) ?? '').replace(/<!--[\s\S]*?-->/g, ' ');
const numberIn = (url: string | undefined): number | undefined => num(/\/(?:issues|pull)\/(\d+)/.exec(url ?? '')?.[1]);

/** A comment in a conversation, or on a line of a pull request. */
function commentOf(repo: GitHubRepo, c: Record<string, unknown>, event: 'commented' | 'mentioned'): Seen {
  const url = str(c.html_url);
  const number = numberIn(url);
  const onPr = url?.includes('/pull/') ?? false;
  const author = login(c.user);
  const line = typeof c.path === 'string';
  const where = `${onPr ? 'pull request' : 'issue'} #${number}`;
  return {
    id: `${line ? 'l' : 'c'}${String(c.id)}`,
    at: time(c.created_at),
    ...(author ? { by: author } : {}),
    event: async () => ({
      summary: clip(`GitHub: ${author ?? 'someone'} ${event === 'mentioned' ? 'mentioned you' : 'commented'} on ${where}: ${shown(c.body)}`, 140),
      payload: { event, repo: repoName(repo), on: onPr ? 'pull request' : 'issue', number, author, body: clip(shown(c.body), BODY_MAX), url, ...(line ? { path: str(c.path), line: num(c.line) ?? num(c.original_line) } : {}) },
    }),
  };
}

/** What a whale answered there (core/outside) is nobody's comment: it starts nothing, whoever's account it came from. */
const byPeople = (list: Record<string, unknown>[]): Record<string, unknown>[] => list.filter((c) => !isWhalePost(str(c.body) ?? ''));

const commented = async (repo: GitHubRepo, gh: GhRunner): Promise<Record<string, unknown>[]> => byPeople(objects(await api(gh, repo, `${repoPath(repo)}/issues/comments?sort=created&direction=desc&per_page=100`)));

/** `@login` as GitHub reads it: not in a longer name, nor in an email address. */
export const mentions = (text: string | undefined, me: string): boolean => new RegExp(`(?:^|[^\\w@/.-])@${me.replace(/[^\w-]/g, '')}(?![\\w-])`, 'i').test(text ?? '');

async function mentioned(repo: GitHubRepo, gh: GhRunner, now: number): Promise<Seen[]> {
  const me = await signedIn(gh, repo, now);
  const base = repoPath(repo);
  const [comments, lines, opened] = await Promise.all([
    commented(repo, gh),
    api(gh, repo, `${base}/pulls/comments?sort=created&direction=desc&per_page=50`).then((v) => byPeople(objects(v))),
    api(gh, repo, `${base}/issues?state=all&sort=created&direction=desc&per_page=30`).then((v) => objects(v)),
  ]);
  const inBody = opened.filter((r) => typeof r.number === 'number').map((r): Seen => {
    const { author, ...issue } = issueOf(r);
    const kind = r.pull_request ? 'pull request' : 'issue';
    return {
      id: `i${issue.number}`,
      at: time(r.created_at),
      ...(author ? { by: author } : {}),
      ...(mentions(str(r.body), me) ? { event: async () => ({ summary: clip(`GitHub: ${author ?? 'someone'} mentioned you in ${kind} #${issue.number}: ${issue.title}`, 140), payload: { event: 'mentioned', repo: repoName(repo), on: kind, author, ...issue, body: clip(str(r.body) ?? '', BODY_MAX) } }) } : {}),
    };
  });
  return [...[...comments, ...lines].filter((c) => mentions(str(c.body), me)).map((c) => commentOf(repo, c, 'mentioned')), ...inBody];
}

/** What a pull request is, in a GraphQL answer. */
const PR = 'number title url createdAt headRefName baseRefName isDraft author{login} labels(first:20){nodes{name}}';
const prOf = (p: Record<string, unknown>) => ({ number: num(p.number), title: str(p.title) ?? '', url: str(p.url), author: login(p.author), branch: str(p.headRefName), base: str(p.baseRefName), draft: p.isDraft === true, labels: labelsOf(objects(p.labels, 'nodes')) });
const made = (p: Record<string, unknown>): Seen['made'] => ({ ...(num(p.number) !== undefined ? { number: num(p.number)! } : {}), ...(str(p.headRefName) ? { branch: str(p.headRefName)! } : {}) });
const prs = async (repo: GitHubRepo, gh: GhRunner, first: number, fields: string, states = ''): Promise<Record<string, unknown>[]> =>
  objects((await graph(gh, repo, `pullRequests(first:${first},${states}orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${PR} ${fields}}}`)).pullRequests, 'nodes');

const REVIEW_WORDS: Readonly<Record<string, string>> = { APPROVED: 'approved', CHANGES_REQUESTED: 'asked for changes on', COMMENTED: 'commented on', DISMISSED: 'reviewed' };

async function reviewed(repo: GitHubRepo, gh: GhRunner): Promise<Seen[]> {
  const all = await prs(repo, gh, 30, 'reviews(last:10){nodes{id state submittedAt url body author{login} comments(first:20){nodes{path line body url}}}}');
  return all.flatMap((p) =>
    objects(p.reviews, 'nodes')
      // One still being written is its writer's alone.
      .filter((r) => r.state !== 'PENDING' && r.submittedAt)
      .map((r): Seen => {
        const pr = prOf(p);
        const by = login(r.author);
        const state = String(r.state).toLowerCase().replace('_', '-');
        return {
          id: `v${String(r.id)}`,
          at: time(r.submittedAt),
          ...(by ? { by } : {}),
          event: async () => ({
            summary: clip(`GitHub: ${by ?? 'someone'} ${REVIEW_WORDS[String(r.state)] ?? 'reviewed'} pull request #${pr.number}: ${pr.title}`, 140),
            payload: { event: 'reviewed', repo: repoName(repo), state, reviewer: by, body: clip(str(r.body) ?? '', BODY_MAX), url: str(r.url), comments: objects(r.comments, 'nodes').map((c) => ({ path: str(c.path), line: num(c.line), body: clip(str(c.body) ?? '', 1000), url: str(c.url) })), pr },
          }),
        };
      }),
  );
}

/** What GitHub calls a branch moving with new commits: a push, or a merge made on GitHub. */
const PUSHES: ReadonlySet<unknown> = new Set(['push', 'force_push', 'pr_merge', 'merge_queue_merge', 'branch_creation']);
const COMMITS_SHOWN = 20;

async function pushed(t: GitHubTrigger, repo: GitHubRepo, gh: GhRunner, now: number): Promise<Seen[]> {
  const branch = t.branch?.trim().replace(/^refs\/heads\//, '') || (await defaultBranch(gh, repo, now));
  const activity = objects(await api(gh, repo, `${repoPath(repo)}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=50`));
  return activity.filter((a) => PUSHES.has(a.activity_type)).map((a): Seen => {
    const by = login(a.actor);
    return {
      id: `a${String(a.id)}`,
      at: time(a.timestamp),
      ...(by ? { by } : {}),
      made: { branch },
      event: async () => {
        const after = str(a.after);
        const all = after ? await api(gh, repo, `${repoPath(repo)}/commits?sha=${encodeURIComponent(after)}&per_page=${COMMITS_SHOWN}`).then((v) => objects(v), () => []) : [];
        const until = all.findIndex((c) => c.sha === a.before);
        const commits = (until < 0 ? all.slice(0, a.activity_type === 'branch_creation' ? 1 : COMMITS_SHOWN) : all.slice(0, until)).map((c) => ({ sha: str(c.sha), message: clip(isObj(c.commit) ? (str(c.commit.message) ?? '') : '', 300), author: login(c.author), url: str(c.html_url) }));
        const first = commits[0]?.message;
        // A pull request's merge names it: "… (#12)", or "Merge pull request #12 from …".
        const number = num(/\(#(\d+)\)|^Merge pull request #(\d+)/.exec(first ?? '')?.slice(1).find(Boolean));
        return {
          ...(number !== undefined ? { made: { number } } : {}),
          summary: clip(`GitHub: ${by ?? 'someone'} pushed to ${branch}${first ? `: ${first}` : ''}`, 140),
          payload: { event: 'pushed', repo: repoName(repo), branch, by, forced: a.activity_type === 'force_push', merged: a.activity_type === 'pr_merge' || a.activity_type === 'merge_queue_merge', before: str(a.before), after, commits },
        };
      },
    };
  });
}

async function labelled(t: GitHubTrigger, repo: GitHubRepo, gh: GhRunner): Promise<Seen[]> {
  const want = t.label?.trim().toLowerCase();
  const onPr = t.what === 'pr-labelled';
  return objects(await api(gh, repo, `${repoPath(repo)}/issues/events?per_page=${onPr ? 100 : 50}`))
    .filter((e) => e.event === 'labeled' && isObj(e.issue) && Boolean(e.issue.pull_request) === onPr)
    .filter((e) => !want || (isObj(e.label) && String(e.label.name ?? '').toLowerCase() === want))
    .map((e): Seen => {
      const issue = issueOf(e.issue as Record<string, unknown>);
      const label = isObj(e.label) ? (str(e.label.name) ?? '') : '';
      const by = login(e.actor);
      return { id: `e${String(e.id)}`, at: time(e.created_at), ...(by ? { by } : {}), event: async () => ({ summary: `GitHub: ${onPr ? 'pull request' : 'issue'} #${issue.number} got the label “${label}”: ${clip(issue.title, 80)}`, payload: { event: t.what, repo: repoName(repo), label, by, ...issue } }) };
    });
}

async function merged(repo: GitHubRepo, gh: GhRunner): Promise<Seen[]> {
  return (await prs(repo, gh, 30, 'mergedAt mergedBy{login} mergeCommit{oid}', 'states:[MERGED],')).map((p): Seen => {
    const pr = prOf(p);
    const by = login(p.mergedBy);
    return { id: `m${pr.number}`, at: time(p.mergedAt), ...(by ? { by } : {}), made: made(p), event: async () => ({ summary: clip(`GitHub: pull request #${pr.number} merged: ${pr.title}`, 130), payload: { event: 'pr-merged', repo: repoName(repo), mergedBy: by, sha: isObj(p.mergeCommit) ? str(p.mergeCommit.oid) : undefined, ...pr } }) };
  });
}

// ---------------------------------------------------------------- how a pull request stands

/** How things stand now over how they stood, the newest last: one that left the list is remembered for a while. */
const standing = (was: Before['states'], now: Readonly<Record<string, string>>): Record<string, string> => {
  const rest = Object.entries(was ?? {}).filter(([k]) => !(k in now));
  return Object.fromEntries([...rest, ...Object.entries(now)].slice(-STATES_KEPT));
};

/** Whether a conflict is news. GitHub works `mergeable` out when asked, so UNKNOWN says nothing and changes nothing. */
export function conflictStep(was: string | undefined, mergeable: unknown, opened: number, before: Before | undefined): { readonly state?: string; readonly fires: boolean } {
  if (mergeable !== 'CONFLICTING') return { ...(mergeable === 'MERGEABLE' ? { state: 'ok' } : was ? { state: was } : {}), fires: false };
  // Never seen without a conflict: news only when it was opened since.
  return { state: 'conflict', fires: before !== undefined && was !== 'conflict' && (was === 'ok' || opened > before.since) };
}

async function conflicts(repo: GitHubRepo, gh: GhRunner, before: Before | undefined, now: number): Promise<Found> {
  const items: Seen[] = [];
  const states: Record<string, string> = {};
  for (const p of await prs(repo, gh, 50, 'mergeable', 'states:[OPEN],')) {
    const key = `p${num(p.number)}`;
    const { state, fires } = conflictStep(before?.states?.[key], p.mergeable, time(p.createdAt), before);
    if (state) states[key] = state;
    const pr = prOf(p);
    if (fires) items.push({ id: `x${pr.number}:${now}`, at: now, event: async () => ({ summary: clip(`GitHub: pull request #${pr.number} has a merge conflict with ${pr.base ?? 'its base'}: ${pr.title}`, 140), payload: { event: 'pr-conflict', repo: repoName(repo), ...pr } }) });
  }
  return { items, states: standing(before?.states, states) };
}

const GOING: ReadonlySet<unknown> = new Set(['QUEUED', 'IN_PROGRESS', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED']);
type Outcome = 'passed' | 'failed' | 'going';

/** How a commit's checks stand; undefined: it has none. A failure while others still run isn't the end yet. */
function outcomeOf(rollup: unknown): Outcome | undefined {
  if (!isObj(rollup) || !isObj(rollup.contexts)) return undefined;
  const counts = [...objects(rollup.contexts, 'checkRunCountsByState'), ...objects(rollup.contexts, 'statusContextCountsByState')].filter((c) => (num(c.count) ?? 0) > 0);
  if (!counts.length) return undefined;
  if (counts.some((c) => GOING.has(c.state))) return 'going';
  return rollup.state === 'SUCCESS' ? 'passed' : rollup.state === 'FAILURE' || rollup.state === 'ERROR' ? 'failed' : 'going';
}

/** Whether finished checks are news, against "<commit> <last outcome> <still going>": each outcome of a commit once, and a re-run that failed again. */
export function checksStep(was: string | undefined, sha: string, outcome: Outcome, isNew: boolean): { readonly state: string; readonly fires: boolean } {
  const [oid, last, going] = (was ?? '').split(' ');
  const same = oid === sha;
  if (outcome === 'going') return { state: `${sha} ${same ? last : '-'} going`, fires: false };
  const again = same && last === outcome && !(outcome === 'failed' && going === 'going');
  return { state: `${sha} ${outcome}`, fires: !again && (was !== undefined || isNew) };
}

async function checks(t: GitHubTrigger, repo: GitHubRepo, gh: GhRunner, before: Before | undefined, now: number): Promise<Found> {
  const items: Seen[] = [];
  const states: Record<string, string> = {};
  const fields = 'commits(last:1){nodes{commit{oid committedDate author{user{login}} statusCheckRollup{state contexts(first:1){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}';
  for (const p of await prs(repo, gh, 50, fields, 'states:[OPEN],')) {
    const commit = objects(p.commits, 'nodes').map((n) => n.commit).find(isObj);
    const sha = str(commit?.oid);
    const outcome = outcomeOf(commit?.statusCheckRollup);
    if (!commit || !sha || !outcome) continue;
    const at = time(commit.committedDate);
    const isNew = before !== undefined && Math.max(at, time(p.createdAt)) > before.since - OVERLAP_MS;
    const key = `p${num(p.number)}`;
    const { state, fires } = checksStep(before?.states?.[key], sha, outcome, isNew);
    states[key] = state;
    if (!before || !fires || (t.result && t.result !== outcome)) continue;
    const pr = prOf(p);
    const by = isObj(commit.author) ? login(commit.author.user) : undefined;
    items.push({
      id: `k${pr.number}:${now}`,
      at: now,
      made: made(p),
      event: async () => {
        const failed = outcome === 'failed' ? await failedChecks(repo, gh, pr.number).catch(() => []) : [];
        return { summary: clip(`GitHub: checks ${outcome} on pull request #${pr.number}${failed[0]?.name ? ` (${failed[0].name})` : ''}: ${pr.title}`, 140), payload: { event: 'checks-finished', repo: repoName(repo), result: outcome, sha, pushedBy: by, ...(failed.length ? { failed } : {}), ...pr } };
      },
    });
  }
  return { items, states: standing(before?.states, states) };
}

const BAD: ReadonlySet<unknown> = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);
async function failedChecks(repo: GitHubRepo, gh: GhRunner, number: number | undefined): Promise<Array<{ readonly name: string; readonly url?: string }>> {
  if (number === undefined) return [];
  const answer = await graph(gh, repo, `pullRequest(number:${number}){commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{... on CheckRun{name conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}`);
  const commit = isObj(answer.pullRequest) ? objects(answer.pullRequest.commits, 'nodes').map((n) => n.commit).find(isObj) : undefined;
  const rollup = isObj(commit?.statusCheckRollup) ? commit.statusCheckRollup.contexts : undefined;
  return objects(rollup, 'nodes').filter((c) => BAD.has(c.conclusion) || BAD.has(c.state)).slice(0, 20).map((c) => ({ name: str(c.name) ?? str(c.context) ?? 'a check', ...(str(c.detailsUrl) ?? str(c.targetUrl) ? { url: (str(c.detailsUrl) ?? str(c.targetUrl))! } : {}) }));
}

// ---------------------------------------------------------------- security

/** GitHub's answer when a repository has a kind of alert turned off, or gh may not see it (not a rate limit). */
const isOff = (err: unknown): boolean => ((text) => /HTTP 40[34]/.test(text) && !/rate limit|abuse detection/i.test(text))(err instanceof Error ? err.message : String(err));

async function alerts(repo: GitHubRepo, gh: GhRunner): Promise<Seen[]> {
  const ask = (path: string): Promise<Record<string, unknown>[] | undefined> =>
    api(gh, repo, `${repoPath(repo)}/${path}/alerts?state=open&sort=created&direction=desc&per_page=30`).then((v) => objects(v), (err: unknown) => {
      if (isOff(err)) return undefined;
      throw err;
    });
  const [packages, code] = await Promise.all([ask('dependabot'), ask('code-scanning')]);
  if (!packages && !code) throw new GitHubTrouble('GitHub shows no security alerts here: turn on Dependabot alerts or code scanning in the repository’s settings, or let gh read them (gh auth refresh -s security_events)');
  const said = (source: string, a: Record<string, unknown>, title: string, severity: string | undefined, more: Record<string, unknown>): Seen => ({
    id: `${source === 'Dependabot' ? 'd' : 'q'}${String(a.number)}`,
    at: time(a.created_at),
    event: async () => ({ summary: clip(`GitHub: ${source} found ${severity ? `a ${severity} problem` : 'a problem'}: ${title}`, 140), payload: { event: 'security-alert', repo: repoName(repo), source, number: num(a.number), title, severity, url: str(a.html_url), ...more } }),
  });
  return [
    ...(packages ?? []).map((a) => {
      const advisory = isObj(a.security_advisory) ? a.security_advisory : {};
      const dep = isObj(a.dependency) ? a.dependency : {};
      const fix = isObj(a.security_vulnerability) && isObj(a.security_vulnerability.first_patched_version) ? str(a.security_vulnerability.first_patched_version.identifier) : undefined;
      return said('Dependabot', a, str(advisory.summary) ?? 'A package has a known problem', str(advisory.severity), { package: isObj(dep.package) ? str(dep.package.name) : undefined, manifest: str(dep.manifest_path), advisory: str(advisory.ghsa_id), cve: str(advisory.cve_id), fixedIn: fix });
    }),
    ...(code ?? []).map((a) => {
      const rule = isObj(a.rule) ? a.rule : {};
      const at = isObj(a.most_recent_instance) && isObj(a.most_recent_instance.location) ? a.most_recent_instance.location : {};
      return said('code scanning', a, str(rule.description) ?? str(rule.name) ?? 'A problem in the code', str(rule.security_severity_level) ?? str(rule.severity), { rule: str(rule.id), path: str(at.path), line: num(at.start_line) });
    }),
  ];
}

/** What GitHub has now for one of these events; undefined: it is one of github.ts's own. */
export async function moreItems(t: GitHubTrigger, repo: GitHubRepo, gh: GhRunner, before: Before | undefined, now: number): Promise<Found | undefined> {
  switch (t.what) {
    case 'commented':
      return { items: (await commented(repo, gh)).map((c) => commentOf(repo, c, 'commented')) };
    case 'mentioned':
      return { items: await mentioned(repo, gh, now) };
    case 'reviewed':
      return { items: await reviewed(repo, gh) };
    case 'pushed':
      return { items: await pushed(t, repo, gh, now) };
    case 'issue-labelled':
    case 'pr-labelled':
      return { items: await labelled(t, repo, gh) };
    case 'pr-merged':
      return { items: await merged(repo, gh) };
    case 'pr-conflict':
      return conflicts(repo, gh, before, now);
    case 'checks-finished':
      return checks(t, repo, gh, before, now);
    case 'security-alert':
      return { items: await alerts(repo, gh) };
    default:
      return undefined;
  }
}
