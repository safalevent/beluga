/**
 * The Slack bot (docs/slack.md) as screens see it: whether this Beluga is connected to a team's
 * Slack app, whether it listens now, who it is in Slack, where mentions go, and the last few
 * mentions it took. Never a token: those stay in ~/.beluga/slack.json. Browser-safe.
 */

/** How this computer is with Slack now. */
export type SlackLink =
  /** No team's app here. */
  | 'off'
  /** Opening the connection to Slack. */
  | 'connecting'
  /** One of the team's listeners: mentions reach Slack's connection here. */
  | 'listening'
  /** Enough of the team's Belugas listen already: this one waits, and takes over when one goes. */
  | 'standby'
  /** Slack refused the tokens or can't be reached (see `error`). */
  | 'error';

/** One mention this Beluga took (newest first, a few kept). */
export interface SlackMention {
  /** `<channel>:<ts>`. */
  readonly id: string;
  readonly at: number;
  /** The channel's name in Slack, when known (`#bugs`), else its id. */
  readonly where: string;
  /** What was asked, cut short. */
  readonly text: string;
  readonly state: 'started' | 'followed' | 'waiting' | 'refused';
  /** The Beluga chat it went to (`ws:<id>`). */
  readonly chat?: string;
  /** Why it was refused or waits, in words. */
  readonly why?: string;
}

export interface SlackView {
  readonly link: SlackLink;
  /** The workspace the app is in. */
  readonly team?: { readonly id: string; readonly name: string };
  /** You in that workspace, once linked (from your first mention or DM to the bot). */
  readonly me?: { readonly user: string; readonly name: string };
  /** How many of the team's Belugas listen now (Slack's count, when this one listened last). */
  readonly listeners?: number;
  /** Where a mention goes when it names no project: a project's name. */
  readonly defaultProject?: string;
  /** Channel id → project name. */
  readonly channels: Readonly<Record<string, string>>;
  readonly recent: readonly SlackMention[];
  readonly error?: string;
  /**
   * A Connect link was opened and a teammate's Beluga offered the team's app: nothing is kept until
   * you confirm it (Settings › Slack shows who offered it, the workspace, and you in it).
   */
  readonly offer?: { readonly team: string; readonly me: string; readonly from: string };
}

export interface SlackSlice {
  readonly slack: SlackView;
}

export const initialSlack: SlackSlice = { slack: { link: 'off', channels: {}, recent: [] } };

/** Mentions kept on the page. */
export const RECENT_MENTIONS = 20;

export type SlackAction =
  /** How it is now (its mentions stay). */
  | { type: 'slack'; slack: Omit<SlackView, 'recent'> }
  /** A mention was taken, or changed (by id). */
  | { type: 'slack_mention'; mention: SlackMention };

export function reduceSlack(state: SlackSlice, action: SlackAction): SlackSlice {
  if (action.type === 'slack') return { slack: { ...action.slack, recent: state.slack.recent } };
  const rest = state.slack.recent.filter((m) => m.id !== action.mention.id);
  return { slack: { ...state.slack, recent: [action.mention, ...rest].slice(0, RECENT_MENTIONS) } };
}

/** A Connect link the bot sends someone not linked yet (only they see it in Slack). */
export const SLACK_CONNECT_PREFIX = 'beluga://slack/connect';
export const isSlackConnectLink = (url: string): boolean => url.trim().startsWith(SLACK_CONNECT_PREFIX);
