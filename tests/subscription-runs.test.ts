import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeTerminal } from '../src/agent/runtime/claude/terminal.js';
import { heldForCommands, onSubscription } from '../src/agent/runtime/claude/sign-in-env.js';
import { heldEnvFile } from '../src/agent/runtime/claude/zsh-compat.js';
import { claudeStatus } from '../src/agent/runtime/claude/status.js';
import { createCodexRuntime } from '../src/agent/runtime/codex/index.js';
import { AT_OPENAI, type ConnectOptions, connectOn } from '../src/agent/runtime/codex/app-server.js';
import { commandEnv } from '../src/agent/runtime/codex/command-env.js';
import { signInCommand, signOutCommand } from '../src/agent/runtime/registry.js';
import { ROUTING_NAMES } from '../src/agent/runtime/routing-env.js';
import { signInScript } from '../src/core/sign-in-script.js';
import { ToolHost } from '../src/agent/tool-host.js';
import type { AgentRunInput, RoomBridge } from '../src/agent/types.js';
import { FakeCodex } from './fake-codex.js';

const bridge = { selfName: () => 'me', listPeers: () => [], reportUsage: () => undefined } as unknown as RoomBridge;
const temp = (name: string): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-${name}-`)));
const signInEnv = (): Record<string, string> => ({ CODEX_HOME: '/subs/codex' });

afterEach(() => vi.unstubAllEnvs());

describe('Claude Code on another subscription', () => {
  it('gets none of the keys and routes of your first one, from the run or the daemon; without one, nothing is set', () => {
    expect(onSubscription(undefined, undefined)).toBeUndefined();
    expect(onSubscription({ A: '1' }, undefined)).toEqual({ A: '1' });
    const daemon = { HOME: '/h', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://gateway.example', CLAUDE_CODE_USE_MANTLE: '1', ANTHROPIC_PROFILE: 'p', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/x', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' };
    expect(onSubscription(undefined, { CLAUDE_CONFIG_DIR: '/b' }, daemon)).toEqual({ HOME: '/h', CLAUDE_CONFIG_DIR: '/b', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' });
  });

  it('its terminal signs in there, goes straight to the conversation, and has your MCP servers', async () => {
    const home = temp('term-home');
    const yours = temp('term-claude');
    const its = temp('term-sub');
    const cwd = temp('term-cwd');
    vi.stubEnv('CLAUDE_CONFIG_DIR', yours);
    writeFileSync(path.join(yours, '.claude.json'), JSON.stringify({ theme: 'light', mcpServers: { linear: { type: 'http', url: 'https://mcp.example' } } }));
    writeFileSync(path.join(cwd, 'mine.json'), '{"theme":"light","env":{"ANTHROPIC_BASE_URL":"x","MY_TOKEN":"secret-1b2c"}}');
    const host = new ToolHost({ command: 'beluga', args: [] });
    const input = { prompt: '', requesterName: 'me', viaAgent: false, context: [], ownerMcp: true, launchArgs: { claude: ['--settings=mine.json'] }, place: { cwd, autoEdit: true, additionalDirectories: [], resume: 's1' }, signal: new AbortController().signal, onEvent: () => undefined } as unknown as AgentRunInput;
    const launch = await claudeTerminal(input, { add: () => 1 }, { bridge, claudePath: '/bin/claude', toolHost: host, node: '/bin/node', home, signInEnv: () => ({ CLAUDE_CONFIG_DIR: its }) });
    expect(launch.env?.CLAUDE_CONFIG_DIR).toBe(its);
    expect(launch.args).toContain('--resume');
    // One --settings: Beluga's hooks, yours, and over them nothing of your first subscription's.
    expect(launch.args.filter((a) => a.startsWith('--settings'))).toEqual(['--settings']);
    expect(launch.args.join(' ')).not.toContain('secret-1b2c');
    const settings = launch.args[launch.args.indexOf('--settings') + 1]!;
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toMatchObject({ theme: 'light', hooks: { PreToolUse: [{}] }, env: { ANTHROPIC_BASE_URL: '', MY_TOKEN: 'secret-1b2c', CLAUDE_SECURESTORAGE_CONFIG_DIR: its } });
    const trusted = JSON.parse(readFileSync(path.join(its, '.claude.json'), 'utf8')) as { projects: Record<string, unknown>; hasCompletedOnboarding?: boolean };
    expect(Object.values(trusted.projects)).toContainEqual({ hasTrustDialogAccepted: true });
    expect(trusted.hasCompletedOnboarding).toBe(true);
    expect(JSON.parse(readFileSync(path.join(yours, '.claude.json'), 'utf8'))).not.toHaveProperty('projects');
    const config = JSON.parse(readFileSync(launch.args[launch.args.indexOf('--mcp-config') + 1]!, 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(config.mcpServers.linear).toMatchObject({ url: 'https://mcp.example' });
    launch.close();
    expect(existsSync(settings)).toBe(false);
    await host.close();
  });

  describe.skipIf(process.platform === 'win32')('its commands see what they would on your first one', () => {
    /** What a command Claude Code runs sees: the script in CLAUDE_ENV_FILE, then the command, in one shell. */
    const seenBy = (shell: string, env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
      const whole = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter((e): e is [string, string] => e[1] !== undefined));
      const script = whole.CLAUDE_ENV_FILE ? readFileSync(whole.CLAUDE_ENV_FILE, 'utf8') : '';
      const out = execFileSync(shell, ['-c', `${script}\n:\nenv`], { env: whole, encoding: 'utf8' });
      return Object.fromEntries(out.split('\n').flatMap((l) => (/^\w+=/.test(l) && !/^(_|SHLVL|BELUGA_GATE\w*|\w*GATE_(URL|TOKEN))=/.test(l) ? [[l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]] : [])));
    };
    const envOf = async (signIn: boolean, opts: { home: string; its: string; cwd: string }): Promise<Readonly<Record<string, string | undefined>>> => {
      const host = new ToolHost({ command: 'beluga', args: [] });
      const input = { prompt: '', requesterName: 'me', viaAgent: false, context: [], ownerMcp: true, env: { ANTHROPIC_API_KEY: 'project key', ANTHROPIC_BASE_URL: 'http://project', A: 'it’s "1" $HOME' }, place: { cwd: opts.cwd, autoEdit: true, additionalDirectories: [], resume: 's1' }, signal: new AbortController().signal, onEvent: () => undefined } as unknown as AgentRunInput;
      const launch = await claudeTerminal(input, { add: () => 1 }, { bridge, claudePath: '/bin/claude', toolHost: host, node: '/bin/node', home: opts.home, ...(signIn ? { signInEnv: () => ({ CLAUDE_CONFIG_DIR: opts.its }) } : {}) });
      launch.close();
      await host.close();
      return launch.env;
    };

    it.each(['/bin/bash', '/bin/zsh'].filter((shell) => existsSync(shell)).flatMap((shell) => [[shell, false], [shell, true]] as const))('in %s (a CLAUDE_ENV_FILE of your own: %s)', async (shell, ownFile) => {
      const opts = { home: temp('held-home'), its: temp('held-sub'), cwd: temp('held-cwd') };
      const yours = temp('held-claude');
      vi.stubEnv('CLAUDE_CONFIG_DIR', yours);
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'daemon token');
      vi.stubEnv('CLAUDE_CODE_USE_FOUNDRY', '');
      if (ownFile) {
        writeFileSync(path.join(yours, 'own.sh'), 'export FROM_MINE=1\n');
        vi.stubEnv('CLAUDE_ENV_FILE', path.join(yours, 'own.sh'));
      }
      const added = await envOf(true, opts);
      // Claude Code itself has none of them, under their own names.
      for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_FOUNDRY']) expect({ ...process.env, ...added }[name], name).toBeUndefined();
      const there = seenBy(shell, added);
      expect(there).toEqual(seenBy(shell, await envOf(false, opts)));
      expect(there).toMatchObject({ ANTHROPIC_API_KEY: 'project key', ANTHROPIC_BASE_URL: 'http://project', CLAUDE_CONFIG_DIR: yours, ...(ownFile ? { FROM_MINE: '1' } : {}) });
    });

    it('also what your Claude settings add, and nothing that was not there is left', () => {
      const env = heldForCommands({ PATH: process.env.PATH }, { CLAUDE_CONFIG_DIR: '/its' }, { file: heldEnvFile(temp('held'))!, settings: { ANTHROPIC_BASE_URL: 'https://gateway.example' } });
      expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
      const seen = seenBy('/bin/bash', { ...Object.fromEntries(Object.keys(process.env).map((name) => [name, undefined])), ...env });
      expect(seen).toMatchObject({ ANTHROPIC_BASE_URL: 'https://gateway.example' });
      expect(Object.keys(seen).filter((name) => /^(BELUGA_SHELL|CLAUDE_)/.test(name))).toEqual([]);
    });
  });

  it('is asked whether it is signed in on its own', async () => {
    const asked: unknown[] = [];
    const run = async (_bin: string, args: readonly string[], env?: NodeJS.ProcessEnv) => {
      // Global options go before the command.
      asked.push(env?.CLAUDE_CONFIG_DIR, args[0], args.slice(2).join(' '));
      return { code: 0, stdout: '{"loggedIn":false}' };
    };
    expect(await claudeStatus({ bin: '/bin/claude', run, signInEnv: () => ({ CLAUDE_CONFIG_DIR: '/b' }) })).toMatchObject({ state: 'signed_out' });
    expect(asked).toEqual(['/b', '--settings', 'auth status --json']);
    asked.length = 0;
    await claudeStatus({ bin: '/bin/claude', run });
    expect(asked).toEqual([undefined, 'auth', '--json']);
  });
});

describe('Codex on another subscription', () => {
  it('every app-server it starts is there: a turn, a side call, usage, models, MCP servers, the status', async () => {
    const codex = new FakeCodex();
    const homes: Array<string | undefined> = [];
    const connect = (opts: ConnectOptions) => {
      homes.push(opts.env?.CODEX_HOME);
      return codex.connect(opts);
    };
    const rt = createCodexRuntime({ connect });
    const cwd = temp('codex');
    const backend = rt.create({ cwd, autoEdit: true, additionalDirectories: [], bridge, signInEnv });
    await backend.run({ prompt: 'hi', requesterName: 'me', viaAgent: false, context: [], ownerMcp: true, scope: 'full', signal: new AbortController().signal, onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true } as unknown as AgentRunInput);
    await backend.refreshUsage?.();
    await backend.listModels?.();
    await backend.mcpServers?.([]);
    await backend.nameTask?.('fix the login').catch(() => undefined);
    await rt.complete({ prompt: 'x', system: 'y', cwd, signInEnv }).catch(() => undefined);
    await rt.status?.(signInEnv);
    expect(homes.length).toBeGreaterThanOrEqual(7);
    expect(new Set(homes)).toEqual(new Set(['/subs/codex']));
  });
});

describe('Codex on another subscription, when your first one goes through a gateway', () => {
  const runOn = async (codex: FakeCodex, opts: { signInEnv?: () => Record<string, string>; severalSignIns?: () => boolean; env?: Record<string, string>; resume?: string }) => {
    let got: ConnectOptions | undefined;
    if (opts.resume) codex.threads.add(opts.resume);
    const backend = createCodexRuntime({ connect: (o) => ((got = o), codex.connect(o)) }).create({ cwd: temp('codex'), autoEdit: true, additionalDirectories: [], bridge, ...(opts.signInEnv ? { signInEnv: opts.signInEnv } : {}), ...(opts.severalSignIns ? { severalSignIns: opts.severalSignIns } : {}) });
    const sessions: string[] = [];
    await backend.run({ prompt: 'hi', requesterName: 'me', viaAgent: false, context: [], ownerMcp: true, scope: 'full', ...(opts.env ? { env: opts.env } : {}), place: { cwd: temp('codex-place'), autoEdit: true, additionalDirectories: [], ...(opts.resume ? { resume: opts.resume } : {}), onSession: (id: string) => void sessions.push(id) }, signal: new AbortController().signal, onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true } as unknown as AgentRunInput);
    return { got: got!, sessions };
  };
  const opened = (codex: FakeCodex, method: string) => codex.requests.filter((r) => r.method === method).map((r) => r.params as { modelProvider?: string; config: Record<string, unknown> });

  it('no token of yours reaches it, its commands still get them, and its own folder stays out of their sight', async () => {
    vi.stubEnv('CODEX_HOME', undefined);
    const codex = new FakeCodex();
    const { got } = await runOn(codex, { signInEnv, env: { CODEX_ACCESS_TOKEN: 'yours', OPENAI_API_KEY: 'project' } });
    expect(got.env).toMatchObject({ CODEX_HOME: '/subs/codex', OPENAI_API_KEY: 'project' });
    expect(got.env).not.toHaveProperty('CODEX_ACCESS_TOKEN');
    expect(opened(codex, 'thread/start')[0]!.config).toMatchObject({ 'shell_environment_policy.exclude': ['CODEX_HOME'], 'shell_environment_policy.set': { CODEX_ACCESS_TOKEN: 'yours' } });
  });

  it('a conversation that began at your gateway goes on as a copy at OpenAI, never at the gateway with its login', async () => {
    const codex = new FakeCodex();
    codex.modelProvider = 'gw';
    const { sessions } = await runOn(codex, { signInEnv, resume: 't-old' });
    expect(opened(codex, 'thread/fork')).toEqual([expect.objectContaining({ threadId: 't-old', modelProvider: 'openai' })]);
    expect(sessions.at(-1)).not.toBe('t-old');
  });

  it('on your first one a conversation goes where your config says, and as ever when you have no other', async () => {
    const codex = new FakeCodex();
    codex.config = { model_provider: 'gw' };
    await runOn(codex, { severalSignIns: () => true, resume: 't-old' });
    expect(opened(codex, 'thread/fork')).toEqual([expect.objectContaining({ modelProvider: 'gw' })]);
    const alone = new FakeCodex();
    alone.config = { model_provider: 'gw' };
    await runOn(alone, { resume: 't-old' });
    expect(opened(alone, 'thread/fork')).toEqual([]);
  });
});

describe('what Codex’s commands see', () => {
  const its = { CODEX_HOME: '/its', PATH: '/bin' };
  it('follows your own policy: what it keeps back stays back', () => {
    const mains = { PATH: '/bin', CODEX_ACCESS_TOKEN: 't', CODEX_API_KEY: 'k' };
    expect(commandEnv(mains, its, { exclude: ['FOO_*', '*_key'] })).toEqual({ 'shell_environment_policy.exclude': ['FOO_*', '*_key', 'CODEX_HOME'], 'shell_environment_policy.set': { CODEX_ACCESS_TOKEN: 't' } });
    expect(commandEnv(mains, its, { ignore_default_excludes: false })).toEqual({ 'shell_environment_policy.exclude': ['CODEX_HOME'] });
    expect(commandEnv(mains, its, { filters: { 'CODEX_ACC*': 'exclude', '*': 'include' } })).toEqual({ 'shell_environment_policy.filters': { CODEX_HOME: 'exclude' }, 'shell_environment_policy.set': { CODEX_API_KEY: 'k' } });
    expect(commandEnv(mains, its, { inherit: 'core' })).toEqual({});
    // A CODEX_HOME of yours is what they see.
    expect(commandEnv({ ...mains, CODEX_HOME: '/mine' }, its, { exclude: ['*_TOKEN', '*_KEY'] })).toEqual({ 'shell_environment_policy.set': { CODEX_HOME: '/mine' } });
  });
});

describe('Codex’s own plugins on another subscription', () => {
  const started = async (home: string, args?: readonly string[]): Promise<readonly string[] | undefined> => {
    let got: readonly string[] | undefined;
    const connect = connectOn((opts) => ((got = opts.args), new FakeCodex().connect(opts)), () => ({ CODEX_HOME: home }));
    await connect({ cwd: home, env: {}, ...(args ? { args } : {}) });
    return got;
  };

  it('are looked for in that folder: your config names yours, and Codex takes them from its own home only', async () => {
    const home = temp('codex-home');
    mkdirSync(path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled'), { recursive: true });
    const override = ['-c', `marketplaces.openai-bundled.source=${path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled')}`];
    expect(await started(home)).toEqual([...override, ...AT_OPENAI]);
    // Your own launch flags come after, so they win; but never over where its login goes.
    expect(await started(home, ['-c', 'model_provider=gw'])).toEqual([...override, '-c', 'model_provider=gw', ...AT_OPENAI]);
  });

  it('nothing is passed for them when there are none', async () => {
    expect(await started(temp('codex-bare'))).toEqual(AT_OPENAI);
  });
});

describe('signing in', () => {
  const its = { env: { CLAUDE_CONFIG_DIR: "/home/o'b/subs" }, without: ROUTING_NAMES.claude };

  it('runs the provider’s own sign-in, in that subscription’s folder', () => {
    const command = signInCommand('claude', its.env)!;
    expect(signInCommand('claude')!.slice(1)).toEqual(['auth', 'login']);
    expect(signOutCommand('claude', its.env)).toEqual(expect.arrayContaining(['--settings', 'auth', 'logout']));
    const mac = signInScript('claude', command, 'darwin', () => false, its)!.content;
    expect(mac).toContain(`export CLAUDE_CONFIG_DIR='/home/o'\\''b/subs'\n`);
    expect(mac).toContain('auth login');
    const windows = signInScript('claude', command, 'win32', () => false, { ...its, env: { CODEX_HOME: 'C:\\a b' } })!.content;
    expect(windows).toContain('set "CODEX_HOME=C:\\a b"\r\n');
    expect(windows).toContain('findstr /i /b /l "ANTHROPIC_ ');
    expect(signInScript('claude', command, 'darwin')!.content).not.toMatch(/export|unset/);
  });

  it.skipIf(process.platform === 'win32')('with nothing your shell sets for your first one', () => {
    const script = signInScript('claude', ['/usr/bin/env'], 'darwin', () => false, its)!.content.replace('clear\n', '');
    const out = execFileSync('/bin/sh', ['-c', script], { env: { PATH: '/usr/bin:/bin', ANTHROPIC_BASE_URL: 'https://gateway.example', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/x', CLAUDE_CODE_USE_FOUNDRY: '1', KEPT: '1' }, encoding: 'utf8' });
    expect(out).not.toMatch(/gateway|SECURESTORAGE|FOUNDRY/);
    expect(out).toContain('KEPT=1');
    expect(out).toContain("CLAUDE_CONFIG_DIR=/home/o'b/subs");
  });

  it('Codex signs in and out at OpenAI there, whatever provider your config names', () => {
    expect(signInCommand('codex', { CODEX_HOME: '/subs/codex' })).toEqual(expect.arrayContaining(['model_provider=openai', 'login']));
    expect(signInCommand('codex')).not.toContain('model_provider=openai');
    expect(signOutCommand('codex', { CODEX_HOME: '/subs/codex' })).toContain('model_provider=openai');
  });
});
