import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAUDE_SIGN_IN, readAuthStatus, signedInWithoutBinary } from '../src/agent/runtime/claude/status.js';
import { Store, initialState } from '../src/core/store.js';
import { Workbench, withRuntimeStatus } from '../src/core/workbench.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Session } from '../src/core/session.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { type RuntimeChoice, runtimeChoices } from '../src/shared/agent-runtimes.js';

/** Your agents, found (BLG-507): Claude Code's sign-in, every runtime's state kept and merged, and onboarding's rows. */

describe('is Claude Code signed in here', () => {
  // What Claude Code 2.1.301's `claude auth status --json` prints (exit 0 signed in, 1 not).
  const SIGNED_IN = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' });
  const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' });

  it('reads `claude auth status --json`', () => {
    expect(readAuthStatus(SIGNED_IN)).toBe(true);
    expect(readAuthStatus(SIGNED_OUT)).toBe(false);
    expect(readAuthStatus('error: unknown command auth')).toBeUndefined();
    expect(readAuthStatus('{}')).toBeUndefined();
  });

  describe('the signs a sign-in leaves', () => {
    let home: string;
    afterEach(() => rmSync(home, { recursive: true, force: true }));
    const none = async (): Promise<boolean> => false;

    it('an API key, a credentials file or the keychain item; else none', async () => {
      home = mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
      expect(await signedInWithoutBinary({ env: {}, home, keychain: none })).toBe(false);
      expect(await signedInWithoutBinary({ env: { ANTHROPIC_API_KEY: 'sk-x' }, home, keychain: none })).toBe(true);
      expect(await signedInWithoutBinary({ env: {}, home, keychain: async () => true })).toBe(true);
      expect(await signedInWithoutBinary({ env: {}, home, keychain: async () => Promise.reject(new Error('no security')) })).toBe(false);
      mkdirSync(path.join(home, '.claude'));
      writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}');
      expect(await signedInWithoutBinary({ env: {}, home, keychain: none })).toBe(true);
    });
  });
});

describe('the runtimes as the pickers have them', () => {
  const listed = (local = false): RuntimeChoice[] => runtimeChoices((id) => (id === 'claude' || id === 'codex' ? {} : id === 'local' && local ? { models: [{ value: 'ollama/qwen3', label: 'qwen3', description: '' }] } : undefined));

  it("Claude's status never wipes its models (they come from Claude Code); not signed in greys it", () => {
    const withModels: RuntimeChoice[] = listed().map((r) => (r.id === 'claude' ? { ...r, models: [{ value: 'opus', label: 'Opus', description: '' }] } : r));
    expect(withRuntimeStatus(withModels, [{ id: 'claude', state: 'ready', models: [] }]).find((r) => r.id === 'claude')).toMatchObject({ available: true, state: 'ready', models: [{ value: 'opus' }] });
    expect(withRuntimeStatus(withModels, [{ id: 'claude', state: 'signed_out', fix: CLAUDE_SIGN_IN, models: [] }]).find((r) => r.id === 'claude')).toMatchObject({ available: false, state: 'signed_out', fix: CLAUDE_SIGN_IN });
  });

  const signInBench = (platform: NodeJS.Platform, extra: Partial<ConstructorParameters<typeof Workbench>[0]> = {}) => {
    const opened: string[] = [];
    const toasts: string[] = [];
    const wb = new Workbench({
      store: new Store(initialState('t', 'ask')),
      controller: { manager: { list: [], find: () => undefined }, refresh: async () => undefined, open: () => undefined } as unknown as WorkspaceController,
      notify: () => undefined,
      toast: (t) => void toasts.push(t),
      intend: () => undefined,
      askClaude: () => undefined,
      setPrefs: () => undefined,
      open: (f) => void opened.push(f),
      platform,
      signInCommand: async (id) => (id === 'codex' ? ['C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', 'login'] : id === 'kimi' ? ['kimi', '--profile', 'my work'] : undefined),
      ...extra,
    });
    return { wb, opened, toasts };
  };

  it('Sign In on Windows opens a .cmd the console runs, not a macOS .command (#692)', async () => {
    const { wb, opened } = signInBench('win32');
    expect(await wb.agentSignIn('codex')).toBe(true);
    // Two subscriptions signed in one after the other: each its own script, or one would sign in to the other's folder.
    await wb.agentSignIn('codex', { name: 'codex-sub-1', env: { CODEX_HOME: '/1' } });
    await wb.agentSignIn('codex', { name: 'codex-sub-2', env: { CODEX_HOME: '/2' } });
    expect(new Set(opened).size).toBe(3);
    opened.splice(1);
    expect(opened[0]).toMatch(/beluga-sign-in-codex\.cmd$/);
    const script = readFileSync(opened[0]!, 'utf8');
    expect(script).toContain('call C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd login\r\n');
    expect(script).toContain('pause');
    expect(script).not.toContain('#!/bin/sh');
    wb.stop();
  });
});

describe('Sign In in Your agents', () => {
  it('signs in the subscription whose status is shown: the default one', async () => {
    const opened: string[] = [];
    let chosen = 'sub-aaaaaaaa';
    const session = {
      subscriptions: { chosen: () => chosen, signIn: async (runtime: string, id: string) => (opened.push(`${runtime} ${id}`), true) },
      workbench: { agentSignIn: async (runtime: string) => (opened.push(runtime), true) },
    } as unknown as Session;
    await HANDLERS['workbench.agentSignIn'](session, 'codex');
    chosen = 'main';
    await HANDLERS['workbench.agentSignIn'](session, 'codex');
    await HANDLERS['workbench.agentSignIn'](session, 'opencode');
    expect(opened).toEqual(['codex sub-aaaaaaaa', 'codex', 'opencode']);
  });
});
