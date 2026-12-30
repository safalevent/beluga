import type { Trigger } from '../model.js';

/**
 * A bot of another app, brought over as a whale (docs/sentinel-bots.md, Bring one from another app):
 * what was found in its folder, as the person sees it before anything is made. Browser-safe: types only.
 */

/** Whose folder it is: known by how it is laid out. `markdown`: any folder with instructions in Markdown. */
export type BotApp = 'openclaw' | 'hermes' | 'markdown';
export const BOT_APP_NAME: Readonly<Record<BotApp, string>> = { openclaw: 'OpenClaw', hermes: 'Hermes Agent', markdown: 'Markdown files' };

export type BroughtAs = 'instructions' | 'personality' | 'memory' | 'skill' | 'reference';

/** One text that comes along, all of it as it will be kept: what looked like a key is out already. */
export interface BroughtText {
  /** Its name in the folder ("workspace/AGENTS.md"). */
  readonly file: string;
  readonly as: BroughtAs;
  readonly text: string;
  /** It was longer than what is taken. */
  readonly cut?: true;
}

/** One time it runs. */
export interface BroughtTime {
  readonly id: string;
  readonly name: string;
  /** What it is asked then. */
  readonly prompt: string;
  /** How that app writes the time ("0 9 * * 1-5"). */
  readonly said: string;
  /** It was on there. */
  readonly on: boolean;
  /** The same as a whale's trigger. None: `why` says why it isn't taken. */
  readonly trigger?: Trigger;
  readonly why?: string;
}

export interface NotTaken {
  readonly what: string;
  readonly why: string;
}

export interface BroughtBot {
  readonly id: string;
  /** What it is called there, when its files say. */
  readonly name?: string;
  /** What tells it from the others in the folder. */
  readonly label: string;
  readonly texts: readonly BroughtText[];
  readonly times: readonly BroughtTime[];
  /** Short lines about the person, each only taken when ticked. */
  readonly facts: readonly string[];
  readonly left: readonly NotTaken[];
  /** Variables its files name. */
  readonly variables: readonly string[];
  /** Services its files name. */
  readonly services: readonly string[];
  /** How many things that look like keys were taken out of its texts. */
  readonly keys: number;
}

export interface BroughtFolder {
  readonly dir: string;
  readonly app: BotApp;
  /** What was seen, as one mark: only this is made into whales. */
  readonly version: string;
  readonly bots: readonly BroughtBot[];
  /** In the folder, and of no single bot. */
  readonly left: readonly NotTaken[];
}

/** One found at its usual place. */
export interface BroughtPlace {
  readonly dir: string;
  readonly app: BotApp;
  readonly bots: number;
}

export interface BringPick {
  readonly id: string;
  /** Ids of its times. Each time is one whale; with none it is one you start by hand. */
  readonly times: readonly string[];
  readonly facts: readonly string[];
}
