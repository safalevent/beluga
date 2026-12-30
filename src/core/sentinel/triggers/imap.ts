import { ImapFlow } from 'imapflow';
import { MAIL_TEXT_MAX, type MailFolder, type MailHead, MailTrouble, type OpenMail } from './mail.js';

/**
 * A mail folder over IMAP (imapflow), always encrypted and always opened with EXAMINE, so nothing
 * here can mark a mail as read. Errors carry Beluga's words: a server's own could repeat the sign-in.
 */

const TIMEOUT_MS = 20_000;
/** Bytes of a mail's text that are read, at most. */
const READ_MAX = 64 * 1024;

interface Part {
  readonly type?: string | undefined;
  readonly part?: string | undefined;
  readonly disposition?: string | undefined;
  readonly childNodes?: readonly Part[] | undefined;
}

/** The first part of a kind that isn't an attachment; the only part of a plain mail has no number. */
export function partOf(node: Part | undefined, type: string): string | undefined {
  if (!node || node.disposition?.toLowerCase() === 'attachment') return undefined;
  if (node.type?.toLowerCase() === type) return node.part ?? '1';
  for (const child of node.childNodes ?? []) {
    const found = partOf(child, type);
    if (found) return found;
  }
  return undefined;
}

const ENTITY: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '’', nbsp: ' ' };
/** The words of an HTML mail. */
export const wordsOf = (html: string): string =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d{1,6});/g, (_m, n: string) => (Number(n) > 0 && Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : ' '))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITY[n.toLowerCase()] ?? m);

/** Cut, with the empty lines and the invisible padding of newsletters out. */
export function tidy(text: string): string {
  const lines = text.replace(/[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g, '').split(/\r?\n/).map((l) => l.replace(/[^\S\n]+/g, ' ').trim());
  const out = lines.filter((l, i) => l || lines[i - 1]).join('\n').trim();
  return out.length > MAIL_TEXT_MAX ? `${out.slice(0, MAIL_TEXT_MAX - 1)}…` : out;
}

/** An error in words that name neither the account nor what the server said. */
function plain(err: unknown): Error {
  if (err instanceof MailTrouble) return err;
  const e = err as { readonly authenticationFailed?: boolean; readonly mailboxMissing?: boolean; readonly code?: unknown };
  if (e?.authenticationFailed) return new MailTrouble('sign-in');
  if (e?.mailboxMissing) return new MailTrouble('folder');
  return new Error(typeof e?.code === 'string' && /^[A-Za-z_]{3,40}$/.test(e.code) ? `the connection failed (${e.code})` : 'the connection failed');
}

export const openMail: OpenMail = async (login) => {
  const client = new ImapFlow({ host: login.host, port: login.port, secure: true, auth: { user: login.user, pass: login.pass }, logger: false, disableAutoIdle: true, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: 2 * TIMEOUT_MS });
  // A connection that drops between two calls says so here too; unheard, it would end the daemon.
  client.on('error', () => undefined);
  const guarded = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      throw plain(err);
    }
  };
  try {
    await client.connect();
    const box = await client.mailboxOpen(login.folder, { readOnly: true });
    const uids = async (range: string): Promise<number[]> => {
      const got = await client.search({ uid: range }, { uid: true });
      return (Array.isArray(got) ? got : []).map(Number).sort((a, b) => a - b);
    };
    const next = box.uidNext ?? ((await uids('*')).at(-1) ?? 0) + 1;
    const folder: MailFolder = {
      validity: String(box.uidValidity),
      next,
      heads: (after, max) =>
        guarded(async () => {
          // "n:*" always names the last mail, also when it is older than n.
          const fresh = (await uids(`${after + 1}:*`)).filter((u) => u > after).slice(0, max);
          if (!fresh.length) return [];
          const heads: MailHead[] = [];
          for await (const m of client.fetch(fresh.join(','), { uid: true, envelope: true, internalDate: true }, { uid: true })) {
            const from = m.envelope?.from?.[0];
            const at = m.envelope?.date ?? m.internalDate;
            const date = at ? new Date(at) : undefined;
            heads.push({
              uid: m.uid,
              from: [from?.name, from?.address ? (from.name ? `<${from.address}>` : from.address) : undefined].filter(Boolean).join(' ') || 'someone',
              ...(from?.address ? { address: from.address } : {}),
              subject: m.envelope?.subject ?? '',
              ...(date && !Number.isNaN(date.getTime()) ? { date: date.toISOString() } : {}),
              ...(m.envelope?.messageId ? { messageId: m.envelope.messageId } : {}),
            });
          }
          return heads.sort((a, b) => a.uid - b.uid);
        }),
      text: (uid) =>
        guarded(async () => {
          const m = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
          const structure = m ? (m.bodyStructure as Part | undefined) : undefined;
          const words = partOf(structure, 'text/plain');
          const part = words ?? partOf(structure, 'text/html');
          if (!part) return '';
          const { content } = await client.download(String(uid), part, { uid: true, maxBytes: READ_MAX });
          if (!content) return '';
          const chunks: Buffer[] = [];
          for await (const c of content) chunks.push(Buffer.from(c as Uint8Array));
          const text = Buffer.concat(chunks).toString('utf8');
          return tidy(words ? text : wordsOf(text));
        }),
      close: async () => {
        await client.logout().catch(() => client.close());
      },
    };
    return folder;
  } catch (err) {
    client.close();
    throw plain(err);
  }
};
