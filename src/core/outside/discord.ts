import { z } from 'zod';
import { isObj, num, str } from '../sentinel/triggers/types.js';
import { type BotDeps, listensTo } from './bots.js';
import { type Answered, type Connector, OutsideError, type WebFetch, call } from './connector.js';
import { API_VERSION, DiscordGateway, type GatewayDeps } from './discord-gateway.js';
import { callsNobody, inPieces } from './words.js';

/**
 * Discord, through a bot you make (docs/outside.md): "@Bot Pearl …" where the bot is, or a direct
 * message to it. It answers as a reply to that message.
 */

const API = `https://discord.com/api/v${API_VERSION}`;
/** View channels, send messages, send in threads, read history (a reply needs it). */
const PERMISSIONS = String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n));
const LONGEST = 2_000;
const TYPING_MS = 8_000;
/** Ordinary messages and replies; the rest are Discord's own (someone joined, a pin). */
const WRITTEN: ReadonlySet<number> = new Set([0, 19]);

/** Where you put the bot on a server of yours. */
export const discordInvite = (appId: string): string => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&scope=bot&permissions=${PERMISSIONS}`;

export interface DiscordDeps extends BotDeps {
  readonly fetch: WebFetch;
  readonly token: string;
  readonly connect?: GatewayDeps['connect'];
}

async function api(o: Pick<DiscordDeps, 'fetch' | 'token'>, method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Answered['body']> {
  const r = await call(`${API}${path}`, {
    fetch: o.fetch,
    name: 'Discord',
    method,
    headers: { authorization: `Bot ${o.token}`, 'user-agent': 'DiscordBot (https://github.com/beluga-labs/beluga, 1)' },
    ...(body === undefined ? {} : { body }),
    again: method === 'GET',
    signal,
    waitIn: (b) => (isObj(b) ? num(b.retry_after) : undefined),
  });
  if (r.status === 401) throw new OutsideError('Discord doesn’t accept this token. Copy it again from the bot’s page', true);
  if (r.status === 403) throw new OutsideError('The bot may not write there');
  if (r.status >= 400) throw new OutsideError('Discord turned the request down');
  return r.body;
}

/** The bot a token is for. */
export async function whoOnDiscord(o: Pick<DiscordDeps, 'fetch' | 'token'>): Promise<{ readonly id: string; readonly name: string }> {
  const u = await api(o, 'GET', '/users/@me');
  if (!isObj(u) || !str(u.id) || u.bot !== true) throw new OutsideError('That isn’t a bot’s token');
  return { id: str(u.id)!, name: str(u.username) ?? 'the bot' };
}

/** Where an answer goes: the message it replies to. */
const Id = z.string().regex(/^\w{1,40}$/);
const To = z.object({ channel: Id, message: Id });
type To = z.infer<typeof To>;

export class DiscordConnector implements Connector {
  private readonly gateway: DiscordGateway;
  private stopping = new AbortController();

  constructor(private readonly deps: DiscordDeps) {
    this.gateway = new DiscordGateway({
      token: deps.token,
      open: async () => {
        const g = await api(deps, 'GET', '/gateway/bot', undefined, this.stopping.signal);
        const limit = isObj(g) && isObj(g.session_start_limit) ? g.session_start_limit : {};
        return { url: (isObj(g) ? str(g.url) : undefined) ?? 'wss://gateway.discord.gg', left: num(limit.remaining) ?? 1, resetMs: num(limit.reset_after) ?? 60_000 };
      },
      onEvent: (type, data) => {
        if (type === 'MESSAGE_CREATE') this.onMessage(data);
      },
      onState: deps.state,
      ...(deps.connect ? { connect: deps.connect } : {}),
    });
  }

  start(): void {
    this.stopping = new AbortController();
    this.gateway.start();
  }

  stop(): void {
    this.gateway.stop();
    this.stopping.abort();
  }

  onMessage(m: unknown): void {
    if (!isObj(m) || !isObj(m.author) || m.author.bot === true || m.author.system === true || m.webhook_id) return;
    if (!WRITTEN.has(num(m.type) ?? 0) || typeof m.content !== 'string') return;
    // Passed on from somewhere else: whoever sends it didn't write it.
    if (isObj(m.message_reference) && m.message_reference.type === 1) return;
    const id = str(m.id);
    const channel = str(m.channel_id);
    const user = str(m.author.id);
    if (!id || !channel || !user) return;
    const guild = str(m.guild_id);
    const { bot } = this.deps;
    const mention = new RegExp(`<@!?${bot.id}>`, 'g');
    // By the text, not by Discord's list of mentions: a reply to the bot's own message is in that list too.
    const named = new RegExp(mention.source).test(m.content);
    const reply = isObj(m.referenced_message) && isObj(m.referenced_message.author) && m.referenced_message.author.id === bot.id;
    if (guild && !named && !reply) return;
    const from = { id: user, name: str(m.author.global_name) ?? str(m.author.username) ?? 'Someone' };
    const said = m.content.replace(mention, ' ').trim();
    if (!guild) {
      const words = this.deps.code(from, said);
      if (words) return void this.send(channel, id, words).catch(() => undefined);
    }
    const as = listensTo(this.deps, { from, direct: !guild, ...(guild ? { place: guild } : {}) });
    if (!as) return;
    const before = isObj(m.referenced_message) ? str(m.referenced_message.content) : undefined;
    const to: To = { channel, message: id };
    this.deps.heard({
      key: id,
      place: channel,
      said,
      who: from.name,
      owner: as === 'owner',
      where: guild ? 'a server' : 'a direct message',
      url: `https://discord.com/channels/${guild ?? '@me'}/${channel}/${id}`,
      ...(before ? { thread: async () => before } : {}),
      how: guild ? `@${bot.name}` : '',
      to,
      answered: () => this.hasAnswer(channel, id),
      post: (text, whale) => this.postTo(to, text, whale),
      working: () => this.typing(channel),
    });
  }

  /** The bot replied to it: two computers of yours each get every message when they can't hear each other. */
  private async hasAnswer(channel: string, id: string): Promise<boolean> {
    const list = await api(this.deps, 'GET', `/channels/${channel}/messages?after=${id}&limit=50`, undefined, this.stopping.signal);
    return Array.isArray(list) && list.some((m) => isObj(m) && isObj(m.author) && m.author.id === this.deps.bot.id && isObj(m.message_reference) && m.message_reference.message_id === id);
  }

  async postTo(address: unknown, text: string, whale?: string): Promise<void> {
    const to = To.parse(address);
    await this.send(to.channel, to.message, whale ? `**${whale}**\n${text}` : text);
  }

  private async send(channel: string, to: string, text: string): Promise<void> {
    for (const [i, content] of inPieces(callsNobody(text), LONGEST).entries()) {
      await api(this.deps, 'POST', `/channels/${channel}/messages`, { content, allowed_mentions: { parse: [], replied_user: false }, flags: 1 << 2, ...(i ? {} : { message_reference: { message_id: to, fail_if_not_exists: false } }) }, this.stopping.signal);
    }
  }

  /** Discord shows it for ten seconds. */
  private typing(channel: string): () => void {
    const show = (): void => void api(this.deps, 'POST', `/channels/${channel}/typing`, undefined, this.stopping.signal).catch(() => undefined);
    show();
    const t = setInterval(show, TYPING_MS);
    t.unref?.();
    return () => clearInterval(t);
  }
}
