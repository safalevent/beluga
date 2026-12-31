import { parseGitHubRemote } from '../../workspaces/github.js';
import { projectHint } from './brief.js';

/**
 * Which projects a Slack ask is likely about (docs/slack.md, Which project): the one it names, its
 * channel's, the default, the one whose GitHub repository the ask or the thread links to, then the
 * ones whose name's words show up there (`sdk` → `ratel-sdk`). A Beluga chat gets the list and picks, or asks you to. Pure.
 */

export interface LikelyProject {
  readonly name: string;
  /** Why it is on the list, in a few words ("named in the ask", "matches: sdk"). */
  readonly why: string;
}

export interface LikelyInput {
  readonly ask: string;
  /** The rest of the thread, as plain text. */
  readonly thread: string;
  readonly channel: string;
  readonly channels: Readonly<Record<string, string>>;
  readonly defaultProject: string | null;
  readonly projects: readonly string[];
  /** Each project's git origin, by name: a GitHub link to that repository is that project. */
  readonly origins?: Origins;
}

/** Projects' git origins, by project name. */
export type Origins = Readonly<Record<string, string>>;

/** The most projects the list holds. */
export const MAX_LIKELY = 4;
/** Words too short or too common to tell projects apart. */
const SKIP = new Set(['the', 'and', 'app', 'apps', 'web', 'www', 'src', 'lib', 'new', 'old', 'main', 'repo', 'code', 'test', 'tests', 'for', 'com', 'dev']);

/** A project name's words: `ratel-sdk` → ratel, sdk; `RatelPlatform` → ratel, platform. */
export function nameWords(name: string): string[] {
  const parts = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return [...new Set(parts.filter((w) => w.length >= 3 && !SKIP.has(w)))];
}

/** A text's words, once each. */
const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));

/** A link to a repository or anything in it: https://github.com/owner/repo/pull/12#discussion… */
const REPO_LINK = /https?:\/\/[^\s/<>()|"'`]+\/[\w.-]+\/[\w.-]+(?:[/?#][^\s<>()|"'`]*)?/gi;

/** "github.com/owner/repo" of a repository URL or a link into it, lower case. Undefined: not GitHub's. */
function repoKey(url: string): string | undefined {
  const link = /^(https?:\/\/[^/]+\/[\w.-]+\/[\w.-]+?)(?:\.git)?\.*(?:[/?#].*)?$/i.exec(url)?.[1];
  const repo = parseGitHubRemote(link ?? url);
  return repo ? `${repo.host.replace(/^www\./, '')}/${repo.owner}/${repo.repo}`.toLowerCase() : undefined;
}

/**
 * The projects a text links to on GitHub (a pull request, an issue, the repository itself), in the
 * order they come, and the text without those links: their words ("ratel" in ratel-ai/ratel) say
 * nothing more, and would count for every project that shares them.
 */
export function linkedProjects(text: string, projects: readonly string[], origins: Origins = {}): { readonly linked: readonly string[]; readonly rest: string } {
  const byRepo = new Map<string, string[]>();
  for (const name of projects) {
    const key = origins[name] ? repoKey(origins[name]) : undefined;
    if (key) byRepo.set(key, [...(byRepo.get(key) ?? []), name]);
  }
  const linked = new Set<string>();
  const rest = text.replace(REPO_LINK, (url) => {
    const names = byRepo.get(repoKey(url) ?? '');
    if (!names) return url;
    for (const name of names) linked.add(name);
    return ' ';
  });
  return { linked: [...linked], rest };
}

/** Points for each reason a project is on the list. */
const POINTS = { named: 100, linkInAsk: 90, linkInThread: 75, channel: 50, fallback: 20, askWord: 10, threadWord: 3 } as const;

/** The likely projects, best first, at most MAX_LIKELY. Empty: nothing points at any. */
export function likelyProjects(p: LikelyInput): LikelyProject[] {
  const inAsk = linkedProjects(p.ask, p.projects, p.origins);
  const inThread = linkedProjects(p.thread, p.projects, p.origins);
  const ask = wordsOf(inAsk.rest);
  const thread = wordsOf(inThread.rest);
  const named = projectHint(inAsk.rest, p.projects);
  const mapped = p.channels[p.channel];
  // Words in many names ("ratel" in all four Ratel projects) say less than words in one.
  const spread = new Map<string, number>();
  for (const name of p.projects) for (const w of nameWords(name)) spread.set(w, (spread.get(w) ?? 0) + 1);
  const scored = p.projects.map((name, at) => {
    const why: string[] = [];
    let score = 0;
    // `ratel sdk` names ratel-sdk too: a name of a few words, each in the ask.
    const words = nameWords(name);
    const spelled = words.length > 1 && words.every((w) => ask.has(w));
    if (name === named || spelled) (score += POINTS.named), why.push('named in the ask');
    if (inAsk.linked.includes(name)) (score += POINTS.linkInAsk), why.push('its repository is linked in the ask');
    else if (inThread.linked.includes(name)) (score += POINTS.linkInThread), why.push('its repository is linked in the thread');
    if (name === mapped) (score += POINTS.channel), why.push('the channel’s project');
    if (name === p.defaultProject) (score += POINTS.fallback), why.push('the default project');
    const hits: string[] = [];
    for (const w of words) {
      const rare = 1 / (spread.get(w) ?? 1);
      if (ask.has(w)) (score += POINTS.askWord * rare), hits.push(w);
      else if (thread.has(w)) (score += POINTS.threadWord * rare), hits.push(w);
    }
    if (hits.length && name !== named && !spelled) why.push(`matches: ${hits.join(', ')}`);
    return { name, why: why.join('; '), score, at };
  });
  if (p.projects.length === 1 && scored[0]!.score === 0) return [{ name: p.projects[0]!, why: 'your only project' }];
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, MAX_LIKELY)
    .map(({ name, why }) => ({ name, why }));
}
