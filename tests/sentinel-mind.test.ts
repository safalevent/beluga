import { describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import { type Decision, PACE, aboutMoments, dueMoments, freeAt, metMoments, mindIn, momentOf, neverIdle, refused, withMoment } from '../src/core/sentinel/mind.js';
import type { MetricSeries, Mind, Moment, Thought } from '../src/core/sentinel/model.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** A sentinel thinks by itself (docs/sentinel-bots.md, It thinks). */

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const thought = (at: number): Thought => ({ id: `t${at}`, at, about: 'x', words: 'y', did: 'nothing' });
const moment = (id: string, at: number, why = id): Moment => ({ id, why, setAt: 0, at });
const mind = (over: Partial<Mind> = {}): Mind => ({ moments: [], thoughts: [], ...over });
const refunds: MetricSeries = { sentinelId: 's', name: 'refunds', label: 'Refunds', unit: 'count', better: 'down', kind: 'number', points: [{ at: NOW, value: 4, runId: 'r' }] };
const local = (t: string) => Date.parse(t);

describe('when it thinks', () => {
  it('as often as you let it: a gap between two, and so many a day', () => {
    expect(freeAt(mind(), 'off', NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(freeAt(mind({ thoughts: [thought(NOW - HOUR)] }), 'calm', NOW)).toBe(NOW - HOUR + PACE.calm.gap);
    const day = mind({ thoughts: [20, 12, 5].map((h) => thought(NOW - h * HOUR)) });
    expect(freeAt(day, 'calm', NOW)).toBe(NOW + 4 * HOUR);
    expect(freeAt(day, 'free', NOW)).toBeLessThanOrEqual(NOW);
  });

  it('about the moments that came, all in one; a number it waits for makes one come', () => {
    expect(dueMoments(mind({ moments: [moment('b', NOW - 1), moment('a', NOW - 5), moment('c', NOW + 5)] }), 'calm', NOW).map((m) => m.id)).toEqual(['a', 'b']);
    const waits = mind({ moments: [{ id: 'm', why: 'too many refunds', setAt: 0, when: { metric: 'refunds', is: 'above', value: 3 } }] });
    expect(metMoments(waits, { refunds }, NOW).moments[0]!.at).toBe(NOW);
    expect(metMoments({ ...waits, moments: [{ ...waits.moments[0]!, when: { metric: 'refunds', is: 'above', value: 4 } }] }, { refunds }, NOW).moments[0]!.at).toBeUndefined();
  });

  it('one it couldn’t look at in time is looked at later, and it knows when, how late and why', () => {
    expect(aboutMoments([moment('card', NOW - 60_000, 'See if the card went through')], NOW, NOW - HOUR)).toEqual({ line: 'See if the card went through' });
    const off = aboutMoments([moment('card', NOW - 5 * HOUR, 'See if the card went through'), moment('b', NOW - HOUR, 'Look at signups')], NOW, NOW - 60_000);
    expect(off.late).toEqual({ at: NOW - 5 * HOUR, why: 'away' });
    expect(off.brief).toContain('See if the card went through');
    expect(off.brief).toContain('Look at signups');
    expect(off.brief).toContain('was off or asleep then');
    expect(off.brief).toContain('5 hours later');
    // It was on, and something else held it.
    expect(aboutMoments([moment('card', NOW - 5 * HOUR)], NOW, NOW - 9 * HOUR).late?.why).toBe('held');
  });

  it('asleep over a moment and a run: both are done once when it is back, and told they are late', async () => {
    let now = new Date(2026, 9, 28, 6, 0).getTime();
    const s = setup({ now: () => now });
    const made = s.sentinels.create({ ...brief, bot: { thinks: 'calm' } });
    s.sentinels.pause(made.id, false);
    s.sentinels.tick();
    // Two days go by with the computer closed: two mornings, and the moment it had set itself.
    now += 2 * 24 * HOUR + 4 * HOUR;
    s.sentinels.tick();
    now += 60_000;
    s.sentinels.tick();
    // Each is done once, however many times it was missed, and its agent hears about the delay.
    await until(() => s.asked.length === 2);
    const told = s.asked.map((x) => s.sentinels.forRun(x.channel, 'p-me')!.brief!);
    expect(told.every((x) => x.includes('You are late') && x.includes('was off or asleep then'))).toBe(true);
    expect(told.filter((x) => x.includes('You are thinking by yourself'))).toHaveLength(1);
    expect(s.sentinels.runsOf(made.id).map((r) => r.trigger.late)).toMatchObject([{ why: 'away', times: 3 }]);
    // The moment is done only when its thought is.
    const moments = () => s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!.mind!.moments;
    expect(moments()).toHaveLength(1);
    s.sentinels.stopAll();
  });

  it('takes a time ahead or a number it keeps, and says why not', () => {
    expect(momentOf({ why: 'later', in_minutes: 60 }, 'm', {}, NOW, local).at).toBe(NOW + HOUR);
    expect(momentOf({ why: 'refunds', when: { number: 'Refunds', is: 'above', value: 9 } }, 'm', { refunds }, NOW, local).when?.metric).toBe('refunds');
    expect(() => momentOf({ why: 'x', at: '2001-01-01T00:00' }, 'm', {}, NOW, local)).toThrow('passed');
    expect(() => momentOf({ why: 'x', when: { number: 'sales', is: 'above', value: 9 } }, 'm', { refunds }, NOW, local)).toThrow('you keep refunds');
    expect(() => momentOf({ why: 'x' }, 'm', {}, NOW, local)).toThrow('Say when');
  });

  it('keeps the nearest few, one a reason, and never none', () => {
    const many = [1, 2, 3, 4, 5].reduce((m, i) => withMoment(m, moment(`m${i}`, NOW + i)), mind());
    expect(withMoment(many, moment('m6', NOW + 0.5)).moments.map((m) => m.id)).not.toContain('m5');
    expect(withMoment(many, { ...moment('new', NOW + 9), why: 'M1' }).moments.filter((m) => m.why.toLowerCase() === 'm1')).toHaveLength(1);
    expect(neverIdle(mind(), 'm', NOW, NOW + HOUR).moments[0]!.at).toBe(NOW + HOUR);
    expect(neverIdle(many, 'm', NOW, NOW + HOUR)).toBe(many);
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

  it('a question comes with the thought behind it; no run and no chat stay behind', async () => {
    const t = await thinks('suggest', (tools) => tools.decide!({ thought: 'It rains at five, and they walk home.', decide: 'ask', say: 'Leave a bit earlier today?', answers: ['Remind Me at 4', 'No'], think_again: [{ why: 'See if it cleared up', in_minutes: 90 }] }));
    expect(t.chat.ask).toMatchObject({ choices: ['Remind Me at 4', 'No'], thought: 'It rains at five, and they walk home.' });
    expect(t.last).toMatchObject({ bot: { kind: 'ask', thought: 'It rains at five, and they walk home.' } });
    expect(t.chat.mind).toMatchObject({ thoughts: [{ did: 'ask' }], moments: [{ why: 'See if it cleared up' }] });
    expect(t.sentinels.runsOf(t.id)).toEqual([]);
    expect(t.shown).toBeDefined();
  });

  it('a thought that leads to nothing says nothing in the chat', async () => {
    const t = await thinks('suggest', (tools) => tools.decide!({ thought: 'All quiet.', decide: 'nothing' }));
    expect(t.last).toMatchObject({ bot: { kind: 'hello' } });
    expect(t.chat.mind!.thoughts[0]).toMatchObject({ words: 'All quiet.', did: 'nothing' });
  });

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

  it('what it notices by itself, one that doesn’t think says in ready words', async () => {
    const s = fails('off');
    await s.run(2);
    expect(s.chat().ask?.choices).toEqual(['Look Into It', 'Leave It']);
  });
});

/** A script that fails `times` times, then works. */
function fails(thinks: 'off' | 'calm', over: { readonly initiative?: 'tell' | 'suggest'; readonly times?: number } = {}) {
  let left = over.times ?? 99;
  const s = setup({ shell: async () => ({ exitCode: left-- > 0 ? 1 : 0, output: 'no such table', truncated: false, timedOut: false, ms: 1 }) });
  const made = s.sentinels.create({ name: 'Signups', trigger: { kind: 'manual' }, bot: { thinks, initiative: over.initiative ?? 'suggest' }, steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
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
  it('finds out why before you hear of it, and says that instead of the error', async () => {
    const s = fails('calm');
    await s.run();
    await until(() => s.asked.length === 1);
    expect(s.said()).toEqual([]);
    expect(s.notices).toEqual([]);
    const { brief: told, tools } = s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!;
    expect(told).toContain('Your own run failed');
    expect(() => tools.decide!({ thought: 't', decide: 'nothing' })).toThrow('has to know');
    await s.decides({ thought: 'The table was renamed this morning.', decide: 'ask', say: 'I couldn’t count signups: the table has a new name. Use that one?', answers: ['Use It', 'Not Now'] });
    expect(s.said()).toMatchObject([{ text: 'I couldn’t count signups: the table has a new name. Use that one?', bot: { kind: 'ask', runId: s.runs()[0]!.id, thoughtId: s.chat().mind!.thoughts[0]!.id } }]);
  });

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

  it('takes a change back that did not help, and looks for another cause', async () => {
    const s = fails('off');
    await s.run();
    const steps = s.sentinels.need(s.id).steps;
    await s.decides({ thought: 'Too slow.', decide: 'mend', say: 'It needs more time.', change: { steps: [{ ...steps[0], timeoutSec: 60 }] as never } });
    await until(() => s.asked.length === 2);
    expect(s.sentinels.need(s.id).steps).toEqual(steps);
    expect(s.said()).toEqual([]);
    expect(s.sentinels.forRun(s.asked[1]!.channel, 'p-me')!.brief).toContain('That change is taken back');
    await s.decides({ thought: 'The key is gone.', decide: 'ask', say: 'I need a new database key. Is it in Settings?', answers: ['I Added It', 'Leave It Out'] });
    expect(s.said()).toMatchObject([{ bot: { kind: 'ask' } }]);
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

  it('when it has to stop, it says what must be put right before you wake it', async () => {
    const s = fails('calm');
    s.sentinels.update(s.id, { limits: { minutes: 5, pauseAfter: 1 } });
    await s.run();
    await until(() => s.asked.length === 1);
    expect(s.sentinels.need(s.id).paused).toBe(true);
    await s.decides({ thought: 'It won’t work until the table is back.', decide: 'tell', say: 'I stopped: the signups table is gone. Wake me when it is back.' });
    expect(s.said()).toMatchObject([{ text: 'I stopped: the signups table is gone. Wake me when it is back.' }]);
    expect(s.notices).toHaveLength(1);
  });

  it('is never kept from you: no decision, no time to think, or closed in between', async () => {
    const s = fails('calm');
    await s.run();
    await s.decides();
    expect(s.said()).toMatchObject([{ text: expect.stringContaining('That didn’t work') as string, bot: { kind: 'run' } }]);
    const full = fails('calm');
    full.sentinels.chats.setMind(full.id, mind({ thoughts: [3, 2, 1].map((h) => thought(Date.now() - h * HOUR)) }));
    await full.run();
    expect(full.said()).toHaveLength(1);
    // Its second try worked: nothing is owed. Stopped before it ended: the first failure is told.
    const closed = fails('calm');
    await closed.run();
    closed.sentinels.chats.owe(closed.id, closed.runs()[0]!.id);
    await until(() => closed.asked.length === 1);
    closed.sentinels.pause(closed.id, true);
    await until(() => closed.said().length === 1);
    expect(closed.sentinels.chats.owedOf(closed.id)).toBeUndefined();
  });
});
