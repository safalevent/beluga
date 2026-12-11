import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunInput, FollowUp, RoomBridge, Steer } from '../src/agent/types.js';
import { LIMIT_UNKNOWN_MS } from '../src/shared/auto-continue.js';
import { answeredBy, opusStandsIn } from '../src/shared/fable-limit.js';
import { CONTINUE_PROMPT, RunFailedError } from '../src/shared/run-failure.js';

/**
 * Claude Code 2.1.301 at a limit, as the real one streams it: a rate_limit_event when the limit's
 * state changes, the notice as a synthetic message, and a result with the API's 429. `refuses`:
 * which window refuses each model family (PLAIN: a 429 that names none; MISSING: no access, a 404; BUSY: a 500). A prompt it took off its queue before a model switch
 * reached it still runs on the old one (`late`: how many do).
 */
const OWN = 'seven_day_overage_included';
const PLAIN = 'plain';
const MISSING = 'missing';
const BUSY = 'busy';
const ERRORS: Record<string, { status: number; error: string; said: string }> = {
  [MISSING]: { status: 404, error: 'model_not_found', said: "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it." },
  [BUSY]: { status: 500, error: 'server_error', said: 'API Error: 500' },
};
const claude = {
  refuses: {} as Record<string, string | undefined>,
  resetsAt: undefined as number | undefined,
  asked: [] as Array<{ model: string; prompt: string }>,
  /** Run as each prompt is read. */
  onPrompt: undefined as ((prompt: string) => void) | undefined,
  usage: undefined as object | undefined,
  late: 0,
  /** Sub-agents work in the background, so the run stays open for follow-ups. */
  working: false,
  /** An answer brings no limit state. */
  quiet: false,
  /** Credits pay: the limit's state still says no, and the request goes through. */
  credits: undefined as string | undefined,
  /** The turn for this prompt runs until it's interrupted. */
  hold: undefined as string | undefined,
  /** Prompts Claude Code starts a turn with by itself, once the run has nothing more to say. */
  after: [] as string[],
};
const full = (model: string | undefined): string => (model === 'opus' ? 'claude-opus-5-5' : model?.startsWith('claude-') ? model : 'claude-fable-5-1');

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ uuid: string; message: { content: string } }>; options: { model?: string } }) => {
    let model = full(options.model);
    let next: string | undefined;
    let last = 'allowed';
    let stop: (() => void) | undefined;
    const turns = async function* () {
      yield* prompt;
      for (const content of claude.after) yield { uuid: 'own', message: { content } };
    };
    return Object.assign(
      (async function* () {
        for await (const msg of turns()) {
          if (next && claude.late-- <= 0) [model, next] = [next, undefined];
          const on = model;
          const text = msg.message.content;
          claude.asked.push({ model: on, prompt: text });
          claude.onPrompt?.(text);
          yield { type: 'system', subtype: 'init', session_id: 's1', model: on };
          yield { type: 'system', subtype: 'background_tasks_changed', tasks: claude.working ? [{ task_id: 'a', task_type: 'local_agent' }] : [] };
          const held = claude.hold !== undefined && text.includes(claude.hold);
          if (held) await new Promise<void>((resolve) => (stop = resolve));
          const answer = claude.refuses[on.includes('fable') ? 'fable' : 'opus'];
          const failed = ERRORS[answer ?? ''];
          const limit = failed ? claude.credits : answer;
          if ((limit ?? 'allowed') !== last && limit !== PLAIN && !(claude.quiet && !limit) && !(failed && !limit)) {
            last = limit ?? 'allowed';
            yield { type: 'rate_limit_event', rate_limit_info: limit ? { status: 'rejected', rateLimitType: limit, ...(claude.resetsAt ? { resetsAt: claude.resetsAt / 1000 } : {}) } : { status: 'allowed' } };
          }
          if (held && !answer) {
            yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [], session_id: 's1', modelUsage: {}, total_cost_usd: 0, user_message_uuids: [msg.uuid] };
            continue;
          }
          const said = failed ? failed.said : limit ? (limit === OWN ? "You've reached your Fable limit. Switch to another model to continue." : "You've hit your weekly limit · resets 6:43pm") : `${on} answers`;
          yield { type: 'assistant', parent_tool_use_id: null, user_message_uuids: [msg.uuid], ...(answer ? { error: failed?.error ?? 'rate_limit' } : {}), message: { content: [{ type: 'text', text: said }], usage: { input_tokens: 10 } } };
          yield { type: 'result', subtype: 'success', is_error: Boolean(answer), api_error_status: answer ? (failed?.status ?? 429) : null, result: said, session_id: 's1', modelUsage: {}, total_cost_usd: 0, user_message_uuids: [msg.uuid] };
        }
      })(),
      {
        setModel: async (to?: string) => void (next = full(to)),
        interrupt: async () => stop?.(),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => claude.usage,
        close: () => undefined,
      },
    );
  },
}));

const { createClaudeBackend } = await import('../src/agent/runner.js');

let on = true;
let lines: string[] = [];
/** Who the cards say answers, as the runner told it. */
let cards: Array<string | undefined> = [];
beforeEach(() => {
  on = true;
  lines = [];
  cards = [];
  Object.assign(claude, { refuses: {}, resetsAt: Date.now() + 3 * 3_600_000, asked: [], onPrompt: undefined, usage: undefined, late: 0, working: false, quiet: false, credits: undefined, hold: undefined, after: [] });
});
const bridge = { selfName: () => 'kay', reportUsage: () => undefined, opusAtFableLimit: () => on, note: (text: string) => void lines.push(text), standIn: (model?: string) => void cards.push(model) } as unknown as RoomBridge;
const backend = () => createClaudeBackend({ cwd: '/tmp', autoEdit: false, additionalDirectories: [], bridge });
const input = (over: Partial<AgentRunInput> = {}): AgentRunInput & { said: string[]; standIn: () => number | undefined } => {
  const said: string[] = [];
  let standIn: number | undefined;
  return {
    prompt: 'build it', model: 'fable', requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
    onEvent: (kind, text) => {
      if (kind === 'text') said.push(text);
      if (kind === 'context') standIn = (JSON.parse(text) as { standIn?: number }).standIn;
    },
    onFileTouched: () => undefined, canUseTool: async () => true, said, standIn: () => standIn, ...over,
  };
};
const asked = (): string[] => claude.asked.map((a) => `${a.model.split('-')[1]}: ${a.prompt.includes(CONTINUE_PROMPT) ? 'continue' : /build it|and then|steered|\/compact/.exec(a.prompt)?.[0]}`);
const followUp = (prompt: string, got: string[]): FollowUp => ({ prompt, model: 'fable', requesterName: 'kay', viaAgent: false, context: [], onEvent: () => undefined, onDone: (said) => got.push(`done: ${said}`), onError: (why) => got.push(`error: ${why.split('\n')[0]}`), onFolded: () => got.push('folded') });
const usage = (utilization: number) => ({ subscription_type: 'max', rate_limits_available: true, rate_limits: { model_scoped: [{ display_name: 'Fable', utilization, resets_at: null }] } });
/** A run that answered and stays open, its sub-agents at work: `send` goes into it, `end` lets it finish with that message. */
const openRun = async (b = backend()) => {
  let into: ((f: FollowUp) => boolean) | undefined;
  claude.working = true;
  const ended = b.run(input({ onFollowUps: (send) => void (into = send) }));
  await vi.waitFor(() => expect(into).toBeDefined());
  claude.asked = [];
  const send = (prompt: string, got: string[] = []) => (expect(into!(followUp(prompt, got))).toBe(true), got);
  return { b, send, end: (prompt: string) => ((claude.working = false), send(prompt), ended) };
};
const failureOf = async (run: Promise<string>) => run.then(() => undefined, (err: unknown) => (err as RunFailedError).failure);

describe('a run that Fable’s own limit stops', () => {
  it('goes on with Opus in the same session, told to continue once, with a line in the chat', async () => {
    claude.refuses = { fable: OWN };
    const run = input();
    expect(await backend().run(run)).toBe('claude-opus-5-5 answers');
    expect(asked()).toEqual(['fable: build it', 'opus: continue']);
    expect(lines).toHaveLength(1);
    expect(run.said).toEqual(['claude-opus-5-5 answers']); // Claude Code's "switch to another model" isn't an answer
    expect(run.standIn()).toBe(claude.resetsAt);
    expect(cards).toEqual([undefined, 'opus']);
  });

  it('turned off, stops as before', async () => {
    on = false;
    claude.refuses = { fable: OWN };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(asked()).toEqual(['fable: build it']);
    expect(lines).toEqual([]);
  });

  it.each(['five_hour', 'seven_day'])('a limit for every model (%s) waits: Opus isn’t tried', async (limit) => {
    claude.refuses = { fable: limit, opus: limit };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(asked()).toEqual(['fable: build it']);
  });

  it('with Opus at its limit too, tries it once and waits', async () => {
    claude.refuses = { fable: OWN, opus: 'seven_day' };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', detail: expect.stringContaining('weekly limit') });
    expect(asked()).toEqual(['fable: build it', 'opus: continue']);
    expect(lines).toEqual([]); // Opus never went on, so nothing says it does
  });

  it.each([['refused as well, before the switch', 1], ['on Opus already', 0]])('a message already behind the refused turn (%s) is answered, not failed', async (_, late) => {
    claude.refuses = { fable: OWN };
    claude.late = late;
    let steer: Steer | undefined;
    const got: string[] = [];
    claude.onPrompt = (prompt) => void (prompt.includes('build it') && steer!(followUp('steered', got)));
    expect(await backend().run(input({ onSteer: (s) => void (s && (steer = s)) }))).toMatch(/^claude-opus-5-5 answers/);
    expect(asked().filter((a) => a === 'opus: continue')).toHaveLength(1);
    expect(got).toEqual(['folded']);
  });

  it('another model’s run never switches', async () => {
    claude.refuses = { opus: OWN };
    expect(await failureOf(backend().run(input({ model: 'opus' })))).toMatchObject({ kind: 'usage_limit' });
    expect(asked()).toEqual(['opus: build it']);
  });
});

describe('what never switches', () => {
  it('a /compact that Fable’s limit stops', async () => {
    claude.refuses = { fable: OWN };
    expect(await failureOf(backend().run(input({ prompt: '/compact' })))).toMatchObject({ kind: 'usage_limit' });
    expect(asked()).toEqual(['fable: /compact']);
  });

  it('another failure while credits pay for Fable past its limit', async () => {
    claude.refuses = { fable: BUSY };
    claude.credits = OWN;
    await failureOf(backend().run(input()));
    expect(asked()).toEqual(['fable: build it']);
  });

  it('a turn Claude Code starts once the run is over', async () => {
    claude.onPrompt = (prompt) => void (prompt === 'own turn' && (claude.refuses = { fable: OWN }));
    claude.after = ['own turn'];
    expect(await backend().run(input())).toBe('claude-fable-5-1 answers');
    expect(cards).toEqual([undefined]);
  });
});

describe('after the switch', () => {
  it('another failure of Opus’s says what it is, not the old limit', async () => {
    claude.refuses = { fable: OWN, opus: BUSY };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'api' });
  });

  it('a message that interrupts Opus gets its own turn there', async () => {
    claude.refuses = { fable: OWN };
    claude.hold = CONTINUE_PROMPT;
    let steer: Steer | undefined;
    const got: string[] = [];
    const run = backend().run(input({ onSteer: (s) => void (s && (steer = s)) }));
    await vi.waitFor(() => expect(asked()).toEqual(['fable: build it', 'opus: continue']));
    expect(await steer!.interrupt!(followUp('and then', got), 'Stopped for a message')).toBe(true);
    expect(await run).toContain('Stopped for a message');
    expect(asked()).toEqual(['fable: build it', 'opus: continue', 'opus: and then']);
    expect(got).toEqual(['done: claude-opus-5-5 answers']);
  });

  it('a turn interrupted as Fable’s limit stops it ends there: Opus goes on with the message', async () => {
    claude.refuses = { fable: OWN };
    claude.hold = 'build it';
    let steer: Steer | undefined;
    const got: string[] = [];
    const run = backend().run(input({ onSteer: (s) => void (s && (steer = s)) }));
    await vi.waitFor(() => expect(asked()).toEqual(['fable: build it']));
    await steer!.interrupt!(followUp('and then', got), 'Stopped for a message');
    expect(await run).toContain('Stopped for a message');
    expect(asked()).toEqual(['fable: build it', 'fable: and then', 'opus: continue']);
    expect(got).toEqual(['done: claude-opus-5-5 answers']);
  });
});

describe('a run that stays open', () => {
  it('sends a follow-up to Opus while Fable is at its limit', async () => {
    claude.refuses = { fable: OWN };
    const run = await openRun();
    await run.end('and then');
    expect(asked()).toEqual(['opus: and then']);
  });

  it('two follow-ups refused before the switch are both answered by the one turn of Opus’s', async () => {
    const run = await openRun();
    claude.refuses = { fable: OWN };
    claude.late = 1;
    const first = run.send('and then');
    const second = run.send('steered');
    await vi.waitFor(() => expect(first).toEqual(['done: claude-opus-5-5 answers']));
    expect(second).toEqual(['folded']);
    expect(asked()).toEqual(['fable: and then', 'fable: steered', 'opus: continue']);
    await run.end('and then');
  });

  it('switches again when Fable, back in use, is refused again', async () => {
    claude.refuses = { fable: OWN };
    const run = await openRun();
    claude.usage = usage(3);
    await run.b.refreshUsage!();
    await run.end('and then');
    expect(asked()).toEqual(['fable: and then', 'opus: continue']);
  });

  it('doesn’t switch again for a refusal that names no limit', async () => {
    claude.refuses = { fable: OWN };
    claude.quiet = true;
    const run = await openRun();
    claude.usage = usage(3);
    await run.b.refreshUsage!();
    claude.refuses = { fable: PLAIN };
    const got = run.send('and then');
    await vi.waitFor(() => expect(got).toEqual([expect.stringMatching(/^error: You hit your Claude plan usage limit/)]));
    expect(asked()).toEqual(['fable: and then']);
    claude.refuses = {};
    await run.end('steered');
  });
});

describe('an account with no access to Opus', () => {
  it('hears so when it picks Opus itself: that’s no limit', async () => {
    claude.refuses = { opus: MISSING };
    expect(await failureOf(backend().run(input({ model: 'opus' })))).toMatchObject({ kind: 'api' });
  });

  it('waits for Fable’s reset, as with the setting off, and doesn’t try Opus again for this limit', async () => {
    claude.refuses = { fable: OWN, opus: MISSING };
    const b = backend();
    const run = input();
    expect(await failureOf(b.run(run))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(run.standIn()).toBeUndefined();
    expect(cards.at(-1)).toBeUndefined();
    expect(lines).toEqual([]);
    expect(await failureOf(b.run(input({ prompt: 'and then' })))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(asked()).toEqual(['fable: build it', 'opus: continue', 'fable: and then']);
  });

  it('is the same when Opus goes away while it answers for Fable', async () => {
    claude.refuses = { fable: OWN };
    const b = backend();
    await b.run(input());
    claude.refuses = { fable: OWN, opus: MISSING };
    const run = input({ prompt: 'and then' });
    expect(await failureOf(b.run(run))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(run.standIn()).toBeUndefined();
    expect(asked()).toEqual(['fable: build it', 'opus: continue', 'opus: and then']);
  });

  it('tries Opus again at Fable’s next limit', async () => {
    claude.refuses = { fable: OWN, opus: MISSING };
    const b = backend();
    await failureOf(b.run(input()));
    const later = claude.resetsAt! + 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      claude.resetsAt = later + 3_600_000;
      claude.refuses = { fable: OWN };
      expect(await b.run(input({ prompt: 'and then' }))).toBe('claude-opus-5-5 answers');
    } finally {
      clock.mockRestore();
    }
  });
});

describe('while Fable is at its limit', () => {
  const limited = async () => {
    claude.refuses = { fable: OWN };
    const b = backend();
    await b.run(input({ channel: 'ws:a' }));
    claude.asked = [];
    return b;
  };

  it('the next messages go to Opus directly, said once in each chat', async () => {
    const b = await limited();
    const run = input({ prompt: 'and then', channel: 'ws:a' });
    await b.run(run);
    expect(asked()).toEqual(['opus: and then']);
    expect(run.standIn()).toBe(claude.resetsAt);
    expect(lines).toHaveLength(1);
    await b.run(input({ channel: 'ws:b' }));
    expect(lines).toHaveLength(2);
    expect(claude.asked.every((a) => a.model.includes('opus'))).toBe(true);
  });

  it('a chat on your default model goes there too, when that is Fable', async () => {
    claude.refuses = { fable: OWN };
    const b = backend();
    await b.run(input({ model: undefined }));
    await b.run(input({ model: undefined, prompt: 'and then' }));
    expect(asked()).toEqual(['fable: build it', 'opus: continue', 'opus: and then']);
  });

  it.each([['it resets', 3 * 3_600_000], ['30 minutes, when no reset is named', LIMIT_UNKNOWN_MS]])('goes back to Fable after %s', async (_, ms) => {
    if (ms === LIMIT_UNKNOWN_MS) claude.resetsAt = undefined;
    const b = await limited();
    claude.refuses = {};
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ms - 60_000);
    try {
      await b.run(input());
      clock.mockReturnValue(now + ms + 1000);
      const run = input();
      await b.run(run);
      expect(asked()).toEqual(['opus: build it', 'fable: build it']);
      expect(run.standIn()).toBeUndefined();
      expect(cards.at(-1)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('goes back early when the plan’s usage says Fable has room again', async () => {
    const b = await limited();
    claude.usage = usage(100);
    await b.refreshUsage!();
    await b.run(input());
    claude.usage = usage(3);
    claude.refuses = {};
    await b.refreshUsage!();
    await b.run(input());
    expect(asked()).toEqual(['opus: build it', 'fable: build it']);
  });

  it('turned off, uses Fable again', async () => {
    const b = await limited();
    on = false;
    claude.refuses = {};
    await b.run(input());
    expect(asked()).toEqual(['fable: build it']);
  });
});

describe('what the screens say', () => {
  it('a card names the model that answers', () => {
    const fable = { runtime: 'claude', label: 'Claude', model: 'fable' };
    expect(answeredBy(fable, 'opus')).toEqual({ ...fable, model: 'opus' });
    expect(answeredBy(fable, undefined)).toBe(fable);
    const sonnet = { ...fable, model: 'sonnet' };
    expect(answeredBy(sonnet, 'opus')).toBe(sonnet);
  });

  it('Opus answers only where Fable is picked, until the limit resets, with the setting on', () => {
    expect(opusStandsIn(true, 'fable', 2000, 1000)).toBe(true);
    expect(opusStandsIn(true, 'claude-fable-5-1', 2000, 1000)).toBe(true);
    expect(opusStandsIn(true, 'sonnet', 2000, 1000)).toBe(false);
    expect(opusStandsIn(true, 'fable', 2000, 2000)).toBe(false);
    expect(opusStandsIn(true, 'fable', undefined, 1000)).toBe(false);
    expect(opusStandsIn(false, 'fable', 2000, 1000)).toBe(false);
  });
});
