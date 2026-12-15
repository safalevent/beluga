/** A message waiting for a computer that's offline (BLG-1333), as the screens show it: browser-safe. */
export interface OutboxView {
  readonly id: string;
  /** The conversation it goes to on that computer. */
  readonly channel: string;
  readonly text: string;
  readonly at: number;
}

/** What a waiting message says beside it. */
export const waitingWords = (computer: string): string => `Waiting for ${computer}`;
