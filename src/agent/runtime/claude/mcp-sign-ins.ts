import { execFile } from '../../../core/proc.js';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Your MCP sign-ins on every Claude subscription of yours (runtime/subscription-home.ts). Claude
 * Code keeps them beside the account's own login, in one store per config folder: the Keychain
 * item named after the folder on a Mac, its `.credentials.json` elsewhere. An added subscription
 * starts with none, so each server would ask you to sign in again there.
 *
 * Before a run on an added one, the MCP part of your first subscription's store (`mcpOAuth`, and
 * the clients registered for it, `mcpOAuthClientConfig`) is lent to the added one: a server it has
 * no sign-in of its own for gets the access token while that lasts, never the refresh token. Many
 * servers take a refresh token once: with it in two stores, the first to refresh left the other a
 * dead one (invalid_grant). Nothing else in either store is read for anything or
 * changed: the account logins stay where they are. Your first subscription's store is only read,
 * never written. The added one's is written as Claude Code writes it, under the same lock.
 * Windows isn't covered: Claude Code may keep its store in the Credential Manager there.
 */

/** A store's whole document, as Claude Code keeps it. */
export type StoreDoc = Readonly<Record<string, unknown>>;

/** What reads (and, for an added subscription, writes) one store. `read`: null when there's none, undefined when it couldn't be read. */
export interface SignInStore {
  read(): Promise<StoreDoc | null | undefined>;
  write?(doc: StoreDoc): Promise<boolean>;
}

/** How a program is run: its exit code and what it printed (a fake one in tests). */
export type RunProgram = (file: string, args: readonly string[], input?: string) => Promise<{ readonly code: number; readonly stdout: string }>;

const TOKENS = 'mcpOAuth';
const CLIENTS = 'mcpOAuthClientConfig';
/** Claude Code's own names and limits (its secure storage). */
const SERVICE = 'Claude Code-credentials';
const FILE = '.credentials.json';
const NOT_FOUND = 44;
const STDIN_MAX = 4032;
const TIMEOUT_MS = 5_000;
const LOCK = '.storage-write.lock';
const LOCK_STALE_MS = 15_000;
const LOCK_TRIES = 10;
/** In an added subscription's folder once its store holds no whole copy of Main's sign-ins any more (see withMainMcp). */
const LENT = '.beluga-mcp-lent';

type Entry = Readonly<Record<string, unknown>>;
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Claude Code empties a token it gives up on, so '' is none. */
const hasToken = (e: unknown, name: 'accessToken' | 'refreshToken'): e is Entry => isRecord(e) && typeof e[name] === 'string' && e[name] !== '';
/** When its access token ends (ms); one that doesn't say never does. */
const expiry = (e: Entry): number => (typeof e.expiresAt === 'number' ? e.expiresAt : Infinity);

/**
 * The added subscription's store with your first one's MCP sign-ins lent to it: each server it has
 * none for, or an older lent one. A sign-in made there (it has a refresh token) stays. The same
 * object when nothing changes. `now`: in ms, as `expiresAt` is. `firstTime`: the store may hold whole
 * copies from before Beluga lent them, which look like sign-ins made there: those older than Main's
 * don't stay either, as they didn't then.
 */
export function withMainMcp(sub: StoreDoc, main: StoreDoc, now: number, firstTime = false): StoreDoc {
  const mainTokens = isRecord(main[TOKENS]) ? main[TOKENS] : {};
  const subTokens = isRecord(sub[TOKENS]) ? sub[TOKENS] : {};
  const lent = Object.entries(mainTokens).flatMap(([key, m]) => {
    const s = subTokens[key];
    if (!hasToken(m, 'accessToken') && !hasToken(m, 'refreshToken')) return [];
    const own = hasToken(s, 'refreshToken');
    const newer = !hasToken(s, 'accessToken') || expiry(m) > expiry(s);
    // A whole copy, or (the first time) what Claude Code left of one: Main's client, its tokens emptied.
    const copy = own ? s.refreshToken === m.refreshToken || (firstTime && newer) : firstTime && isRecord(s) && s.clientId !== undefined && s.clientId === m.clientId;
    if (own && !copy) return [];
    if (newer && hasToken(m, 'accessToken') && expiry(m) > now) return [[key, { ...(copy ? {} : clientOf(s)), ...accessOnly(m) }] as const];
    return copy && isRecord(s) ? [[key, accessOnly(s)] as const] : [];
  });
  const mainClients = isRecord(main[CLIENTS]) ? main[CLIENTS] : {};
  const subClients = isRecord(sub[CLIENTS]) ? sub[CLIENTS] : {};
  const clients = Object.entries(mainClients).filter(([key, c]) => isRecord(c) && !(key in subClients));
  if (!lent.length && !clients.length) return sub;
  return {
    ...sub,
    ...(lent.length ? { [TOKENS]: { ...subTokens, ...Object.fromEntries(lent) } } : {}),
    ...(clients.length ? { [CLIENTS]: { ...subClients, ...Object.fromEntries(clients) } } : {}),
  };
}

/**
 * A sign-in without what only its own store may use: the refresh token, and the client registered
 * for it. Some servers end a client's older sign-in when it signs in again, so one made on the
 * added subscription with Main's client would end Main's: it registers its own.
 */
function accessOnly({ refreshToken: _r, clientId: _i, clientSecret: _s, redirectUri: _u, ...access }: Entry): Entry {
  return access;
}

/** The client registered there: a sign-in waiting for the browser needs it to finish. */
function clientOf(e: unknown): Entry {
  return isRecord(e) ? Object.fromEntries(['clientId', 'clientSecret', 'redirectUri'].flatMap((k) => (k in e ? [[k, e[k]]] : []))) : {};
}

/** The Keychain item Claude Code keeps a config folder's store in (`configDir`: its CLAUDE_CONFIG_DIR, unset for ~/.claude). */
export function keychainService(configDir?: string): string {
  return configDir ? `${SERVICE}-${createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)}` : SERVICE;
}

/** The Keychain account Claude Code names its items with. */
export function keychainAccount(env: NodeJS.ProcessEnv = process.env): string {
  let name: string;
  try {
    name = env.USER || os.userInfo().username;
  } catch {
    return 'claude-code-user';
  }
  return /^[a-zA-Z0-9._-]+$/.test(name) ? name : 'claude-code-user';
}

/** What `security -w` printed: the JSON itself, or its bytes in hex when it isn't plain text. */
function parseDoc(text: string): StoreDoc | undefined {
  const raw = text.trim();
  const json = /^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 && !raw.startsWith('{') ? Buffer.from(raw, 'hex').toString('utf8') : raw;
  try {
    const doc: unknown = JSON.parse(json);
    return isRecord(doc) ? doc : undefined;
  } catch {
    return undefined;
  }
}

function keychainStore(service: string, account: string, run: RunProgram, writable: boolean): SignInStore {
  return {
    read: async () => {
      const { code, stdout } = await run('security', ['find-generic-password', '-a', account, '-w', '-s', service]);
      if (code === NOT_FOUND) return null;
      return code === 0 ? parseDoc(stdout) : undefined;
    },
    ...(writable
      ? {
          write: async (doc: StoreDoc) => {
            const hex = Buffer.from(JSON.stringify(doc), 'utf8').toString('hex');
            const line = `add-generic-password -U -a "${account}" -s "${service}" -X "${hex}"\n`;
            const done = line.length <= STDIN_MAX ? await run('security', ['-i'], line) : await run('security', ['add-generic-password', '-U', '-a', account, '-s', service, '-X', hex]);
            return done.code === 0;
          },
        }
      : {}),
  };
}

function fileStore(file: string, writable: boolean): SignInStore {
  return {
    read: async () => {
      try {
        return parseDoc(await fs.readFile(file, 'utf8'));
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
      }
    },
    ...(writable
      ? {
          write: async (doc: StoreDoc) => {
            const tmp = `${file}.beluga-${process.pid}`;
            try {
              await fs.writeFile(tmp, JSON.stringify(doc), { mode: 0o600 });
              await fs.rename(tmp, file);
              return true;
            } catch {
              await fs.rm(tmp, { force: true }).catch(() => undefined);
              return false;
            }
          },
        }
      : {}),
  };
}

/** The Keychain first, then the file, as Claude Code reads a Mac's store. */
function eitherStore(first: SignInStore, then: SignInStore): SignInStore {
  return {
    read: async () => {
      const doc = await first.read();
      return doc === null ? then.read() : doc;
    },
  };
}

export interface ShareOptions {
  readonly platform?: NodeJS.Platform;
  readonly run?: RunProgram;
  readonly env?: NodeJS.ProcessEnv;
  /** Your first subscription's config folder (default: CLAUDE_CONFIG_DIR, else ~/.claude). */
  readonly mainDir?: string;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The clock (tests). */
  readonly now?: () => number;
}

/** Your first subscription's store, read only; undefined where it isn't covered. */
export function mainStore(opts: ShareOptions = {}): SignInStore | undefined {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const dir = opts.mainDir ?? env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  const file = fileStore(path.join(dir, FILE), false);
  if (platform === 'darwin') return eitherStore(keychainStore(keychainService(env.CLAUDE_CONFIG_DIR || undefined), keychainAccount(env), opts.run ?? runProgram, false), file);
  return platform === 'win32' ? undefined : file;
}

/** An added subscription's store (`dir`: its CLAUDE_CONFIG_DIR), written where Claude Code keeps it there. */
export function addedStore(dir: string, opts: ShareOptions = {}): SignInStore | undefined {
  const platform = opts.platform ?? process.platform;
  if (platform === 'darwin') return keychainStore(keychainService(dir), keychainAccount(opts.env), opts.run ?? runProgram, true);
  return platform === 'win32' ? undefined : fileStore(path.join(dir, FILE), true);
}

/** What happened: copied (lent), nothing to copy, or not done (no store, one not signed in, or one that couldn't be read). */
export type Shared = 'copied' | 'same' | 'skipped';

/** Your first subscription's MCP sign-ins into the added one in `dir` (see above). */
export async function shareMcpSignIns(dir: string, opts: ShareOptions = {}): Promise<Shared> {
  const from = mainStore(opts);
  const to = addedStore(dir, opts);
  if (!from || !to?.write) return 'skipped';
  const main = await from.read();
  if (main === undefined) return 'skipped';
  return withStoreLock(dir, opts.sleep ?? sleep, async () => {
    const sub = await to.read();
    // Not signed in there yet: its store is made by its own sign-in, never here.
    if (!sub) return 'skipped';
    const mark = path.join(dir, LENT);
    const firstTime = !existsSync(mark);
    const merged = withMainMcp(sub, main ?? {}, (opts.now ?? Date.now)(), firstTime);
    if (merged !== sub && !(await to.write!(merged))) return 'skipped';
    if (firstTime) await fs.writeFile(mark, '');
    return merged === sub ? 'same' : 'copied';
  });
}

/**
 * Claude Code's lock on a config folder's store (proper-lockfile's: a folder made beside it, given
 * up when it's older than 15 seconds), so a sign-in it saves meanwhile is never written over.
 */
async function withStoreLock<T>(dir: string, wait: (ms: number) => Promise<void>, work: () => Promise<T>): Promise<T | 'skipped'> {
  const lock = path.join(dir, LOCK);
  for (let tries = 0; tries < LOCK_TRIES; tries++) {
    try {
      await fs.mkdir(lock);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return 'skipped';
      const at = await fs.stat(lock).then((s) => s.mtimeMs, () => 0);
      if (at && Date.now() - at > LOCK_STALE_MS) await fs.rmdir(lock).catch(() => undefined);
      else await wait(Math.min(100 * 2 ** tries, 1_000));
      continue;
    }
    try {
      return await work();
    } finally {
      await fs.rmdir(lock).catch(() => undefined);
    }
  }
  return 'skipped';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

/** A program's exit code and output; what it prints is never logged. */
const runProgram: RunProgram = (file, args, input) =>
  new Promise((resolve) => {
    const child = execFile(file, [...args], { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout) });
    });
    child.stdin?.end(input ?? '');
  });
