import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunInput, RoomBridge } from '../src/agent/types.js';
import { LIMIT_UNKNOWN_MS } from '../src/shared/auto-continue.js';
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
});

describe('what never switches', () => {
  it('a /compact that Fable’s limit stops', async () => {
    claude.refuses = { fable: OWN };
    expect(await failureOf(backend().run(input({ prompt: '/compact' })))).toMatchObject({ kind: 'usage_limit' });
    expect(asked()).toEqual(['fable: /compact']);
  });
});

describe('an account with no access to Opus', () => {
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
});
