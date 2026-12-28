import { z } from 'zod';

/** Each chat's category for you (see api.ts, core/triage). Browser-safe: zod only. */

const channel = z.string().min(1).max(200);

export const TRIAGE_API = {
  // Refused while the chat's turn runs, unless it's snoozed.
  'triage.settle': { args: z.tuple([channel]) },
  'triage.unsettle': { args: z.tuple([channel]) },
  // Until when (ms); a time in the past is refused.
  'triage.snooze': { args: z.tuple([channel, z.number().int().positive()]) },
  'triage.wake': { args: z.tuple([channel]) },
  // Undo of a settle or snooze (which one: what that call answered; left out: the last): the chat sits where it did. → false when something else moved it since.
  'triage.undo': { args: z.tuple([channel, z.number().int().positive().optional()]) },
  'triage.setAutoSettle': { args: z.tuple([channel, z.boolean()]) },
  // Mute (BLG-76): its asks leave the card above the box and go quiet everywhere, till unmute. Refused for a conversation with no record (the room, a project's main folder, a sentinel's chat).
  'triage.mute': { args: z.tuple([channel]) },
  'triage.unmute': { args: z.tuple([channel]) },
} as const;
