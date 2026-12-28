import { describe, expect, it } from 'vitest';
import { compile, lookup } from '../packages/mac/src/i18n/match.js';

describe('lookup', () => {
  const c = compile({
    Settings: '设置',
    'Turn off': '关闭',
    'Save {0}': '保存 {0}',
    'Expires in {0} days': '{0} 天后过期',
    '{0} sub-agent{1} at work': '{0} 个子智能体在工作',
    'Step {1} of {0}': '共 {0} 步中的第 {1} 步',
    '{0} you': '{0} 你',
    Finder: '访达',
    'Show in {0}': '在 {0} 中显示',
  });

  it('fills templates, in the translation’s own order', () => {
    expect(lookup(c, 'Save notes.md')).toBe('保存 notes.md');
    expect(lookup(c, 'Expires in 3 days')).toBe('3 天后过期');
    expect(lookup(c, 'Step 2 of 5')).toBe('共 5 步中的第 2 步');
  });
});

describe('followOwnWords', () => {
  it('keeps names people gave as written, and follows renames, not every network message', async () => {
    const { useCatalog, translated } = await import('../packages/mac/src/i18n/index.js');
    const { followOwnWords } = await import('../packages/mac/src/i18n/own.js');
    useCatalog('zh-CN', { Read: '读取', Main: '主要' });
    let state: Record<string, unknown> = { network: { friends: [{ name: 'Read' }], groups: [], messages: [] } };
    const listeners: Array<() => void> = [];
    const stop = followOwnWords({ getState: () => state, subscribe: (l) => (listeners.push(l), () => undefined) });
    const changed = (next: Record<string, unknown>): void => {
      state = next;
      for (const l of listeners) l();
    };
    expect(translated('Read') ?? 'Read').toBe('Read');
    expect(translated('Main')).toBe('主要');
    // A message arrives: a new network object, the same friends.
    const friends = (state.network as { friends: unknown[] }).friends;
    changed({ network: { friends, groups: [], messages: [{ text: 'hi' }] } });
    expect(translated('Read') ?? 'Read').toBe('Read');
    // A project called Main.
    changed({ ...state, projects: [{ name: 'Main', root: '/p', workspaces: [] }] });
    expect(translated('Main') ?? 'Main').toBe('Main');
    stop();
    useCatalog('en', null);
  });
});
