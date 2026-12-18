/**
 * What a chat started from Slack says back in its thread when a run ends (docs/slack.md). Only a
 * turn asked from Slack answers there. Browser-safe.
 */
import type { LogItem, MergedMark, ShippedMark } from '../store.js';
import type { SlackMsg } from './reactions.js';

/** Slack shows about this much of a message well; the rest stays behind the link. */
export const SLACK_ANSWER_MAX = 2_800;

/**
 * The runs asked from Slack, and the message each answers: a follow-up's run (by its request id),
 * and a new chat's first run (its brief). Only these answer in the thread; a turn you ask in Beluga
 * stays in Beluga.
 */
export class SlackTurns {
  private readonly ids = new Map<string, SlackMsg>();
  private readonly firsts = new Map<string, SlackMsg>();
  /** Each chat's Slack ask that hasn't ended yet: an approval or a question in it is that ask's. */
  private readonly open = new Map<string, SlackMsg>();
  constructor(private readonly keep: number) {}

  /** A follow-up from Slack (`msg`) was asked in `chat` as run `id`. */
  asked(chat: string, id: string, msg: SlackMsg): void {
    trimmed(this.ids, this.keep).set(id, msg);
    trimmed(this.open, this.keep).set(chat, msg);
  }

  /** A chat was started from Slack (`msg`): its first run to end is that ask. */
  started(chat: string, msg: SlackMsg): void {
    trimmed(this.firsts, this.keep).set(chat, msg);
    trimmed(this.open, this.keep).set(chat, msg);
  }

  /** The Slack ask `chat` is working on now, if any. */
  current(chat: string): SlackMsg | undefined {
    return this.open.get(chat);
  }

  /** Run `id` in `chat` ended. → the Slack message it answered (each answers once), or undefined. */
  ended(chat: string, id: string): SlackMsg | undefined {
    const msg = this.ids.get(id) ?? this.firsts.get(chat);
    if (!msg) return undefined;
    if (!this.ids.delete(id)) this.firsts.delete(chat);
    if (this.open.get(chat) === msg) this.open.delete(chat);
    return msg;
  }
}

/** A remembered map with room for one more (the oldest goes first). */
function trimmed<K, V>(map: Map<K, V>, keep: number): Map<K, V> {
  while (map.size >= keep) map.delete(map.keys().next().value!);
  return map;
}

/** What Claude said last in the run (its card's text), else the event's own text. */
export function answerOf(log: readonly LogItem[], chat: string, requestId: string, fallback: string): string {
  const card = log.find((l) => l.type === 'agent' && l.channel === chat && l.requestId === requestId);
  return (card?.type === 'agent' && card.text.trim()) || fallback;
}

/** Markdown from Claude as Slack mrkdwn: bold, links, headings and fences Slack draws. */
export function toMrkdwn(markdown: string): string {
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part.replace(/^```[^\n]*\n/, '```\n');
      return part
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>');
    })
    .join('');
}

/** The reply for a run's end: Claude's answer (cut short) and the chat's link, or why it stopped. */
export function endReply(event: 'done' | 'error', answer: string, link?: string): string {
  const open = link ? `<${link}|Open in Beluga>` : 'Open the chat in Beluga';
  if (event === 'error') return `Stopped with an error. ${open} to see why.`;
  const text = answer.trim();
  if (!text) return `Done. ${open} to see what changed.`;
  if (text.length <= SLACK_ANSWER_MAX) return toMrkdwn(text);
  const head = text.slice(0, SLACK_ANSWER_MAX).replace(/\s+\S*$/, '');
  // A code block cut in two is closed, so the link after it isn't drawn as code.
  const closed = (head.match(/```/g) ?? []).length % 2 === 1 ? `${head}\n\`\`\`` : `${head}…`;
  return `${toMrkdwn(closed)}\n\n${open} for the rest.`;
}

/** A pull request opened or merged, as a line for the thread (undefined: neither). */
export function shipLine(mark: { readonly shipped?: ShippedMark; readonly merged?: MergedMark }): string | undefined {
  const pr = (n: number | undefined, url: string | undefined): string => (n === undefined ? 'the pull request' : url?.startsWith('https://') ? `<${url}|#${n}>` : `#${n}`);
  if (mark.merged) return `Merged into \`${esc(mark.merged.into)}\`${mark.merged.number === undefined ? '' : ` (${pr(mark.merged.number, mark.merged.url)})`}.`;
  if (mark.shipped) return `Opened pull request ${pr(mark.shipped.number, mark.shipped.url)} into \`${esc(mark.shipped.into)}\`.`;
  return undefined;
}

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/`/g, "'");
