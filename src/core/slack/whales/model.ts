/**
 * Whales in Slack (docs/slack.md, Whales of their own) as screens see them: whether the team's app may
 * make a Slack user for one, how each whale stands there, and where its reports go. Never a token:
 * those stay in ~/.beluga/slack-whales.json. Browser-safe.
 */

export type WhaleSlackState =
  /** Slack makes its user now (or goes on with it by itself in a while: `problem` says why). */
  | 'adding'
  /** An admin of the workspace has to allow it. Beluga looks now and then, and finishes by itself. */
  | 'approval'
  | 'on'
  /** It is being taken out (again in a while, when Slack didn't answer). */
  | 'leaving'
  /** Slack was asked to make its app and nobody knows whether it did: only you can look. */
  | 'unsure'
  /** Beluga took back what it could: its app is still listed in Slack, at `url`. */
  | 'left';

export interface WhaleInSlack {
  readonly state: WhaleSlackState;
  /** What it is called there. */
  readonly name: string;
  /** Why it isn't further, or what went wrong, in words. */
  readonly problem?: string;
  /** Where to go in Slack: its app's page, or where the admin is asked. */
  readonly url?: string;
  /** Opens your direct message with it. */
  readonly dm?: string;
  /** One of your computers hears it now. False: this one should, and can't. */
  readonly hears?: boolean;
}

export interface SlackWhales {
  /** Someone gave Beluga the key that makes Slack users for whales, on your computers. */
  readonly ready: boolean;
  /** Whose key it is, as Slack names them. On a teammate's Beluga: who has it (none: not known). */
  readonly by?: string;
  /** The team's app has the newest manifest, so only its key is missing. */
  readonly appReady?: boolean;
  /** The key stopped working, in words. */
  readonly problem?: string;
  readonly each: Readonly<Record<string, WhaleInSlack>>;
  /** Whale → the channel its reports go to. */
  readonly reports: Readonly<Record<string, { readonly id: string; readonly name: string }>>;
}

export const NO_WHALES: SlackWhales = { ready: false, each: {}, reports: {} };

export const SLACK_APPS_PAGE = 'https://api.slack.com/apps';
export const appPage = (appId: string): string => `${SLACK_APPS_PAGE}/${appId}`;
