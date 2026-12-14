/** When a message a button sent writes in, and its pace (write-in.ts plays it). */

/** Only a message that just came: older ones (opening a chat, scrolling back) show as they are. */
export const FRESH_MS = 4000;
/** How long one word takes to show. */
export const WORD_MS = 220;
/** The most time between one word and the next: a short message reads at a calm pace. */
const MAX_STEP_MS = 28;
/** The longest the words take to start, however many there are: a long message never drags. */
const SPREAD_MS = 380;

/** Time between one word starting and the next: shorter for a longer message. */
export function stepMs(words: number): number {
  if (words <= 1) return 0;
  return Math.min(MAX_STEP_MS, SPREAD_MS / (words - 1));
}

/** How long the whole message takes to write in. */
export function writeInMs(words: number): number {
  return Math.round(stepMs(words) * Math.max(0, words - 1) + WORD_MS);
}

/** More words on screen than this write in without the blur: cheaper, and at that pace it can't be seen anyway. */
export const BLUR_MAX_WORDS = 150;

/** The longest any message takes. */
export const MAX_MS = SPREAD_MS + WORD_MS;

/** Whether this row's message should write in now. */
export function shouldWriteIn(input: { id: string; ts: number; now: number; claimed: boolean; seen: ReadonlySet<string> }): boolean {
  if (input.claimed || input.seen.has(input.id)) return false;
  const age = input.now - input.ts;
  return age >= -1000 && age < FRESH_MS;
}

/** One line of the words that write in, in the bubble's own coordinates (px from its top left). */
export interface WrittenLine {
  /** Right edge of the line's first word, and its bottom. */
  readonly firstRight: number;
  readonly bottom: number;
  /** When the line's last word has started (ms). */
  readonly lastAt: number;
}

/** A step of the bubble's shape: how much is cut off its right and bottom, at `offset` (0..1). */
export interface ShapeStep {
  readonly offset: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * The bubble grows with its words: as wide as the first word at first, out to its full width along
 * the first line, then a line taller each time a line is written. `pad`: its padding on the right
 * and bottom. Ends whole.
 */
export function bubbleGrowth(size: { width: number; height: number }, pad: { right: number; bottom: number }, lines: readonly WrittenLine[], totalMs: number): ShapeStep[] {
  const first = lines[0];
  if (!first || totalMs <= 0) return [{ offset: 0, right: 0, bottom: 0 }, { offset: 1, right: 0, bottom: 0 }];
  const cut = (n: number): number => Math.max(0, Math.round(n));
  const at = (ms: number, after: number): number => Math.min(1, Math.max(after, (ms + WORD_MS / 2) / totalMs));
  const steps: ShapeStep[] = [{ offset: 0, right: cut(size.width - first.firstRight - pad.right), bottom: cut(size.height - first.bottom - pad.bottom) }];
  for (const line of lines) {
    const prev = steps[steps.length - 1]!;
    steps.push({ offset: at(line.lastAt, prev.offset), right: 0, bottom: cut(size.height - line.bottom - pad.bottom) });
  }
  const last = steps[steps.length - 1]!;
  if (last.offset < 1 || last.bottom > 0) steps.push({ offset: 1, right: 0, bottom: 0 });
  return steps;
}
