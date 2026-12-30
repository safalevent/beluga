/**
 * The Slack app a team makes once (docs/slack.md): a bot named Beluga that hears mentions and
 * direct messages over Socket Mode, so no address on the internet is needed. Each team makes its
 * own from this manifest; nothing secret is in it. Browser-safe.
 */

export const BOT_SCOPES = [
  'app_mentions:read',
  'chat:write',
  'channels:history',
  // Images and files in a thread, for the brief (thread-files.ts).
  'files:read',
  'channels:read',
  'groups:history',
  'groups:read',
  'im:history',
  'im:write',
  'mpim:history',
  // The bot's progress on a mention: 👀, ⏳, 🙋, then ✅ or ❌ (reactions.ts).
  'reactions:write',
  'users:read',
] as const;

/**
 * What lets this app make a Slack user for each whale (docs/slack.md, Whales of their own): its user
 * token's permissions, and one for posting under a whale's name when it has no user of its own.
 * An app without them works as before, and nobody is asked to update it for them (reactions.ts).
 */
export const WHALE_USER_SCOPES = ['app_configurations:read', 'app_configurations:write', 'managed_apps:install'] as const;
export const POST_AS = 'chat:write.customize';

export const BOT_EVENTS = ['app_mention', 'message.im'] as const;

export interface SlackManifest {
  readonly display_information: { readonly name: string; readonly description: string; readonly background_color: string };
  readonly features: {
    readonly app_home: { readonly home_tab_enabled: boolean; readonly messages_tab_enabled: boolean; readonly messages_tab_read_only_enabled: boolean };
    readonly bot_user: { readonly display_name: string; readonly always_online: boolean };
  };
  readonly oauth_config: { readonly scopes: { readonly bot: readonly string[]; readonly user?: readonly string[] } };
  readonly settings: {
    readonly event_subscriptions: { readonly bot_events: readonly string[] };
    readonly interactivity: { readonly is_enabled: boolean };
    readonly org_deploy_enabled: boolean;
    readonly socket_mode_enabled: boolean;
    readonly token_rotation_enabled: boolean;
  };
}

export function slackManifest(name = 'Beluga'): SlackManifest {
  return {
    display_information: {
      name: name.slice(0, 35),
      description: 'Mention Beluga in a thread and your own Beluga starts on it.',
      background_color: '#2c3e50',
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: name.slice(0, 80), always_online: true },
    },
    oauth_config: { scopes: { bot: [...BOT_SCOPES, POST_AS], user: [...WHALE_USER_SCOPES] } },
    settings: {
      event_subscriptions: { bot_events: [...BOT_EVENTS] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

/** Slack's new-app page with the manifest filled in (the person still picks the workspace and clicks Create). */
export function createAppUrl(manifest: SlackManifest = slackManifest()): string {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}
