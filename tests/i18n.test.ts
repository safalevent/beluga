import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile, lookup } from '../packages/mac/src/i18n/match.js';
import { resolveLocale } from '../packages/mac/src/i18n/index.js';

/** The window's languages (docs/i18n.md): English in the code, other languages in catalogs. */

const catalog = (name: string): Record<string, string> => JSON.parse(readFileSync(path.join(import.meta.dirname, `../packages/mac/src/i18n/${name}.json`), 'utf8')) as Record<string, string>;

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

  it('finds exact text, keeping the spaces around it', () => {
    expect(lookup(c, 'Settings')).toBe('设置');
    expect(lookup(c, '  Turn off ')).toBe('  关闭 ');
    expect(lookup(c, 'Turn\n  off')).toBe('关闭');
  });

  it('fills templates, in the translation’s own order', () => {
    expect(lookup(c, 'Save notes.md')).toBe('保存 notes.md');
    expect(lookup(c, 'Expires in 3 days')).toBe('3 天后过期');
    expect(lookup(c, 'Step 2 of 5')).toBe('共 5 步中的第 2 步');
  });

  it('lets an ending after a word be empty (plurals)', () => {
    expect(lookup(c, '1 sub-agent at work')).toBe('1 个子智能体在工作');
    expect(lookup(c, '3 sub-agents at work')).toBe('3 个子智能体在工作');
  });

  it('translates a filled-in part only when it is a whole entry of its own', () => {
    expect(lookup(c, 'Show in Finder')).toBe('在访达中显示');
    expect(lookup(c, 'Show in Downloads')).toBe('在 Downloads 中显示');
  });

  it('leaves alone what it doesn’t know, and templates with too few words of their own', () => {
    expect(lookup(c, 'Hello world')).toBeUndefined();
    expect(lookup(c, 'thank you')).toBeUndefined();
    expect(lookup(c, '')).toBeUndefined();
  });
});

describe('resolveLocale', () => {
  it('follows the system for Simplified Chinese, else English', () => {
    expect(resolveLocale('system', ['zh-CN', 'en'])).toBe('zh-CN');
    expect(resolveLocale('system', ['zh-Hans-CN'])).toBe('zh-CN');
    expect(resolveLocale('system', ['zh-TW'])).toBe('en');
    expect(resolveLocale('system', ['fr-FR', 'zh-CN'])).toBe('zh-CN');
    expect(resolveLocale('system', ['en-GB', 'zh-CN'])).toBe('en');
    expect(resolveLocale('system', [])).toBe('en');
  });

  it('keeps what you picked', () => {
    expect(resolveLocale('en', ['zh-CN'])).toBe('en');
    expect(resolveLocale('zh-CN', ['en-US'])).toBe('zh-CN');
  });
});

describe('the zh-CN catalog', () => {
  const zh = catalog('zh-CN');

  it('uses only the placeholders its English has', () => {
    const wrong = Object.entries(zh).filter(([en, to]) => (to.match(/\{\d+\}/g) ?? []).some((p) => !en.includes(p)));
    expect(wrong).toEqual([]);
  });

  it('leaves names people gave things as they are', () => {
    const c = compile(zh);
    expect(lookup(c, 'Read')).toBeDefined();
    c.own = new Set(['Read', 'Main']);
    c.cache.clear();
    expect(lookup(c, 'Read')).toBeUndefined();
    expect(lookup(c, 'More for Main')).toBe('Main 的更多操作');
  });

  it('reads a plan’s sentences around its milestones’ names, one or a list', () => {
    const c = compile(zh);
    expect(lookup(c, 'After “Safe payments”')).toBeUndefined();
    c.own = new Set(['Safe payments', 'Refunds and launch']);
    c.cache.clear();
    expect(lookup(c, 'After “Safe payments”')).toBe('在“Safe payments”之后');
    expect(lookup(c, 'Once “Safe payments” passes')).toBe('“Safe payments”通过后');
    expect(lookup(c, 'Once “Refunds and launch” and “Safe payments” pass')).toBe('“Refunds and launch”和“Safe payments”都通过后');
    expect(lookup(c, 'Then, once Safe payments passes')).toBe('然后，Safe payments通过后');
    expect(lookup(c, 'Unlocks when “Refunds and launch” and “Safe payments” pass and are merged into plan/x')).toBe('“Refunds and launch”和“Safe payments”都通过并合并到 plan/x 后解锁');
    expect(lookup(c, 'checked “Safe payments”')).toBe('检查了“Safe payments”');
    // Not every phrase with a name in it is the plan's: a sentence of someone's stays as it is.
    expect(lookup(c, 'After “Safe payments” we ship')).toBeUndefined();
  });

  it('gives up quickly on long text', () => {
    const c = compile(zh);
    const t = performance.now();
    lookup(c, `Waiting for ${' · '.repeat(2000)}x`);
    expect(performance.now() - t).toBeLessThan(200);
  });

  it('keeps commands as they are typed', () => {
    const wrong = Object.entries(zh).filter(([en, to]) => (en.match(/<[a-z][^>]*>/g) ?? []).some((arg) => !to.includes(arg)));
    expect(wrong).toEqual([]);
    expect(zh['On']).toBe('开');
  });

  it('has no empty translations', () => {
    expect(Object.entries(zh).filter(([, to]) => !to.trim())).toEqual([]);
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
