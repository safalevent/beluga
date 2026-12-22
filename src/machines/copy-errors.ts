import { HOLDS_A_SECRET, NOT_A_SHARED_FOLDER } from '../factory/file-access.js';
import { NOT_HERE } from '../factory/access.js';
import { MEMBER_REFUSED } from '../factory/member-coverage.js';

/**
 * Why a file of another computer or a factory couldn't come here (copies.ts), as one plain sentence
 * or two: what happened, and what to do. What the other side answers is never shown inside another
 * error: a refusal from an older Beluga there says to update it, not which call it refused.
 */

export type CopyTrouble = 'offline' | 'older' | 'access' | 'secret' | 'gone' | 'other';

/** Saving the copy failed on this computer: nothing to do with the other one. */
export class NotSaved extends Error {}

const textOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function copyTrouble(err: unknown): CopyTrouble {
  if (err instanceof NotSaved) return 'other';
  const text = textOf(err);
  // A factory from before members could fetch files refuses the call itself.
  if (text === MEMBER_REFUSED || /^Unknown method/.test(text)) return 'older';
  if (text === NOT_HERE || text === NOT_A_SHARED_FOLDER) return 'access';
  if (text === HOLDS_A_SECRET || text === 'That file is private') return 'secret';
  if (/\bENOENT\b|\bENOTDIR\b/.test(text)) return 'gone';
  if (/\bEACCES\b|\bEPERM\b/.test(text)) return 'access';
  if (/isn’t connected|offline|can’t be reached|timed? ?out|closed|didn’t answer|connection (dropped|lost)/i.test(text)) return 'offline';
  return 'other';
}

/** The other side says it isn't yours to read, or isn't there: a copy kept here doesn't stand in for it. */
export const keptWontDo = (err: unknown): boolean => ['access', 'secret', 'gone'].includes(copyTrouble(err));

/** The whole message for `file` on `name`. */
export function copyTroubleWords(err: unknown, file: string, name: string): string {
  if (err instanceof NotSaved) return `${file} couldn’t be saved on this computer. ${/\bENOSPC\b/.test(err.message) ? 'Its disk is full: free some space' : 'If it’s open in another app, close it there'}, then try again.`;
  switch (copyTrouble(err)) {
    case 'offline':
      return `${name} can’t be reached right now, so ${file} can’t be copied from there. Try again when ${name} is back online.`;
    case 'older':
      return `${name} runs an older Beluga that can’t send you files. Update Beluga on ${name} (on a factory, an admin does it from its page’s •••), then open ${file} again.`;
    case 'access':
      return `You don’t have access to ${file} on ${name}. Ask the person whose work it is to let you in.`;
    case 'secret':
      return `${file} holds secrets, so it stays on ${name}.`;
    case 'gone':
      return `${file} isn’t on ${name} any more. It was moved or deleted there.`;
    case 'other':
      return `${file} couldn’t be copied from ${name}. ${textOf(err).replace(/[.\s]*$/, '')}.`;
  }
}
