import { describe, expect, it } from 'vitest';
import { draftWith, PhraseDraft } from '../packages/mac/src/lib/dictation-draft.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A draft whose writer answers when told to, on a clock of its own. */
function make() {
  const asked: Array<{ to: number; answer: (t: string) => void; fail: () => void }> = [];
  const clock = { t: 1_000 };
  const shown: string[] = [];
  const d: PhraseDraft = new PhraseDraft(
    (_from, to) => new Promise((answer, no) => asked.push({ to, answer, fail: () => no(new Error('no')) })),
    () => shown.push(d.text),
    () => clock.t,
  );
  return { d, asked, clock, shown, say: (speechMs: number) => d.heard({ start: 0, end: speechMs * 16, speechMs }) };
}

describe('the phrase you are still saying', () => {
  it('is written down again as it grows, one at a time, and not while nothing new is said', async () => {
    const { asked, clock, shown, say } = make();
    say(300);
    expect(asked).toHaveLength(0);
    say(600);
    say(900);
    expect(asked).toHaveLength(1);
    clock.t += 1_000;
    asked[0]!.answer('Fix the');
    await settle();
    // Half of the second it took.
    clock.t += 400;
    say(1_200);
    expect(asked).toHaveLength(1);
    clock.t += 100;
    say(1_200);
    expect(asked).toHaveLength(2);
    asked[1]!.answer('Fix the login');
    await settle();
    clock.t += 5_000;
    say(1_200);
    expect(asked).toHaveLength(2);
    expect(shown).toEqual(['Fix the', 'Fix the login']);
  });

  it('drops a draft that comes after its phrase ended, and goes on with the next', async () => {
    const { d, asked, clock, shown, say } = make();
    say(600);
    expect(d.end()).toBe('');
    asked[0]!.answer('Late');
    await settle();
    expect(shown).toEqual([]);
    clock.t += 1_000;
    say(600);
    expect(asked).toHaveLength(2);
  });

  it('stops after one that failed, until the next phrase', async () => {
    const { d, asked, clock, say } = make();
    say(600);
    asked[0]!.fail();
    await settle();
    clock.t += 5_000;
    say(900);
    expect(asked).toHaveLength(1);
    d.end();
    say(900);
    expect(asked).toHaveLength(2);
  });
});

describe('who writes the drafts', () => {
  it('Parakeet once the language is known to be one of its own, else the model you use', () => {
    const its = { model: 'whisper-turbo', language: 'auto', parakeetHere: true } as const;
    expect(draftWith(its)).toEqual({ model: 'whisper-turbo', language: 'auto' });
    expect(draftWith({ ...its, told: 'en' })).toEqual({ model: 'parakeet', language: 'en' });
    expect(draftWith({ ...its, told: 'tr' })).toEqual({ model: 'whisper-turbo', language: 'tr' });
    expect(draftWith({ ...its, told: 'en', parakeetHere: false })).toEqual({ model: 'whisper-turbo', language: 'en' });
    expect(draftWith({ ...its, model: 'parakeet' })).toEqual({ model: 'parakeet', language: 'auto' });
  });
});
