/** The suggested next message in the empty box (BLG-1799): when it shows, and the key that writes it. */

interface Box {
  readonly suggestion: string | undefined;
  readonly buffer: string;
  /** Your agent works here, or a message waits for it: the suggestion was for the turn before. */
  readonly working: boolean;
  /** The box writes an ordinary message to your own agent (not a schedule, a side question, an answer…). */
  readonly plainBox: boolean;
  /** Files or comments wait above the box: the message is begun. */
  readonly waiting: boolean;
}

export function suggestedNext({ suggestion, buffer, working, plainBox, waiting }: Box): string | undefined {
  return suggestion && !buffer && !working && plainBox && !waiting ? suggestion : undefined;
}

/** Tab alone; ⇧Tab and the chords keep what they do. */
export function takesSuggestion(e: { readonly key: string; readonly shiftKey: boolean; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean }): boolean {
  return e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}
