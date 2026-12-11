import { RunFailedError, type RunFailure } from '../../shared/run-failure.js';
import { MAIN_SUBSCRIPTION, type SubscriptionRuntime, hasSubscriptions } from '../../shared/subscriptions.js';
import type { AgentBackend, CallFor, RoomBridge } from '../types.js';
import type { UsageUpdate } from '../usage.js';
import type { AgentRuntime, ModelRun, RuntimeOptions, RuntimeStatus } from './types.js';

/** What the runs ask about your subscriptions, and tell (core/subscriptions.ts). */
export interface SubscriptionDesk {
  /** The one a conversation, or a call for a project, runs on; for neither: the provider's default. */
  chosen(runtime: SubscriptionRuntime, at?: CallFor): string;
  /** The ones whose usage can be read (signed in, as far as known). */
  each(runtime: SubscriptionRuntime): readonly string[];
  /** Whether you added any, signed in or not. */
  several(runtime: SubscriptionRuntime): boolean;
  /** What runs the provider's CLI on an added one, its folder ready. Throws when it's gone. */
  env(runtime: SubscriptionRuntime, id: string): Readonly<Record<string, string>>;
  /**
   * It's in use until the returned function is called, so it isn't removed meanwhile: by a chat (a
   * run, its terminal), or by a short call Beluga makes itself. Throws when it's being removed.
   */
  use(runtime: SubscriptionRuntime, id: string, by: 'chat' | 'call'): () => void;
  /** Before one is used: what it shares with your first one brought over (your MCP sign-ins). Never fails. */
  ready?(runtime: SubscriptionRuntime, id: string): Promise<void>;
  /** What one of them has used. */
  usage(runtime: SubscriptionRuntime, id: string, update: UsageUpdate): void;
  /** The models its account has, and the one a run there is on (`run`). */
  models(runtime: SubscriptionRuntime, id: string, models: RuntimeStatus['models'], run?: ModelRun): void;
  /** A run on it ended: well, or how it failed (at its limit, until when; signed out). */
  ended(runtime: SubscriptionRuntime, id: string, failure?: RunFailure): void;
}

/**
 * A provider's runtime on several subscriptions of yours: one backend per subscription, made when
 * it's first needed, and each call sent to the conversation's own (with no conversation, to the
 * one of the project it is for, else the default). The first subscription's backend is the one Beluga always made: nothing is set for it.
 */
export function subscribedRuntime(rt: AgentRuntime, desk: SubscriptionDesk): AgentRuntime {
  const id = rt.id;
  if (!hasSubscriptions(id)) return rt;
  const signIn = (subscription: string): Pick<RuntimeOptions, 'signInEnv'> => (subscription === MAIN_SUBSCRIPTION ? {} : { signInEnv: () => desk.env(id, subscription) });
  return {
    ...rt,
    create: (opts) => subscribedBackend(id, desk, opts, (subscription, more) => rt.create({ ...opts, ...more, ...signIn(subscription) })),
    complete: async (req) => {
      const subscription = desk.chosen(id, req.for);
      return during(desk.use(id, subscription, 'call'), () => rt.complete({ ...req, severalSignIns: () => desk.several(id), ...signIn(subscription) }));
    },
    ...(rt.status ? { status: () => rt.status!(signIn(desk.chosen(id)).signInEnv) } : {}),
  };
}

function subscribedBackend(runtime: SubscriptionRuntime, desk: SubscriptionDesk, opts: RuntimeOptions, make: (subscription: string, more: Partial<RuntimeOptions>) => AgentBackend): AgentBackend {
  const made = new Map<string, AgentBackend>();
  // The room's conversation has no place to keep its session: every subscription goes on with the one.
  const roomSession: { id?: string } = {};
  const on = (subscription: string): AgentBackend => {
    const had = made.get(subscription);
    if (had) return had;
    const backend = inUse(runtime, subscription, desk, make(subscription, { roomSession, severalSignIns: () => desk.several(runtime), onModels: (models, run) => desk.models(runtime, subscription, models, run), bridge: filingUsage(opts.bridge, (update) => desk.usage(runtime, subscription, update)) }));
    made.set(subscription, backend);
    return backend;
  };
  const chosen = (at?: CallFor): AgentBackend => on(desk.chosen(runtime, at));
  // Made for what every one of them can do: which calls there are never depends on the subscription.
  const first = on(MAIN_SUBSCRIPTION);
  return {
    ...eachCall(first, (name) => (...args) => (chosen()[name] as Call)(...args)),
    run: (input) => chosen({ channel: input.channel ?? input.compacts, dir: input.place?.cwd }).run(input),
    ...(first.terminal ? { terminal: (input, sink) => chosen({ channel: input.channel, dir: input.place?.cwd }).terminal!(input, sink) } : {}),
    ...(first.btw ? { btw: (req) => chosen({ channel: req.channel }).btw!(req) } : {}),
    forCall: (at) => chosen(at),
    ...(first.refreshUsage
      ? {
          // Each one's own, one after another (a read starts the provider's CLI). Filed there: the default's reaches your card from there too.
          refreshUsage: async () => {
            for (const subscription of desk.each(runtime)) {
              // Removed while the ones before it were read.
              if (!desk.each(runtime).includes(subscription)) continue;
              const usage = await on(subscription).refreshUsage!().catch(() => undefined);
              if (usage) desk.usage(runtime, subscription, usage);
            }
            return undefined;
          },
        }
      : {}),
    ...(first.listModels
      ? {
          // Each account has its own; the default's are the answer.
          listModels: async () => {
            const asked = desk.chosen(runtime);
            const own = await on(asked).listModels!();
            if (own) desk.models(runtime, asked, own);
            for (const subscription of desk.each(runtime)) {
              if (subscription === asked || !desk.each(runtime).includes(subscription)) continue;
              const models = await on(subscription).listModels!().catch(() => undefined);
              if (models) desk.models(runtime, subscription, models);
            }
            return own;
          },
        }
      : {}),
  };
}

type Call = (...args: never[]) => unknown;

/** A subscription's backend that tells the desk while each of its calls is at work, and how its runs end. */
function inUse(runtime: SubscriptionRuntime, subscription: string, desk: SubscriptionDesk, backend: AgentBackend): AgentBackend {
  const use = (by: 'chat' | 'call'): (() => void) => desk.use(runtime, subscription, by);
  const ready = async (): Promise<void> => desk.ready?.(runtime, subscription);
  return {
    // The one call that answers at once, and starts nothing.
    ...eachCall(backend, (name) =>
      name === 'mcpSigningIn'
        ? (backend[name] as Call)
        : async (...args) =>
            during(use('call'), async () => {
              await ready();
              return (backend[name] as Call)(...args);
            }),
    ),
    run: async (input) =>
      during(use('chat'), async () => {
        await ready();
        try {
          const answer = await backend.run(input);
          desk.ended(runtime, subscription);
          return answer;
        } catch (err) {
          if (err instanceof RunFailedError) desk.ended(runtime, subscription, err.failure);
          throw err;
        }
      }),
    ...(backend.terminal
      ? {
          // For as long as it's open.
          terminal: async (input, sink) => {
            const done = use('chat');
            try {
              await ready();
              const launch = await backend.terminal!(input, sink);
              return {
                ...launch,
                close: () => {
                  launch.close();
                  done();
                },
              };
            } catch (err) {
              done();
              throw err;
            }
          },
        }
      : {}),
  };
}

async function during<T>(done: () => void, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    done();
  }
}

/** Every call a backend has, each made by `how`. */
const eachCall = (backend: AgentBackend, how: (name: keyof AgentBackend) => Call): AgentBackend =>
  Object.fromEntries((Object.keys(backend) as Array<keyof AgentBackend>).filter((name) => typeof backend[name] === 'function').map((name) => [name, how(name)])) as unknown as AgentBackend;

/** The bridge, with what runs report of their plan filed under their subscription. */
function filingUsage(bridge: RoomBridge, file: (update: UsageUpdate) => void): RoomBridge {
  const inChannel = bridge.inChannel?.bind(bridge);
  return Object.assign(Object.create(bridge) as RoomBridge, { reportUsage: file, ...(inChannel ? { inChannel: (channel: string) => filingUsage(inChannel(channel), file) } : {}) });
}
