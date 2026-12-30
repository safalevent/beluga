import { z } from 'zod';
import { isObj, num, str } from '../sentinel/triggers/types.js';
import { type BotDeps, listensTo } from './bots.js';
import { type Connector, OutsideError, type WebFetch, call, pause, said as wordsOf } from './connector.js';
import { WHALE_WORD } from './model.js';
import { callsNobody, inPieces } from './words.js';

/**
 * Telegram, through a bot you make with BotFather (docs/outside.md): a direct message, or in a group
 * "@bot Pearl …", "/whale Pearl …" or a reply to the bot. Telegram holds each question for new
 * messages open until there is one, so nothing is asked over and over.
 */

const API = 'https://api.telegram.org';
const HOLD_S = 50;
const LONGEST = 4_096;
const TYPING_MS = 4_500;
/** Written while this computer was off: older than this gets no answer. */
const OLDEST_MS = 30 * 60_000;
/** Another computer asks for the same bot's messages: look again after this. */
const STANDBY_MS = 60_000;
const FATAL_WAIT_MS = 30 * 60_000;
const MAX_WAIT_MS = 5 * 60_000;

export interface TelegramDeps extends BotDeps {
  readonly fetch: WebFetch;
  readonly token: string;
  readonly offset: () => number | undefined;
  readonly sawTo: (offset: number) => void;
}

/** 123456789:AA… */
export const TELEGRAM_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;

/** Where an answer goes: the message it replies to. Telegram gives each message to one reader only, so none looks whether it was answered. */
const To = z.object({ chat: z.number().int(), message: z.number().int(), topic: z.number().int().optional() });
type To = z.infer<typeof To>;

class Elsewhere extends OutsideError {}

/** One Bot API method. The address holds the token: nothing of a failure's own words is kept. */
async function api(o: Pick<TelegramDeps, 'fetch' | 'token'>, method: string, body: Record<string, unknown>, signal?: AbortSignal, again = false): Promise<unknown> {
  const r = await call(`${API}/bot${o.token}/${method}`, {
    fetch: o.fetch,
    name: 'Telegram',
    body,
    again,
    signal,
    timeoutMs: (HOLD_S + 15) * 1000,
    waitIn: (b) => (isObj(b) && isObj(b.parameters) ? num(b.parameters.retry_after) : undefined),
  });
  if (r.status === 401 || r.status === 404) throw new OutsideError('Telegram doesn’t accept this token. Copy it again from BotFather', true);
  if (r.status === 409) throw new Elsewhere('Another computer or program reads this bot’s messages. Beluga tries again in a minute');
  if (r.status === 403) throw new OutsideError('The bot may not write there');
  if (!isObj(r.body) || r.body.ok !== true) throw new OutsideError('Telegram turned the request down');
  return r.body.result;
}

/** The bot a token is for. */
export async function whoOnTelegram(o: Pick<TelegramDeps, 'fetch' | 'token'>): Promise<{ readonly id: string; readonly name: string }> {
  const u = await api(o, 'getMe', {}, undefined, true);
  const id = isObj(u) ? num(u.id) : undefined;
  const name = isObj(u) ? str(u.username) : undefined;
  if (id === undefined || !name) throw new OutsideError('Telegram gave an answer Beluga doesn’t understand');
  return { id: String(id), name };
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class TelegramConnector implements Connector {
  private stopping = new AbortController();

  constructor(private readonly deps: TelegramDeps) {}

  start(): void {
    this.stopping = new AbortController();
    void this.listen(this.stopping.signal);
  }

  stop(): void {
    this.stopping.abort();
  }

  private async listen(signal: AbortSignal): Promise<void> {
    this.deps.state('connecting');
    let failures = 0;
    let hold = 0;
    while (!signal.aborted) {
      try {
        const offset = this.deps.offset();
        const got = await api(this.deps, 'getUpdates', { timeout: hold, allowed_updates: ['message'], ...(offset === undefined ? {} : { offset }) }, signal);
        if (signal.aborted) return;
        failures = 0;
        // The first question comes back at once, so the page says "listening" when it is true.
        hold = HOLD_S;
        this.deps.state('listening');
        for (const u of Array.isArray(got) ? got : []) {
          const id = isObj(u) ? num(u.update_id) : undefined;
          if (id === undefined) continue;
          // Kept first: a message that breaks something is not read again and again.
          this.deps.sawTo(id + 1);
          if (isObj(u)) this.onMessage(u.message);
        }
      } catch (err) {
        if (signal.aborted) return;
        failures++;
        const fatal = err instanceof OutsideError && err.fatal;
        const elsewhere = err instanceof Elsewhere;
        hold = 0;
        if (fatal || elsewhere || failures > 2) this.deps.state('error', wordsOf(err));
        await pause(fatal ? FATAL_WAIT_MS : elsewhere ? STANDBY_MS : Math.min(MAX_WAIT_MS, 1000 * 2 ** failures), signal);
      }
    }
  }

  onMessage(m: unknown): void {
    if (!isObj(m) || !isObj(m.from) || !isObj(m.chat) || m.from.is_bot !== false || typeof m.text !== 'string') return;
    // Written as a group or a channel, through another bot, or passed on: not that person's own words.
    if (m.sender_chat || m.via_bot || m.forward_origin) return;
    const id = num(m.message_id);
    const chat = num(m.chat.id);
    const user = num(m.from.id);
    if (id === undefined || chat === undefined || user === undefined) return;
    if ((num(m.date) ?? 0) * 1000 < this.deps.now() - OLDEST_MS) return;
    const direct = m.chat.type === 'private';
    if (!direct && m.chat.type !== 'group' && m.chat.type !== 'supergroup') return;
    const topic = m.is_topic_message === true ? num(m.message_thread_id) : undefined;
    const from = { id: String(user), name: [str(m.from.first_name), str(m.from.last_name)].filter(Boolean).join(' ') || 'Someone' };
    if (direct) {
      const words = this.deps.code(from, m.text);
      if (words) return void this.send(chat, id, topic, words).catch(() => undefined);
    }
    const said = this.saidIn(m, direct);
    if (said === undefined) return;
    const place = String(chat);
    const as = listensTo(this.deps, { from, direct, ...(direct ? {} : { place }) });
    if (!as) return;
    const before = isObj(m.reply_to_message) ? str(m.reply_to_message.text) : undefined;
    const to: To = { chat, message: id, ...(topic === undefined ? {} : { topic }) };
    this.deps.heard({
      key: `${chat}:${id}`,
      place: topic === undefined ? place : `${place}:${topic}`,
      said,
      who: from.name,
      owner: as === 'owner',
      where: direct ? 'a direct message' : (str(m.chat.title) ?? 'a group').slice(0, 80),
      ...(before ? { thread: async () => before } : {}),
      how: direct ? '' : WHALE_WORD,
      to,
      post: (text, whale) => this.postTo(to, text, whale),
      working: () => this.typing(chat, topic),
    });
  }

  /** What it says to the bot; undefined when it isn't to it. */
  private saidIn(m: Record<string, unknown>, direct: boolean): string | undefined {
    const text = String(m.text);
    const { name, id } = this.deps.bot;
    const command = new RegExp(`^\\s*${WHALE_WORD}(?:@${escaped(name)})?(?=\\s|$)`, 'i');
    if (command.test(text)) return text.replace(command, '').trim();
    const at = new RegExp(`(?<![\\w@])@${escaped(name)}(?![\\w])`, 'gi');
    const named = at.test(text);
    const reply = isObj(m.reply_to_message) && isObj(m.reply_to_message.from) && String(num(m.reply_to_message.from.id)) === id;
    if (!direct && !named && !reply) return undefined;
    // "/start" is what Telegram sends when someone opens the bot.
    return text.replace(at, ' ').replace(/^\s*\/start\b/, '').trim();
  }

  async postTo(address: unknown, text: string, whale?: string): Promise<void> {
    const to = To.parse(address);
    await this.send(to.chat, to.message, to.topic, whale ? `${whale}:\n${text}` : text);
  }

  private async send(chat: number, to: number, topic: number | undefined, text: string): Promise<void> {
    // Plain text: nothing in an answer can turn into a link or a mention by its formatting.
    for (const [i, part] of inPieces(callsNobody(text), LONGEST).entries()) {
      await api(this.deps, 'sendMessage', { chat_id: chat, text: part, link_preview_options: { is_disabled: true }, ...(topic === undefined ? {} : { message_thread_id: topic }), ...(i ? {} : { reply_parameters: { message_id: to, allow_sending_without_reply: true } }) }, this.stopping.signal);
    }
  }

  /** Telegram shows it for five seconds. */
  private typing(chat: number, topic: number | undefined): () => void {
    const show = (): void => void api(this.deps, 'sendChatAction', { chat_id: chat, action: 'typing', ...(topic === undefined ? {} : { message_thread_id: topic }) }, this.stopping.signal).catch(() => undefined);
    show();
    const t = setInterval(show, TYPING_MS);
    t.unref?.();
    return () => clearInterval(t);
  }
}
