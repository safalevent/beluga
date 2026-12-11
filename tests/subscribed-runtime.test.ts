import { describe, expect, it } from 'vitest';
import { subscribedRuntime, type SubscriptionDesk } from '../src/agent/runtime/subscribed.js';
import type { AgentRuntime, RuntimeOptions } from '../src/agent/runtime/types.js';
import type { AgentBackend, AgentRunInput, RoomBridge } from '../src/agent/types.js';
import { RunFailedError } from '../src/shared/run-failure.js';
import { MAIN_SUBSCRIPTION, type SubscriptionSettings, addSubscription, chosenSubscription, setDefaultSubscription, stateKey } from '../src/shared/subscriptions.js';

const WORK = 'sub-aaaaaaaa';
const CLIENT = 'sub-bbbbbbbb';
const three = addSubscription(addSubscription({}, 'claude', WORK, 'Work'), 'claude', CLIENT, 'Client');
const limit = (resetsAt = 9_000): RunFailedError => new RunFailedError({ kind: 'usage_limit', resetsAt, detail: 'You’ve hit your limit' });

/** What each subscription's runs do, and everything that was asked of the runtime. */
type Turn = (input: AgentRunInput) => Promise<string> | string;

function world(settings: SubscriptionSettings, turns: Record<string, Turn | Turn[]>, over: Partial<SubscriptionDesk> = {}) {
  const runs: Array<{ on: string; prompt: string; resume?: string; fork?: boolean; plan?: boolean; promptId?: string }> = [];
  const limits: Array<[string, number | undefined]> = [];
  const usage: Array<[string, unknown]> = [];
  const picked = new Map<string, string>();
  const using: string[] = [];
  const well: string[] = [];
  let made = 0;
  const desk: SubscriptionDesk = {
    chosen: (rt, { channel } = {}) => chosenSubscription(settings, rt, channel ? { picked: picked.get(channel) } : {}).id,
    each: (rt) => [MAIN_SUBSCRIPTION, ...(settings.claude?.extra ?? []).map((s) => s.id)].filter(() => rt === 'claude'),
    several: () => (settings.claude?.extra ?? []).length > 0,
    models: () => undefined,
    usage: (_rt, id, update) => void usage.push([id, update]),
    ended: (_rt, id, f) => void (f ? f.kind === 'usage_limit' && limits.push([id, f.resetsAt]) : well.push(id)),
    env: (_rt, id) => ({ WHO: id }),
    use: (_rt, id, by) => {
      const line = `${id} ${by}`;
      using.push(line);
      return () => void using.splice(using.indexOf(line), 1);
    },
    ...over,
  };
  const rt = {
    id: 'claude',
    label: 'Claude',
    capabilities: {} as never,
    create: (opts: RuntimeOptions) => {
      made++;
      const on = opts.signInEnv?.().WHO ?? MAIN_SUBSCRIPTION;
      return {
        run: async (input: AgentRunInput) => {
          runs.push({ on, prompt: input.prompt, ...(input.place?.resume ? { resume: input.place.resume } : {}), ...(input.place?.forkSession ? { fork: true } : {}), ...(input.plan ? { plan: true } : {}), ...(input.promptId ? { promptId: input.promptId } : {}) });
          const turn = turns[on];
          const now = Array.isArray(turn) ? turn.shift() : turn;
          return (await now?.(input)) ?? `${on} answered`;
        },
        refreshUsage: async () => ({ plan: on, updatedAt: 1 }),
        btw: async () => on,
        terminal: async () => ({ session: on, close: () => undefined }) as never,
        mcpSigningIn: () => false,
        mcpServers: async () => [{ name: on }] as never,
        nameTask: async () => on,
      } as unknown as AgentBackend;
    },
    complete: async (req: { signInEnv?: () => Readonly<Record<string, string>> }) => req.signInEnv?.().WHO ?? MAIN_SUBSCRIPTION,
  } as unknown as AgentRuntime;
  const reported: unknown[] = [];
  const bridge = { reportUsage: (u: unknown) => reported.push(u) } as unknown as RoomBridge;
  const runtime = subscribedRuntime(rt, desk);
  const backend = runtime.create({ cwd: '/', autoEdit: false, additionalDirectories: [], bridge });
  const events: Array<[string, string]> = [];
  const input = (more: Partial<AgentRunInput> = {}): AgentRunInput =>
    ({
      prompt: 'fix the bug',
      promptId: 'p1',
      channel: 'ws:a',
      ownerMcp: true,
      context: ['earlier'],
      signal: new AbortController().signal,
      onEvent: (kind: string, text: string) => void events.push([kind, text]),
      place: { cwd: '/w', additionalDirectories: [], autoEdit: true, resume: 'old', forkSession: true, onSession: () => undefined },
      ...more,
    }) as AgentRunInput;
  return { runtime, backend, using, well, runs, limits, usage, reported, events, picked, input, made: () => made };
}

/** A turn that got as far as a session and some work, then hit the limit. */
const worked: Turn = (input) => {
  input.place?.onSession('s1');
  input.onEvent('text', 'Looking at it');
  throw limit();
};

describe('which subscription runs', () => {
  it('only the sign-in you have: made once, with nothing set', async () => {
    const w = world({}, {});
    expect(await w.backend.run(w.input())).toBe('main answered');
    expect(w.made()).toBe(1);
    expect(w.runs[0]).toMatchObject({ on: 'main', resume: 'old', fork: true, promptId: 'p1' });
  });

  it('every way to run follows the chat’s pick, and the default where there is no chat', async () => {
    const w = world(setDefaultSubscription(three, 'claude', WORK), {});
    w.picked.set('ws:a', stateKey('claude', CLIENT));
    const { backend } = w;
    expect(await backend.run(w.input())).toBe(`${CLIENT} answered`);
    expect(await backend.run(w.input({ channel: 'ws:b' }))).toBe(`${WORK} answered`);
    expect(await backend.terminal!(w.input(), {} as never)).toMatchObject({ session: CLIENT });
    expect(await backend.btw!({ channel: 'ws:a' } as never)).toBe(CLIENT);
    expect(await backend.btw!({} as never)).toBe(WORK);
    expect(await backend.nameTask!('x')).toBe(WORK);
    expect(await backend.mcpServers!([])).toEqual([{ name: WORK }]);
    expect(await backend.forCall!({ channel: 'ws:a' }).mcpServers!([])).toEqual([{ name: CLIENT }]);
    expect(await w.runtime.complete({ prompt: '', system: '', cwd: '/' })).toBe(WORK);
  });

  it('reads each one’s usage apart, never one’s as another’s', async () => {
    const w = world(setDefaultSubscription(three, 'claude', WORK), {});
    expect(await w.backend.refreshUsage!()).toBeUndefined();
    expect(w.usage.map(([id, u]) => [id, (u as { plan: string }).plan])).toEqual([['main', 'main'], [WORK, WORK], [CLIENT, CLIENT]]);
  });
});

describe('at a usage limit', () => {
  it('the run fails where it is, as it always did: never on another one by itself', async () => {
    const w = world(three, { main: worked });
    await expect(w.backend.run(w.input())).rejects.toMatchObject({ failure: { kind: 'usage_limit', resetsAt: 9_000 } });
    expect(w.runs).toEqual([{ on: 'main', prompt: 'fix the bug', resume: 'old', fork: true, promptId: 'p1' }]);
    expect(w.limits).toEqual([['main', 9_000]]);
  });

  it('once you pick another, the chat goes on there in the same conversation', async () => {
    const w = world(three, { main: worked });
    await w.backend.run(w.input()).catch(() => undefined);
    w.picked.set('ws:a', stateKey('claude', WORK));
    expect(await w.backend.run(w.input())).toBe(`${WORK} answered`);
    expect(await w.backend.run(w.input({ channel: 'ws:b' })).catch(() => 'still at its limit')).toBe('still at its limit');
  });

  it('each is in use while something runs on it: a run to its end, a terminal until it closes, a call of Beluga’s own', async () => {
    let during: string[] = [];
    const w = world(three, { [WORK]: () => ((during = [...w.using]), 'ok') });
    w.picked.set('ws:a', stateKey('claude', WORK));
    const run = w.backend.run(w.input());
    // Picking another one meanwhile changes nothing of the run at work.
    w.picked.set('ws:a', stateKey('claude', CLIENT));
    await run;
    expect(during).toEqual([`${WORK} chat`]);
    expect(w.well).toEqual([WORK]);
    const launch = await w.backend.terminal!(w.input(), { add: () => 1 });
    expect(w.using).toEqual([`${CLIENT} chat`]);
    launch.close();
    expect(w.using).toEqual([]);
    const named = w.backend.nameTask!('x');
    expect(w.using).toEqual(['main call']);
    await named;
    expect(w.using).toEqual([]);
    // It answers at once, as a backend’s own does.
    expect(w.backend.mcpSigningIn!('x')).toBe(false);
  });

  it('one removed while the others’ usage is read isn’t started again', async () => {
    const there = new Set([MAIN_SUBSCRIPTION, WORK, CLIENT]);
    const w = world(three, {}, { each: () => [...there], usage: (_rt, id) => void (w.usage.push([id, 1]), there.delete(CLIENT)) });
    await w.backend.refreshUsage!();
    expect(w.usage.map(([id]) => id)).toEqual([MAIN_SUBSCRIPTION, WORK]);
  });
});

describe('before a subscription is used', () => {
  it('its sign-ins are brought over first: for a run, a terminal and a call, never for the answer that starts nothing', async () => {
    const order: string[] = [];
    const w = world(three, { [WORK]: () => (order.push('run'), 'done') }, { ready: async (_rt, id) => void order.push(`ready ${id}`) });
    w.picked.set('ws:a', stateKey('claude', WORK));
    await w.backend.run(w.input());
    await w.backend.terminal!(w.input(), {} as never);
    await w.backend.forCall!({ channel: 'ws:a' }).mcpServers!([]);
    w.backend.forCall!({ channel: 'ws:a' }).mcpSigningIn!('x');
    expect(order).toEqual([`ready ${WORK}`, 'run', `ready ${WORK}`, `ready ${WORK}`]);
  });
});
