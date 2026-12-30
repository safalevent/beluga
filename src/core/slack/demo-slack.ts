import { BOT_SCOPES, POST_AS, WHALE_USER_SCOPES } from './manifest.js';
import type { Me, TeamApp } from './protocol.js';
import type { SocketLike } from './socket.js';
import type { SlackWebOptions } from './web.js';

/**
 * A pretend Slack for the demo (and for tests): one workspace with the team's app connected. It makes,
 * installs and deletes apps as Slack's documentation says, and nothing leaves this computer. Any
 * token that starts with `xoxp-` is taken as the key for whales; one with “approval” in it is from
 * a workspace whose admin has to allow each app (yes on the second look).
 */
export interface DemoSlack {
  readonly web: Required<Pick<SlackWebOptions, 'fetch' | 'upload'>>;
  readonly connect: (url: string) => SocketLike;
  readonly seed: { readonly app: TeamApp; readonly me: Me };
  /** Every call: its method, its token and what it was given. */
  readonly calls: Array<{ readonly method: string; readonly token: string; readonly args: Readonly<Record<string, unknown>> }>;
  /** The apps that are there, by id. */
  readonly apps: Map<string, { readonly name: string; readonly installed: boolean }>;
  /** Answer the next call of a method with this instead. */
  readonly fail: Map<string, string>;
  /** Send an event to the app with this app-level token. */
  readonly emit: (appToken: string, event: Record<string, unknown>) => void;
  /** Messages by channel, oldest first. */
  readonly messages: Map<string, Array<Record<string, unknown>>>;
}

const TEAM = 'T0DEMO';
const ME = 'U0ME';
const CHANNELS = [
  { id: 'C0GENERAL', name: 'general' },
  { id: 'C0BUGS', name: 'bugs' },
  { id: 'C0LAUNCH', name: 'launches' },
];

export function demoSlack(): DemoSlack {
  const calls: DemoSlack['calls'] = [];
  const apps: DemoSlack['apps'] = new Map();
  const fail: DemoSlack['fail'] = new Map();
  const messages: DemoSlack['messages'] = new Map();
  const sockets = new Map<string, (data: Buffer) => void>();
  let made = 0;
  let ts = Math.floor(Date.now() / 1000);
  let asked = 0;

  const answer = (method: string, token: string, a: Readonly<Record<string, unknown>>): Record<string, unknown> => {
    const failed = fail.get(method);
    if (failed) {
      fail.delete(method);
      return { ok: false, error: failed };
    }
    const n = /(\d+)$/.exec(token)?.[1] ?? '0';
    const channel = String(a['channel'] ?? '');
    switch (method) {
      case 'auth.test':
        return token.startsWith('xoxp-') ? { ok: true, team_id: TEAM, team: 'Acme', user_id: ME } : { ok: true, team_id: TEAM, team: 'Acme', user_id: n === '0' ? 'U0BELUGA' : `U0WHALE${n}`, bot_id: `B0${n}` };
      case 'apps.connections.open':
        return { ok: true, url: `wss://demo.invalid/${token}` };
      case 'apps.manifest.create': {
        const id = `A0DEMO${++made}`;
        const { name } = (JSON.parse(String(a['manifest'])) as { display_information: { name: string } }).display_information;
        apps.set(id, { name, installed: false });
        return { ok: true, app_id: id, app_token: `xapp-demo-app-${made}`, credentials: { client_id: `1.${made}`, client_secret: `secret-${made}` } };
      }
      case 'apps.manifest.update': {
        const app = apps.get(String(a['app_id']));
        if (!app) return { ok: false, error: 'app_not_found' };
        apps.set(String(a['app_id']), { ...app, name: (JSON.parse(String(a['manifest'])) as { display_information: { name: string } }).display_information.name });
        return { ok: true, app_id: a['app_id'], permissions_updated: false };
      }
      case 'apps.manifest.delete':
        return apps.delete(String(a['app_id'])) ? { ok: true } : { ok: false, error: 'app_not_found' };
      case 'apps.managedInstall': {
        const id = String(a['app_id']);
        const app = apps.get(id);
        if (!app) return { ok: false, error: 'invalid_app_id' };
        if (token.includes('approval') && asked++ < 1) return { ok: false, error: 'app_approval_request_pending', request_id: 'Ar1' };
        apps.set(id, { ...app, installed: true });
        const k = id.slice('A0DEMO'.length);
        return { ok: true, app_id: id, team_id: TEAM, api_access_tokens: { bot_access_token: `xoxb-demo-bot-${k}` }, app_level_token: `xapp-demo-app-${k}` };
      }
      case 'apps.icon.set':
      case 'apps.uninstall':
      case 'reactions.add':
      case 'reactions.remove':
      case 'chat.postEphemeral':
      case 'chat.update':
        return { ok: true };
      case 'bots.info':
        return { ok: true, bot: { app_id: 'A0BELUGA' } };
      case 'conversations.open':
        return { ok: true, channel: { id: `D${String(a['users'])}` } };
      case 'users.info': {
        const user = String(a['user']);
        return { ok: true, user: { id: user, team_id: TEAM, name: user === ME ? 'Kayra' : user, is_bot: user.startsWith('U0WHALE') || user === 'U0BELUGA', is_restricted: user.startsWith('UGUEST') } };
      }
      case 'conversations.info':
        return { ok: true, channel: CHANNELS.find((c) => c.id === channel) ?? { id: channel } };
      case 'users.conversations':
        return { ok: true, channels: n === '0' ? CHANNELS : CHANNELS.slice(0, 1) };
      case 'chat.getPermalink':
        return { ok: true, permalink: `https://acme.slack.com/archives/${channel}/p1` };
      case 'conversations.history':
        return { ok: true, messages: [...(messages.get(channel) ?? [])].reverse() };
      case 'conversations.replies':
        return { ok: true, messages: (messages.get(channel) ?? []).filter((m) => m['ts'] === a['ts'] || m['thread_ts'] === a['ts']) };
      case 'chat.postMessage': {
        const msg = { ts: `${++ts}.000100`, user: n === '0' ? 'U0BELUGA' : `U0WHALE${n}`, bot_id: `B0${n}`, text: a['text'], ...(a['thread_ts'] ? { thread_ts: a['thread_ts'] } : {}), ...(a['metadata'] ? { metadata: a['metadata'] } : {}) };
        messages.set(channel, [...(messages.get(channel) ?? []), msg]);
        return { ok: true, ts: msg.ts, channel };
      }
      default:
        return { ok: false, error: 'unknown_method' };
    }
  };
  const respond = (method: string, headers: Record<string, string>, args: Record<string, unknown>) => {
    const token = (headers['authorization'] ?? '').replace(/^Bearer /, '');
    calls.push({ method, token, args });
    const scopes = (token.startsWith('xoxp-') ? WHALE_USER_SCOPES : [...BOT_SCOPES, POST_AS]).join(',');
    const said = answer(method, token, args);
    return { status: 200, headers: { get: (name: string) => (name === 'x-oauth-scopes' ? scopes : null) }, json: async () => said };
  };

  return {
    calls,
    apps,
    fail,
    messages,
    web: {
      fetch: async (url, init) => respond(url.split('/').pop()!, init.headers, init.headers['content-type']?.startsWith('application/json') ? (JSON.parse(init.body) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(init.body))),
      upload: async (url, init) => respond(url.split('/').pop()!, init.headers, Object.fromEntries(init.body.entries())),
    },
    connect: (url) => {
      const token = url.split('/').pop()!;
      const on = (event: string, fn: (data: Buffer) => void): void => {
        if (event !== 'message') return;
        sockets.set(token, fn);
        queueMicrotask(() => fn(Buffer.from(JSON.stringify({ type: 'hello', num_connections: 1 }))));
      };
      return { on, send: () => undefined, close: () => void sockets.delete(token) } as unknown as SocketLike;
    },
    seed: { app: { team: TEAM, teamName: 'Acme', botUser: 'U0BELUGA', botToken: 'xoxb-demo-beluga-0', appToken: 'xapp-demo-beluga-0' }, me: { user: ME, name: 'Kayra' } },
    emit: (appToken, event) => sockets.get(appToken)?.(Buffer.from(JSON.stringify({ type: 'events_api', envelope_id: 'e1', payload: { type: 'event_callback', team_id: TEAM, event } }))),
  };
}
