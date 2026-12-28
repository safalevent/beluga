import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOT_NOW, REACH, REACH_PAIR, REACH_PHONE, tipOf } from '../src/core/sentinel/bot-tips.js';
import { botOf } from '../src/core/sentinel/bot.js';
import { SentinelChats } from '../src/core/sentinel/chat.js';
import type { RunSummary, SentinelDraft } from '../src/core/sentinel/model.js';
import { Store, initialState } from '../src/core/store.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** How a whale helps you get more from it: where it tells you, and one thing more it could do (docs/sentinel-bots.md). */

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const plain: SentinelDraft = { ...brief, steps: [brief.steps![0]!] };
const phone = { type: 'companion', companion: { devices: [{ id: 'd1', name: 'Phone', platform: 'android', pairedAt: 1, linked: false, push: true }] } } as const;
const askOf = (s: ReturnType<typeof setup>, id: string) => s.sentinels.chats.askOf(id);

describe('where it tells you', () => {
  it('asks once, the first time you turn it on, and does what you tap', () => {
    const s = setup();
    s.store.dispatch(phone);
    const made = s.sentinels.create(plain);
    expect(askOf(s, made.id)).toBeUndefined();
    s.sentinels.pause(made.id, false);
    // Another turned on with it doesn't ask too.
    const other = s.sentinels.create({ ...plain, name: 'Other' });
    s.sentinels.pause(other.id, false);
    expect(askOf(s, other.id)).toBeUndefined();
    s.sentinels.voice.answer(made.id, askOf(s, made.id)!.id, REACH_PHONE);
    expect(s.sentinels.need(made.id).notify).toBe('both');
    expect(s.asked).toHaveLength(0);
    s.sentinels.update(made.id, { notify: 'mac' });
    s.sentinels.pause(made.id, true);
    s.sentinels.pause(made.id, false);
    expect(askOf(s, made.id)).toBeUndefined();
  });

  it('doesn’t ask what you said already, and with no phone paired offers to pair one', () => {
    const s = setup();
    const said = s.sentinels.create({ ...plain, notify: 'mac' });
    s.sentinels.pause(said.id, false);
    expect(askOf(s, said.id)).toBeUndefined();
    const made = s.sentinels.create({ ...plain, name: 'Other' });
    s.sentinels.pause(made.id, false);
    expect(askOf(s, made.id)!.choices).toContain(REACH_PAIR);
    expect(askOf(s, made.id)!.choices).not.toContain(REACH_PHONE);
  });

  it('its voice and its visits change on your word, never on a run’s', async () => {
    const s = setup();
    const made = s.sentinels.create(plain);
    const other = s.sentinels.create({ ...plain, name: 'Other' });
    const channel = s.sentinels.chats.own(made.id);
    s.sentinels.forRun(channel, 'p-me')!.tools.update(made.id, { aloud: true, comes_by: false });
    expect(botOf(s.sentinels.need(made.id))).toMatchObject({ voice: true, visits: false });
    s.sentinels.start(made.id, 'you');
    await until(() => s.asked.length === 1);
    expect(() => s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.tools.update(other.id, { aloud: true })).toThrow('Only the user');
  });
});

describe('one thing more it could do', () => {
  const good = (id: string): RunSummary => ({ id, sentinelId: 'sn', state: 'done', startedAt: NOW, trigger: {}, steps: [], tasks: [], by: 'schedule' }) as unknown as RunSummary;
  const sentinel = { notify: 'mac', steps: [{ kind: 'claude', id: 'a', name: 'Look', where: 'project', prompt: 'Look around' }] } as const;
  const tip = (over: Partial<Parameters<typeof tipOf>[0]> = {}) => tipOf({ sentinel, runs: [good('b'), good('a')], said: {}, tips: undefined, phone: true, unopened: 0, now: NOW, ...over })?.key;

  it('each once, days apart in the whole pod, and none after two you turned down', () => {
    expect(tip()).toBe('tip:phone');
    expect(tip({ phone: false })).toBe('tip:task');
    expect(tip({ said: { [REACH]: 1 } })).toBe('tip:task');
    expect(tip({ said: { 'tip:phone': 1, 'tip:task': 1 } })).toBeUndefined();
    expect(tip({ tips: { at: NOW - DAY, no: 0 } })).toBeUndefined();
    expect(tip({ tips: { at: NOW - 4 * DAY, no: 1 } })).toBe('tip:phone');
    expect(tip({ tips: { at: NOW - 40 * DAY, no: 2 } })).toBeUndefined();
    expect(tip({ runs: [good('a')] })).toBeUndefined();
    expect(tip({ unopened: 5 })).toBeUndefined();
  });

  it('comes after good runs as a question; Not Now counts, and starts nothing', async () => {
    const s = setup({ reply: () => 'All quiet' });
    const made = s.sentinels.create({ ...plain, notify: 'mac' });
    s.sentinels.pause(made.id, false);
    for (let i = 1; i <= 2; i++) {
      s.sentinels.start(made.id, 'you');
      await until(() => s.sentinels.runsOf(made.id).filter((r) => r.endedAt).length === i);
    }
    await until(() => askOf(s, made.id) !== undefined);
    const before = s.asked.length;
    s.sentinels.voice.answer(made.id, askOf(s, made.id)!.id, NOT_NOW);
    expect(s.sentinels.chats.tips?.no).toBe(1);
    expect(s.asked).toHaveLength(before);
  });

  it('what you turned down is known after a restart', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-tips-'));
    try {
      const open = () => new SentinelChats({ store: new Store(initialState('room')), dir, selfId: () => 'p-me' });
      const chats = open();
      chats.tipped();
      chats.tipped(true);
      chats.own('sn_1');
      chats.stop();
      const again = open();
      expect(again.tips?.no).toBe(1);
      again.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
