import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SocketClient } from '../src/ipc/socket-client.js';

/** Dictation as a window runs it, with a microphone, a Claude and a model that do as they're told. */

interface Dictation {
  readonly getDictation: () => { readonly kind: string };
  readonly dictationNote: () => string | undefined;
  readonly dictateThrough: (c: SocketClient) => void;
  readonly dictateTo: (take: (words: string) => void) => void;
  readonly startDictation: () => Promise<void>;
  readonly finishDictation: () => Promise<void>;
  readonly stopDictation: () => void;
  readonly cancelDictation: () => void;
  readonly warmDictation: () => void;
  readonly answerDictation: (answer: string) => void;
}
interface Prefs {
  readonly getPrefs: () => { readonly voiceLanguage: string; readonly voiceClaudeCant: string };
}
interface Questions {
  readonly questionOf: (d: object) => { readonly choices: ReadonlyArray<{ readonly answer: string }> } | undefined;
}
/** The window's own files, checked by packages/mac's tsconfig, not this one's. */
const load = async <T,>(name: string): Promise<T> => (await import(`../packages/mac/src/lib/${name}.ts`)) as T;

/** Speech (a loud tone) or silence into the open microphone, in the 1024 samples a browser gives. */
let hear: (loud: boolean, ms: number) => void = () => undefined;
class FakeAudio {
  sampleRate = 16_000;
  destination = {};
  resume = async (): Promise<void> => undefined;
  close = async (): Promise<void> => undefined;
  createMediaStreamSource = () => ({ connect: () => undefined });
  createScriptProcessor = () => {
    const node = { onaudioprocess: null as null | ((e: unknown) => void), connect: () => undefined, disconnect: () => undefined };
    hear = (loud, ms) => {
      for (let at = 0; at < ms * 16; at += 1024) {
        const data = Float32Array.from({ length: 1024 }, (_, i) => (loud ? 0.3 * Math.sin((at + i) / 5) : 0));
        node.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } });
      }
    };
    return node;
  };
}

interface World {
  readonly d: Dictation;
  readonly api: { readonly [M in 'claude' | 'languages' | 'claudeStart' | 'claudeStop' | 'claudeCancel' | 'claudeWords' | 'claudeWarm' | 'models' | 'prepare' | 'transcribe']: ReturnType<typeof vi.fn> };
  readonly toasts: string[];
  /** The words that went where you were typing. */
  readonly put: string[];
  readonly prefs: Prefs;
}

async function world(o: { prefs?: object; languages?: string[] } = {}): Promise<World> {
  vi.resetModules();
  const kept = new Map<string, string>([['beluga.prefs.v1', JSON.stringify({ voicePicked: true, voiceClaudeTold: true, voiceLanguage: 'tr', ...o.prefs })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'], platform: 'MacIntel', userAgent: '', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }) } });
  vi.stubGlobal('AudioContext', FakeAudio);
  vi.stubGlobal('CSS', { supports: () => true });
  const style = { setProperty: () => undefined, removeProperty: () => undefined };
  vi.stubGlobal('document', { documentElement: { dataset: {}, style, classList: { toggle: () => undefined } }, activeElement: null, hasFocus: () => true, addEventListener: () => undefined, querySelector: () => null, getElementById: () => ({}) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: () => undefined, removeEventListener: () => undefined });
  const ready = { models: [{ model: 'tinyasr', ready: true }] };
  const api = {
    claude: vi.fn(async () => ({ available: true })),
    languages: vi.fn(async () => o.languages ?? []),
    claudeStart: vi.fn(async () => ({ id: 'c1' })),
    claudeStop: vi.fn(async () => ({ text: 'Merhaba dünya' })),
    claudeCancel: vi.fn(async () => undefined),
    claudeWords: vi.fn(async () => ({ text: '', listening: true })),
    claudeWarm: vi.fn(async () => undefined),
    models: vi.fn(async () => ready),
    prepare: vi.fn(async () => ready),
    transcribe: vi.fn(async () => ({ text: 'Written here' })),
  };
  const toasts: string[] = [];
  const d = await load<Dictation>('dictation');
  const prefs = await load<Prefs>('prefs');
  d.dictateThrough({ api: { voice: api, stats: { note: async () => undefined } }, store: { dispatch: (a: { text: string }) => toasts.push(a.text) } } as unknown as SocketClient);
  const put: string[] = [];
  d.dictateTo((words) => put.push(words));
  return { d, api, toasts, put, prefs };
}

const until = (d: Dictation, kind: string): Promise<void> => vi.waitFor(() => expect(d.getDictation().kind).toBe(kind), { timeout: 2_000, interval: 5 });
/** Start, and say something. */
async function speak(w: World): Promise<void> {
  void w.d.startDictation();
  await until(w.d, 'listening');
  say();
}
/** The room, then speech: it's told from the room by being louder. */
const say = (): void => {
  hear(false, 200);
  hear(true, 900);
};
const LOCAL = { voiceModel: 'tinyasr' };
/** A model that answers when it's told to. */
function slow(fn: ReturnType<typeof vi.fn>): { done: (text: string) => void; fail: (why: string) => void } {
  let done: (v: unknown) => void = () => undefined;
  let fail: (e: Error) => void = () => undefined;
  fn.mockImplementationOnce(() => new Promise((yes, no) => ((done = yes), (fail = no))));
  return { done: (text) => done({ text }), fail: (why) => fail(new Error(why)) };
}
/** Long enough after a question that esc answers it. */
const later = (): void => void vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('the language Claude is told', () => {
  it('is the one you picked', async () => {
    const w = await world();
    await speak(w);
    expect(w.api.claudeStart).toHaveBeenCalledWith('tr');
  });

  it('with Any and several on this computer: asked once, kept, and Claude starts with it', async () => {
    const w = await world({ prefs: { voiceLanguage: 'auto' }, languages: ['en', 'tr'] });
    void w.d.startDictation();
    await until(w.d, 'language');
    expect(w.d.getDictation()).toEqual({ kind: 'language', languages: ['en', 'tr'] });
    expect(w.api.claudeStart).not.toHaveBeenCalled();
    w.d.answerDictation('language:tr');
    await until(w.d, 'listening');
    expect(w.api.claudeStart).toHaveBeenCalledWith('tr');
    expect(w.prefs.getPrefs().voiceLanguage).toBe('tr');
    w.d.cancelDictation();
    await speak(w);
    expect(w.api.claudeStart).toHaveBeenCalledTimes(2);
  });

  it('isn’t asked with one language, nor when Claude can’t write it down', async () => {
    const one = await world({ prefs: { voiceLanguage: 'auto' }, languages: ['en'] });
    await speak(one);
    expect(one.api.claudeStart).toHaveBeenCalledWith('en');
    const without = await world({ prefs: { voiceLanguage: 'auto' }, languages: ['en', 'tr'] });
    without.api.claude.mockResolvedValue({ available: false, why: 'signed_out' });
    await speak(without);
    expect(without.api.claudeStart).not.toHaveBeenCalled();
  });

  it('never opens one ready in a guessed language', async () => {
    const w = await world({ prefs: { voiceLanguage: 'auto' }, languages: ['tr'] });
    w.d.warmDictation();
    await vi.waitFor(() => expect(w.api.claude).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(w.api.claudeWarm).not.toHaveBeenCalled();
  });
});

describe('when Claude doesn’t write it down, it says so and who does', () => {
  for (const voiceModel of ['claude', 'suggested']) {
    it(`no words back, with ${voiceModel}`, async () => {
      const w = await world({ prefs: { voiceModel } });
      w.api.claudeStop.mockResolvedValue({ text: '' });
      await speak(w);
      await w.d.finishDictation();
      expect(w.put).toEqual(['Written here']);
      expect(w.d.dictationNote()).toBe('No words from Claude: TinyASR wrote it');
    });

    it(`it couldn’t open, with ${voiceModel}: once for each reason, until it can again`, async () => {
      const w = await world({ prefs: { voiceModel } });
      w.api.claudeStart.mockRejectedValue(new Error('no'));
      w.api.claude.mockResolvedValue({ available: false, why: 'failed' });
      await speak(w);
      await vi.waitFor(() => expect(w.d.dictationNote()).toBe('Claude couldn’t listen: TinyASR wrote it'));
      await w.d.finishDictation();
      await speak(w);
      expect(w.d.dictationNote()).toBeUndefined();
    });
  }
});

it('with suggested, only a standing reason is kept as said for good: a failure is news next time too', async () => {
  for (const [why, kept] of [['signed_out', true], ['failed', false], ['microphone', false]] as const) {
    const w = await world({ prefs: { voiceModel: 'suggested' } });
    w.api.claudeStart.mockRejectedValue(new Error('no'));
    w.api.claude.mockResolvedValue({ available: false, why });
    await speak(w);
    await vi.waitFor(() => expect(w.d.dictationNote()).toBeDefined());
    expect(Boolean(w.prefs.getPrefs().voiceClaudeCant)).toBe(kept);
  }
});

describe('esc never loses what you said', () => {
  it('nothing said: it just stops', async () => {
    const w = await world({ prefs: LOCAL });
    void w.d.startDictation();
    await until(w.d, 'listening');
    w.d.stopDictation();
    expect(w.d.getDictation()).toEqual({ kind: 'off' });
  });

  it('while Claude still opens: what you said already is kept', async () => {
    const w = await world();
    w.api.claudeStart.mockImplementation(() => new Promise(() => undefined));
    void w.d.startDictation();
    await vi.waitFor(() => expect(w.api.claudeStart).toHaveBeenCalled());
    say();
    w.d.stopDictation();
    await until(w.d, 'kept');
    expect(w.d.getDictation()).toEqual({ kind: 'kept', words: 'Written here' });
    expect(w.api.claudeCancel).toHaveBeenCalled();
  });

  it('listening, and again while it’s written down: work shows, then it asks, and only then esc lets go', async () => {
    const w = await world({ prefs: LOCAL });
    await speak(w);
    const model = slow(w.api.transcribe);
    w.d.stopDictation();
    expect(w.d.getDictation()).toMatchObject({ kind: 'writing', asks: true });
    w.d.stopDictation();
    w.d.stopDictation();
    expect(w.d.getDictation().kind).toBe('writing');
    await vi.waitFor(() => expect(w.api.transcribe).toHaveBeenCalled());
    model.done('Two words');
    await until(w.d, 'kept');
    // One more, meant for the writing: the question has only just come up.
    w.d.stopDictation();
    expect(w.d.getDictation()).toEqual({ kind: 'kept', words: 'Two words' });
    later();
    w.d.stopDictation();
    expect(w.d.getDictation()).toEqual({ kind: 'off' });
    expect(w.put).toEqual([]);
  });

  it('done already and being written down: esc asks instead of writing it in', async () => {
    const w = await world({ prefs: LOCAL });
    await speak(w);
    const model = slow(w.api.transcribe);
    void w.d.finishDictation();
    await vi.waitFor(() => expect(w.api.transcribe).toHaveBeenCalled());
    w.d.stopDictation();
    model.done('Two words');
    await until(w.d, 'kept');
    expect(w.put).toEqual([]);
  });
});

describe('it couldn’t be written down', () => {
  it('keeps the recording, and another try writes the same sound where it was going', async () => {
    const w = await world({ prefs: LOCAL });
    await speak(w);
    w.api.transcribe.mockRejectedValue(new Error('The engine stopped'));
    await w.d.finishDictation();
    expect(w.d.getDictation()).toEqual({ kind: 'failed', words: '', why: 'The engine stopped' });
    const first = w.api.transcribe.mock.calls.at(-1)![0] as string;
    w.api.transcribe.mockResolvedValue({ text: 'At last' });
    w.d.answerDictation('retry');
    await until(w.d, 'off');
    expect(w.api.transcribe.mock.calls.at(-1)![0]).toBe(first);
    expect(w.put).toEqual(['At last']);
  });

  it('only the part that failed is tried again, in its place', async () => {
    const w = await world({ prefs: LOCAL });
    await speak(w);
    w.api.transcribe.mockRejectedValue(new Error('no'));
    hear(false, 3_600);
    await vi.waitFor(() => expect(w.d.getDictation()).toMatchObject({ phrases: [{ status: 'failed' }] }));
    w.api.transcribe.mockResolvedValue({ text: 'the end' });
    say();
    await w.d.finishDictation();
    expect(w.d.getDictation()).toMatchObject({ kind: 'failed', words: 'the end' });
    w.api.transcribe.mockResolvedValue({ text: 'The start and' });
    w.d.answerDictation('retry');
    await until(w.d, 'off');
    expect(w.put).toEqual(['The start and the end']);
  });

  it('Claude had no words and the model can’t come: kept until you let it go', async () => {
    const w = await world();
    w.api.claudeStop.mockResolvedValue({ text: '' });
    w.api.models.mockRejectedValue(new Error('offline'));
    await speak(w);
    await w.d.finishDictation();
    expect(w.d.getDictation()).toMatchObject({ kind: 'failed', why: 'offline' });
    w.d.answerDictation('retry');
    await until(w.d, 'failed');
    w.api.models.mockResolvedValue({ models: [{ model: 'tinyasr', ready: true }] });
    w.d.answerDictation('retry');
    await until(w.d, 'off');
    expect(w.put).toEqual(['Written here']);
  });
});

it('asks with the same words and answers in the message box and the pill', async () => {
  const { questionOf } = await load<Questions>('dictation-question');
  const answers = (d: object): string[] | undefined => questionOf(d)?.choices.map((c) => c.answer);
  expect(answers({ kind: 'kept', words: 'Hi' })).toEqual(['drop', 'copy']);
  // Stopped with esc, who wrote it is still said.
  expect(questionOf({ kind: 'kept', words: 'Hi', note: 'No words from Claude: TinyASR wrote it' })).toMatchObject({ text: 'No words from Claude: TinyASR wrote it. Hi' });
  expect(answers({ kind: 'failed', words: '' })).toEqual(['drop', 'retry']);
  expect(answers({ kind: 'failed', words: 'Hi' })).toEqual(['drop', 'copy', 'retry']);
  expect(answers({ kind: 'writing', phrases: [], send: false })).toBeUndefined();
  expect(answers({ kind: 'language', languages: ['en', 'tr'] })).toEqual(['drop', 'language:en', 'language:tr']);
  // Pressing esc again can't discard it unseen: only the button does.
  expect(questionOf({ kind: 'writing', phrases: [], send: false, asks: true })).toMatchObject({ busy: true, choices: [{ answer: 'drop', label: 'Discard' }] });
});
