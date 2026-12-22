import { describe, expect, it } from 'vitest';
import { phoneModels, providerOf, searchModels } from '../src/shared/model-search.js';

const m = (value: string, label: string, description = '') => ({ value, label, description });

/** An OpenCode with many providers set up, as `opencode models --verbose` gives them. */
const MANY = [
  m('anthropic/claude-sonnet-4-5', 'Claude Sonnet 4.5', 'anthropic · 200K context'),
  m('deepseek/deepseek-chat', 'DeepSeek Chat', 'deepseek · 128K context'),
  m('deepseek/deepseek-reasoner', 'DeepSeek Reasoner', 'deepseek · 128K context'),
  m('moonshotai/kimi-k2-0905-preview', 'Kimi K2 0905', 'moonshotai · 256K context'),
  m('openrouter/deepseek/deepseek-r1:free', 'DeepSeek R1 (free)', 'openrouter · 164K context'),
  m('openrouter/moonshotai/kimi-k2', 'MoonshotAI: Kimi K2', 'openrouter · 128K context'),
  m('openai/gpt-5.5', 'GPT-5.5', 'openai · 400K context'),
  m('opencode/big-pickle', 'Big Pickle', 'opencode · 200K context'),
];

describe('the provider a model comes from (BLG-945)', () => {
  it("OpenCode's models are provider/model; other runtimes' have none", () => {
    expect(providerOf('moonshotai/kimi-k2', 'opencode')).toBe('moonshotai');
    expect(providerOf('openrouter/deepseek/deepseek-r1:free', 'opencode')).toBe('openrouter');
    expect(providerOf('gpt-5.5', 'codex')).toBe('');
    expect(providerOf('', 'opencode')).toBe('');
  });
});

describe('searching models (BLG-945)', () => {
  it('every word has to match, in any order, ignoring case and accents', () => {
    expect(searchModels(MANY, 'free deepseek', 'opencode').map((x) => x.value)).toEqual(['openrouter/deepseek/deepseek-r1:free']);
    expect(searchModels(MANY, 'DÉEPSEEK reasoner', 'opencode').map((x) => x.value)).toEqual(['deepseek/deepseek-reasoner']);
    expect(searchModels(MANY, 'nothing-like-this', 'opencode')).toEqual([]);
  });

  it('names that start with what you typed come first, then the rest in their order', () => {
    const found = searchModels(MANY, 'deepseek', 'opencode').map((x) => x.label);
    expect(found).toEqual(['DeepSeek Chat', 'DeepSeek Reasoner', 'DeepSeek R1 (free)']);
    const gpt = searchModels([m('a/x', 'Codex GPT'), m('b/y', 'GPT-5')], 'gpt', 'opencode').map((x) => x.label);
    expect(gpt).toEqual(['GPT-5', 'Codex GPT']);
  });
});

describe('the phone’s share of a long list (BLG-945)', () => {
  const lots = Array.from({ length: 80 }, (_, i) => ({ ...m(`p/model-${i}`, `Model ${i}`), on: i === 61 }));

  it('the first ones, with the picked one kept, and how many more there are', () => {
    const { models, more } = phoneModels(lots, 30);
    expect(models).toHaveLength(30);
    expect(models.map((x) => x.value)).toContain('p/model-61');
    expect(models.at(-1)?.value).toBe('p/model-61');
    expect(more).toBe(50);
  });
});
