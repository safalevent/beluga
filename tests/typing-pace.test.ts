import { describe, expect, it } from 'vitest';
import { TypingPace } from '../packages/mac/src/lib/typing-pace.js';
import { EMPTY_STATS, type StatCounts } from '../src/shared/stats.js';
import { paceOf } from '../src/shared/typing-pace.js';

const stats = (days: Record<string, Partial<StatCounts>>) => ({ ...EMPTY_STATS, days: Object.fromEntries(Object.entries(days).map(([k, c]) => [k, { p: { claude: c } }])) });

describe('how fast you type', () => {
  it('counts the time between keys, not the pauses, and nothing that was not typed', () => {
    const p = new TypingPace();
    for (let t = 0; t <= 4_000; t += 200) p.key(t, 1);
    // Thinking, then on; a key taken back; a paste between two keys.
    p.key(60_000, 1);
    p.key(60_200, 1);
    p.key(60_400, -1);
    p.other();
    p.key(60_500, 1);
    expect(p.take()).toEqual({ chars: 20, ms: 4_400 });
    expect(p.take()).toBeUndefined();
  });
});

describe('typing against speaking', () => {
  it('knows your speed after a minute, and what dictating the words you typed would have saved', () => {
    // 6,500 characters typed at 65 words a minute: 20 min; spoken at 130: 10 min.
    const p = paceOf(stats({ '2026-12-01': { prompts: 10, chars: 6_500, typed: 650, typingMs: 120_000 } }), '');
    expect(p).toMatchObject({ wpm: 65, known: true, words: 1_300, perPrompt: 130, couldSave: 600_000, saved: 0 });
  });

  it('leaves out what you pasted or spoke, each on its own day, and says an average until it knows', () => {
    const p = paceOf(stats({ '2026-12-01': { prompts: 1, chars: 500, pasted: 90_000 }, '2026-12-02': { prompts: 1, chars: 1_000, dictationMs: 60_000 } }), '');
    expect(p).toMatchObject({ wpm: 40, known: false, words: 70 });
    expect(p.saved).toBe(135_000);
  });
});
