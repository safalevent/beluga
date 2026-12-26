import { describe, expect, it } from 'vitest';
import { botChannel, botOf } from '../src/core/sentinel/bot.js';
import { choiceNamed, mindsOf, thoughtFields, withWork } from '../src/core/sentinel/minds.js';
import type { ClaudeStep } from '../src/core/sentinel/model.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** What a sentinel thinks with (docs/sentinel-bots.md): its own thoughts and its work, by a click or in words. */

const step: ClaudeStep = { id: 'a', kind: 'claude', name: 'Look', prompt: 'Look', where: 'mac' };
const st = {
  prefs: {},
  models: [{ value: 'opus', label: 'Opus', efforts: ['low', 'high'] }, { value: 'haiku', label: 'Haiku' }],
  runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'codex', label: 'Codex', available: true, models: [{ value: 'gpt-x', label: 'GPT X' }] }],
} as unknown as Parameters<typeof choiceNamed>[0];

describe('what it thinks with', () => {
  it('its work and its thoughts each take their own; gone, Beluga’s default does it', () => {
    const bot = { minds: { work: { model: 'opus', effort: 'high' }, thoughts: { model: 'haiku' } } } as never;
    expect(withWork(step, { bot })).toMatchObject({ model: 'opus', effort: 'high', fallbacks: [{}] });
    // A step with a model of its own keeps it.
    expect(withWork({ ...step, model: 'sonnet' }, { bot }).model).toBe('sonnet');
    expect(thoughtFields(bot)).toEqual({ model: 'haiku', fallbacks: [{}] });
    expect(thoughtFields({})).toEqual({});
    expect(mindsOf({ work: {}, thoughts: undefined as never })).toBeUndefined();
  });

  it('names what somebody says, and says what there is when it isn’t here', () => {
    expect(choiceNamed(st, { model: 'Haiku' }, 'claude')).toEqual({ runtime: 'claude', model: 'haiku' });
    expect(choiceNamed(st, { model: 'gpt x' }, 'claude')).toEqual({ runtime: 'codex', model: 'gpt-x' });
    expect(choiceNamed(st, { effort: 'high' }, 'claude')).toEqual({ effort: 'high' });
    expect(() => choiceNamed(st, { model: 'nova' }, 'claude')).toThrow('opus (claude)');
    expect(() => choiceNamed(st, { model: 'opus', effort: 'max' }, 'claude')).toThrow('auto, low, high');
  });

  it('said in its chat it is changed; nothing a run read changes it', async () => {
    const s = setup();
    const made = s.sentinels.create({ ...brief });
    const chat = s.sentinels.forRun(botChannel(made.id), 'p-me')!.tools;
    void chat.update(made.id, { thinks_with: { thoughts: { effort: 'low' }, work: { effort: 'high' } }, thinks: 'free' });
    expect(botOf(s.sentinels.need(made.id))).toMatchObject({ thinks: 'free', minds: { thoughts: { effort: 'low' }, work: { effort: 'high' } } });
    expect(s.sentinels.startsWith(botChannel(made.id))).toEqual({ effort: 'high' });
    void chat.update(made.id, { thinks_with: { thoughts: null } });
    expect(botOf(s.sentinels.need(made.id)).minds).toEqual({ work: { effort: 'high' } });
    void chat.update(made.id, { thinks_with: { talk: { effort: 'max' } } });
    expect(s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!.effort).toBe('max');
    const other = s.sentinels.create({ ...brief, name: 'Other' });
    s.sentinels.pause(other.id, false);
    s.sentinels.start(other.id, 'you');
    await until(() => s.asked.length === 1);
    const run = s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.tools;
    expect(() => run.update(made.id, { thinks_with: { work: { effort: 'max' } } })).toThrow('Only the user decides');
    s.sentinels.stopAll();
  });
});
