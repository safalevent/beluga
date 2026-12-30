import { z } from 'zod';
import { CONNECTED_APPS } from '../core/outside/model.js';

/**
 * Whales talked to on GitHub, Linear, Discord and Telegram (docs/outside.md; see api.ts): connect
 * each, pick repositories, link your account. A token goes in once and never comes back out.
 * Browser-safe.
 */

const app = z.enum(CONNECTED_APPS);

export const OUTSIDE_API = {
  // Connect one: GitHub with gh's sign-in, Linear with a key (none: the tasks board's), Discord and Telegram with a bot's token: → { ok: true, as } or { ok: false, error }.
  'outside.connect': { args: z.tuple([app, z.string().trim().min(1).max(400).optional()]) },
  'outside.disconnect': { args: z.tuple([app]) },
  // Your projects on GitHub whales could listen in: → RepoChoice[].
  'outside.repos': { args: z.tuple([]) },
  // Listen in a project's repository or not → RepoAnswer: a public one is asked about first (the last argument: you agreed).
  'outside.setRepo': { args: z.tuple([z.string().min(1).max(200), z.boolean(), z.boolean().optional()]) },
  // A one-time code to send the bot from your account there → OwnerCode.
  'outside.ownerCode': { args: z.tuple([z.enum(['discord', 'telegram'])]) },
} as const;
