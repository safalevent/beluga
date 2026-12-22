import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type EnvOffer, type EnvSendAlways, type EnvSendAsk, type EnvSendChoice, MAX_ENV_SEND_BYTES, MAX_ENV_SEND_FILES } from '../shared/env-send.js';

export type { EnvSendAlways, EnvSendAsk, EnvSendChoice } from '../shared/env-send.js';
import { isEnvFileName, scanEnvFiles } from '../workspaces/env.js';
import { gitEnv } from '../workspaces/git.js';
import { type CmRunner, runCm } from '../workspaces/plastic.js';
import { identityAt } from '../workspaces/plastic-tasks.js';
import { projectSentAs, receivedAt, rootCommit } from '../core/sent-projects.js';
import { SentId } from '../shared/bring.js';
import { publicOrigin, repoKey } from '../shared/repo-key.js';
import { keepOutOfGit } from '../workspaces/env-private.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * A project's .env files for a worktree made on one of your computers (BLG-800). When your app makes
 * a worktree there (the door sees the call answered, door.ts) and the computer's project folder lacks
 * env files this Mac's has, you're asked with their names only: Send Once, Always for This Project,
 * or Don't Send. Sent over the same end-to-end link the app drives the computer on, and written 0600
 * into the computer's project folder (so its copyEnvFiles gives them to every new worktree) and into
 * the new worktree. Values are never logged, never in an ask, never on the phone.
 *
 * Only files env.ts calls env files go (templates skipped), and never what's refused whatever you
 * choose: keys and certificates, anything in .ssh, .aws or ~/.beluga, links (a .env pointing at a key).
 */

/** Folders whose files never leave this Mac, wherever they are in a path. */
const REFUSED_DIRS = new Set(['.ssh', '.aws', '.beluga', '.klaud', '.klaude', '.gnupg', '.kube', '.docker', '.azure', '.gcloud', '.config']);
/** Keys, certificates and credential stores by their names. */
const KEY_NAME = /^(id_[\w-]+|known_hosts|authorized_keys|credentials)$|\.(pem|key|p12|pfx|jks|keystore|crt|cer|der|gpg|asc|ppk|kdbx|age)$/i;

/** Why a project-relative path never leaves this Mac (none: it may, when it's an env file). */
export function refusedEnvPath(rel: string): string | undefined {
  if (!rel || path.isAbsolute(rel) || rel.includes('\\') || /[\x00-\x1f\x7f]/.test(rel)) return 'not a path inside the project';
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'not a path inside the project';
  if (parts.slice(0, -1).some((d) => REFUSED_DIRS.has(d))) return `keys and credentials stay on ${THIS_COMPUTER}`;
  const name = parts[parts.length - 1]!;
  if (KEY_NAME.test(name)) return `keys and certificates stay on ${THIS_COMPUTER}`;
  if (!isEnvFileName(name)) return 'only .env files are sent';
  return undefined;
}

/**
 * Why a file of this Mac (its whole path) never goes to a computer, whatever you say (a drop on a
 * chat there, BLG-854): keys and certificates, and anything in the credential folders above. None:
 * it may go (an env file only once you say so).
 */
export function refusedOnThisMac(absPath: string): string | undefined {
  const parts = absPath.split(/[\\/]/).filter(Boolean);
  if (parts.slice(0, -1).some((d) => REFUSED_DIRS.has(d))) return `keys and credentials stay on ${THIS_COMPUTER}`;
  if (KEY_NAME.test(parts.at(-1) ?? '')) return `keys and certificates stay on ${THIS_COMPUTER}`;
  return undefined;
}

/** `dir` is `top` or inside it. */
const inside = (top: string, dir: string): boolean => dir === top || dir.startsWith(top + path.sep);

/** Nothing in ~/.beluga leaves this Mac, wherever a project is. */
const belugaHome = (): string => path.join(os.homedir(), '.beluga');

/** The env files of a checkout that may be sent: what env.ts finds, less every refused path. */
export async function sendableEnvFiles(root: string): Promise<string[]> {
  return (await scanEnvFiles(root)).filter((rel) => !refusedEnvPath(rel));
}

export interface EnvFilePayload {
  readonly path: string;
  /** The file's bytes, base64. */
  readonly data: string;
}

/**
 * Read files to send, each checked again: a refused path, a link, something that isn't a plain file,
 * one too big, or one that leads outside the project is left out.
 */
export async function readForSending(root: string, files: readonly string[], home = belugaHome()): Promise<EnvFilePayload[]> {
  const top = await realpath(root);
  const beluga = await realpath(home).catch(() => home);
  const out: EnvFilePayload[] = [];
  for (const rel of files.slice(0, MAX_ENV_SEND_FILES)) {
    if (refusedEnvPath(rel)) continue;
    const file = path.join(root, rel);
    try {
      const st = await lstat(file);
      if (!st.isFile() || st.size > MAX_ENV_SEND_BYTES) continue;
      const real = await realpath(file);
      if (!inside(top, path.dirname(real)) || inside(beluga, real)) continue;
      out.push({ path: rel, data: (await readFile(file)).toString('base64') });
    } catch {
      // gone since it was listed
    }
  }
  return out;
}

/**
 * On the computer: write sent env files into each folder (its project folder, then the worktree),
 * 0600, never over a file that's there. Refused paths, and anything leading outside a folder, are
 * refused here too. → the paths written in the first folder that took them.
 */
export async function writeSentEnv(folders: readonly string[], files: readonly EnvFilePayload[]): Promise<string[]> {
  const written = new Set<string>();
  for (const dir of folders) {
    if (!existsSync(dir)) continue;
    const top = await realpath(dir);
    for (const f of files.slice(0, MAX_ENV_SEND_FILES)) {
      if (refusedEnvPath(f.path)) continue;
      const bytes = Buffer.from(f.data, 'base64');
      if (bytes.length > MAX_ENV_SEND_BYTES) continue;
      const target = path.join(top, f.path);
      // A folder on the way that's a link out of the project: nothing is made or written there.
      if (!inside(top, await realpath(await nearestThere(path.dirname(target))))) continue;
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      if (!inside(top, await realpath(path.dirname(target)))) continue;
      // 'wx': never over a file (or a link) that's there.
      const handle = await open(target, 'wx', 0o600).catch(() => undefined);
      if (!handle) continue;
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      await chmod(target, 0o600);
      written.add(f.path);
    }
  }
  return [...written].sort();
}

/** The nearest folder of `dir`'s that exists (itself, or a parent). */
async function nearestThere(dir: string): Promise<string> {
  let at = dir;
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/** "git@github.com:o/r.git", "https://github.com/o/r" → "github.com/o/r", to match a project across computers. */
export function sameRepoKey(url: string): string {
  if (url.trim().startsWith('plastic:')) return repoKey(url)!;
  return url
    .trim()
    .replace(/\.git\/?$/, '')
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/^([^/:]+):(?!\d)/, '$1/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/** A project's origin URL, or a Plastic project's identity (none: no git, or no origin). */
export async function originOf(root: string, cm: CmRunner = runCm): Promise<string | undefined> {
  const plastic = await identityAt(cm, root);
  if (plastic) return plastic;
  return new Promise((resolve) => {
    const child = execFile('git', ['config', '--get', 'remote.origin.url'], { windowsHide: true, cwd: root, env: { ...process.env, ...gitEnv(root) }, timeout: 5_000, encoding: 'utf8' }, (err, out) => resolve(err ? undefined : out.trim() || undefined));
    child.stdin?.end();
  });
}

/** What a computer says about the project of a worktree just made there: names only. */
export interface EnvHere {
  /** `sent`: it came from a member's own computer, so that computer knows it again with no remote. */
  readonly project: { readonly name: string; readonly remote?: string; readonly sent?: SentId };
  readonly files: readonly string[];
}

interface LocalProject {
  readonly id: string;
  readonly name: string;
  readonly root: string;
}

export interface EnvSendDeps {
  /** Where Always for This Project is kept (~/.beluga/env-send.json). */
  readonly file: string;
  readonly projects: () => readonly LocalProject[];
  readonly machineName: (id: string) => string;
  /** A call on the computer over its link (door.ts). */
  readonly call: (machineId: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  /** The asks now, for the app's screens (never the phone's). */
  readonly publish: (asks: readonly EnvSendAsk[]) => void;
  readonly origin?: (root: string) => Promise<string | undefined>;
  /** Names and counts only: a value never reaches it. */
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  /** A device of yours with the app that keeps the same .env files (BLG-1418): sent with no ask. */
  readonly auto?: (machineId: string) => boolean;
  /** A factory: its other members can read what is sent, so the ask says so and its Always is its own. Undefined: not a computer known here, so nothing goes. */
  readonly shared?: (machineId: string) => boolean | undefined;
}

const NOTHING: EnvOffer = { state: 'none', sent: [], missing: [] };
/** How many settled offers are kept for a factory that asks how one went. */
const KEPT_OFFERS = 200;
/** The most worktrees one call takes (ipc/machine-api.ts machines.env.receive). */
const RECEIVE_AT_ONCE = 16;
const MAX_REMOTE = 500;

export class EnvSend {
  private asks: EnvSendAsk[] = [];
  /** How each worktree's offer went, by computer and worktree. */
  private readonly settled = new Map<string, EnvOffer>();
  private readonly waiting = new Map<string, { readonly end: Promise<EnvOffer>; readonly tell: (o: EnvOffer) => void }>();

  constructor(private readonly deps: EnvSendDeps) {}

  /** A worktree was made on a computer: send, ask, or nothing to do. */
  async offer(machineId: string, workspaceId: string): Promise<'none' | 'asked' | 'sent'> {
    const { state } = await this.offerNow(machineId, workspaceId);
    return state === 'done' ? 'sent' : state;
  }

  /** The same, with the files' names: a factory asks before it starts an agent (factory/env-waits.ts). */
  async offerNow(machineId: string, workspaceId: string): Promise<EnvOffer> {
    // What that computer is, before anything it says is waited for.
    const shared = this.deps.shared ? this.deps.shared(machineId) : false;
    if (shared === undefined) return NOTHING;
    const here = (await this.deps.call(machineId, 'machines.env.here', [workspaceId])) as EnvHere | undefined;
    if (!here?.project || (here.project.remote?.length ?? 0) > MAX_REMOTE) return NOTHING;
    const local = await this.localProject(here.project, shared);
    if (!local) return NOTHING;
    const theirs = new Set(here.files);
    const files = (await sendableEnvFiles(local.root)).filter((f) => !theirs.has(f));
    if (!files.length) return NOTHING;
    const always = this.always().some((a) => a.root === local.root && a.factory?.id === (shared ? machineId : undefined));
    if (always || (!shared && this.deps.auto?.(machineId))) {
      const sent = await this.send(machineId, [workspaceId], local.root, files);
      return this.settle(machineId, workspaceId, files, sent);
    }
    const same = this.asks.find((a) => a.machineId === machineId && a.projectId === local.id);
    // More files than you were shown is another ask: a click on the old one sends nothing.
    const grew = same && files.some((f) => !same.files.includes(f));
    const ask: EnvSendAsk = same
      ? { ...same, ...(grew ? { id: randomUUID() } : {}), workspaceIds: [...new Set([...same.workspaceIds, workspaceId])], files: [...new Set([...same.files, ...files])].sort() }
      : { id: randomUUID(), machineId, machineName: this.deps.machineName(machineId), workspaceIds: [workspaceId], projectId: local.id, projectName: local.name, files, ...(shared ? { shared: true as const } : {}), at: (this.deps.now ?? Date.now)() };
    this.asks = [...this.asks.filter((a) => a !== same), ask];
    this.settled.delete(`${machineId} ${workspaceId}`);
    this.deps.publish(this.asks);
    return { state: 'asked', sent: [], missing: files };
  }

  /** How a worktree's offer went, once it's answered. */
  answered(machineId: string, workspaceId: string): Promise<EnvOffer> {
    const key = `${machineId} ${workspaceId}`;
    const done = this.settled.get(key);
    if (done) return Promise.resolve(done);
    if (!this.asks.some((a) => a.machineId === machineId && a.workspaceIds.includes(workspaceId))) return Promise.resolve(NOTHING);
    const now = this.waiting.get(key);
    if (now) return now.end;
    let tell!: (o: EnvOffer) => void;
    const end = new Promise<EnvOffer>((resolve) => (tell = resolve));
    this.waiting.set(key, { end, tell });
    return end;
  }

  private settle(machineId: string, workspaceId: string, files: readonly string[], sent: readonly string[]): EnvOffer {
    const key = `${machineId} ${workspaceId}`;
    const offer: EnvOffer = { state: 'done', sent, missing: files.filter((f) => !sent.includes(f)) };
    this.settled.set(key, offer);
    if (this.settled.size > KEPT_OFFERS) this.settled.delete(this.settled.keys().next().value!);
    this.waiting.get(key)?.tell(offer);
    this.waiting.delete(key);
    return offer;
  }

  /** Your answer to an ask → the files sent (none for Don't Send). */
  async decide(askId: string, choice: EnvSendChoice): Promise<{ sent: string[] }> {
    const ask = this.asks.find((a) => a.id === askId);
    if (!ask) throw new Error('That ask was already answered');
    this.asks = this.asks.filter((a) => a !== ask);
    this.deps.publish(this.asks);
    let sent: string[] = [];
    try {
      sent = await this.act(ask, choice);
      return { sent };
    } finally {
      // Not sent, whatever the reason: a factory waiting on it goes on, and says which are missing.
      for (const id of ask.workspaceIds) this.settle(ask.machineId, id, ask.files, sent);
    }
  }

  private async act(ask: EnvSendAsk, choice: EnvSendChoice): Promise<string[]> {
    if (choice === 'never') return [];
    const local = this.deps.projects().find((p) => p.id === ask.projectId);
    if (!local) throw new Error(`${ask.projectName} is no longer a project here`);
    const factory = ask.shared ? { id: ask.machineId, name: ask.machineName } : undefined;
    if (choice === 'always') this.keep([...this.always().filter((a) => a.root !== local.root || a.factory?.id !== factory?.id), { root: local.root, name: local.name, at: (this.deps.now ?? Date.now)(), ...(factory ? { factory } : {}) }]);
    return this.send(ask.machineId, ask.workspaceIds, local.root, ask.files);
  }

  list(): readonly EnvSendAsk[] {
    return this.asks;
  }

  /** The projects set to Always for This Project. */
  always(): EnvSendAlways[] {
    try {
      const raw = JSON.parse(readFileSync(this.deps.file, 'utf8')) as { always?: EnvSendAlways[] };
      return Array.isArray(raw.always) ? raw.always.filter((a) => typeof a?.root === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Take Always back for a project: asked again next time. */
  forget(root: string, factory?: string): EnvSendAlways[] {
    this.keep(this.always().filter((a) => a.root !== root || a.factory?.id !== factory));
    return this.always();
  }

  private keep(always: readonly EnvSendAlways[]): void {
    writeFileSync(this.deps.file, `${JSON.stringify({ always }, null, 2)}\n`, { mode: 0o600 });
  }

  private async send(machineId: string, workspaceIds: readonly string[], root: string, files: readonly string[]): Promise<string[]> {
    const payload = await readForSending(root, files);
    if (!payload.length) return [];
    const said = new Set<unknown>();
    for (let i = 0; i < workspaceIds.length; i += RECEIVE_AT_ONCE) {
      const res = (await this.deps.call(machineId, 'machines.env.receive', [workspaceIds.slice(i, i + RECEIVE_AT_ONCE), payload])) as { written?: unknown } | undefined;
      for (const f of Array.isArray(res?.written) ? res.written : []) said.add(f);
    }
    // Only names that were sent, whatever that computer answers.
    const written = payload.map((f) => f.path).filter((f) => said.has(f));
    this.deps.log?.(`env-send: ${written.length} env file(s) written on ${this.deps.machineName(machineId)}: ${written.join(', ')}`);
    return written;
  }

  /** This computer's project for theirs: the one it was sent as, the same origin, else (neither has one) the same name. */
  private async localProject(theirs: EnvHere['project'], shared: boolean): Promise<LocalProject | undefined> {
    const projects = this.deps.projects();
    const origin = this.deps.origin ?? originOf;
    if (theirs.sent) {
      const sent = SentId.safeParse(theirs.sent);
      const found = sent.success ? await projectSentAs(projects, sent.data, theirs.name) : undefined;
      // Its folder may hold another project by now: the history must be the one that was sent.
      const mine = found && (await rootCommit(found.root).catch(() => undefined)) === sent.data?.root ? found : undefined;
      // Sent by someone else: its name alone says nothing.
      if (mine || !theirs.remote) return mine;
    }
    if (theirs.remote) {
      const key = sameRepoKey(theirs.remote);
      const same: LocalProject[] = [];
      const plastic: string[] = [];
      for (const p of projects) {
        const mine = await origin(p.root);
        if (mine && sameRepoKey(mine) === key) same.push(p);
        else if (mine?.startsWith('plastic:')) plastic.push(mine);
      }
      // Both sides' words, so a Plastic server named two ways can be found and fixed.
      if (!same.length && plastic.length) this.deps.log?.(`env-send: no project here for ${theirs.remote}; Plastic projects here: ${plastic.join(', ')}`);
      return same.find((p) => p.name.toLowerCase() === theirs.name.toLowerCase()) ?? same[0];
    }
    // On a factory a name says nothing: another member may have a project called that.
    if (shared) return undefined;
    for (const p of projects) if (p.name.toLowerCase() === theirs.name.toLowerCase() && !(await origin(p.root))) return p;
    return undefined;
  }
}

/** Which EnvSend serves a session (the app's daemon), so the API reaches it. */
const all = new WeakMap<object, EnvSend>();
export const attachEnvSend = (session: object, envSend: EnvSend): void => void all.set(session, envSend);
export function needEnvSend(session: object): EnvSend {
  const it = all.get(session);
  if (!it) throw new Error('Sending env files to your computers needs the Beluga daemon running.');
  return it;
}

interface Projects {
  readonly projects: readonly { readonly name: string; readonly root: string; readonly workspaces: readonly { readonly id: string; readonly path: string }[] }[];
}

/** On the computer: the project of a worktree made here, and the env files its folder has (names only). */
export async function envHere(state: Projects, workspaceId: string): Promise<EnvHere | undefined> {
  const project = state.projects.find((p) => p.workspaces.some((w) => w.id === workspaceId));
  if (!project) return undefined;
  const remote = await originOf(project.root);
  return { project: { name: project.name, ...(remote ? { remote } : {}) }, files: await scanEnvFiles(project.root) };
}

/** On the computer: env files your app sent, into each worktree's project folder and the worktree itself. */
export async function receiveEnv(state: Projects, workspaceIds: readonly string[], files: readonly EnvFilePayload[]): Promise<{ written: string[] }> {
  const folders: string[] = [];
  for (const id of workspaceIds) {
    const project = state.projects.find((p) => p.workspaces.some((w) => w.id === id));
    const ws = project?.workspaces.find((w) => w.id === id);
    if (!project || !ws) continue;
    for (const dir of [project.root, ws.path]) if (!folders.includes(dir)) folders.push(dir);
  }
  if (!folders.length) throw new Error('That worktree is gone from this computer');
  return { written: await writeSentEnv(folders, files) };
}

/** What a factory needs to take a member's files: whose a worktree is, and to note them as that member's. */
export interface MemberEnv {
  readonly peer: string;
  readonly ownerOf: (workspaceId: string) => string | undefined;
  readonly note: (workspaceId: string, files: readonly string[]) => void;
}

const NOT_YOUR_WORKTREE = 'Env files go only to your own worktree on a factory.';

interface MemberState {
  readonly projects: readonly { readonly name: string; readonly root: string; readonly workspaces: readonly { readonly id: string; readonly path: string; readonly kind: string; readonly archived?: boolean; readonly external?: boolean; readonly plasticTask?: unknown }[] }[];
}

/** The member's own worktree `id` here, or why not: never a main folder, a chat's folder or another member's. */
function ownWorktree(state: MemberState, id: string, member: Pick<MemberEnv, 'peer' | 'ownerOf'>): { readonly project: MemberState['projects'][number]; readonly path: string } {
  const project = state.projects.find((p) => p.workspaces.some((w) => w.id === id));
  const ws = project?.workspaces.find((w) => w.id === id);
  // A Plastic task: its next check-in could take a file Plastic doesn't ignore.
  if (!project || !ws || ws.kind !== 'worktree' || ws.archived || ws.external || ws.plasticTask || member.ownerOf(id) !== member.peer) throw new Error(NOT_YOUR_WORKTREE);
  return { project, path: ws.path };
}

/** On a factory, to a member's app: their worktree's project, and the env files the worktree itself has (names only). */
export async function envHereFor(state: MemberState, workspaceId: string, member: Pick<MemberEnv, 'peer' | 'ownerOf'>): Promise<EnvHere> {
  const { project, path: dir } = ownWorktree(state, workspaceId, member);
  const origin = await originOf(project.root);
  const remote = origin?.startsWith('plastic:') ? origin : origin && publicOrigin(origin);
  const sent = receivedAt(project.root)?.project;
  return { project: { name: project.name, ...(remote ? { remote } : {}), ...(sent ? { sent } : {}) }, files: await scanEnvFiles(dir) };
}

/**
 * On a factory: a member's env files, into their own worktrees only. Never the project's folder:
 * every member's next worktrees are made from it. Each is kept out of git first (one git would still
 * commit is left out), and noted as sent, so Beluga never puts its keys in the project's folder.
 */
export async function receiveEnvFor(state: MemberState, workspaceIds: readonly string[], files: readonly EnvFilePayload[], member: MemberEnv): Promise<{ written: string[] }> {
  const worktrees = [...new Set(workspaceIds)].map((id) => ({ id, path: ownWorktree(state, id, member).path }));
  const ok = files.filter((f) => !refusedEnvPath(f.path));
  const written = new Set<string>();
  for (const w of worktrees) {
    const safe = new Set(await keepOutOfGit(w.path, ok.filter((f) => !existsSync(path.join(w.path, f.path))).map((f) => f.path)));
    if (!safe.size) continue;
    member.note(w.id, [...safe]);
    for (const rel of await writeSentEnv([w.path], ok.filter((f) => safe.has(f.path)))) written.add(rel);
  }
  return { written: [...written].sort() };
}
