import { describe, expect, it } from 'vitest';
import { botChannel, botOf } from '../src/core/sentinel/bot.js';
import { brief, setup, until } from './sentinel-fakes.js';

describe('what it thinks with', () => {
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
