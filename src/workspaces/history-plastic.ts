import { type CommitDetail, type CommitFile, type CommitInfo, type HistoryFilters, type LogOptions, type LogPage, MAX_DIFF_BYTES, MAX_FILE_DIFF_BYTES, MAX_LOG_PAGE } from './history.js';
import type { CmRunner } from './plastic.js';
import { DIFF_FORMAT, diffFiles, patchFileOf, branchWithSpace, headOf, serverBranches, shareableBranch, withoutBinaries } from './plastic-tasks.js';

/**
 * History for a Plastic project or task, in the shapes the History tab reads (history.ts): a
 * changeset's number is its hash, its owner the author, a merge's source its second parent, a label a tag.
 */

/** Where the history is read: the folder (a task's, or the main folder), and the project's set worked-on branch. */
export interface PlasticPlace {
  readonly dir: string;
  readonly root: string;
  readonly workedOn?: string;
}

// A comment can run over several lines: each record ends with a mark of its own.
const END = '~~cs-end~~';
const FORMAT = `--format={changesetid}#{date}#{owner}#{branch}#{parent}#{comment}${END}`;
const DATE = "--dateformat=yyyy-MM-dd'T'HH:mm:ss";

/** `cm find changeset` output in FORMAT → changesets, each branch's newest marked with a branch pill. */
export function parseChangesets(out: string): CommitInfo[] {
  const seen = new Set<string>();
  const commits: CommitInfo[] = [];
  for (const record of out.split(END)) {
    const m = /^(\d+)#([^#]*)#([^#]*)#([^#]*)#(-?\d*)#([\s\S]*)$/.exec(record.replace(/^[\r\n]+/, ''));
    if (!m) continue;
    const [, id = '', date = '', owner = '', branch = '', parent = '', comment = ''] = m;
    const lines = comment.replace(/\r\n/g, '\n').trim().split('\n');
    const body = lines.slice(1).join('\n').trim();
    const first = branch && !seen.has(branch);
    if (branch) seen.add(branch);
    commits.push({
      hash: id,
      short: `cs:${id}`,
      parents: Number(parent) >= 0 && parent !== '' && parent !== id ? [parent] : [],
      author: { name: owner, email: owner.includes('@') ? owner : '' },
      date: Date.parse(date) || 0,
      subject: lines[0] ?? '',
      ...(body ? { body } : {}),
      refs: first ? [{ name: branch, kind: 'branch' as const }] : [],
    });
  }
  return commits;
}

const noBranch = (branch: string): Error => new Error(`There’s no branch called ${branch}`);

/** The `where` for a branch choice: "all" none, "current" the folder's branch, "default" the worked-on one. */
async function whereBranch(cm: CmRunner, at: PlasticPlace, choice: string): Promise<string> {
  if (choice === 'all') return '';
  const branch = choice === 'current' ? (await headOf(cm, at.dir)).branch : choice === 'default' ? (at.workedOn ?? (await headOf(cm, at.root)).branch) : choice;
  // On a changeset with no branch: every branch, as git shows a detached HEAD's history.
  if (!branch) return '';
  // A branch name enters cm's query: only names that can't close the quote.
  if (!shareableBranch(branch)) throw noBranch(branch);
  return `where branch='${branch}' `;
}

/** `cm find merge` in `{srcchangeset}#{dstchangeset}#{type}` → destination → its merged-in sources. Cherry-picks aren't merge links. */
export function parseMerges(out: string): Map<string, string[]> {
  const links = new Map<string, string[]>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\d+)#(\d+)#(\w+)\s*$/.exec(line.trim());
    if (!m || m[3]!.toLowerCase() !== 'merge' || m[1] === m[2]) continue;
    const srcs = links.get(m[2]!) ?? [];
    if (!srcs.includes(m[1]!)) links.set(m[2]!, [...srcs, m[1]!]);
  }
  return links;
}

/** `cm find label` in `{changeset}#{name}` → changeset → its label names. */
export function parseLabels(out: string): Map<string, string[]> {
  const labels = new Map<string, string[]>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\d+)#(.+)$/.exec(line.trim());
    if (m) labels.set(m[1]!, [...(labels.get(m[1]!) ?? []), m[2]!.trim()]);
  }
  return labels;
}

/** Changesets with their merge links (a second parent, as git draws a merge) and labels (tag pills), read for the page's range. */
async function withLinks(cm: CmRunner, dir: string, commits: CommitInfo[]): Promise<CommitInfo[]> {
  if (!commits.length) return commits;
  const ids = commits.map((c) => Number(c.hash));
  const range = (field: string): string => `where ${field} >= ${Math.min(...ids)} and ${field} <= ${Math.max(...ids)}`;
  // Either read failing (an old server, offline) leaves the line plain rather than the page empty.
  const [merges, labels] = await Promise.all([
    cm(dir, ['find', 'merge', range('dstchangeset'), '--format={srcchangeset}#{dstchangeset}#{type}', '--nototal']).then(parseMerges, () => new Map<string, string[]>()),
    cm(dir, ['find', 'label', range('changeset'), '--format={changeset}#{name}', '--nototal']).then(parseLabels, () => new Map<string, string[]>()),
  ]);
  return commits.map((c) => {
    const srcs = (merges.get(c.hash) ?? []).filter((p) => !c.parents.includes(p));
    const tags = labels.get(c.hash) ?? [];
    if (!srcs.length && !tags.length) return c;
    return { ...c, parents: [...c.parents, ...srcs], refs: [...c.refs, ...tags.map((name) => ({ name, kind: 'tag' as const }))] };
  });
}

/**
 * The longest `where` a path's page names its changesets in: cm runs through cmd.exe (8191 characters, each space and
 * bracket escaped), so a path's changesets go in windows, newest first; older ones come on the next page.
 */
export const PATH_WHERE_CHARS = 2000;

/** The newest of `ids` (newest first) that fit in one `where`, a run of numbers as one range. */
export function touchedWindow(ids: readonly number[]): { window: number[]; clause: string } {
  const parts: string[] = [];
  const window: number[] = [];
  let len = 2;
  for (let i = 0; i < ids.length; ) {
    let j = i;
    while (j + 1 < ids.length && ids[j + 1] === ids[j]! - 1) j++;
    const [hi, lo] = [ids[i]!, ids[j]!];
    const part = hi === lo ? `changesetid=${hi}` : `(changesetid<=${hi} and changesetid>=${lo})`;
    if (parts.length && len + part.length + 4 > PATH_WHERE_CHARS) break;
    parts.push(part);
    len += part.length + 4;
    window.push(...ids.slice(i, j + 1));
    i = j + 1;
  }
  return { window, clause: `(${parts.join(' or ')})` };
}

/**
 * The changesets that touched a file or folder of the folder (`cm history`, a folder's lists what changed under it), newest first.
 * shortcut: only a path as it is in the folder now, never part of a name (cm can't search names).
 */
async function changesetsOfPath(cm: CmRunner, dir: string, raw: string): Promise<number[]> {
  const rel = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  // A path starting with "-" would be read as an option.
  if (!rel || rel.startsWith('-')) throw noPath(raw);
  const out = await cm(dir, ['history', rel, '--format={changesetid}']).catch(() => {
    throw noPath(raw);
  });
  const ids = [...new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number))];
  return ids.sort((a, b) => b - a);
}

const noPath = (raw: string): Error => new Error(`There’s no file or folder ${raw.trim()} here. Type its path from the project’s folder, like scripts/player.gd`);

/**
 * A page of changesets, newest first, with merge links and labels. The author filter runs on the page (cm can't match part of an owner).
 * `before` is an offset; with a path it is the changeset the next page starts below, so a path pages through all its changesets.
 */
export async function plasticLog(cm: CmRunner, at: PlasticPlace, opts: LogOptions = {}): Promise<LogPage> {
  const limit = Math.max(1, Math.min(MAX_LOG_PAGE, Math.floor(opts.limit ?? 100)));
  const skip = Math.max(0, Number.parseInt(opts.before ?? '0', 10) || 0);
  const where = await whereBranch(cm, at, opts.branch || 'all');
  const author = opts.author?.trim().toLowerCase();
  const mine = (all: CommitInfo[]): CommitInfo[] => all.slice(0, limit).filter((c) => !author || c.author.name.toLowerCase().includes(author));
  if (opts.path?.trim()) {
    const below = (await changesetsOfPath(cm, at.dir, opts.path)).filter((id) => !skip || id < skip);
    if (!below.length) return { commits: [] };
    const { window, clause: touched } = touchedWindow(below);
    const out = await cm(at.dir, ['find', 'changeset', `${where ? where.replace(/^where /, `where ${touched} and `) : `where ${touched} `}order by changesetid desc limit ${limit + 1}`, FORMAT, DATE, '--nototal']);
    const all = parseChangesets(out);
    // More of this window, or the window was all read and older changesets of the path are left.
    const next = all.length > limit ? all[limit - 1]!.hash : below.length > window.length ? String(window[window.length - 1]) : undefined;
    return { commits: await withLinks(cm, at.dir, mine(all)), ...(next ? { next } : {}) };
  }
  const out = await cm(at.dir, ['find', 'changeset', `${where}order by changesetid desc limit ${limit + 1} offset ${skip}`, FORMAT, DATE, '--nototal']);
  const all = parseChangesets(out);
  return { commits: await withLinks(cm, at.dir, mine(all)), ...(all.length > limit ? { next: String(skip + limit) } : {}) };
}

/** A label name cm takes as one argument and can't read as an option or a spec. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Label This Changeset…: `cm label create lb:<name> cs:N` (a comment given, so cm never opens PLASTICEDITOR). */
export async function plasticLabel(cm: CmRunner, dir: string, hash: string, name: string): Promise<void> {
  const label = name.trim();
  if (!/^\d{1,10}$/.test(hash)) throw new Error(`There’s no changeset ${hash.slice(0, 12)} here`);
  if (!LABEL.test(label)) throw new Error('A label name has letters, digits, dots, dashes and underscores, like v1.2 or build-42');
  await cm(dir, ['label', 'create', `lb:${label}`, `cs:${hash}`, `-c=${label}`]);
}

/** One changeset → its header; undefined when the server has no such changeset. */
async function changeset(cm: CmRunner, dir: string, hash: string): Promise<CommitInfo | undefined> {
  if (!/^\d{1,10}$/.test(hash)) throw new Error(`There’s no changeset ${hash.slice(0, 12)} here`);
  return parseChangesets(await cm(dir, ['find', 'changeset', `where changesetid=${hash}`, FORMAT, DATE, '--nototal']))[0];
}

/** `cm patch` split per file, keyed by its path ("a/x" → "x"). */
function splitPatch(patch: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of patch.split(/^(?=diff -)/m)) {
    const file = patchFileOf(part.split(/\r?\n/, 1)[0] ?? '');
    if (file) out.set(file.trim(), part);
  }
  return out;
}

/** One changeset: its comment, files (`cm diff cs:N`) with +/− and diffs (`cm patch cs:N`, binaries cut out), against its parent. */
export async function plasticCommit(cm: CmRunner, dir: string, hash: string): Promise<CommitDetail> {
  const found = await changeset(cm, dir, hash);
  if (!found) throw new Error(`There’s no changeset ${hash} here`);
  const [commit = found] = await withLinks(cm, dir, [found]);
  // Never two specs or a path for cm diff: that opens its Diff window.
  const [listed, raw] = await Promise.all([cm(dir, ['diff', `cs:${hash}`, DIFF_FORMAT]), cm(dir, ['patch', `cs:${hash}`]).then((p) => p, () => undefined)]);
  const patch = raw === undefined ? '' : withoutBinaries(raw);
  const parts = splitPatch(patch);
  let budget = MAX_DIFF_BYTES;
  // The patch couldn't be read (over CM_OUTPUT_CAP, where cm is stopped, raw binaries and all): the files still show.
  let truncated = raw === undefined;
  const files: CommitFile[] = [];
  for (const f of diffFiles(listed, patch)) {
    const file = f.path;
    const part = parts.get(file);
    const binary = part?.includes('(a binary file: not shown)') ?? false;
    const fits = part !== undefined && !binary && part.length <= MAX_FILE_DIFF_BYTES && part.length <= budget;
    if (part && !binary && !fits) truncated = true;
    if (fits) budget -= part.length;
    files.push({ path: file, ...(binary ? { added: 0, removed: 0, binary: true } : { added: f.added, removed: f.removed }), state: f.state as CommitFile['state'],...(fits ? { diff: part } : {}) });
  }
  return { commit, files, ...(commit.parents[0] ? { against: commit.parents[0] } : {}), ...(truncated ? { truncated: true } : {}) };
}

/** Branches History's picker lists at most. shortcut: a server with more lists its newest 5000; page them if one shows up. */
export const HISTORY_BRANCHES = 5000;

/** History's filter choices on Plastic: the server's branches and recent owners; no tags. */
export async function plasticFilters(cm: CmRunner, dir: string): Promise<HistoryFilters> {
  const [head, branches, owners] = await Promise.all([
    headOf(cm, dir).catch(() => undefined),
    // Every branch: the picker finds one by typing, so none is left out past the first 200 (B22-84).
    serverBranches(cm, dir, HISTORY_BRANCHES),
    cm(dir, ['find', 'changeset', `order by changesetid desc limit ${MAX_LOG_PAGE}`, '--format={owner}', '--nototal']).catch(() => ''),
  ]);
  const count = new Map<string, number>();
  for (const o of owners.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) count.set(o, (count.get(o) ?? 0) + 1);
  const authors = [...count].sort((a, b) => b[1] - a[1]).map(([name, commits]) => ({ name, email: name.includes('@') ? name : '', commits }));
  return { ...(head?.branch ? { current: head.branch } : {}), branches, remotes: [], tags: [], authors, plastic: true };
}

/** The branch changeset `hash` is on, for a task started from it; refused for a name cm can't take back. */
export async function changesetBranch(cm: CmRunner, dir: string, hash: string): Promise<string> {
  const c = await changeset(cm, dir, hash);
  const branch = c?.refs[0]?.name;
  if (!branch) throw new Error(`There’s no changeset ${hash} here`);
  if (!shareableBranch(branch)) throw new Error(branchWithSpace(branch));
  return branch;
}
