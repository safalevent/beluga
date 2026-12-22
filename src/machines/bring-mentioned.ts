import type { BringCourier } from './bring-courier.js';
import { type BringProject, MAX_BRING, MAX_ON, projectsTagged } from '../shared/bring.js';
import { publicOrigin } from '../shared/repo-key.js';
import { git } from '../workspaces/git.js';

/**
 * The sender's side of an @mentioned project in a factory chat: this computer knows the project, the
 * factory may not, so the message goes with its git address (door.ts). Only a project the words tag
 * is ever said, and only its address, how much work isn't pushed, and an offer to send it.
 */

const GIT_MS = 5_000;
/** The counts are a courtesy: a huge repository's message doesn't wait long for them. */
const COUNT_MS = 2_000;

interface Mentionable {
  readonly name: string;
  readonly root: string;
  readonly plastic?: { readonly native?: boolean };
}

export interface MentionedDeps {
  readonly projects: () => ReadonlyArray<Mentionable>;
  /** Friends' tags without the @: "@mia" is Mia, even with a project called mia. */
  readonly friends: () => readonly string[];
  /** An offer to send this one from here, should the factory not get it by itself (bring-courier.ts). */
  readonly offer?: BringCourier['offer'];
}

/** An address the factory may clone: https or ssh, with no password in it (ssh keeps its user). */
function sendable(origin: string): string | undefined {
  if (/^ssh:\/\//i.test(origin)) {
    try {
      const url = new URL(origin);
      url.password = '';
      return url.toString();
    } catch {
      return undefined;
    }
  }
  const clean = publicOrigin(origin);
  return clean && !/^(?:http|git):\/\//i.test(clean) ? clean : undefined;
}

const readOf = async <T>(work: Promise<string>, read: (out: string) => T): Promise<T | undefined> => {
  try {
    return read(await work);
  } catch {
    return undefined;
  }
};

/** A branch's own commits, and origin's commits they stand on (`rev-list --boundary` marks those with a dash). */
function ownCommits(out: string): { readonly unpushed: number; readonly on: readonly string[] } {
  const lines = out.split('\n').filter(Boolean);
  const on = lines.filter((l) => l.startsWith('-')).map((l) => l.slice(1));
  return { unpushed: lines.length - on.length, on: on.slice(0, MAX_ON) };
}

async function describe(p: Mentionable, offer: MentionedDeps['offer']): Promise<BringProject> {
  const [origin, changed, commits, own] = await Promise.all([
    git(p.root, ['remote', 'get-url', 'origin'], GIT_MS).then((o) => sendable(o.trim()), () => undefined),
    readOf(git(p.root, ['status', '--porcelain'], COUNT_MS), (o) => o.split('\n').filter(Boolean).length),
    readOf(git(p.root, ['rev-list', '--boundary', 'HEAD', '--not', '--remotes=origin'], COUNT_MS), ownCommits),
    offer?.(p.root, Boolean(p.plastic?.native)).catch(() => undefined),
  ]);
  const unpushed = commits?.unpushed;
  const offered = own && 'offer' in own ? own.offer : undefined;
  // Nothing to push: its changes stand on the last commit itself.
  const on = origin && offered && commits && (changed || unpushed) ? (unpushed ? commits.on : [offered.tip]) : undefined;
  return { name: p.name, ...(origin ? { origin } : {}), ...(changed ? { changed } : {}), ...(unpushed ? { unpushed } : {}), ...(on ? { on: [...on] } : {}), ...own };
}

/** The projects here that `text` tags. */
export function taggedHere(text: string, deps: MentionedDeps): Mentionable[] {
  const here = deps.projects().filter((p) => p.root);
  return projectsTagged(text, here.map((p) => p.name), deps.friends()).slice(0, MAX_BRING).map((name) => here.find((p) => p.name === name)!);
}

/** The projects here that `text` tags, ready to go with it; undefined: it tags none. */
export function mentionedProjects(text: string, deps: MentionedDeps): Promise<BringProject[]> | undefined {
  const tagged = taggedHere(text, deps);
  return tagged.length ? Promise.all(tagged.map((p) => describe(p, deps.offer))) : undefined;
}
