import type { SlackManifest } from '../manifest.js';

/**
 * The Slack app of one whale: a bot with its name that hears its mentions and direct messages over
 * Socket Mode. The team's @Beluga app makes and manages it, so its tokens never show in Slack's pages.
 */
export const WHALE_SCOPES = ['app_mentions:read', 'chat:write', 'channels:history', 'channels:read', 'groups:history', 'groups:read', 'im:history', 'im:write', 'reactions:write', 'users:read'] as const;

export interface WhaleFace {
  readonly name: string;
  readonly job: string;
}

export type WhaleManifest = Omit<SlackManifest, 'settings'> & {
  readonly settings: SlackManifest['settings'] & { readonly managed_app_settings: { readonly is_install_from_slack_disabled: boolean } };
};

const NAME_MAX = 35;
const ABOUT_MAX = 140;

/** Its name as Slack can have it. */
export const slackName = (name: string): string => name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim() || 'Whale';

export function whaleManifest({ name, job }: WhaleFace, owner: string): WhaleManifest {
  const called = slackName(name);
  const whose = ` A whale of ${owner} in Beluga.`;
  const about = `${job.replace(/\s+/g, ' ').trim().slice(0, Math.max(0, ABOUT_MAX - whose.length - 1))}.${whose}`.slice(0, ABOUT_MAX);
  return {
    display_information: { name: called, description: about, background_color: '#2c3e50' },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: called, always_online: true },
    },
    oauth_config: { scopes: { bot: [...WHALE_SCOPES] } },
    settings: {
      event_subscriptions: { bot_events: ['app_mention', 'message.im'] },
      interactivity: { is_enabled: false },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
      managed_app_settings: { is_install_from_slack_disabled: true },
    },
  };
}
