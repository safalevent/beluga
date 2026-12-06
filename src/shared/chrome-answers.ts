/**
 * Your answers about Claude in Chrome, as Settings shows them (core/chrome-access.ts keeps them).
 * Browser-safe: types and words only.
 */

/** allowed: Allow once · always: Always for the project · auto: allowed by an earlier Always · declined: Decline, or no answer in time. */
export type ChromeAnswerKind = 'allowed' | 'always' | 'auto' | 'declined';

export interface ChromeGrant {
  /** The project's folder. */
  readonly root: string;
  readonly name: string;
  readonly at: number;
}

export interface ChromeAnswer {
  readonly at: number;
  /** Who wanted it, as its card said ("Your agent (in a Sentinel run)"). */
  readonly who: string;
  /** Its first step, in a few words ("look at and open tabs"). */
  readonly step: string;
  readonly project?: string;
  readonly answer: ChromeAnswerKind;
}

export interface ChromeAccessView {
  readonly projects: readonly ChromeGrant[];
  /** Newest first. */
  readonly log: readonly ChromeAnswer[];
}

export const CHROME_ANSWER_WORDS: Readonly<Record<ChromeAnswerKind, string>> = {
  allowed: 'Allowed once',
  always: 'Always for the project',
  auto: 'Allowed (project)',
  declined: 'Declined',
};
