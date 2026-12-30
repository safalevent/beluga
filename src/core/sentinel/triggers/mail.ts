import { MAIL_INFO, type MailTrigger, mailHost, secretName } from './kinds.js';
import { runAt } from './own-doing.js';
import { MINUTE, type TriggerContext, type TriggerDeps, type TriggerEvent, clip, startPolling } from './types.js';

/**
 * New mail (docs/sentinel.md §1), read over IMAP every 2 minutes with an app password that only a
 * variable holds. The folder is opened to read only: nothing is marked as read, moved or deleted.
 * The cursor is the folder's UIDVALIDITY and the last UID seen; a server that numbers its mail anew
 * (another UIDVALIDITY) is a first look again. What a mail says never goes to the log.
 */

export interface MailCursor {
  readonly validity: string;
  readonly uid: number;
}

export interface MailHead {
  readonly uid: number;
  readonly from: string;
  readonly address?: string;
  readonly subject: string;
  readonly date?: string;
  readonly messageId?: string;
}

/** A folder, open to read only. */
export interface MailFolder {
  readonly validity: string;
  /** The UID the next mail gets. */
  readonly next: number;
  /** The mails after a UID, oldest first, at most `max`. */
  heads(after: number, max: number): Promise<readonly MailHead[]>;
  /** A mail's words, cut; none: it has no text. */
  text(uid: number): Promise<string>;
  close(): Promise<void>;
}
export interface MailLogin {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly pass: string;
  readonly folder: string;
}
export type OpenMail = (login: MailLogin) => Promise<MailFolder>;

/** It can't sign in, or the folder isn't there: time alone won't help. */
export class MailTrouble extends Error {
  constructor(readonly code: 'sign-in' | 'folder') {
    super(code);
  }
}

export const MAIL_EVERY_MS = 2 * MINUTE;
export const MAIL_TEXT_MAX = 4000;
/** Mails looked at, and runs started, at one look; the rest come with the next. */
const HEADS = 200;
const FIRES = 20;

const has = (text: string, part: string | undefined): boolean => !part?.trim() || text.toLowerCase().includes(part.trim().toLowerCase());

/** One look at an open folder. The first (or one after the server numbered its mail anew) fires nothing. */
export async function lookMail(t: MailTrigger, cursor: MailCursor | undefined, folder: MailFolder, yours?: () => TriggerEvent['from']): Promise<{ readonly events: TriggerEvent[]; readonly cursor: MailCursor }> {
  const { validity } = folder;
  if (!cursor || cursor.validity !== validity) return { events: [], cursor: { validity, uid: Math.max(0, folder.next - 1) } };
  const events: TriggerEvent[] = [];
  let uid = cursor.uid;
  for (const m of folder.next - 1 > uid ? await folder.heads(uid, HEADS) : []) {
    if (m.uid <= uid) continue;
    if (events.length >= FIRES) break;
    uid = m.uid;
    if (!has(m.from, t.from) || !has(m.subject, t.subject)) continue;
    const text = await folder.text(m.uid);
    const from = m.address && m.address.toLowerCase() === t.user.trim().toLowerCase() ? yours?.() : undefined;
    events.push({ summary: clip(`Mail from ${m.from}: ${m.subject || 'no subject'}`, 140), payload: { event: 'mail', from: m.from, subject: m.subject, date: m.date, messageId: m.messageId, text }, ...(from ? { from } : {}) });
  }
  return { events, cursor: { validity, uid } };
}

/** What is missing before it can look, in words. */
function lacks(t: MailTrigger): string | undefined {
  if (!t.user.trim()) return 'Say which mail address this watches';
  if (!mailHost(t)) return 'Say which IMAP server the mail is on';
  if (secretName(t.password)) return undefined;
  return `Make an app password${t.provider === 'other' ? '' : ` (${MAIL_INFO[t.provider].make})`}, put it in Settings › Environment, and name that variable here`;
}

export function startMail(t: MailTrigger, ctx: TriggerContext<MailCursor>, deps: TriggerDeps): () => void {
  const now = deps.now ?? Date.now;
  return startPolling(
    ctx,
    async () => {
      const missing = lacks(t);
      if (missing) return missing;
      const name = secretName(t.password)!;
      const pass = deps.env?.(ctx.sentinel.projectId, ctx.sentinel.id)[name]?.trim();
      if (!pass) return `Put ${name} in Settings › Environment: an app password for this mail${t.provider === 'other' ? '' : ` (${MAIL_INFO[t.provider].make})`}`;
      if (!deps.openMail) return 'Mail needs the Beluga app';
      const folderName = t.folder?.trim() || 'INBOX';
      let folder: MailFolder | undefined;
      try {
        folder = await deps.openMail({ host: mailHost(t), port: t.port ?? 993, user: t.user.trim(), pass, folder: folderName });
        const { events, cursor } = await lookMail(t, ctx.cursor(), folder, () => runAt(deps.store.getState(), ctx.sentinel.id, now(), now()));
        ctx.save(cursor);
        for (const e of events) ctx.fire(e);
        return undefined;
      } catch (err) {
        if (err instanceof MailTrouble) return err.code === 'folder' ? `This mail has no folder named ${folderName}` : `The mail server doesn’t take ${name}: it needs an app password, not your usual one${t.provider === 'other' ? '' : ` (${MAIL_INFO[t.provider].make})`}`;
        throw err;
      } finally {
        await folder?.close();
      }
    },
    { everyMs: MAIL_EVERY_MS, failing: 'The mail server didn’t answer' },
  );
}
