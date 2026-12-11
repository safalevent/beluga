import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareSubscriptionHome, removeSubscriptionHome, subscriptionHomeDir } from '../src/agent/runtime/subscription-home.js';

/** What's made in a subscription's folder stays in it or goes aside, and Beluga never changes a file of yours. */

const ID = 'sub-aaaaaaaa';
const saved = { ...process.env };
const gateway = { theme: 'dark', env: { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_AUTH_TOKEN: 'mine', FOO: '1' } };
let root: string;
let claude: string;
let codex: string;
let aside: string;

const put = (file: string, text = 'x'): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const read = (...at: string[]): string => readFileSync(path.join(...at), 'utf8');
const linked = (dir: string, name: string): string | undefined => {
  try {
    return readlinkSync(path.join(dir, name));
  } catch {
    return undefined;
  }
};
const prepare = (runtime: 'claude' | 'codex' = 'claude') => prepareSubscriptionHome(runtime, ID);

/** Everything in your two folders: each link, and each file down to its mode, its time and what it says. Folders with nothing in them aside. */
function yours(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[p] = `-> ${readlinkSync(p)}`;
      else if (st.isDirectory()) walk(p);
      else out[p] = `${st.mode} ${st.mtimeMs} ${readFileSync(p, 'utf8')}`;
    }
  };
  for (const dir of [claude, codex]) walk(dir);
  return out;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-made-')));
  claude = path.join(root, '.claude');
  codex = path.join(root, '.codex');
  aside = path.join(root, '.beluga', 'subscriptions', 'kept');
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = claude;
  process.env.BELUGA_CODEX_HOME = codex;
  put(path.join(claude, 'settings.json'), '{"theme":"dark"}');
  put(path.join(codex, 'config.toml'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('what is made in a subscription’s folder', () => {
  it('stays there and works there, and yours never gets it', () => {
    const { dir } = prepare();
    put(path.join(dir, 'CLAUDE.md'), 'be brief');
    symlinkSync(path.join(root, 'elsewhere.md'), path.join(dir, 'AGENTS.md'));
    const before = yours();
    expect(prepare()).toEqual({ dir });
    expect([read(dir, 'CLAUDE.md'), linked(dir, 'AGENTS.md')]).toEqual(['be brief', path.join(root, 'elsewhere.md')]);
    expect(yours()).toEqual(before);
  });

  it('in a folder you share it is yours from the start: those are there before the CLI makes them', () => {
    const { dir } = prepare();
    for (const name of ['projects', 'plans', 'skills', 'agents', 'commands', 'plugins']) expect(linked(dir, name), name).toBe(path.join(claude, name));
    put(path.join(dir, 'agents', 'x.md'), 'an agent');
    expect(read(claude, 'agents', 'x.md')).toBe('an agent');
    const its = prepare('codex').dir;
    for (const name of ['sessions', 'prompts', 'rules', 'skills', 'plugins', 'memories']) expect(linked(its, name), name).toBe(path.join(codex, name));
  });

  it('goes aside when yours gets one of that name, and yours comes in its place', () => {
    const { dir } = prepare();
    put(path.join(dir, 'CLAUDE.md'), 'there');
    put(path.join(dir, 'same.md'), 'same');
    mkdirSync(path.join(dir, 'empty'));
    put(path.join(dir, 'notes', 'a.md'), 'there');
    symlinkSync('notes/a.md', path.join(dir, 'link.md'));
    for (const name of ['CLAUDE.md', 'same.md', 'empty/x', 'notes/b.md', 'link.md']) put(path.join(claude, name), name === 'same.md' ? 'same' : 'yours');
    const before = yours();
    const { kept } = prepare();
    expect([read(kept!.at, 'CLAUDE.md'), read(kept!.at, 'notes', 'a.md')]).toEqual(['there', 'there']);
    expect(readdirSync(kept!.at).sort()).toEqual(['CLAUDE.md', 'link.md', 'notes']);
    for (const name of ['CLAUDE.md', 'same.md', 'empty', 'notes', 'link.md']) expect(linked(dir, name), name).toBe(path.join(claude, name));
    expect(yours()).toEqual(before);
    // Told once.
    expect(prepare()).toEqual({ dir });
  });

  it('is left as it is when it can’t go aside, said, and tried again', () => {
    const { dir } = prepare();
    put(path.join(dir, 'CLAUDE.md'), 'there');
    put(path.join(claude, 'CLAUDE.md'), 'yours, newer');
    put(aside);
    const before = yours();
    expect(prepare()).toEqual({ dir, stuck: ['CLAUDE.md'] });
    expect([read(dir, 'CLAUDE.md'), linked(dir, 'CLAUDE.md')]).toEqual(['there', undefined]);
    rmSync(aside);
    const { kept, stuck } = prepare();
    expect([read(kept!.at, 'CLAUDE.md'), stuck, linked(dir, 'CLAUDE.md')]).toEqual(['there', undefined, path.join(claude, 'CLAUDE.md')]);
    expect(yours()).toEqual(before);
  });

  it('your settings are the same file there, whatever is in them; gone for a moment, they come back', () => {
    const real = put(path.join(root, 'dotfiles', 'settings.json'), JSON.stringify(gateway));
    rmSync(path.join(claude, 'settings.json'));
    symlinkSync('../dotfiles/settings.json', path.join(claude, 'settings.json'));
    const { dir } = prepare();
    expect(linked(dir, 'settings.json')).toBe(path.join(claude, 'settings.json'));
    // A repository on another branch, then a file half written.
    rmSync(real);
    expect(prepare()).toEqual({ dir });
    put(real, '{ half');
    expect(prepare()).toEqual({ dir });
    expect([read(dir, 'settings.json'), read(real)]).toEqual(['{ half', '{ half']);
  });

  it('settings you deleted stay deleted, and older ones there never replace yours', () => {
    put(path.join(claude, 'settings.json'), JSON.stringify(gateway));
    const { dir } = prepare();
    rmSync(path.join(claude, 'settings.json'));
    prepare();
    expect([existsSync(path.join(claude, 'settings.json')), linked(dir, 'settings.json')]).toEqual([false, undefined]);
    put(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'old', env: { FOO: '1', ANTHROPIC_API_KEY: 'sk-its' } }));
    put(path.join(claude, 'settings.json'), JSON.stringify({ ...gateway, theme: 'new' }));
    const { kept } = prepare();
    expect(JSON.parse(read(claude, 'settings.json'))).toEqual({ ...gateway, theme: 'new' });
    // Aside without its key.
    expect(JSON.parse(read(kept!.at, 'settings.json'))).toEqual({ theme: 'old', env: { FOO: '1' } });
  });

  it('goes aside when you remove it, whatever it is called; only the account’s own files go for good', () => {
    const { dir } = prepare();
    const account = ['.credentials.json', '.claude.json', '.claude.json.backup', 'backups/.claude.json.backup.1', 'policy-limits.json'];
    const made = ['auth-notes/x.txt', 'oauth-helper.sh', 'CLAUDE.md', 'cert.key', 'my.lock'];
    for (const name of [...account, ...made]) put(path.join(dir, name), name);
    for (const at of ['auth-notes/broken', 'broken']) symlinkSync('/nowhere', path.join(dir, at));
    put(path.join(dir, 'ro', 'f'));
    chmodSync(path.join(dir, 'ro'), 0o555);
    const before = yours();
    const { at: kept } = removeSubscriptionHome('claude', ID)!;
    expect(existsSync(dir)).toBe(false);
    for (const name of made) expect(read(kept, name), name).toBe(name);
    expect(readdirSync(kept).sort()).toEqual(['CLAUDE.md', 'auth-notes', 'cert.key', 'my.lock', 'oauth-helper.sh', 'ro']);
    expect(yours()).toEqual(before);
    chmodSync(path.join(kept, 'ro'), 0o755);
  });

  it('nothing made there: nothing is kept, and what it linked to is as it was', () => {
    put(path.join(claude, 'projects', 'p', 's.jsonl'), 'history');
    const { dir } = prepare();
    put(path.join(dir, '.claude.json'), '{}');
    const before = yours();
    expect(removeSubscriptionHome('claude', ID)).toBeUndefined();
    expect([existsSync(dir), existsSync(aside)]).toEqual([false, false]);
    expect(yours()).toEqual(before);
    // Gone already: nothing to do.
    expect(removeSubscriptionHome('claude', ID)).toBeUndefined();
  });

  it('MCP servers you added there that yours doesn’t have are kept, without the account; none is, when yours has them all', () => {
    const linear = { type: 'http', url: 'https://mcp.example' };
    const mine = { command: 'mine', env: { KEY: 'k' } };
    vi.stubEnv('CLAUDE_CONFIG_DIR', claude);
    put(path.join(claude, '.claude.json'), JSON.stringify({ mcpServers: { linear, db: { command: 'old' } }, projects: { '/p': { mcpServers: { local: mine } } } }));
    const both = { mcpServers: { linear }, projects: { '/p': { hasTrustDialogAccepted: true, mcpServers: { local: mine, linear } } } };
    const account = { oauthAccount: { emailAddress: 'a@b.c' }, userID: 'u' };
    put(path.join(prepare().dir, '.claude.json'), JSON.stringify({ ...account, ...both }));
    expect(removeSubscriptionHome('claude', ID)).toBeUndefined();

    const before = yours();
    const { dir } = prepare();
    put(path.join(dir, 'mcp-servers.json'), 'a file of yours');
    // One of the same name that's set up otherwise is another server; one for a folder stays with its folder.
    put(path.join(dir, '.claude.json'), JSON.stringify({ ...account, mcpServers: { linear, db: mine }, projects: { '/p': { mcpServers: { local: mine } }, '/q': { lastCost: 1, mcpServers: { local: mine } } } }));
    const { at: kept, servers } = removeSubscriptionHome('claude', ID)!;
    expect([path.dirname(servers!), read(kept, 'mcp-servers.json')]).toEqual([kept, 'a file of yours']);
    expect(JSON.parse(readFileSync(servers!, 'utf8'))).toEqual({ mcpServers: { db: mine }, projects: { '/q': { mcpServers: { local: mine } } } });
    if (process.platform !== 'win32') expect(lstatSync(servers!).mode & 0o777).toBe(0o600);
    expect(readdirSync(kept)).toHaveLength(2);
    expect(yours()).toEqual(before);
  });

  it('nothing is deleted when it can’t go aside', () => {
    const { dir } = prepare();
    for (const name of ['CLAUDE.md', '.claude.json']) put(path.join(dir, name), name);
    put(aside);
    expect(() => removeSubscriptionHome('claude', ID)).toThrow(/Nothing was deleted/);
    expect([read(dir, 'CLAUDE.md'), read(dir, '.claude.json'), linked(dir, 'skills')]).toEqual(['CLAUDE.md', '.claude.json', path.join(claude, 'skills')]);
  });

  it.skipIf(process.platform === 'win32')('a login file that can’t be deleted never ends up among what’s kept: the folder is back, to try again', () => {
    const { dir } = prepare();
    put(path.join(dir, 'CLAUDE.md'), 'RULES');
    put(path.join(dir, 'backups', 'one'));
    chmodSync(path.join(dir, 'backups'), 0o500);
    expect(() => removeSubscriptionHome('claude', ID)).toThrow(/Try again/);
    expect([read(dir, 'CLAUDE.md'), readdirSync(aside)]).toEqual(['RULES', []]);
    chmodSync(path.join(dir, 'backups'), 0o700);
    expect(read(removeSubscriptionHome('claude', ID)!.at, 'CLAUDE.md')).toBe('RULES');
  });
});

describe.skipIf(process.platform === 'win32')('a subscription’s own credentials', () => {
  const OWN = {
    claude: ['.credentials.json', '.claude.json', 'mcp-needs-auth-cache.json'],
    codex: ['auth.json', '.credentials.json', 'gateway_oauth.json', 'secrets/codex_auth.age', 'models_cache.codex_work_desktop.json', 'installation_id'],
  } as const;

  it.each(['claude', 'codex'] as const)('are never a link to yours, nor yours touched by them (%s)', (runtime) => {
    const from = runtime === 'claude' ? claude : codex;
    for (const name of OWN[runtime]) put(path.join(from, name), 'yours');
    const { dir } = prepare(runtime);
    for (const name of OWN[runtime]) expect(existsSync(path.join(dir, name)), name).toBe(false);
    for (const name of OWN[runtime]) put(path.join(dir, name), 'its');
    expect(prepare(runtime)).toEqual({ dir });
    for (const name of OWN[runtime]) expect([read(dir, name), read(from, name)], name).toEqual(['its', 'yours']);
    expect(removeSubscriptionHome(runtime, ID)).toBeUndefined();
    for (const name of OWN[runtime]) expect(read(from, name), name).toBe('yours');
  });
});

describe.skipIf(process.platform === 'win32')('your own folders', () => {
  it('change in nothing but empty shared folders that weren’t there, whatever happens in a subscription’s', () => {
    for (const [name, text] of [['CLAUDE.md', 'v1'], ['settings.json', JSON.stringify(gateway)], ['agents/a.md', 'a'], ['.claude.json', '{}']] as const) put(path.join(claude, name), text);
    put(path.join(codex, 'auth.json'), 'a token');
    symlinkSync('/nowhere', path.join(claude, 'broken'));
    const before = yours();
    const had = new Set(readdirSync(claude));
    const { dir } = prepare();
    const its = prepare('codex').dir;
    // A CLI that writes a new file in place of a link, a folder in place of one, files of its own.
    for (const name of ['CLAUDE.md', 'settings.json']) {
      rmSync(path.join(dir, name));
      put(path.join(dir, name), '{"theme":"light","env":{"ANTHROPIC_API_KEY":"x"}}');
    }
    rmSync(path.join(dir, 'agents'));
    put(path.join(dir, 'agents', 'a.md'), 'another');
    put(path.join(dir, 'new.md'));
    rmSync(path.join(its, 'config.toml'));
    put(path.join(its, 'config.toml'), 'model = "x"');
    for (const runtime of ['claude', 'codex', 'claude'] as const) prepare(runtime);
    for (const runtime of ['claude', 'codex'] as const) removeSubscriptionHome(runtime, ID);
    expect(yours()).toEqual(before);
    for (const name of readdirSync(claude)) if (!had.has(name)) expect([name, readdirSync(path.join(claude, name))]).toEqual([name, []]);
  });

  it('need not be writable: a subscription works on them as they are', () => {
    chmodSync(claude, 0o555);
    const before = yours();
    const { dir } = prepare();
    expect([dir, linked(dir, 'settings.json')]).toEqual([subscriptionHomeDir('claude', ID), path.join(claude, 'settings.json')]);
    put(path.join(dir, 'CLAUDE.md'), 'there');
    expect(prepare()).toEqual({ dir });
    expect(read(removeSubscriptionHome('claude', ID)!.at, 'CLAUDE.md')).toBe('there');
    expect([yours(), readdirSync(claude)]).toEqual([before, ['settings.json']]);
    chmodSync(claude, 0o755);
  });
});
