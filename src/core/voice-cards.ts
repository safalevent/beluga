/** The graphics cards the voice engine finds, read from its log (it has no call that tells them). */

export interface Card {
  /** Its place in the engine's list. */
  readonly index: number;
  readonly name: string;
  /** Part of the processor, sharing its memory. */
  readonly builtIn: boolean;
}

/** `ggml_vulkan: 0 = NVIDIA GeForce RTX 4070 (NVIDIA) | uma: 0 | fp16: 1 | …` */
export function cardsIn(log: string): Card[] {
  return [...log.matchAll(/^ggml_vulkan: (\d+) = (.+?) \([^|]*\) \| uma: (\d)/gm)].map((m) => ({ index: Number(m[1]), name: m[2]!.slice(0, 100), builtIn: m[3] === '1' }));
}

/** The model went to a card, not to the processor. */
export const usedGpu = (log: string): boolean => /found GPU device/.test(log);

/** A card of its own before built-in graphics; else the first. */
export const pickCard = (cards: readonly Card[]): Card | undefined => cards.find((c) => !c.builtIn) ?? cards[0];
