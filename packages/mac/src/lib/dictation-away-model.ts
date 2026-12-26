/** When a dictation counts as left, and what the pill says when it ends (dictation-away.ts). No window here, so it's tested on its own. */

/** What of the dictation's state this needs (dictation.ts DictationState). */
interface Ended {
  readonly kind: string;
  readonly error?: string | undefined;
  readonly ended?: 'box' | 'sent' | undefined;
}
export interface EndedSaid {
  readonly kind: 'pasted' | 'waits' | 'error';
  readonly text: string;
}

/** It's going on, and you can't see it in the message box. */
export const isAway = (kind: string, homeShown: boolean, focused: boolean): boolean => (kind === 'listening' || kind === 'writing') && !(homeShown && focused);

/** What the pill says when it ended while you were away (nothing: you see it in the chat, or it was thrown away). */
export function endedWords(d: Ended): EndedSaid | undefined {
  if (d.kind !== 'off') return undefined;
  if (d.error) return { kind: 'error', text: d.error };
  if (d.ended === 'sent') return { kind: 'pasted', text: 'Sent' };
  return d.ended === 'box' ? { kind: 'waits', text: 'It’s in your message box' } : undefined;
}
