/**
 * What shows above the message box for a chat's asks (BLG-76): the cards, a chip in their place,
 * or nothing. The setting (Settings › Notifications › askCard) turns the cards off everywhere, and
 * Mute turns them off for one chat. The chip keeps the asks within reach: Show opens the cards.
 */

export type AskCardMode = 'cards' | 'chip' | 'none';

export interface AskCardFacts {
  /** Approvals and questions waiting here. */
  readonly waiting: number;
  /** Settings › Notifications › Show the card above the message box. */
  readonly cardOn: boolean;
  readonly muted: boolean;
  /** You clicked Show on the chip. */
  readonly opened: boolean;
}

export function askCardMode(f: AskCardFacts): AskCardMode {
  if (!f.waiting) return 'none';
  return (f.cardOn && !f.muted) || f.opened ? 'cards' : 'chip';
}

/** The chip's words: "1 waiting", who asks when it isn't the chat itself ("1 waiting in threads"), and "· muted" for a muted chat. */
export const chipWords = (waiting: number, muted: boolean, from?: string): string => `${waiting} waiting${from ? ` ${from}` : ''}${muted ? ' · muted' : ''}`;
