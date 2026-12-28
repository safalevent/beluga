import { describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import { type Decision, PACE, freeAt, mindIn, refused } from '../src/core/sentinel/mind.js';
import type { Mind, Moment, Thought } from '../src/core/sentinel/model.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** A sentinel thinks by itself (docs/sentinel-bots.md, It thinks). */

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const thought = (at: number): Thought => ({ id: `t${at}`, at, about: 'x', words: 'y', did: 'nothing' });
const moment = (id: string, at: number, why = id): Moment => ({ id, why, setAt: 0, at });
const mind = (over: Partial<Mind> = {}): Mind => ({ moments: [], thoughts: [], ...over });

describe('when it thinks', () => {
  it('as often as you let it: a gap between two, and so many a day', () => {
    expect(freeAt(mind(), 'off', NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(freeAt(mind({ thoughts: [thought(NOW - HOUR)] }), 'calm', NOW)).toBe(NOW - HOUR + PACE.calm.gap);
    const day = mind({ thoughts: [20, 12, 5].map((h) => thought(NOW - h * HOUR)) });
    expect(freeAt(day, 'calm', NOW)).toBe(NOW + 4 * HOUR);
    expect(freeAt(day, 'free', NOW)).toBeLessThanOrEqual(NOW);
  });

  it('reads back what was kept, and nothing broken', () => {
    const kept = mind({ moments: [moment('a', NOW)], thoughts: [thought(NOW)] });
    expect(mindIn(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(mindIn({ moments: [{ id: 1 }], thoughts: 'no' })).toBeUndefined();
  });
});

describe('what comes of it', () => {
  it('only what you let it decide', () => {
    const ask: Decision = { thought: 't', decide: 'ask', say: 'Shall I?', answers: ['Yes', 'No'] };
    expect(refused(ask, 'tell')).toContain('only nothing, tell');
    expect(refused(ask, 'suggest')).toBeUndefined();
    expect(refused({ ...ask, answers: ['Yes', ' yes'] }, 'act')).toContain('two to four');
    expect(refused({ ...ask, decide: 'run' }, 'suggest')).toBeDefined();
  });

  /** One that is on, asked to think; its agent decides as given. */
  const thinks = async (initiative: 'tell' | 'suggest' | 'act', decide: (tools: NonNullable<ReturnType<ReturnType<typeof setup>['sentinels']['forRun']>>['tools']) => void) => {
    const s = setup();
    const made = s.sentinels.create({ ...brief, access: 'work', bot: { initiative } });
    s.sentinels.pause(made.id, false);
    s.sentinels.think(made.id);
    await until(() => s.asked.length === 1);
    const at = s.asked[0]!.channel;
    const run = s.sentinels.forRun(at, 'p-me')!;
    const shown = s.store.getState().sentinel.thinking?.[made.id];
    decide(run.tools);
    s.asked[0]!.answer('ok');
    await until(() => !s.store.getState().sentinel.thinking?.[made.id]);
    const chat = s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!;
    const last = s.store.getState().log.filter((l) => l.type === 'chat' && l.channel === botChannel(made.id)).at(-1);
    return { ...s, id: made.id, run, shown, chat, last };
  };

  it('it changes no sentinel, itself neither; it works as far as you let it', async () => {
    const t = await thinks('act', (tools) => {
      expect(() => tools.update('Morning brief', { name: 'Other' })).toThrow();
      expect(() => tools.resume('Morning brief')).toThrow();
      tools.decide!({ thought: 'Two reviews came in, better now than tomorrow.', decide: 'run' });
    });
    expect(t.run.access).toBe('work');
    await until(() => t.sentinels.runsOf(t.id).length === 1);
    expect(t.sentinels.runGet(t.sentinels.runsOf(t.id)[0]!.id).run.trigger.thought).toBe('Two reviews came in, better now than tomorrow.');
    const looks = await thinks('suggest', (tools) => tools.decide!({ thought: 't', decide: 'nothing' }));
    expect(looks.run.access).toBe('look');
  });
});

/** A script that fails `times` times, then works. */
function fails(thinks: 'off' | 'calm', over: { readonly initiative?: 'tell' | 'suggest'; readonly times?: number } = {}) {
  let left = over.times ?? 99;
  const s = setup({ shell: async () => ({ exitCode: left-- > 0 ? 1 : 0, output: 'no such table', truncated: false, timedOut: false, ms: 1 }) });
  const made = s.sentinels.create({ name: 'Signups', notify: 'mac', trigger: { kind: 'manual' }, bot: { thinks, initiative: over.initiative ?? 'suggest' }, steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
  s.sentinels.pause(made.id, false);
  const runs = () => s.sentinels.runsOf(made.id);
  const said = () => s.store.getState().log.flatMap((l) => (l.type === 'chat' && l.channel === botChannel(made.id) && l.bot?.kind !== 'hello' ? [l] : []));
  const thinking = () => s.store.getState().sentinel.thinking?.[made.id] !== undefined;
  return {
    ...s,
    id: made.id,
    runs,
    said,
    chat: () => s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!,
    run: async (times = 1) => {
      for (let i = 1; i <= times; i++) {
        s.sentinels.start(made.id, 'you');
        await until(() => runs().filter((r) => r.endedAt).length === i);
      }
    },
    /** Its agent decides about the thought going on, or ends without. */
    decides: async (d?: Decision) => {
      const n = s.asked.length;
      await until(() => s.asked.length > 0 && thinking());
      const last = s.asked.at(-1)!;
      if (d) s.sentinels.forRun(last.channel, 'p-me')!.tools.decide!(d);
      last.answer('ok');
      await until(() => !thinking() || s.asked.length > n);
    },
  };
}

describe('when its own run fails', () => {
  it('tries once more when that may help, and never a third time', async () => {
    const s = fails('calm');
    const pushed = { kind: 'webhook' as const, summary: 'A push', payload: { commit: 'a1c' } };
    s.sentinels.start(s.id, 'event', pushed);
    await until(() => s.asked.length === 1);
    await s.decides({ thought: 'The database was restarting.', decide: 'run' });
    await until(() => s.runs().filter((r) => r.endedAt).length === 2 && s.asked.length === 2);
    // The same thing started it, with what came with it.
    expect(s.sentinels.runGet(s.runs()[0]!.id).run).toMatchObject({ by: 'event', trigger: { ...pushed, retryOf: s.runs()[1]!.id } });
    expect(s.said()).toEqual([]);
    expect(s.sentinels.need(s.id).failures).toBe(1);
    const { tools } = s.sentinels.forRun(s.asked[1]!.channel, 'p-me')!;
    expect(() => tools.decide!({ thought: 't', decide: 'run' })).toThrow('has to know');
    await s.decides({ thought: 'Same again.', decide: 'tell', say: 'The database is down since 9. I look again tomorrow.' });
    expect(s.said()).toMatchObject([{ text: 'The database is down since 9. I look again tomorrow.' }]);
    expect(s.notices).toMatchObject([{ kind: 'problems', body: 'The database is down since 9. I look again tomorrow.' }]);
  });

  it('puts a small thing right by itself, runs again, and says so with a way back', async () => {
    const s = fails('off', { times: 1 });
    await s.run();
    const steps = s.sentinels.need(s.id).steps;
    await s.decides({ thought: 'The count takes longer now.', decide: 'mend', say: 'The count needs more time than I gave it. I give it a minute now.', change: { steps: [{ ...steps[0], timeoutSec: 60 }] as never } });
    await until(() => s.runs().filter((r) => r.endedAt).length === 2);
    expect(s.runs()[0]).toMatchObject({ state: 'done', trigger: { retryOf: s.runs()[1]!.id } });
    expect(s.sentinels.need(s.id)).toMatchObject({ paused: false, steps: [{ timeoutSec: 60 }] });
    expect(s.said()[0]).toMatchObject({ text: 'I put it right myself. The count needs more time than I gave it. I give it a minute now.', bot: { mended: s.runs()[1]!.id } });
    s.sentinels.putBack(s.id);
    expect(s.sentinels.need(s.id).steps).toEqual(steps);
    expect(() => s.sentinels.putBack(s.id)).toThrow('changed again since');
  });

  it('asks before it changes what it runs, says itself what that is, and one tap does it', async () => {
    const s = fails('off', { times: 1 });
    await s.run();
    const steps = s.sentinels.need(s.id).steps;
    await s.decides({ thought: 'The table has a new name.', decide: 'mend', say: 'The signups table has a new name.', change: { steps: [{ ...steps[0], command: 'count users' }] as never } });
    const ask = s.chat().ask!;
    expect(ask).toMatchObject({ text: 'The signups table has a new name. Shall I change the script of “Count”?', choices: ['Fix It', 'Show Me First', 'Leave It'], offer: 'mend' });
    expect(s.sentinels.need(s.id).steps).toEqual(steps);
    expect(s.runs()).toHaveLength(1);
    s.sentinels.voice.answer(s.id, ask.id, 'Fix It');
    await until(() => s.runs().filter((r) => r.endedAt).length === 2);
    expect(s.sentinels.need(s.id)).toMatchObject({ paused: false, steps: [{ command: 'count users' }] });
    expect(s.runs()[0]!.state).toBe('done');
    expect(s.said().some((l) => l.text.startsWith('I put it right myself'))).toBe(true);
  });
});
