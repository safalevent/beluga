import { SlackError, slackWords } from '../web.js';

/** What Slack's answers mean while a whale joins or leaves, and what they mean for the next step. */

/** An admin has to say yes first. */
export const APPROVAL: ReadonlySet<string> = new Set(['app_approval_request_pending', 'app_approval_request_eligible', 'admin_approval_required']);
/** Nobody answered, or Slack had a hiccup: the same step may be tried again. */
const LATER: ReadonlySet<string> = new Set(['unreachable', 'bad_answer', 'ratelimited', 'internal_error', 'fatal_error', 'service_unavailable', 'request_timeout', 'installation_failed', 'team_added_to_org', 'org_login_required']);
/** The team app's user token is no good any more. */
const KEY_GONE: ReadonlySet<string> = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'missing_scope']);
/** The app is not there any more. */
const GONE: ReadonlySet<string> = new Set(['app_not_found', 'invalid_app_id', 'invalid_app']);
/** Asked to make an app, Slack answered this without having made one. After anything else in LATER, nobody knows. */
const NOT_MADE: ReadonlySet<string> = new Set(['ratelimited', 'service_unavailable', 'team_added_to_org', 'org_login_required']);

const NOT_HERE = 'Slack hasn’t turned this on for your workspace yet. A whale can still post its reports as @Beluga, under its own name.';
const NOT_YOU = 'Slack doesn’t let you add apps to this workspace. Ask an admin of the workspace.';
const WORDS: Readonly<Record<string, string>> = {
  invalid_manager_app: NOT_HERE,
  manager_app_not_eligible: NOT_HERE,
  feature_not_available: NOT_HERE,
  feature_not_enabled: NOT_HERE,
  unknown_method: NOT_HERE,
  service_limits_exceeded: 'Your Slack workspace has all the apps its plan allows (10 on the free plan). Take one out in Slack, then try again.',
  managed_app_limit_reached: 'The team’s Beluga app has made as many Slack users as Slack allows.',
  app_approval_request_denied: 'An admin of your Slack workspace said no.',
  restricted_action: NOT_YOU,
  user_cannot_manage_app: NOT_YOU,
  installation_denied: NOT_YOU,
  no_permission: NOT_YOU,
  user_email_unverified: 'Slack wants you to confirm your email address first.',
  invalid_manifest: 'Slack didn’t take this whale’s name or job as they are.',
};
export const KEY_WORDS = 'The key that makes Slack users for whales stopped working. Paste a new one in Settings › Connections › Slack.';

const codeOf = (e: unknown): string => (e instanceof SlackError ? e.code : '');
export const isLater = (e: unknown): boolean => LATER.has(codeOf(e));
export const isApproval = (e: unknown): boolean => APPROVAL.has(codeOf(e));
export const isGone = (e: unknown): boolean => GONE.has(codeOf(e));
export const isKeyGone = (e: unknown): boolean => KEY_GONE.has(codeOf(e));
/** Whether an app may be there although creating it failed. */
export const maybeMade = (e: unknown): boolean => !(e instanceof SlackError) || (isLater(e) && !NOT_MADE.has(e.code));

export const whaleWords = (e: unknown): string => {
  if (!(e instanceof SlackError)) return 'Something went wrong while talking to Slack';
  return isKeyGone(e) ? KEY_WORDS : (WORDS[e.code] ?? (e.code === 'unreachable' ? e.message : slackWords(e.code)));
};
