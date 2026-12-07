/**
 * The computer a screen talks about, in its own word (as the Mac app's src/shared/assistant.ts says
 * it): "your Mac", "this PC", "the Linux". Beluga runs on all three, so the phone never says "Mac"
 * about a PC. Unknown (an older Mac that never said, or not linked yet): "your computer".
 * Kept free of React Native: lib/link code imports it too.
 */

/** What a computer runs, as the link says it (PhoneComputer.platform). */
export type ComputerPlatform = 'macos' | 'windows' | 'linux';

export interface ComputerWords {
  /** Mac, PC, Linux, or computer. */
  readonly word: string;
  /** "your Mac" */
  readonly your: string;
  /** "the Mac" */
  readonly the: string;
  /** "this Mac" */
  readonly this: string;
  /** "Your Mac", at the start of a sentence. */
  readonly Your: string;
  /** "The Mac", at the start of a sentence. */
  readonly The: string;
  /** "This Mac", at the start of a sentence. */
  readonly This: string;
  /** The word in a Title Case label ("Open on Your PC"): Mac, PC, Linux, Computer. */
  readonly Title: string;
}

/** The computer's own word: Mac, PC, Linux; "computer" when it isn't known. */
export function computerWord(platform: string | undefined): string {
  return platform === 'macos' ? 'Mac' : platform === 'windows' ? 'PC' : platform === 'linux' ? 'Linux' : 'computer';
}

const up = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** Every way a sentence names it. */
export function computerWords(platform: string | undefined): ComputerWords {
  const word = computerWord(platform);
  return { word, your: `your ${word}`, the: `the ${word}`, this: `this ${word}`, Your: `Your ${word}`, The: `The ${word}`, This: `This ${word}`, Title: up(word) };
}

/** Narrow a platform from storage or a frame (anything else: unknown). */
export const asComputerPlatform = (p: unknown): ComputerPlatform | undefined => (p === 'macos' || p === 'windows' || p === 'linux' ? p : undefined);
