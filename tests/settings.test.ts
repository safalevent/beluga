import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { Settings, chosenAgent, loadSettings, publishedAgents, saveSettings, settingsPath } from '../src/core/settings.js';
import { CLAUDE_AGENT } from '../src/protocol.js';

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'klaud-settings-')), 'settings.json');

describe('settings', () => {
  it('defaults when the file is missing or broken', () => {
    const file = tmpFile();
    expect(loadSettings(file)).toMatchObject({ theme: 'calm', mouse: true, tunnel: 'auto', selfApproval: 'never', autoSetup: true, contextMeter: true });
    writeFileSync(file, '{not json');
    expect(loadSettings(file).theme).toBe('calm');
    writeFileSync(file, JSON.stringify({ theme: 'neon' }));
    expect(loadSettings(file).theme).toBe('calm');
  });

  it('merges and persists changes privately', () => {
    const file = tmpFile();
    saveSettings({ name: 'kay' }, file);
    const next = saveSettings({ theme: 'mono', policy: 'auto' }, file);
    expect(next).toMatchObject({ name: 'kay', theme: 'mono', policy: 'auto' });
    expect(JSON.parse(readFileSync(file, 'utf8')).name).toBe('kay');
    // Windows has no Unix modes: the user profile's own ACL keeps it private there.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(() => saveSettings({ name: 'bad name!' }, file)).toThrow();
  });

  it('keeps auto-compact off unless you turned it on yourself', () => {
    const file = tmpFile();
    expect(loadSettings(file).autoCompact).toBe(false);
    // An older file saved the old default (on) without anyone choosing it: it reads as off.
    writeFileSync(file, JSON.stringify({ name: 'kay', autoCompact: true, autoCompactAt: 85 }));
    expect(loadSettings(file).autoCompact).toBe(false);
    // Saving something else writes the migration through.
    saveSettings({ theme: 'mono' }, file);
    expect(JSON.parse(readFileSync(file, 'utf8')).autoCompact).toBe(false);
    // Turning it on is a choice, and it sticks.
    expect(saveSettings({ autoCompact: true }, file)).toMatchObject({ autoCompact: true, autoCompactChosen: true });
    expect(loadSettings(file).autoCompact).toBe(true);
    saveSettings({ theme: 'calm' }, file);
    expect(loadSettings(file).autoCompact).toBe(true);
    saveSettings({ autoCompact: false }, file);
    expect(loadSettings(file).autoCompact).toBe(false);
  });

  it('keeps agent threads on unless you turned them off yourself', () => {
    const file = tmpFile();
    expect(loadSettings(file).agentThreads).toBe(true);
    // An older file saved the old default (off) without anyone choosing it: it reads as on.
    writeFileSync(file, JSON.stringify({ name: 'kay', agentThreads: false }));
    expect(loadSettings(file).agentThreads).toBe(true);
    // Turning them off is a choice, and it sticks.
    expect(saveSettings({ agentThreads: false }, file)).toMatchObject({ agentThreads: false, agentThreadsChosen: true });
    saveSettings({ theme: 'calm' }, file);
    expect(loadSettings(file).agentThreads).toBe(false);
  });

  // Not on Windows: POSIX paths in the fixtures.
  it.skipIf(process.platform === 'win32')('respects BELUGA_HOME', () => {
    const before = process.env.BELUGA_HOME;
    process.env.BELUGA_HOME = '/tmp/kh';
    expect(settingsPath()).toBe('/tmp/kh/settings.json');
    process.env.BELUGA_HOME = before;
  });
});

describe('plain `klaud` uses saved settings', () => {
  const saved = Settings.parse({ name: 'kay', theme: 'light', policy: 'auto', mouse: false, tunnel: 'none', selfApproval: 'never' });

  it('hosts by default with the saved name and choices', () => {
    const c = parseConfig([], '/tmp/p', '/Users/x', saved);
    expect(c).toMatchObject({ mode: 'host', name: 'kay', policy: 'auto', policyChosen: true, mouse: false, tunnel: 'none', theme: 'light' });
  });

  it('lets flags override saved settings', () => {
    const c = parseConfig(['host', '-n', 'bob', '--policy', 'ask', '--tunnel', 'auto'], '/tmp/p', '/Users/x', saved);
    expect(c).toMatchObject({ name: 'bob', policy: 'ask', tunnel: 'auto' });
    expect(parseConfig(['help'], '/tmp/p', '/Users/x', saved).mode).toBe('help');
    expect(parseConfig(['demo'], '/tmp/p', '/Users/x', saved).mode).toBe('demo');
  });

  it('shows the welcome screen only until a sharing choice is saved', () => {
    expect(parseConfig([], '/tmp/p', '/Users/x', Settings.parse({})).policyChosen).toBe(false);
  });
});

describe('default agent (BLG-444)', () => {
  const opus = { runtime: 'claude', model: 'opus', label: 'Claude' } as const;
  const sonnet = { runtime: 'claude', model: 'sonnet', label: 'Claude' } as const;

  it('survives a restart, and a project\'s own wins over yours', () => {
    const file = tmpFile();
    expect(chosenAgent(loadSettings(file))).toEqual(CLAUDE_AGENT);
    saveSettings({ defaultAgent: opus, projectAgents: { api: sonnet } }, file);
    const again = loadSettings(file);
    expect(chosenAgent(again)).toEqual(opus);
    expect(chosenAgent(again, 'api')).toEqual(sonnet);
    expect(chosenAgent(again, 'web')).toEqual(opus);
  });

  it('keeps the rest of the file when an agent in it is broken', () => {
    const file = tmpFile();
    writeFileSync(file, JSON.stringify({ theme: 'calm', defaultAgent: { runtime: 'NOT OK' } }));
    expect(loadSettings(file)).toMatchObject({ theme: 'calm' });
    expect(loadSettings(file).defaultAgent).toBeUndefined();
  });

  it('the card lists the default first, each agent once, Claude always', () => {
    expect(publishedAgents({})).toEqual([CLAUDE_AGENT]);
    expect(publishedAgents({ defaultAgent: opus, projectAgents: { a: sonnet, b: opus } })).toEqual([opus, sonnet, CLAUDE_AGENT]);
  });
});
