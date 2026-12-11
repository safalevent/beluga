import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunInput } from '../src/agent/types.js';
import { claudeLaunchEnv, withAppsHost, withSignInHint, withZshCompat } from '../src/agent/runtime/claude/runner.js';
import { ZSH_COMPAT, ZSH_COMPAT_FILE } from '../src/agent/runtime/claude/zsh-compat.js';
import { failureTitle } from '../src/shared/run-failure.js';
import { room } from './runtime-conformance.js';

const sdk = vi.hoisted(() => ({ options: undefined as Options | undefined, during: undefined as ((options: Options, at: 'start' | 'run') => void) | undefined }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ options }: { options: Options }) => {
    sdk.options = options;
    sdk.during?.(options, 'start');
    async function* run() {
      sdk.during?.(options, 'run');
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', modelUsage: {}, total_cost_usd: 0, session_id: 's1' };
    }
    return Object.assign(run(), { interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, close: () => undefined });
  },
}));

const { createClaudeBackend } = await import('../src/agent/runtime/claude/runner.js');

const PLANTED = ['AWS_SECRET_ACCESS_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'BELUGA_PLAIN_MARKER'] as const;
const saved: Record<string, string | undefined> = {};
let planted = false;

function plant(): void {
  if (!planted) for (const key of PLANTED) saved[key] = process.env[key];
  planted = true;
  process.env.AWS_SECRET_ACCESS_KEY = 'planted-aws';
  process.env.ANTHROPIC_API_KEY = 'planted-api';
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'planted-oauth';
  process.env.BELUGA_PLAIN_MARKER = 'planted-plain';
}

function restore(): void {
  if (!planted) return;
  for (const key of PLANTED) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  planted = false;
}

function input(dir: string, extra: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    prompt: 'look',
    requesterName: 'mia',
    viaAgent: false,
    context: [],
    scope: 'folder',
    signal: new AbortController().signal,
    onEvent: () => undefined,
    onFileTouched: () => undefined,
    canUseTool: async () => true,
    place: { cwd: dir, additionalDirectories: [], autoEdit: false, onSession: () => undefined },
    ...extra,
  };
}

describe('a friend or guest Claude launch', () => {
  afterEach(() => {
    sdk.options = undefined;
    restore();
  });

  it('does not inherit the daemon environment, and still has PATH and HOME', async () => {
    plant();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-env-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { channel: 'room', env: { BELUGA_WORKTREE: dir, AWS_SECRET_ACCESS_KEY: 'from-the-run' } }));
    const env = sdk.options?.env;
    expect(env).toBeDefined();
    expect(env?.PATH).toBe(process.env.PATH);
    expect(env?.HOME).toBe(process.env.HOME);
    expect(env?.CI).toBe('1');
    expect(env?.BELUGA_WORKTREE).toBe(dir);
    expect(env?.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env?.BELUGA_PLAIN_MARKER).toBeUndefined();
  });

  it('keeps your own run’s environment, including a compaction and a dialogue', () => {
    plant();
    const own = claudeLaunchEnv({ ownerMcp: true, viaAgent: false, channel: 'room', autoCompactAt: 70 });
    expect(own?.AWS_SECRET_ACCESS_KEY).toBe('planted-aws');
    expect(own?.ANTHROPIC_API_KEY).toBe('planted-api');
    expect(own?.BELUGA_PLAIN_MARKER).toBe('planted-plain');
    expect(own?.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe('70');
    // Nothing passed in: your own Claude inherits the process, tokens included.
    expect(claudeLaunchEnv({ ownerMcp: true, viaAgent: false, channel: 'ws:1' })).toBeUndefined();
    // Compaction has none of the friend markers, so it keeps the daemon environment too.
    const compact = claudeLaunchEnv({ viaAgent: false, autoCompactAt: 80 });
    expect(compact?.AWS_SECRET_ACCESS_KEY).toBe('planted-aws');
    expect(claudeLaunchEnv({ viaAgent: false })).toBeUndefined();
    const dialogue = claudeLaunchEnv({ viaAgent: false, channel: 'room', vetTool: () => undefined, dialogue: {} as NonNullable<AgentRunInput['dialogue']>, autoCompactAt: 70 });
    expect(dialogue?.CLAUDE_CODE_OAUTH_TOKEN).toBe('planted-oauth');
    const guest = claudeLaunchEnv({ guest: true, ownerMcp: true, viaAgent: false });
    expect(guest?.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(guest?.PATH).toBe(process.env.PATH);
  });

  it('narrows a directory search so the credential file is not what runs', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-search-'));
    const dir = path.join(base, 'work');
    const outside = path.join(base, 'outside');
    mkdirSync(dir);
    mkdirSync(outside);
    writeFileSync(path.join(dir, 'notes.txt'), 'hello');
    writeFileSync(path.join(dir, 'credentials.json'), 'x');
    writeFileSync(path.join(outside, 'id_ed25519'), 'x');
    symlinkSync(path.join(outside, 'id_ed25519'), path.join(dir, 'alias.txt'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { channel: 'room' }));
    const hook = sdk.options?.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    const verdict = (await hook({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'KEY', path: dir }, tool_use_id: 't1' } as never, 't1', { signal: new AbortController().signal })) as {
      hookSpecificOutput?: { permissionDecision?: string; updatedInput?: { glob?: string } };
    };
    expect(verdict.hookSpecificOutput?.permissionDecision).toBe('allow');
    const glob = verdict.hookSpecificOutput?.updatedInput?.glob ?? '';
    expect(glob.startsWith('!')).toBe(true);
    expect(glob).toContain('credentials.json');
    expect(glob).toContain('alias.txt');
    const viaCanUse = await sdk.options?.canUseTool?.('Glob', { pattern: '**/*', path: dir }, { signal: new AbortController().signal, toolUseID: 't2' } as never);
    expect(viaCanUse).toMatchObject({ behavior: 'allow' });
    expect(String((viaCanUse as { updatedInput?: { pattern?: string } }).updatedInput?.pattern)).toContain('credentials.json');
    const listed = await hook({ hook_event_name: 'PreToolUse', tool_name: 'LS', tool_input: { path: dir }, tool_use_id: 't3' } as never, 't3', { signal: new AbortController().signal });
    expect(listed).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });
});

describe("a friend's run keeps Claude Code's own settings", () => {
  const friend = { channel: 'room', vetTool: () => undefined } as unknown as AgentRunInput;
  it('keeps where its config lives, its endpoint and a plain proxy; drops keys, tokens and a proxy with a password', () => {
    const env = claudeLaunchEnv(friend, {
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/Users/me/.claude-work',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      HTTPS_PROXY: 'http://proxy.example:3128',
      HTTP_PROXY: 'http://me:hunter2@proxy.example:3128',
      ANTHROPIC_API_KEY: 'sk-ant-planted',
      CLAUDE_CODE_OAUTH_TOKEN: 'planted',
    })!;
    expect(env.CLAUDE_CONFIG_DIR).toBe('/Users/me/.claude-work');
    expect(env.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(env.HTTPS_PROXY).toBe('http://proxy.example:3128');
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });
});

describe("a friend's run that can't sign in", () => {
  const signedOut = { kind: 'signed_out', detail: 'Invalid API key · Please run /login' } as const;
  const daemon = { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-planted' };

  it('says the owner signs Claude Code in with a variable friends never get', () => {
    const scrubbed = claudeLaunchEnv({ channel: 'room', vetTool: () => undefined } as unknown as AgentRunInput, daemon)!;
    const hinted = withSignInHint(signedOut, scrubbed, false, daemon);
    expect(hinted.envSignIn).toBe('ANTHROPIC_API_KEY');
    expect(failureTitle(hinted)).toContain('ANTHROPIC_API_KEY');
    expect(failureTitle(hinted)).not.toContain('isn’t signed in on this Mac');
    // An auth error from the API says it too; one about something else doesn't.
    expect(withSignInHint({ kind: 'api', detail: 'authentication_failed' }, scrubbed, false, daemon).envSignIn).toBe('ANTHROPIC_API_KEY');
    expect(withSignInHint({ kind: 'api', detail: 'overloaded' }, scrubbed, false, daemon).envSignIn).toBeUndefined();
  });

  it("leaves your own run's failure, and a sign-in that isn't from a variable, as they were", () => {
    expect(withSignInHint(signedOut, undefined, true, daemon)).toEqual(signedOut);
    expect(withSignInHint(signedOut, { PATH: '/usr/bin' }, false, { PATH: '/usr/bin' })).toEqual(signedOut);
    expect(withSignInHint({ kind: 'crash', detail: 'exit 1' }, { PATH: '/usr/bin' }, false, daemon).envSignIn).toBeUndefined();
  });
});

/** zsh-compat.sh (runtime/claude/zsh-compat.ts) reaches Claude Code on every kind of run, on top of the env it has. */
describe.skipIf(process.platform === 'win32')("zsh-compat in Claude Code's launch (Git Bash on Windows)", () => {
  const compatFile = (): string => path.join(process.env.BELUGA_HOME!, ZSH_COMPAT_FILE);
  afterEach(() => {
    sdk.options = undefined;
    vi.unstubAllEnvs();
    restore();
  });

  it('gives your own run the daemon environment with CLAUDE_ENV_FILE added', async () => {
    plant();
    vi.stubEnv('CLAUDE_ENV_FILE', '');
    vi.stubEnv('CLAUDE_CODE_SHELL', '');
    vi.stubEnv('SHELL', '/bin/zsh');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-zsh-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { ownerMcp: true, channel: 'ws:1' }));
    const env = sdk.options?.env;
    expect(env?.CLAUDE_ENV_FILE).toBe(compatFile());
    expect(readFileSync(compatFile(), 'utf8')).toBe(ZSH_COMPAT);
    // Still everything your own run inherits.
    expect(env?.ANTHROPIC_API_KEY).toBe('planted-api');
    expect(env?.PATH).toBe(process.env.PATH);
    const append = (sdk.options?.systemPrompt as { append?: string } | undefined)?.append ?? '';
    if (existsSync('/bin/zsh')) expect(append).toContain('set up to take common bash');
  });

  it("gives a friend's scrubbed run the file, and still none of the daemon's secrets", async () => {
    plant();
    vi.stubEnv('CLAUDE_ENV_FILE', '');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-zsh-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { channel: 'room', env: { BELUGA_WORKTREE: dir } }));
    const env = sdk.options?.env;
    expect(env?.CLAUDE_ENV_FILE).toBe(compatFile());
    expect(env?.CI).toBe('1');
    expect(env?.BELUGA_WORKTREE).toBe(dir);
    expect(env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env?.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it('leaves your own CLAUDE_ENV_FILE: your run inherits it as it was', async () => {
    vi.stubEnv('CLAUDE_ENV_FILE', '/x/yours.sh');
    vi.stubEnv('CLAUDE_CODE_SHELL', '');
    vi.stubEnv('SHELL', '/bin/zsh');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-zsh-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { ownerMcp: true, channel: 'ws:1' }));
    expect(sdk.options?.env).toBeUndefined();
    const append = (sdk.options?.systemPrompt as { append?: string } | undefined)?.append ?? '';
    if (existsSync('/bin/zsh')) expect(append).toContain('Your shell commands run in zsh, not bash.');
  });

  it('adds nothing when there is nothing to add', () => {
    expect(withZshCompat(undefined, {})).toBeUndefined();
    const scrubbed = { PATH: '/usr/bin', CI: '1' };
    expect(withZshCompat(scrubbed, {})).toBe(scrubbed);
    expect(withZshCompat(scrubbed, { CLAUDE_ENV_FILE: '/b/zsh-compat.sh' })).toEqual({ ...scrubbed, CLAUDE_ENV_FILE: '/b/zsh-compat.sh' });
    expect(withZshCompat(undefined, { CLAUDE_ENV_FILE: '/b/zsh-compat.sh' }, { PATH: '/bin' })).toEqual({ PATH: '/bin', CLAUDE_ENV_FILE: '/b/zsh-compat.sh' });
  });
});

/** A run that draws MCP Apps tells its servers so (CLAUDE_CODE_MCP_APPS_HOST): they send their view-only `_meta` then. */
describe('the MCP Apps host flag in Claude Code’s launch', () => {
  afterEach(() => {
    sdk.options = undefined;
    restore();
  });

  it('is on for a run you watch, over the environment it inherits', async () => {
    plant();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-apps-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { ownerMcp: true, appsShown: true, channel: 'ws:1' }));
    expect(sdk.options?.env?.CLAUDE_CODE_MCP_APPS_HOST).toBe('1');
    expect(sdk.options?.env?.ANTHROPIC_API_KEY).toBe('planted-api');
  });

  it('is off for your own run nobody watches (a Sentinel run, an external agent’s): its answer is all that is read', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-apps-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { ownerMcp: true, channel: 'ws:1', env: { BELUGA_WORKTREE: dir } }));
    expect(sdk.options?.env?.CLAUDE_CODE_MCP_APPS_HOST).toBeUndefined();
  });

  it('is off for a friend’s or a guest’s run (they draw no app)', async () => {
    plant();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-launch-apps-'));
    const backend = createClaudeBackend({ cwd: dir, autoEdit: false, additionalDirectories: [], bridge: room });
    await backend.run(input(dir, { channel: 'room', env: { BELUGA_WORKTREE: dir } }));
    expect(sdk.options?.env?.CLAUDE_CODE_MCP_APPS_HOST).toBeUndefined();
    await backend.run(input(dir, { guest: true, ownerMcp: true, appsShown: true, channel: 'room' }));
    expect(sdk.options?.env?.CLAUDE_CODE_MCP_APPS_HOST).toBeUndefined();
  });

  it('adds the flag only to a run whose apps are tracked and shown', () => {
    const scrubbed = { PATH: '/usr/bin', CI: '1' };
    expect(withAppsHost(undefined, { ownerMcp: true, appsShown: true }, { PATH: '/bin' })).toEqual({ PATH: '/bin', CLAUDE_CODE_MCP_APPS_HOST: '1' });
    expect(withAppsHost(scrubbed, { ownerMcp: true, appsShown: true })).toEqual({ ...scrubbed, CLAUDE_CODE_MCP_APPS_HOST: '1' });
    expect(withAppsHost(scrubbed, { ownerMcp: true })).toBe(scrubbed);
    expect(withAppsHost(scrubbed, { ownerMcp: true, appsShown: true, guest: true })).toBe(scrubbed);
    expect(withAppsHost(undefined, { appsShown: true })).toBeUndefined();
  });
});

describe('on another subscription', () => {
  it('a run, a side call and a side question carry none of the keys or routes of your first one; a run keeps them for its commands', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-added-'));
    vi.stubEnv('BELUGA_HOME', dir);
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://gateway.example');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'mine');
    const signInEnv = () => ({ CLAUDE_CONFIG_DIR: '/its' });
    const backend = createClaudeBackend({ cwd: dir, autoEdit: true, additionalDirectories: [], bridge: room, signInEnv });
    const seen: Array<NodeJS.ProcessEnv> = [];
    await backend.run(input(dir, { ownerMcp: true, env: { ANTHROPIC_API_KEY: 'project' } }));
    seen.push(sdk.options!.env!);
    await backend.run(input(dir, { channel: 'ws:a' }));
    seen.push(sdk.options!.env!);
    await backend.btw!({ question: 'q', cwd: dir, signal: new AbortController().signal, onText: () => undefined });
    seen.push(sdk.options!.env!);
    await backend.nameTask?.('fix the login').catch(() => undefined);
    seen.push(sdk.options!.env!);
    for (const env of seen) {
      expect(env.CLAUDE_CONFIG_DIR).toBe('/its');
      for (const name of ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']) expect(name in env, name).toBe(false);
    }
    expect(seen[0]).toMatchObject({ BELUGA_SHELL_ANTHROPIC_API_KEY: 'project', BELUGA_SHELL_CLAUDE_CODE_OAUTH_TOKEN: 'mine' });
    // A friend's commands get no token of yours there either.
    expect(seen[1]).not.toHaveProperty('BELUGA_SHELL_CLAUDE_CODE_OAUTH_TOKEN');
    vi.unstubAllEnvs();
  });
});

describe('settings over yours, on another subscription', () => {
  const its = { CLAUDE_CONFIG_DIR: '/its' };
  const started = async (dir: string, more: Partial<AgentRunInput>, added = true): Promise<Options> => {
    const backend = createClaudeBackend({ cwd: dir, autoEdit: true, additionalDirectories: [], bridge: room, ...(added ? { signInEnv: () => its } : {}) });
    await backend.run(input(dir, { ownerMcp: true, ...more }));
    return sdk.options!;
  };

  it('take out every key and route your settings.json may have, and keep to its own Keychain item', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-over-'));
    vi.stubEnv('BELUGA_HOME', dir);
    vi.stubEnv('BELUGA_CLAUDE_HOME', dir);
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_NEW_ROUTE: 'x', EDITOR: 'vim' } }));
    const { settings, env } = await started(dir, {});
    expect(settings).toMatchObject({ apiKeyHelper: '', awsAuthRefresh: '', modelOverrides: {}, env: { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_FOUNDRY: '', CLAUDE_CONFIG_DIR: '/its', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/its' } });
    // One a newer Claude Code has, named in yours.
    expect((settings as { env: object }).env).toHaveProperty('ANTHROPIC_NEW_ROUTE', '');
    expect((settings as { env: object }).env).not.toHaveProperty('EDITOR');
    // Its commands get each of them back, or unset.
    expect(env!.BELUGA_SHELL_HELD).toContain('ANTHROPIC_BASE_URL:');
    expect(env!.BELUGA_SHELL_HELD).toContain('CLAUDE_SECURESTORAGE_CONFIG_DIR:');
    expect(env!.BELUGA_SHELL_ANTHROPIC_NEW_ROUTE).toBe('x');
    vi.unstubAllEnvs();
  });

  it('go over the ones your launch flags name too; on your first one those are yours as ever', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-flag-'));
    vi.stubEnv('BELUGA_HOME', dir);
    writeFileSync(path.join(dir, 'mine.json'), JSON.stringify({ theme: 'light', apiKeyHelper: 'get-key', forceLoginGatewayUrl: 'https://gateway.example', env: { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_NEW_ROUTE: 'x', EDITOR: 'vim' } }));
    const launchArgs = { claude: ['--settings', 'mine.json', '--verbose'] };
    let given: { file: string; mode: number; settings: Record<string, unknown> } | undefined;
    sdk.during = ({ settings }) => {
      const file = settings as string;
      given = { file, mode: statSync(file).mode & 0o777, settings: JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> };
    };
    // A file only you can read, there for the run: what yours says never shows in `ps`.
    const added = await started(dir, { launchArgs });
    expect([added.settings, added.extraArgs]).toEqual([given!.file, { verbose: null }]);
    if (process.platform !== 'win32') expect(given!.mode).toBe(0o600);
    expect(given!.settings).toMatchObject({ theme: 'light', apiKeyHelper: '', env: { ANTHROPIC_BASE_URL: '', EDITOR: 'vim' } });
    expect(JSON.stringify(given!.settings)).not.toMatch(/gateway\.example|get-key|NEW_ROUTE/);
    expect(existsSync(given!.file)).toBe(false);
    // Gone too when the run can't start, or fails.
    const read = sdk.during;
    for (const failsAt of ['start', 'run']) {
      const before = given!.file;
      sdk.during = (options, at) => {
        read(options, at);
        if (at === failsAt) throw new Error('crashed');
      };
      await expect(started(dir, { launchArgs })).rejects.toThrow('crashed');
      expect([given!.file === before, existsSync(given!.file)], failsAt).toEqual([false, false]);
    }
    sdk.during = undefined;
    const first = await started(dir, { launchArgs }, false);
    expect([first.settings, first.extraArgs]).toEqual([undefined, { settings: 'mine.json', verbose: null }]);
    vi.unstubAllEnvs();
  });
});
