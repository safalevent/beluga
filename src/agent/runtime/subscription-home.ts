import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { claudeHome, codexHome } from '../../core/claude-code/launch.js';
import { belugaHome } from '../../core/home.js';
import type { SubscriptionRuntime } from '../../shared/subscriptions.js';
import { shareMcpSignIns } from './claude/mcp-sign-ins.js';
import { mcpServersOnlyIn } from './claude/owner-mcp.js';
import { SETTINGS } from './endpoint-home.js';
import { linkHome, writeSettings } from './linked-home.js';
import { isRouting, settingsWithoutRouting } from './routing-env.js';

/**
 * Where another subscription of a provider signs in: a folder of its own the provider's CLI is
 * pointed at (CLAUDE_CONFIG_DIR, CODEX_HOME), as Anthropic's docs have it for several accounts
 * (code.claude.com/docs/en/authentication). Claude Code and Codex keep a sign-in per folder: the
 * Keychain item is named after it, the credentials file is in it. Beluga never reads the account's
 * login there: it only copies your MCP servers' sign-ins in from your first one (claude/mcp-sign-ins.ts).
 *
 * Everything you have is linked there (linked-home.ts): settings, skills, plugins and the
 * conversations, so one started on a subscription goes on with another. The first subscription has
 * no folder here: it runs as it always did, with no variable set.
 *
 * Beluga never writes, moves or deletes a file of yours: in ~/.claude and ~/.codex it makes the empty
 * shared folders that aren't there yet, and nothing else. A file made there that yours doesn't
 * have stays there. It's never deleted either: when yours gets one of that name, and when the
 * subscription goes, it's put aside in `subscriptions/kept`, and you're told where.
 */

interface ProviderHome {
  readonly from: () => string;
  /**
   * The account's own files, and what the CLI keeps for itself there (caches, backups of its
   * .claude.json, logs): never linked to yours, and deleted with the subscription. Names the CLI
   * is known to write, one by one: anything else is taken for yours.
   */
  readonly account: RegExp;
  /** Also never linked, but not deleted. */
  readonly apart?: RegExp;
  /** Folders made in yours when they aren't there yet: made here first, they'd be this subscription's alone. */
  readonly shared: readonly string[];
  /** Folders of the account's that still hold something of yours, and which names in them are. */
  readonly partly?: Readonly<Record<string, RegExp>>;
  readonly env: (dir: string) => Record<string, string>;
}

const PROVIDERS: Readonly<Record<SubscriptionRuntime, ProviderHome>> = {
  claude: {
    from: claudeHome,
    // .claude.json says who is signed in (beside your MCP servers, which Beluga reads from yours);
    // the organization's settings and limits, and which MCP servers it still has to sign in to, are the account's.
    account: /^(\.credentials\.json|\.claude\.json(\.backup(\.\d+)?|\.lock|\.tmp\..+)?|backups|remote-settings\.json|policy-limits\.json|mcp-needs-auth-cache\.json|cache|statsig|telemetry|\.last-cleanup|\.beluga-mcp-lent)$/,
    // What you write, then what a conversation needs to go on elsewhere, then what each run makes.
    shared: ['skills', 'agents', 'commands', 'plugins', 'rules', 'output-styles', 'workflows', 'themes', 'agent-memory', 'projects', 'plans', 'tasks', 'teams', 'file-history', 'session-env', 'sessions', 'shell-snapshots'],
    env: (dir) => ({ CLAUDE_CONFIG_DIR: dir }),
  },
  codex: {
    from: codexHome,
    // `secrets` holds the sign-in too, encrypted with a key named after the folder, when Codex is set to keep
    // it that way (secret_auth_storage, the default on Windows). The model catalogs are the plan's, one per client.
    account: /^(auth\.json(\.lock)?|auth\.lock|\.credentials\.json|secrets|gateway_oauth\.(json|age)|models_cache(\.[\w-]+)?\.json|installation_id|\.sandbox_migration|cache|log|tmp|\.tmp)$/,
    apart: /\.sqlite(-\w+)?$/,
    // The locks keep two runs from writing one conversation, or one MCP sign-in: they only work in one place.
    // Memories are written from the databases, which are one: Codex updates them on your first
    // subscription alone (it won't write through a link), and every other reads them.
    shared: ['skills', 'plugins', 'prompts', 'rules', 'agents', 'memories', 'sessions', 'archived_sessions', 'thread-writer-locks', 'mcp-oauth-locks', 'shell_snapshots', path.join('.tmp', 'marketplaces')],
    // Not all of .tmp: Codex refuses to run git in one that leads out of its home.
    partly: { '.tmp': /^(bundled-marketplaces|marketplaces)$/ },
    // Its databases stay in yours: SQLite's files can't be linked one by one.
    env: (dir) => ({ CODEX_HOME: dir, CODEX_SQLITE_HOME: process.env.CODEX_SQLITE_HOME || codexHome() }),
  },
};

export const subscriptionHomeDir = (runtime: SubscriptionRuntime, id: string): string => path.join(belugaHome(), 'subscriptions', runtime, id);

/** Where things made in a subscription's folder were put. */
export interface Kept {
  readonly at: string;
  /** The file in it with the MCP servers you added on that subscription, with the keys they have. */
  readonly servers?: string;
}

/** What you should know about things made in a subscription's folder. */
export interface Aside {
  /** Some were put aside, as yours has others of their names. */
  readonly kept?: Kept;
  /** The ones that couldn't be put there: the subscription goes on with them, not with yours. */
  readonly stuck?: readonly string[];
}

/** The folder of an added subscription, made or brought up to date with yours (before each run, so what you add shows up). */
export function prepareSubscriptionHome(runtime: SubscriptionRuntime, id: string): { readonly dir: string } & Aside {
  const { from, account, apart, shared, partly } = PROVIDERS[runtime];
  const dir = subscriptionHomeDir(runtime, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of shared) makeShared(path.join(from(), name));
  const keep = newKept(runtime);
  const stuck: string[] = [];
  let moved = false;
  const link = (at: string, own: (name: string) => boolean): void => {
    const aside = (here: string, name: string): boolean => {
      try {
        const to = path.join(keep, at, name);
        mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
        renameSync(here, to);
        if (runtime === 'claude') leaveKeysOut(to);
        return (moved = true);
      } catch {
        stuck.push(path.join(at, name));
        return false;
      }
    };
    linkHome(path.join(from(), at), path.join(dir, at), { own, aside });
  };
  link('', (name) => account.test(name) || Boolean(apart?.test(name)));
  for (const [folder, yours] of Object.entries(partly ?? {})) {
    mkdirSync(path.join(dir, folder), { recursive: true });
    link(folder, (name) => !yours.test(name));
  }
  return { dir, ...(moved ? { kept: { at: keep } } : {}), ...(stuck.length ? { stuck } : {}) };
}

/** The environment that runs a provider's CLI on that subscription, its folder ready. */
export function subscriptionEnv(runtime: SubscriptionRuntime, id: string): { readonly env: Record<string, string> } & Aside {
  const { dir, ...aside } = prepareSubscriptionHome(runtime, id);
  return { env: PROVIDERS[runtime].env(dir), ...aside };
}

/** Your first subscription's MCP sign-ins on an added one too (claude/mcp-sign-ins.ts); Codex keeps them its own way. */
export async function shareSignIns(runtime: SubscriptionRuntime, id: string): Promise<void> {
  const dir = subscriptionHomeDir(runtime, id);
  if (runtime === 'claude' && existsSync(dir)) await shareMcpSignIns(dir);
}

/**
 * Its folder gone, with the account's own files. The whole folder is put aside in one step first
 * (it worked, or nothing happened), then what isn't yours goes from there: the links, never what
 * they lead to, and the account's files. Of its .claude.json the MCP servers that yours doesn't
 * have stay, in a file of their own. Where the rest is; undefined: there was nothing else.
 */
export function removeSubscriptionHome(runtime: SubscriptionRuntime, id: string): Kept | undefined {
  const dir = subscriptionHomeDir(runtime, id);
  if (!existsSync(dir)) return undefined;
  const keep = newKept(runtime);
  try {
    mkdirSync(path.dirname(keep), { recursive: true, mode: 0o700 });
    renameSync(dir, keep);
  } catch (err) {
    throw new Error(`Couldn’t put its folder aside (${err instanceof Error ? err.message : String(err)}). Nothing was deleted.`);
  }
  let servers: string | undefined;
  try {
    if (runtime === 'claude') servers = keepServers(keep);
    for (const name of readdirSync(keep)) {
      const p = path.join(keep, name);
      if (lstatSync(p).isSymbolicLink() || PROVIDERS[runtime].account.test(name)) rmSync(p, { recursive: true, force: true });
      else if (runtime === 'claude') leaveKeysOut(p);
    }
  } catch (err) {
    // A login is never left among what's kept: back where it was, to be removed again.
    if (servers) rmSync(servers, { force: true });
    renameSync(keep, dir);
    throw new Error(`Couldn’t delete its sign-in files (${err instanceof Error ? err.message : String(err)}). What you made there is still in its folder. Try again.`);
  }
  for (const empty of [keep, path.dirname(keep)]) {
    if (readdirSync(empty).length) break;
    rmdirSync(empty);
  }
  return existsSync(keep) ? { at: keep, ...(servers ? { servers } : {}) } : undefined;
}

/** What your own Claude settings' `env` says of keys and routes: only your first subscription's Claude Code gets it, every subscription's commands do. */
export function claudeSettingsRouting(): Record<string, string> {
  try {
    const { env } = JSON.parse(readFileSync(path.join(claudeHome(), 'settings.json'), 'utf8')) as { env?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(env ?? {}).flatMap(([name, value]) => (isRouting('claude', name) && typeof value === 'string' ? [[name, value]] : [])));
  } catch {
    return {};
  }
}

/** An empty folder of yours every subscription shares; not there when yours can't be written to: then the CLI's own stays in its folder. */
function makeShared(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // As it is.
  }
}

/** A new folder for what's put aside now. */
function newKept(runtime: SubscriptionRuntime): string {
  const day = path.join(belugaHome(), 'subscriptions', 'kept', `${runtime}-${new Date().toISOString().slice(0, 10)}`);
  const free = (n: number): string => {
    const dir = n === 1 ? day : `${day}-${n}`;
    return existsSync(dir) ? free(n + 1) : dir;
  };
  return free(1);
}

/**
 * The MCP servers you added on that subscription, in a file of their own in `dir`; undefined: none
 * that yours doesn't have. With the keys in them: you typed those, a server is no use without, and
 * they were in a file only you can open, as this one is.
 */
function keepServers(dir: string): string | undefined {
  const servers = mcpServersOnlyIn(path.join(dir, '.claude.json'));
  if (!servers) return undefined;
  const free = (n: number): string => {
    const file = path.join(dir, n === 1 ? 'mcp-servers.json' : `mcp-servers-${n}.json`);
    return lstatSync(file, { throwIfNoEntry: false }) ? free(n + 1) : file;
  };
  const file = free(1);
  writeSettings({ ...servers }, file);
  return file;
}

/** A settings file put aside doesn't take a key with it. One that can't be read stays as it is, in a folder only you can open. */
function leaveKeysOut(file: string): void {
  if (!SETTINGS.test(path.basename(file))) return;
  try {
    const settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const without = settingsWithoutRouting(settings);
    if (!isDeepStrictEqual(without, settings)) writeSettings(without, file);
  } catch {
    // As it is.
  }
}
