import { z } from 'zod';
import { SUBSCRIPTION_RUNTIMES, SubscriptionId, SubscriptionName } from '../shared/subscriptions.js';

/**
 * Several subscriptions per agent provider on this computer (core/subscriptions.ts): the list and the
 * picks are in the state (prefs.subscriptions, a worktree's `subscription`, subscriptionState).
 * Browser-safe: zod only.
 */

const runtime = z.enum(SUBSCRIPTION_RUNTIMES);

export const SUBSCRIPTIONS_API = {
  // A new one, and the provider's own sign-in opened for it (no name: it goes by its account's email). → its id.
  'subscriptions.add': { args: z.tuple([runtime, SubscriptionName.nullish()]) },
  // Your own name for it (null: its account's email again).
  'subscriptions.rename': { args: z.tuple([runtime, SubscriptionId, SubscriptionName.nullish()]) },
  // Sign in (again) with the provider's own sign-in. → false when there's no terminal to run it in.
  'subscriptions.signIn': { args: z.tuple([runtime, SubscriptionId]) },
  // What conversations with no pick of their own run on.
  'subscriptions.setDefault': { args: z.tuple([runtime, SubscriptionId]) },
  // What a project's conversations with no pick of their own run on (null: not set, the default). Kept on this computer.
  'subscriptions.setProject': { args: z.tuple([runtime, z.string().min(1).max(200), SubscriptionId.nullish()]) },
  // Signed out here and forgotten; the conversations stay.
  'subscriptions.remove': { args: z.tuple([runtime, SubscriptionId]) },
  // One conversation's own (null: the default; nullish, as a null arrives over the socket), from its next message.
  'subscriptions.pick': { args: z.tuple([z.string().min(1).max(200), runtime, SubscriptionId.nullish()]) },
  // Ask the providers again which are signed in.
  'subscriptions.check': { args: z.tuple([]) },
} as const;
