import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { endpointEnv, usageMeter } from '../src/agent/runtime/local.js';
import { endpointClaudeHome, prepareEndpointHome } from '../src/agent/runtime/endpoint-home.js';
import { settingsWithoutRouting } from '../src/agent/runtime/routing-env.js';
import { EnvVars } from '../src/core/env-vars.js';
import { LocalEndpoints } from '../src/core/local-endpoints.js';
import { Store, initialState } from '../src/core/store.js';
import { OLLAMA_URL, endpointIdFor, localModelValue, localModels, parseLocalModel, tokensPerSecond } from '../src/shared/local-endpoints.js';

const tmpFile = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-local-')), 'env.json');

/** A fetch that answers per address: a model list, a status, or nothing (down). */
function fakeFetch(answers: Record<string, unknown>): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    const a = Object.entries(answers).find(([k]) => u.startsWith(k))?.[1];
    if (a === undefined) throw new Error('ECONNREFUSED');
    if (typeof a === 'number') return new Response('no', { status: a });
    return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('local endpoints: model values', () => {
  it('names an endpoint and its model, the model keeping its own slashes and colons', () => {
    expect(localModelValue('ollama', 'qwen3-coder:30b')).toBe('ollama/qwen3-coder:30b');
    expect(parseLocalModel('ollama/hf.co/unsloth/x:Q4')).toEqual({ id: 'ollama', model: 'hf.co/unsloth/x:Q4' });
    for (const bad of [undefined, '', 'sonnet', '/x', 'ollama/', 'Bad Id/x']) expect(parseLocalModel(bad)).toBeUndefined();
    expect(endpointIdFor('Work proxy', [])).toBe('work-proxy');
    expect(endpointIdFor('Ollama', ['ollama'])).toBe('ollama-2');
  });
});

describe('local endpoints: kept like your other secrets', () => {
  it('saves to env.json readable only by you, keeps the key on edit, and never publishes it', () => {
    const file = tmpFile();
    const store = new Store(initialState('t'));
    const env = new EnvVars({ store, file });
    const id = env.saveEndpoint({ label: 'Work proxy', baseUrl: 'https://llm.example.com/', key: 'sk-secret', models: ['big', ' big ', 'small'] });
    expect(id).toBe('work-proxy');
    expect(env.endpoints()[0]).toEqual({ id, label: 'Work proxy', baseUrl: 'https://llm.example.com', key: 'sk-secret', models: ['big', 'small'] });
    // Windows has no Unix modes: the user profile's own ACL keeps it private there.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    env.saveEndpoint({ id, label: 'Proxy', baseUrl: 'https://llm.example.com' });
    expect(env.endpoints()[0]).toMatchObject({ label: 'Proxy', key: 'sk-secret', models: ['big', 'small'] });
    env.saveEndpoint({ id, label: 'Proxy', baseUrl: 'https://llm.example.com', key: '' });
    expect(env.endpoints()[0]!.key).toBeUndefined();
    expect(() => env.saveEndpoint({ label: 'x', baseUrl: 'ftp://nope' })).toThrow();
    expect(JSON.stringify(store.getState())).not.toContain('llm.example.com');
    // A fresh read (another Beluga, a restart) finds it.
    expect(JSON.parse(readFileSync(file, 'utf8')).endpoints).toHaveLength(1);
    env.removeEndpoint(id);
    expect(env.endpoints()).toEqual([]);
  });
});

describe('local endpoints: alive', () => {
  it('counts any answer as answering, reads Ollama’s own list, and sends the key only to its endpoint', async () => {
    const fetch = fakeFetch({ 'https://proxy.example.com': 401, 'http://box:11434/v1/models': 404, 'http://box:11434/api/tags': { models: [{ name: 'llama3.3' }] } });
    const local = new LocalEndpoints({
      endpoints: () => [
        { id: 'proxy', label: 'Proxy', baseUrl: 'https://proxy.example.com', key: 'k1', models: ['m'] },
        { id: 'box', label: 'Ollama on box', baseUrl: 'http://box:11434', models: [] },
        { id: 'ollama', label: 'Ollama', baseUrl: OLLAMA_URL, models: ['qwen3-coder'] },
      ],
      fetch,
    });
    await local.look();
    const views = local.views();
    expect(views.map((v) => [v.id, v.reachable, v.found])).toEqual([
      ['proxy', true, []],
      ['box', true, ['llama3.3']],
      ['ollama', false, []],
    ]);
    // Yours there: no built-in Ollama besides it. Views never carry a key.
    expect(views.some((v) => v.builtIn)).toBe(false);
    expect(JSON.stringify(views)).not.toContain('k1');
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    for (const [url, init] of calls) expect(Boolean((init.headers as Record<string, string>)['x-api-key'])).toBe(url.startsWith('https://proxy.example.com'));
    expect(localModels(local.choices()).find((m) => m.value === 'ollama/qwen3-coder')?.why).toMatch(/Ollama isn't answering/);
  });
});

describe('local endpoints: a run', () => {
  const target = { label: 'Ollama', baseUrl: OLLAMA_URL, model: 'qwen3-coder' };

  it('points Claude Code at the endpoint, every model alias at its model, and keeps your Claude login off it', () => {
    const env = endpointEnv(target);
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: OLLAMA_URL, ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_SMALL_FAST_MODEL: 'qwen3-coder', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen3-coder', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
    // Nothing only Anthropic's API takes: no tool search, no inline tools (DeepSeek answers 422).
    expect(env).toMatchObject({ ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_INLINE_TOOLS: 'false' });
    expect(endpointEnv({ ...target, key: 'sk-1' }).ANTHROPIC_AUTH_TOKEN).toBe('sk-1');
    // Claude Code runs in its own folder there, where it finds no Claude sign-in to send instead of the key.
    expect(endpointEnv(target, '/tmp/endpoint-claude').CLAUDE_CONFIG_DIR).toBe('/tmp/endpoint-claude');
    expect(endpointEnv(target).CLAUDE_CONFIG_DIR).toMatch(/claude-endpoint$/);
  });

  it('its Claude Code folder is yours, linked, without your sign-in; conversations land in yours', () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'endpoint-home-')));
    const mine = path.join(root, 'claude');
    const into = path.join(root, 'endpoint');
    mkdirSync(path.join(mine, 'projects'), { recursive: true });
    mkdirSync(path.join(mine, 'skills', 'review'), { recursive: true });
    writeFileSync(path.join(mine, 'settings.json'), '{"hooks":{}}');
    writeFileSync(path.join(mine, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"sk-ant-oat"}}');
    writeFileSync(path.join(mine, '.claude.json'), '{"primaryApiKey":"sk-ant-api"}');
    // A link to your .claude.json from before is taken out too.
    mkdirSync(into, { recursive: true });
    if (process.platform !== 'win32') symlinkSync(path.join(mine, '.claude.json'), path.join(into, '.claude.json'));
    expect(endpointClaudeHome(mine, into)).toBe(into);
    expect(readdirSync(into).sort()).toEqual(['projects', 'settings.json', 'skills']);
    expect(lstatSync(path.join(into, 'projects')).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(path.join(into, 'settings.json'), 'utf8'))).toEqual({ hooks: {} });
    // A conversation Claude Code writes there is in your own projects folder, where Beluga reads it.
    writeFileSync(path.join(into, 'projects', 'run.jsonl'), '{}');
    expect(existsSync(path.join(mine, 'projects', 'run.jsonl'))).toBe(true);
    // Something gone from yours goes from it; a sign-in put there is taken out.
    rmSync(path.join(mine, 'skills'), { recursive: true });
    writeFileSync(path.join(into, '.credentials.json'), '{}');
    endpointClaudeHome(mine, into);
    expect(readdirSync(into).sort()).toEqual(['projects', 'settings.json']);
    // The .claude.json Claude Code writes there is its own, and stays.
    writeFileSync(path.join(into, '.claude.json'), '{"numStartups":1}');
    endpointClaudeHome(mine, into);
    expect(readFileSync(path.join(into, '.claude.json'), 'utf8')).toBe('{"numStartups":1}');
    rmSync(path.join(into, '.claude.json'));
    // Your settings come as a copy: a run that rewrites it there changes nothing of yours, and the next run brings yours back.
    expect(lstatSync(path.join(into, 'settings.json')).isSymbolicLink()).toBe(false);
    writeFileSync(path.join(into, 'settings.json'), '{"stale":true}');
    expect(readFileSync(path.join(mine, 'settings.json'), 'utf8')).toBe('{"hooks":{}}');
    endpointClaudeHome(mine, into);
    expect(JSON.parse(readFileSync(path.join(into, 'settings.json'), 'utf8'))).toEqual({ hooks: {} });
  });

  it('its settings never carry a key helper or a key variable, and a link to yours from before becomes the cleaned copy', () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'endpoint-settings-')));
    const mine = path.join(root, 'claude');
    const into = path.join(root, 'endpoint');
    mkdirSync(mine, { recursive: true });
    mkdirSync(into, { recursive: true });
    const yours = {
      model: 'opus',
      apiKeyHelper: '~/bin/anthropic-key',
      awsAuthRefresh: 'aws sso login',
      awsCredentialExport: '~/bin/aws-creds',
      env: { ANTHROPIC_API_KEY: 'sk-ant-api', ANTHROPIC_AUTH_TOKEN: 'sk-ant-x', ANTHROPIC_BASE_URL: 'https://api.anthropic.com', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: '/x', EDITOR: 'vim' },
      hooks: { Stop: [] },
    };
    writeFileSync(path.join(mine, 'settings.json'), JSON.stringify(yours));
    if (process.platform !== 'win32') symlinkSync(path.join(mine, 'settings.json'), path.join(into, 'settings.json'));
    expect(prepareEndpointHome(mine, into)).toEqual({ dir: into, missed: [] });
    expect(lstatSync(path.join(into, 'settings.json')).isSymbolicLink()).toBe(false);
    expect(JSON.parse(readFileSync(path.join(into, 'settings.json'), 'utf8'))).toEqual({ model: 'opus', env: { EDITOR: 'vim' }, hooks: { Stop: [] } });
    // Yours stays as you wrote it.
    expect(JSON.parse(readFileSync(path.join(mine, 'settings.json'), 'utf8'))).toEqual(yours);
    expect(settingsWithoutRouting({ env: 'odd', apiKeyHelper: 'x' })).toEqual({ env: 'odd' });
  });
});

describe('local endpoints: tokens and speed instead of a quota (BLG-450)', () => {
  it('makes a local run free and says how fast each turn wrote, from the running totals', () => {
    let t = 1_000;
    const meter = usageMeter(() => t);
    t += 10_000;
    const first = JSON.parse(meter.map(JSON.stringify({ input: 5000, output: 420, cost: 0.41, session: 's1' })));
    expect(first).toMatchObject({ input: 5000, output: 420, cost: 0, free: true, tps: 42 });
    // The next turn: only what grew counts, over the time since it began.
    meter.begin();
    t += 4_000;
    expect(JSON.parse(meter.map(JSON.stringify({ output: 437, cost: 0.5, session: 's1' })))).toMatchObject({ cost: 0, tps: 4.3 });
    expect(tokensPerSecond(10, 100)).toBeUndefined();
  });
});
