import type { Bringing } from '../core/bring.js';
import type { BringProject } from '../shared/bring.js';
import type { SentHere, Sendable } from './bring-land.js';
import type { LocalHere } from './bring-local.js';
import { NO_BRANCH, mb } from './bring-pack.js';
import type { ReadyRun } from './ready-model.js';

/**
 * The factory's side of an @mentioned project (shared/bring.ts): the project is found here by its
 * git address, whatever it's called here, or got ready with the same run Get Ready uses (ready.ts:
 * the asking member's GitHub token, the tools, the setup). One it can't clone comes from the sender's
 * own computer over the link (bring-land.ts), then gets the same tools and setup. Of one it can,
 * the sender's computer sends what origin lacks (bring-local.ts). The agent is then told which project it
 * is, so it never asks where it is.
 */

const POLL_MS = 300;

interface HereProject {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly base?: string;
}

export interface BringDeps {
  readonly computer: () => string;
  readonly projects: () => readonly HereProject[];
  readonly ready: {
    /** The project here with this git address. */
    here(origin: string): Promise<{ readonly id: string } | undefined>;
    start(origin: string): ReadyRun;
    /** One that's here already, from its tools and setup on. */
    startHere(project: HereProject): ReadyRun;
    status(id: string): ReadyRun | undefined;
  };
  /** One the sender's computer sends itself (bring-land.ts). */
  readonly sent: {
    /** They sent it before, and it's still here. */
    before(p: Sendable): boolean;
    get(p: Sendable, say: (doing: string) => void, signal?: AbortSignal): Promise<SentHere>;
    /** Nothing (more) is needed from the sender's computer for this offer. */
    over(offer: string): void;
  };
  /** What origin lacks of it, from the sender's computer (bring-local.ts), as where this conversation starts. */
  readonly local: {
    get(p: Sendable, project: HereProject, channel: string, say: (doing: string) => void, signal?: AbortSignal): Promise<LocalHere>;
    /** This conversation's own worktree of it put there, when nothing was done in it yet → whether it was. */
    move(project: HereProject, channel: string): Promise<boolean>;
    /** This conversation starts at the project's base again. */
    drop(project: HereProject, channel: string): Promise<void>;
  };
  /** The short commit `ref` is at in a project here. */
  readonly commit: (root: string, ref: string) => Promise<string | undefined>;
  /** The projects this conversation already works in (its own, and its worktrees'). */
  readonly worksIn: (channel: string) => ReadonlySet<string>;
  /** A line in the chat. */
  readonly tell: (channel: string, text: string) => void;
  /** Lines said already (one per chat and state of the project). */
  readonly said: Set<string>;
  readonly pollMs?: number;
}

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

/** "3 changed files and 1 commit" the sender's computer has and origin doesn't. */
function unsent(p: BringProject): string | undefined {
  const parts = [...(p.changed ? [many(p.changed, 'changed file', 'changed files')] : []), ...(p.unpushed ? [many(p.unpushed, 'commit', 'commits')] : [])];
  return parts.length ? parts.join(' and ') : undefined;
}

const doing = (run: ReadyRun, name: string): string => {
  const step = run.steps.find((s) => s.state === 'active')?.id;
  return step === 'clone' ? `Cloning ${name}` : step === 'tools' ? `Checking the tools ${name} needs` : step === 'setup' ? `Working out ${name}’s setup` : `Getting ${name} ready`;
};

/** Why it couldn't be got ready, with the one thing to do about it. */
function trouble(run: ReadyRun, name: string, computer: string): Error {
  const failed = run.steps.find((s) => s.state === 'failed');
  const why = (failed?.error ?? 'it stopped before it was done').replace(/[.\s]+$/, '');
  return new Error(`${name} couldn’t be brought to ${computer}: ${why}. Then send your message again.`);
}

/** Follow a run until the project is ready (or its setup goes on in the background). */
async function finished(first: ReadyRun, name: string, deps: BringDeps, say: (doing: string) => void, signal?: AbortSignal): Promise<ReadyRun> {
  let run = first;
  while (run.state === 'running') {
    if (signal?.aborted) throw new Error('Stopped');
    say(doing(run, name));
    await new Promise((r) => setTimeout(r, deps.pollMs ?? POLL_MS));
    const next = deps.ready.status(run.id);
    if (!next) throw new Error(`${deps.computer()} stopped getting ${name} ready. Send your message again.`);
    run = next;
  }
  return run;
}

const plainWhy = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!.replace(/[.\s]+$/, '');

/** It can't be cloned and the sender's computer can't send it: why, and what to do. */
function noWay(p: BringProject, computer: string): Error {
  const again = 'then send your message again.';
  if (p.cannot === 'empty') return new Error(`${p.name} has no commit yet, so there is nothing to send to ${computer}. Commit something in it, ${again}`);
  if (p.cannot === 'plastic') return new Error(`${p.name} is a Plastic project, and those can’t go to ${computer} from a message yet. Get it ready there first, ${again}`);
  if (p.cannot === 'shallow') return new Error(`${p.name} has only part of its history on your computer (a shallow clone), so it can’t be sent to ${computer}. Run git fetch --unshallow in it, ${again}`);
  return new Error(`${p.name} has no git remote that ${computer} can clone. Update Beluga on your computer so it can send the project itself, or push it to a remote (GitHub, for example), ${again}`);
}

/** The chat's line about a project that came from the sender's computer. */
function sentLine(p: BringProject, got: SentHere, name: string, computer: string, version: string, refused: string | undefined): string {
  const s = (n: number, one: string, more: string): string => many(n, one, more);
  return [
    got.fresh ? `Got ${name} onto ${computer} from your computer (${mb(got.bytes)}), at ${version}.` : got.stale ? `${name} is on ${computer} from before, at ${version}. What’s new couldn’t come: ${got.stale}.` : `${name} on ${computer} has what’s new from your computer (${mb(got.bytes)}), at ${version}.`,
    ...(refused ? [`${refused}, so your computer sent it.`] : []),
    ...(got.work ? [`${s(got.work.changed, 'changed file', 'changed files')} you didn’t commit came too, on the branch ${got.work.branch}.`] : []),
    ...(got.workLeft ? ['Your changes not committed stayed on your computer: they are too big to send.'] : []),
    ...(got.secrets ? [`${s(got.secrets, 'changed file that holds secrets', 'changed files that hold secrets')} stayed on your computer.`] : []),
    ...(got.kept.length ? [`${got.kept.slice(0, 5).join(', ')}${got.kept.length > 5 ? ` and ${got.kept.length - 5} more` : ''} ${got.kept.length === 1 ? 'has' : 'have'} other work here, or ${got.kept.length === 1 ? 'is' : 'are'} in use, so ${got.kept.length === 1 ? 'it was' : 'they were'} not updated.`] : []),
    ...(got.fresh ? ['It has no git remote here. To take work back, use Continue On in the chat’s menu.'] : []),
  ].join(' ');
}

/** What its agent is told about one that came from the sender's computer. */
function sentNote(got: SentHere, base: string): string[] {
  return [
    'It came straight from the user’s own computer and has no git remote here: don’t push, fetch or open a pull request. Commit your work on your branch; the user takes it back to their computer with Continue On in this chat’s menu.',
    ...(got.branch && got.branch !== base ? [`On their computer it is on the branch ${got.branch}, which is here too.`] : []),
    ...(got.work ? [`Their changes not committed are the commit ${got.work.commit}, on the branch ${got.work.branch}. If the work needs them, run git cherry-pick --no-commit ${got.work.commit} in your worktree first, and say that you did.`] : []),
    ...(got.stale ? [`It may be older than theirs: what’s new couldn’t come (${got.stale}).`] : []),
    ...(got.kept.length ? [`Not brought up to date with theirs: ${got.kept.slice(0, 20).join(', ')}.`] : []),
  ];
}

/** The sender's own version of a project that is here: what came, or why it didn't. */
type Local = { readonly got: LocalHere; readonly at: string; readonly moved: boolean } | { readonly why: string };

async function bringLocal(p: BringProject, at: HereProject, deps: BringDeps, channel: string, say: (doing: string) => void, signal?: AbortSignal): Promise<Local | undefined> {
  if (!channel.startsWith('ws:')) return undefined;
  if (!p.offer || !p.on) {
    await deps.local.drop(at, channel);
    return undefined;
  }
  try {
    const got = await deps.local.get({ ...p, offer: p.offer }, at, channel, say, signal);
    const moved = (got.unpushed > 0 || got.work !== undefined) && (await deps.local.move(at, channel));
    return { got, at: (await deps.commit(at.root, got.tip)) ?? got.tip.slice(0, 9), moved };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { why: plainWhy(err) };
  }
}

/** "2 commits not pushed and 3 changed files not committed": what came of theirs. */
const cameWith = (got: LocalHere): string => [...(got.unpushed ? [`${many(got.unpushed, 'commit', 'commits')} not pushed`] : []), ...(got.changed ? [`${many(got.changed, 'changed file', 'changed files')} not committed`] : [])].join(' and ');

/** "main at abc1234"; a main folder on no branch: "commit abc1234". */
const versionOf = (got: LocalHere, at: string): string => (got.branch === NO_BRANCH ? `commit ${at}` : `${got.branch} at ${at}`);

/** The chat's words on which version the work starts from. */
function localLine(local: { readonly got: LocalHere; readonly at: string; readonly moved: boolean }, version: string, working: boolean): string {
  const { got } = local;
  const came = cameWith(got);
  return [
    !came
      ? `Work on it starts from ${version}.`
      : working && !local.moved
        ? `Your computer’s version came too: ${versionOf(got, local.at)}, with ${came}. This chat’s worktree is in use, so it stays as it is, and its agent knows where your version is.`
        : `Work on it starts from your computer’s version: ${versionOf(got, local.at)}, with ${came}.`,
    ...(got.workLeft ? ['Your changes not committed stayed on your computer: they are too big to send.'] : []),
    ...(got.secrets ? [`${many(got.secrets, 'changed file that holds secrets', 'changed files that hold secrets')} stayed on your computer.`] : []),
  ].join(' ');
}

/** What its agent is told about the sender's own version. */
function localNote(local: { readonly got: LocalHere; readonly at: string; readonly moved: boolean }, working: boolean): string[] {
  const { got } = local;
  const came = cameWith(got);
  if (!came) return [];
  const where = `The user’s own version of it came from their computer: ${versionOf(got, local.at)}, with ${came}.`;
  const keep = 'That is the user’s work: build on it, never throw it away, and say in your answer that your branch has it.';
  if (local.moved) return [where, `This conversation’s worktree is at that version now${got.work ? ', with the changes in it, not committed' : ''}. ${keep}`];
  const pick = `git merge ${got.tip}${got.work ? `, then git cherry-pick --no-commit ${got.work}` : ''}`;
  if (working) return [where, `This conversation’s worktree was not changed. If the work needs that version and your worktree doesn’t have it yet, commit your own work there first, then run ${pick}, and say that you did.`];
  return [where, `The project’s main folder does not have it; read a file of it with git show ${got.work ?? got.tip}:<path>. The worktree that work_in_project makes starts from it by itself${got.work ? ', with the changes in it, not committed' : ''}. ${keep} A thread doesn’t start from it: there, run ${pick} first.`];
}

async function bringOne(p: BringProject, deps: BringDeps, channel: string, say: (doing: string) => void, signal?: AbortSignal): Promise<string> {
  const computer = deps.computer();
  const byId = (id: string | undefined): HereProject | undefined => deps.projects().find((x) => x.id === id);
  const offered = p.offer ? { ...p, offer: p.offer } : undefined;
  let run: ReadyRun | undefined;
  let got: SentHere | undefined;
  let refused: string | undefined;
  // By its address, else as the one they sent before. An older Beluga there says neither: its name is the best there is.
  let at = p.origin ? byId((await deps.ready.here(p.origin))?.id) : p.offer || p.cannot ? undefined : deps.projects().find((x) => x.root && x.name.toLowerCase() === p.name.toLowerCase());
  if (!at) {
    if (p.origin && !(offered && deps.sent.before(offered))) {
      run = await finished(deps.ready.start(p.origin), p.name, deps, say, signal);
      if (run.state === 'failed') {
        const failed = run.steps.find((s) => s.state === 'failed');
        if (!offered || failed?.id !== 'clone') throw trouble(run, p.name, computer);
        refused = (failed.error ?? `${computer} couldn’t clone it`).replace(/[.\s]+$/, '');
      }
    }
    if (!run || refused) {
      if (!offered) throw noWay(p, computer);
      try {
        got = await deps.sent.get(offered, say, signal);
      } catch (err) {
        throw new Error(`${p.name} couldn’t be brought to ${computer}: ${refused ? `${refused}. Sending it from your computer didn’t work either: ` : ''}${plainWhy(err)}. Send your message again.`);
      }
      at = byId(got.projectId);
      run = got.fresh && at ? await finished(deps.ready.startHere(at), p.name, deps, say, signal) : undefined;
      if (run?.state === 'failed') throw trouble(run, p.name, computer);
    }
    // Asking about tools: the project is here all the same, and its agent hears what's missing.
    at ??= byId(run?.projectId);
    if (!at) throw new Error(`${computer} got ${p.name}, but it isn’t in its projects. Send your message again.`);
  }
  const base = at.base || 'HEAD';
  const commit = await deps.commit(at.root, base);
  const version = `${base}${commit ? ` (${commit})` : ''}`;
  const working = deps.worksIn(channel).has(at.id);
  const local = got ? undefined : await bringLocal(p, at, deps, channel, say, signal);
  const theirs = local && 'got' in local ? local : undefined;
  const left = got || theirs ? undefined : unsent(p);
  const why = local && 'why' in local ? local.why : undefined;
  const line = got
    ? sentLine(p, got, at.name, computer, version, refused)
    : theirs
      ? `${run ? `Got ${at.name} onto ${computer}` : `${at.name} is on ${computer}`}. ${localLine(theirs, version, working)}`
      : `${run ? `Got ${at.name} onto ${computer}` : `${at.name} is on ${computer}`}, at ${version}.${why ? ` Your work on it couldn’t come (${why}), so work starts from ${version}, without ${left ?? 'it'}. Push it, or fix that and send your message again.` : left ? ` It doesn’t have ${left} that ${p.name} has where you sent this from: push them to work on them here.` : ''}`;
  const news = got ? got.fresh || got.bytes > 0 || got.stale : run || left || theirs;
  const key = got || theirs || why ? `${channel} ${at.id} ${line}` : `${channel} ${at.id} ${left ?? ''}`;
  if (news && !deps.said.has(key)) {
    deps.said.add(key);
    deps.tell(channel, line);
  }
  return [
    `@${p.name} is the project "${at.name}" here, in ${at.root}, at ${version}.`,
    ...(got ? sentNote(got, base) : []),
    ...(theirs ? localNote(theirs, working) : []),
    ...(left ? [`The user has ${left} of it elsewhere that aren’t pushed, so they aren’t here.`] : []),
    ...(run?.missing?.length ? [`Not installed here, and it asks for: ${run.missing.map((m) => m.words).join(', ')}.`] : []),
    ...(working ? ['This conversation works in it already.'] : [`To change its files, call mcp__beluga__work_in_project with project "${at.name}" and go on in this chat (without that tool: a thread in "${at.name}").`]),
  ].join(' ');
}

/** What a message's send waits for here. */
export function bringHere(projects: readonly BringProject[], deps: BringDeps): Bringing {
  return {
    names: projects.map((p) => p.name),
    get: async (say, channel, signal) => {
      const got = await Promise.all(projects.map((p) => bringOne(p, deps, channel, say, signal).finally(() => p.offer && deps.sent.over(p.offer.id))));
      return `[Beluga: ${got.join(' ')} Don’t ask where it is, and don’t ask the user to share it.]`;
    },
  };
}
