import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as home from '../src/agent/runtime/subscription-home.js';
import { mentionsSecret } from '../src/agent/policy.js';
import { isSecretPath } from '../src/core/shares.js';

const { removeSubscriptionHome, subscriptionHomeDir } = home;
const prepareSubscriptionHome = (runtime: 'claude' | 'codex', id: string): string => home.prepareSubscriptionHome(runtime, id).dir;
const subscriptionEnv = (runtime: 'claude' | 'codex', id: string): Record<string, string> => home.subscriptionEnv(runtime, id).env;
const ID = 'sub-aaaaaaaa';
const saved = { ...process.env };
let root: string;
let claude: string;
let codex: string;
const put = (file: string, text = 'x'): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const linked = (dir: string, name: string): string | undefined => (existsSync(path.join(dir, name)) && lstatSync(path.join(dir, name)).isSymbolicLink() ? readlinkSync(path.join(dir, name)) : undefined);

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-subs-')));
  claude = path.join(root, '.claude');
  codex = path.join(root, '.codex');
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = claude;
  process.env.BELUGA_CODEX_HOME = codex;
  put(path.join(claude, 'skills', 'hello', 'SKILL.md'));
  put(path.join(claude, 'settings.json'), '{"theme":"dark"}');
  put(path.join(codex, 'config.toml'));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

describe('a subscription’s own folder', () => {
  it.skipIf(process.platform === 'win32')('shares everything of Claude Code but the sign-in and what belongs to the account', () => {
    for (const own of ['.credentials.json', 'remote-settings.json', 'policy-limits.json', 'mcp-needs-auth-cache.json', 'backups/a.json']) put(path.join(claude, own));
    const dir = prepareSubscriptionHome('claude', ID);
    expect(dir).toBe(subscriptionHomeDir('claude', ID));
    expect(linked(dir, 'skills')).toBe(path.join(claude, 'skills'));
    expect(linked(dir, 'settings.json')).toBe(path.join(claude, 'settings.json'));
    // The conversations, even when you had none yet: they must land in the one place.
    expect(linked(dir, 'projects')).toBe(path.join(claude, 'projects'));
    for (const own of ['.credentials.json', 'remote-settings.json', 'policy-limits.json', 'mcp-needs-auth-cache.json', 'backups']) expect(existsSync(path.join(dir, own)), own).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('keeps its own sign-in when it’s prepared again, and takes what you added meanwhile', () => {
    const dir = prepareSubscriptionHome('claude', ID);
    const signIn = put(path.join(dir, '.credentials.json'), 'its own');
    const account = put(path.join(dir, '.claude.json'), '{"oauthAccount":{"emailAddress":"a@b.c"}}');
    put(path.join(claude, 'agents', 'x.md'));
    prepareSubscriptionHome('claude', ID);
    expect(readFileSync(signIn, 'utf8')).toBe('its own');
    expect(readFileSync(account, 'utf8')).toContain('a@b.c');
    expect(linked(dir, 'agents')).toBe(path.join(claude, 'agents'));
  });

  it.skipIf(process.platform === 'win32')('shares Codex’s settings, conversations and locks, and leaves its sign-in and databases where they are', () => {
    for (const own of ['auth.json', 'auth.json.lock', 'models_cache.json', 'state_5.sqlite', 'state_5.sqlite-wal']) put(path.join(codex, own));
    const dir = prepareSubscriptionHome('codex', ID);
    for (const shared of ['config.toml', 'sessions', 'archived_sessions', 'thread-writer-locks']) expect(linked(dir, shared), shared).toBe(path.join(codex, shared));
    for (const own of ['auth.json', 'auth.json.lock', 'models_cache.json', 'state_5.sqlite', 'state_5.sqlite-wal']) expect(existsSync(path.join(dir, own)), own).toBe(false);
    expect(subscriptionEnv('codex', ID)).toEqual({ CODEX_HOME: dir, CODEX_SQLITE_HOME: codex });
  });

  it.skipIf(process.platform === 'win32')('a folder Codex would make there first is yours from the start, so it never splits in two', () => {
    const dir = prepareSubscriptionHome('codex', ID);
    for (const shared of ['mcp-oauth-locks', 'skills', 'plugins', 'memories']) expect(linked(dir, shared), shared).toBe(path.join(codex, shared));
  });

  it('keeps each account’s model catalogs and encrypted sign-in apart', () => {
    for (const own of ['models_cache.codex_work_desktop.json', 'secrets/codex_auth.age', 'gateway_oauth.json']) put(path.join(codex, own));
    const dir = prepareSubscriptionHome('codex', ID);
    for (const own of ['models_cache.codex_work_desktop.json', 'secrets', 'gateway_oauth.json']) expect(existsSync(path.join(dir, own)), own).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('takes your plugin marketplaces along, and nothing else of Codex’s temporary folder', () => {
    for (const name of ['bundled-marketplaces/openai-bundled/x', 'marketplaces/mine/x', 'plugins/x']) put(path.join(codex, '.tmp', name));
    const dir = prepareSubscriptionHome('codex', ID);
    // Not the folder itself: Codex refuses to run git in one that leads out of its home.
    expect(linked(dir, '.tmp')).toBeUndefined();
    for (const name of ['bundled-marketplaces', 'marketplaces']) expect(linked(path.join(dir, '.tmp'), name), name).toBe(path.join(codex, '.tmp', name));
    expect(existsSync(path.join(dir, '.tmp', 'plugins'))).toBe(false);
  });

  it('points Claude Code at it, with nothing set empty', () => {
    expect(subscriptionEnv('claude', ID)).toEqual({ CLAUDE_CONFIG_DIR: subscriptionHomeDir('claude', ID) });
  });

  it('removing it leaves everything it shared', () => {
    const transcript = put(path.join(claude, 'projects', 'p', 's.jsonl'), 'history');
    const dir = prepareSubscriptionHome('claude', ID);
    put(path.join(dir, '.claude.json'));
    removeSubscriptionHome('claude', ID);
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(transcript, 'utf8')).toBe('history');
    expect(existsSync(path.join(claude, 'skills', 'hello', 'SKILL.md'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('an agent may read your skills through it, never what is its own', () => {
    const dir = prepareSubscriptionHome('claude', ID);
    put(path.join(dir, '.claude.json'));
    expect(isSecretPath(path.join(dir, 'skills', 'hello', 'SKILL.md'))).toBe(false);
    expect(isSecretPath(path.join(dir, '.claude.json'))).toBe(true);
    expect(isSecretPath(path.join(dir, 'not-there', 'x'))).toBe(true);
    expect(isSecretPath(dir)).toBe(true);
    expect(isSecretPath(path.join(subscriptionHomeDir('codex', ID), 'auth.json'))).toBe(true);
  });
});

describe('a command', () => {
  it('that names another subscription’s sign-in file is refused, a skill’s is not', () => {
    expect(mentionsSecret('cat ~/.beluga/subscriptions/codex/sub-aaaaaaaa/auth.json')).toBe(true);
    expect(mentionsSecret('cat ~/.beluga/subscriptions/claude/sub-aaaaaaaa/.claude.json')).toBe(true);
    expect(mentionsSecret('sh ~/.beluga/subscriptions/claude/sub-aaaaaaaa/skills/x/run.sh')).toBe(false);
  });
});
