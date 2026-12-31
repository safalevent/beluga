import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `subscriptions.*` method does (see subscriptions-api.ts). */

type SubscriptionsMethod = Extract<Method, `subscriptions.${string}`>;
type SubscriptionsHandlers = { readonly [M in SubscriptionsMethod]: (s: Session, ...args: Args<M>) => unknown };

export const SUBSCRIPTIONS_HANDLERS = {
  'subscriptions.add': (s, runtime, name) => s.subscriptions.add(runtime, name ?? undefined),
  'subscriptions.rename': (s, runtime, id, name) => s.subscriptions.rename(runtime, id, name ?? undefined),
  'subscriptions.signIn': (s, runtime, id) => s.subscriptions.signIn(runtime, id),
  'subscriptions.setDefault': (s, runtime, id) => s.subscriptions.setDefault(runtime, id),
  'subscriptions.setProject': (s, runtime, project, id) => s.subscriptions.setProject(runtime, project, id),
  'subscriptions.remove': (s, runtime, id) => s.subscriptions.remove(runtime, id),
  'subscriptions.pick': (s, channel, runtime, id) => s.subscriptions.pick(channel, runtime, id),
  'subscriptions.check': (s) => s.subscriptions.check(),
} satisfies SubscriptionsHandlers;
