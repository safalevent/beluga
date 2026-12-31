import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { type FsEntry, MAX_FILE_BYTES, type ShareInfo } from '../protocol.js';
import { windowsFileName } from '../shared/os-path.js';
import { MAX_RANGE, type TextRange, textEnd } from '../shared/text-range.js';
import { belugaEnv } from './beluga-env.js';
import type { SecretKind } from './gateway/model.js';
import { inChatScratch, namesScratch } from './plain-chat-files.js';
import { SENTINEL_CHAT_WORK_DIR } from './sentinel/chat-folder.js';

export interface ShareConfig {
  readonly name: string;
  readonly root: string;
  readonly writable: boolean;
  /** Not advertised to the room; only you and `allowed` peers can open it (e.g. a workspace). */
  readonly private?: boolean;
  readonly allowed?: readonly string[];
  /** A chat that works in a worktree: that worktree's folder. Others get its Scratch, and only that, in place of the chat's own (BLG-1969). */
  readonly scratch?: string;
  /** A synced folder (BLG-1313): the people who see it may also add, change and remove its files. */
  readonly sync?: boolean;
}

/** Credential stores: never served to peers and never readable by an agent without asking. */
const SECRET_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.gcloud']);
const SECRET_FILE = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)$/i,
  /^\.(npmrc|netrc|pypirc|git-credentials|pgpass)$/i,
  /^\.?credentials(\.json)?$/i,
  /^\.(zsh|bash|sh|python|node_repl|psql|mysql|lesshst)_?history$/i,
];
/** Credential folders deeper in a path (e.g. the GitHub CLI's token, the macOS keychains). */
const SECRET_PATHS = [/(^|[\\/])\.config[\\/](gh|hub|gcloud|op|1password|doctl)([\\/]|$)/i, /(^|[\\/])library[\\/]keychains([\\/]|$)/i, /(^|[\\/])\.claude[\\/]\.credentials/i];
/** A project's .env file: you can open and edit it, and your own Claude may read it once you say so. */
const DOTENV = /^\.env(\..*)?$/i;
/** What a project commits to show which variables it needs: no secrets in it. */
const DOTENV_TEMPLATE = /^\.env\.(example|sample|template|dist|defaults)$/i;
/** Heavy or internal folders that are hidden from peers. */
const HIDDEN_SEGMENTS = new Set(['.git', 'node_modules']);

export class ShareError extends Error {}

const MAX_WATCHED = 200;

/** A path's names, lowercased and as Windows opens them (a trailing "." or a ":stream" is the same file there). */
const segmentsOf = (p: string): string[] => p.split(/[\\/]/).filter(Boolean).map((s) => windowsFileName(s).toLowerCase());

/** Your home folder: $HOME where it's set (tests set it), else the system's (Windows has no $HOME). */
const userHome = (): string => process.env.HOME || os.homedir();

/** Beluga's own home (~/.beluga): your identity key, settings and trust choices live there. */
export const belugaHomeDir = (): string => path.resolve(belugaEnv('HOME') ?? process.env.KLAUDE_HOME ?? path.join(userHome(), '.beluga'));

/** The Mac's file system ignores case: compare paths the way it does. */
const fold = (p: string): string => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);

/** Where a path really is (its links followed, its case as on disk), for as much of it as exists. */
export function realOf(p: string): string {
  const rest: string[] = [];
  for (let at = p; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), ...rest);
    } catch {
      if (path.dirname(at) === at) return p;
      rest.unshift(path.basename(at));
    }
  }
}

/** Beluga's home in every form it can be reached by: as named, really, and the old ~/.klaud and ~/.klaude. */
function belugaHomes(): readonly string[] {
  const named = [belugaHomeDir(), ...['.beluga', '.klaud', '.klaude'].map((name) => path.resolve(userHome(), name))];
  const key = named.join('\n');
  const formsOf = (real: readonly string[]): string[] => [...new Set([...named, ...real].map(fold))];
  if (homes?.key !== key) homes = { key, forms: formsOf(named.map(realOf)), at: Date.now() };
  else if (Date.now() - homes.at > HOMES_MS) {
    // Asked again off the thread: every path checked for a secret comes here, and a busy disk can take seconds.
    const known = homes;
    known.at = Date.now();
    void Promise.all(named.map(realOfAside)).then((real) => void (known.forms = formsOf(real)));
  }
  return homes.forms;
}
const HOMES_MS = 10_000;
let homes: { readonly key: string; forms: readonly string[]; at: number } | undefined;

/** realOf, off the thread. */
export async function realOfAside(p: string): Promise<string> {
  const real = await fs.realpath(p).catch(() => undefined);
  if (real !== undefined) return real;
  const up = path.dirname(p);
  return up === p ? p : path.join(await realOfAside(up), path.basename(p));
}

/**
 * Ask the disk about these paths off the thread, before a check that asks on it (realOf): a busy disk, or a
 * network folder that doesn't answer, holds this up and not everybody, and the check finds the answer ready.
 */
export async function lookAhead(cwd: string, paths: readonly unknown[]): Promise<void> {
  const found = new Map<string, string>();
  await Promise.all(
    paths.map(async (p) => {
      if (typeof p !== 'string' || !p) return;
      const abs = path.resolve(cwd, p);
      const real = await realOfAside(abs);
      found.set(abs, real).set(real, real);
    }),
  );
  // Kept together once the last is known, however many and however long it took: an answer that is gone before
  // its check makes a normal file a secret. Only what is too old to count goes.
  const at = performance.now();
  for (const [old, known] of asked) {
    if (at - known.at < ASKED_MS) break;
    asked.delete(old);
  }
  for (const [p, real] of found) {
    asked.delete(p);
    asked.set(p, { real, at });
  }
}
/** An answer counts this long: check right after lookAhead, with no wait between. A link can be changed later. */
const ASKED_MS = 5_000;
const asked = new Map<string, { readonly real: string; readonly at: number }>();

let waits = true;
/**
 * From now on a check for a secret never waits for the disk on this thread (the engine's: every screen and
 * chat waits with it). Where a path leads is asked before (lookAhead) or given; a path nobody asked about
 * counts as a secret. Returns the undo (tests).
 */
export function neverWaitForDisk(): () => void {
  belugaHomes();
  waits = false;
  return () => {
    waits = true;
    asked.clear();
  };
}

const askedOf = (abs: string): string | undefined => {
  const known = waits ? undefined : asked.get(abs);
  return known && performance.now() - known.at < ASKED_MS ? known.real : undefined;
};

/** Where a path really is, as lookAhead heard it just now; else the disk is asked, here. */
export const placeOf = (p: string): string => askedOf(p) ?? realOf(p);

/** For a check: undefined when only waiting for the disk could tell. */
function placeForCheck(abs: string): string | undefined {
  const known = askedOf(abs);
  if (known !== undefined || !waits) {
    if (known === undefined) console.warn(`[files] a path was checked for secrets before it was looked up, so it counts as one${new Error().stack?.split('\n').slice(3, 8).map((l) => l.trim().replace(/\(.*[\\/]/, '(')).join(' ') ?? ''}`);
    return known;
  }
  return realOf(abs);
}

/**
 * Inside Beluga's home, what stays usable: worktrees, chat folders, files put in the outbox, and
 * friends' tasks (the scratch folders they run in, and the files their results brought), and the
 * folders "Your Mac"'s chats work in (core/assistant: the shared one and each chat's own; their
 * screenshots and the files they send you; their sessions and history beside them stay secret), and
 * the one the Sentinel chat's agent works in (its drafts; the sentinels, their runs and the chat's
 * history beside it stay secret), and the copies of your other computers' files you used here
 * (machines/copies.ts), and the plugins you added from a zip (their files, which their own prompts name;
 * what they keep and what you allowed them, beside, stay secret).
 */
const OPEN_IN_HOME: ReadonlyArray<readonly string[]> = [['workspaces'], ['chats'], ['outbox'], ['tasks', 'work'], ['tasks', 'files'], ['assistant', 'work'], ['assistant', 'chat-work'], SENTINEL_CHAT_WORK_DIR, ['cache', 'computer-copies'], ['plugins', 'installed']];

/**
 * Through a link of another subscription's folder (agent/runtime/subscription-home.ts) to what's
 * yours in ~/.claude or ~/.codex (a skill's files, say), where the link leads is what counts. What
 * that folder holds itself (its sign-in) is no link, and stays secret.
 */
function throughSubscription(abs: string, place: string): boolean {
  const homes = belugaHomes();
  const here = fold(abs);
  if (!homes.some((home) => here.startsWith(path.join(home, 'subscriptions') + path.sep))) return false;
  const real = fold(place);
  return !homes.some((home) => real === home || real.startsWith(home + path.sep));
}

/** The archives a drive of its own keeps (workspaces/archive-place.ts): your ignored files, as ~/.beluga/archives has them. */
const DRIVE_ARCHIVES = /^[a-z]:[\\/]\.beluga[\\/]archives([\\/]|$)/i;

/** `real`: where `abs` really is, when the caller knows. Undefined: it can't be told without waiting (placeForCheck). */
function secretInHome(abs: string, real = placeForCheck(abs)): boolean | undefined {
  if (real === undefined) return undefined;
  if (throughSubscription(abs, real)) return false;
  for (const candidate of new Set([fold(abs), fold(real)])) {
    if (DRIVE_ARCHIVES.test(candidate)) return true;
    for (const home of belugaHomes()) {
      if (candidate === home) return true;
      if (!candidate.startsWith(home + path.sep)) continue;
      const parts = candidate.slice(home.length + 1).split(path.sep);
      // An open folder and what's in it (but not what's beside it, e.g. tasks/tasks.json).
      if (!OPEN_IN_HOME.some((open) => parts.length >= open.length && open.every((seg, i) => parts[i] === seg))) return true;
    }
  }
  return false;
}

/** In a credential store: ~/.ssh, a CLI's tokens, the keychains, Beluga's own files. */
function inCredentialStore(p: string, segments: readonly string[], real?: string): boolean {
  if (segments.some((s) => SECRET_SEGMENTS.has(s))) return true;
  if (SECRET_PATHS.some((re) => re.test(p))) return true;
  // Beluga's own files in ~/.beluga (identity key, settings, rules, trust choices, history).
  return path.isAbsolute(p) && secretInHome(path.resolve(p), real) !== false;
}

/** A whole path is judged by where it leads too: ask that before (lookAhead), or give it (`real`). */
export function isSecretPath(p: string, real?: string): boolean {
  const segments = segmentsOf(p);
  if (inCredentialStore(p, segments, real)) return true;
  const base = segments.at(-1) ?? '';
  if (DOTENV_TEMPLATE.test(base)) return false;
  return SECRET_FILE.some((re) => re.test(base));
}

/** isSecretPath by the name alone, for words that are only shown: a link's target isn't looked at. */
export const namesSecret = (p: string): boolean => isSecretPath(p, path.resolve(p));

/** isSecretPath for a check that can't wait: the disk is asked on this thread. Only for one path, now and then. */
export const isSecretHere = (p: string): boolean => isSecretPath(p, path.isAbsolute(p) ? realOf(path.resolve(p)) : undefined);

/**
 * A secret only for being in Beluga's own folder (~/.beluga, not one of its open folders): by its
 * name and path it's no credential (a proof screenshot, a log), so a refusal says where it is.
 */
export function isOnlyBelugaPrivate(p: string, real?: string): boolean {
  if (!path.isAbsolute(p) || !secretInHome(path.resolve(p), real)) return false;
  const segments = segmentsOf(p);
  if (segments.some((s) => SECRET_SEGMENTS.has(s)) || SECRET_PATHS.some((re) => re.test(p))) return false;
  const base = segments.at(-1) ?? '';
  return DOTENV_TEMPLATE.test(base) || !SECRET_FILE.some((re) => re.test(base));
}

/** The macOS keychains: never sent to anyone, whoever approves. */
const KEYCHAINS = /(^|[\\/])library[\\/]keychains([\\/]|$)/i;

/**
 * A secret no approval sends (BLG-209): Beluga's own private files in ~/.beluga (your identity,
 * settings, rules, trust choices, history) and the keychains. Other secrets can go to a friend
 * when you approve that one request.
 */
export function isNeverSent(p: string, real?: string): boolean {
  if (KEYCHAINS.test(p)) return true;
  return path.isAbsolute(p) && secretInHome(path.resolve(p), real) !== false;
}

const CLOUD_SEGMENTS = new Set(['.aws', '.azure', '.gcloud', '.kube', '.docker']);
const CLOUD_PATHS = /(^|[\\/])\.config[\\/](gcloud|doctl)([\\/]|$)/i;
const TOKEN_FILE = /^\.(npmrc|netrc|pypirc|git-credentials|pgpass)$/i;
const TOKEN_PATHS = /(^|[\\/])(\.config[\\/](gh|hub|op|1password)|\.claude[\\/]\.credentials)/i;

/** The kind of secret `p` is (its approval says it in words: secretLabel), or undefined when it isn't one (isSecretPath). */
export function secretKindOf(p: string): SecretKind | undefined {
  if (!isSecretPath(p)) return undefined;
  const segments = segmentsOf(p);
  const base = segments.at(-1) ?? '';
  if (segments.includes('.ssh') || /^id_(rsa|ed25519|ecdsa|dsa)$/i.test(base)) return 'ssh-key';
  if (DOTENV.test(base)) return 'dotenv';
  if (segments.some((s) => CLOUD_SEGMENTS.has(s)) || CLOUD_PATHS.test(p)) return 'cloud';
  if (TOKEN_FILE.test(base) || TOKEN_PATHS.test(p) || /^\.?credentials(\.json)?$/i.test(base)) return 'token';
  return 'secret';
}

/** A file a friend's task result brought here (~/.beluga/tasks/files): yours now, whatever its name says. */
export function isReceivedTaskFile(p: string): boolean {
  if (!path.isAbsolute(p)) return false;
  const homes = belugaHomes();
  // Where it really is counts too: a link in there to your own ~/.ssh is still your key.
  return [path.resolve(p), placeOf(path.resolve(p))].every((at) => homes.some((home) => fold(at).startsWith(home + path.sep + fold(path.join('tasks', 'files')) + path.sep)));
}

/**
 * A secret that is a project's .env file, and nothing more: never sent to anyone, but you can open
 * it, and your own Claude can read or change it once you say so (see agent/policy.ts).
 */
export function isDotenvPath(p: string, real?: string): boolean {
  const segments = segmentsOf(p);
  const base = segments.at(-1) ?? '';
  return DOTENV.test(base) && !DOTENV_TEMPLATE.test(base) && !inCredentialStore(p, segments, real);
}

/** Hidden from the room. `owner`: you, on your own computer, who also see your .env files. */
export function isDenied(relPath: string, owner = false): boolean {
  return (isSecretPath(relPath) && !(owner && isDotenvPath(relPath))) || segmentsOf(relPath).some((s) => HIDDEN_SEGMENTS.has(s));
}

/** Parse `name=path[:rw]` or `path[:rw]` share specs from the CLI. */
export function parseShareSpec(spec: string, cwd: string): ShareConfig {
  let rest = spec;
  let writable = false;
  if (rest.endsWith(':rw')) {
    writable = true;
    rest = rest.slice(0, -3);
  } else if (rest.endsWith(':ro')) {
    rest = rest.slice(0, -3);
  }
  const eq = rest.indexOf('=');
  const rawPath = eq >= 0 ? rest.slice(eq + 1) : rest;
  const root = path.resolve(cwd, rawPath || '.');
  const name = (eq >= 0 ? rest.slice(0, eq) : path.basename(root)).replace(/[^\w.-]/g, '_').slice(0, 64) || 'share';
  return { name, root, writable };
}

/**
 * Resolve a peer-supplied relative path inside a share root, rejecting
 * traversal (`..`), absolute paths, symlink escapes and denied files (`owner`: you, see isDenied).
 */
export function resolveInShare(share: ShareConfig, relPath: string, owner = false): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.split('/').includes('..')) throw new ShareError('Path traversal is not allowed');
  if (isDenied(cleaned, owner)) throw new ShareError('That file is private');
  const root = realRoot(share.root);
  const target = path.resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + path.sep)) throw new ShareError('Path escapes the share');
  let real = target;
  try {
    real = realpathSync(target);
  } catch {
    return target; // does not exist yet; caller reports ENOENT
  }
  if (real !== root && !real.startsWith(root + path.sep)) throw new ShareError('Symlink escapes the share');
  return real;
}

/** resolveInShare, with the disk asked off the thread first. */
async function resolveAhead(share: ShareConfig, relPath: string, owner: boolean): Promise<string> {
  // Joined, never resolved: a friend's path stays under the root here too.
  if (!relPath.split(/[\\/]/).includes('..')) await lookAhead(share.root, [path.join(share.root, relPath)]);
  return resolveInShare(share, relPath, owner);
}

function realRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

export class ShareService {
  private watcher?: FSWatcher;

  private shares: readonly ShareConfig[];

  constructor(initial: readonly ShareConfig[]) {
    this.shares = initial;
  }

  /** Shares advertised to everyone in the room. */
  get infos(): ShareInfo[] {
    return this.shares.filter((s) => !s.private).map((s) => ({ name: s.name, writable: s.writable, ...(s.sync ? { sync: true } : {}) }));
  }

  /** Add or replace a share at runtime (workspaces come and go). */
  upsert(share: ShareConfig): void {
    this.shares = [...this.shares.filter((s) => s.name !== share.name), share];
  }

  remove(name: string): void {
    this.shares = this.shares.filter((s) => s.name !== name);
  }

  /** May `peerId` write into this share (it's shared to sync with them)? */
  canSync(name: string, peerId: string, selfId: string): boolean {
    return this.shares.find((s) => s.name === name)?.sync === true && this.canAccess(name, peerId, selfId);
  }

  isPrivate(name: string): boolean {
    return this.shares.find((s) => s.name === name)?.private === true;
  }

  /** Whether `peerId` may open this share (you always can; private shares need an invite). */
  canAccess(name: string, peerId: string, selfId: string): boolean {
    const share = this.shares.find((s) => s.name === name);
    if (!share) return false;
    return peerId === selfId || !share.private || (share.allowed ?? []).includes(peerId);
  }

  get configs(): readonly ShareConfig[] {
    return this.shares;
  }

  find(name: string): ShareConfig {
    const share = this.shares.find((s) => s.name === name);
    if (!share) throw new ShareError(`No share named "${name}"`);
    return share;
  }

  /** Map an absolute path back to (share, relative path) if it lives in a share. */
  locate(absPath: string): { share: string; path: string } | undefined {
    for (const share of this.shares) {
      const root = realRoot(share.root);
      const abs = path.resolve(absPath);
      if (abs === root || abs.startsWith(root + path.sep)) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (!isDenied(rel)) return { share: share.name, path: rel };
      }
    }
    return undefined;
  }

  /** The share `relPath` is read in: for others, a chat's Scratch is the one it works in now, with no link leading out of it. */
  private placed(name: string, relPath: string, owner: boolean): ShareConfig {
    const share = this.find(name);
    if (owner || !share.scratch || !namesScratch(relPath)) return share;
    if (!inChatScratch(share.scratch, relPath)) throw new ShareError('That file is private');
    return { ...share, root: share.scratch };
  }

  /** Where a file of a share is on this computer, once its path is checked as any read's. */
  async fileAt(shareName: string, relPath: string, owner = false): Promise<string> {
    return resolveAhead(this.placed(shareName, relPath, owner), relPath, owner);
  }

  /** `owner`: you, looking at your own files (your .env files show too). */
  async list(shareName: string, relPath: string, owner = false, times = false): Promise<FsEntry[]> {
    const share = this.placed(shareName, relPath, owner);
    const dir = await resolveAhead(share, relPath, owner);
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    const base = relPath.replace(/^\/+|\/+$/g, '');
    const rel = (name: string): string => (base ? `${base}/${name}` : name);
    const visible = dirents.filter((d) => !isDenied(rel(d.name), owner));
    const entries = await Promise.all(
      visible.map(async (d): Promise<FsEntry | undefined> => {
        let target = path.join(dir, d.name);
        if (d.isSymbolicLink()) {
          try {
            target = resolveInShare(share, rel(d.name), owner); // hides links pointing outside the share
          } catch {
            return undefined;
          }
        }
        const stat = await fs.stat(target).catch(() => undefined);
        if (!stat) return undefined;
        return { name: d.name, dir: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, ...(times ? { mtime: Math.round(stat.mtimeMs) } : {}) };
      }),
    );
    return entries
      .filter((e): e is FsEntry => e !== undefined)
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)).slice(0, 5000);
  }

  async read(shareName: string, relPath: string, owner = false): Promise<{ content: string; truncated: boolean }> {
    const file = await this.fileAt(shareName, relPath, owner);
    const stat = await fs.stat(file);
    if (stat.isDirectory()) throw new ShareError('That is a directory');
    const handle = await fs.open(file, 'r');
    try {
      const length = Math.min(stat.size, MAX_FILE_BYTES);
      const buf = Buffer.alloc(length);
      await handle.read(buf, 0, length, 0);
      if (buf.includes(0)) return { content: '[binary file]', truncated: false };
      return { content: buf.toString('utf8'), truncated: stat.size > MAX_FILE_BYTES };
    } finally {
      await handle.close();
    }
  }

  /**
   * One piece of a file's text (BLG-791): `length` bytes from `offset`, ended on a line or at least
   * a whole character, with where the next piece starts. The same files are refused as for read().
   */
  async readRange(shareName: string, relPath: string, offset: number, length: number, owner = false): Promise<TextRange> {
    const file = await resolveAhead(this.find(shareName), relPath, owner);
    const stat = await fs.stat(file);
    if (stat.isDirectory()) throw new ShareError('That is a directory');
    const mtime = Math.round(stat.mtimeMs);
    const start = Math.min(offset, stat.size);
    const size = Math.min(length, MAX_RANGE, stat.size - start);
    const buf = Buffer.alloc(size);
    const handle = await fs.open(file, 'r');
    try {
      if (size > 0) await handle.read(buf, 0, size, start);
    } finally {
      await handle.close();
    }
    if (start === 0 && buf.includes(0)) return { content: '[binary file]', offset: 0, total: stat.size, mtime, binary: true };
    const end = textEnd(buf, start + size >= stat.size);
    const next = start + end < stat.size ? start + end : undefined;
    return { content: buf.subarray(0, end).toString('utf8'), offset: start, ...(next !== undefined ? { next } : {}), total: stat.size, mtime };
  }

  /** A file's size and when it last changed (ms), without reading it: a picture's cache asks whether it was rewritten. */
  async stat(shareName: string, relPath: string, owner = false): Promise<{ size: number; mtime: number }> {
    const stat = await fs.stat(await resolveAhead(this.find(shareName), relPath, owner));
    if (stat.isDirectory()) throw new ShareError('That is a folder; pick a file');
    return { size: stat.size, mtime: Math.round(stat.mtimeMs) };
  }

  /** Read one chunk of any file (binary-safe) for downloads. */
  async readChunk(shareName: string, relPath: string, offset: number, length: number, owner = false): Promise<{ data: Buffer; total: number }> {
    const file = await this.fileAt(shareName, relPath, owner);
    const stat = await fs.stat(file);
    if (stat.isDirectory()) throw new ShareError('That is a folder; pick a file');
    // No size limit (BLG-1294): it goes a piece at a time, and the receiver is asked about a big one.
    const handle = await fs.open(file, 'r');
    try {
      const size = Math.max(0, Math.min(length, stat.size - offset));
      const data = Buffer.alloc(size);
      if (size > 0) await handle.read(data, 0, size, offset);
      return { data, total: stat.size };
    } finally {
      await handle.close();
    }
  }

  /** Watch all shares and report changed files as (share, relative path). */
  private onChange?: (share: string, relPath: string) => void;
  private readonly watched = new Set<string>();

  /**
   * Live updates for files people actually have open. Nothing is crawled up front, so
   * sharing a huge folder (like Desktop) stays instant.
   */
  watch(onChange: (share: string, relPath: string) => void, onError: (message: string) => void = () => undefined): void {
    this.onChange = onChange;
    this.watcher = watch([], { ignoreInitial: true, ignorePermissionErrors: true, awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 } });
    let warned = false;
    this.watcher.on('error', (err: unknown) => {
      // Keep a listener attached: an unhandled 'error' event would crash the process.
      if (warned) return;
      warned = true;
      onError(`Live file updates paused: ${err instanceof Error ? err.message : String(err)}`);
    });
    const report = (abs: string): void => {
      const hit = this.locate(abs);
      if (hit) this.onChange?.(hit.share, hit.path);
    };
    this.watcher.on('add', report).on('change', report).on('unlink', report);
  }

  /** Start live updates for one file (called when someone opens it). */
  watchFile(shareName: string, relPath: string): void {
    if (!this.watcher) return;
    let abs: string;
    try {
      abs = resolveInShare(this.find(shareName), relPath);
    } catch {
      return;
    }
    if (this.watched.has(abs)) return;
    if (this.watched.size >= MAX_WATCHED) {
      const oldest = this.watched.values().next().value as string;
      this.watched.delete(oldest);
      this.watcher.unwatch(oldest);
    }
    this.watched.add(abs);
    this.watcher.add(abs);
  }

  /** Let go of the files watched under `dir` (its folder is moving); opened again, they're watched again. */
  unwatchUnder(dir: string): void {
    const under = path.resolve(dir) + path.sep;
    for (const abs of [...this.watched]) {
      if (!path.resolve(abs).startsWith(under)) continue;
      this.watched.delete(abs);
      this.watcher?.unwatch(abs);
    }
  }

  async close(): Promise<void> {
    const watcher = this.watcher;
    this.watcher = undefined;
    if (!watcher) return;
    const closing = watcher.close();
    // close() strips listeners; swallow late errors from in-flight fs calls so they can't crash us.
    watcher.on('error', () => undefined);
    await closing;
  }
}
