import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Body } from '../protocol.js';
import { ATTACHMENT_SCHEME, ATTACHMENT_SHARE, isAttachmentName, ownAttachment, publishForRoom, roomAttachmentsDir } from './attachments.js';
import type { Session } from './session.js';
import type { LogItem } from './store.js';

/**
 * An image you pasted is copied to where friends fetch from when you send it, if they are in that
 * chat by then. Sent first and shared after (or as the first message of a new chat), it wasn't, and
 * their screen waited for a picture that never came. So it's looked at again when they ask for it:
 * a picture your own words, or your agent's, link in a chat they are in is theirs to open.
 */

/** Whether one of `log`'s lines, written by you (`selfId`) or an agent of yours, links your image `file`. A guest's own line never counts: it could name any file. */
export const linksOwnImage = (log: readonly LogItem[], selfId: string, file: string): boolean => {
  const link = `${ATTACHMENT_SCHEME}${selfId}/${file}`;
  return log.some((l) => ((l.type === 'chat' && l.from === selfId) || (l.type === 'agent' && l.owner === selfId)) && l.text.includes(link));
};

/** `from` asks for an image of yours: let them have it when a chat you share with them shows it. */
export function openLinkedImage(session: Session, from: string, body: Body): void {
  if (body.kind !== 'fs_fetch' || body.share !== ATTACHMENT_SHARE || from === session.selfId || !isAttachmentName(body.path)) return;
  const copied = existsSync(path.join(roomAttachmentsDir(), body.path));
  if (copied && session.shareService.canAccess(ATTACHMENT_SHARE, from, session.selfId)) return;
  // Its name can't be guessed: one that isn't here costs no look through your chats.
  const own = ownAttachment(body.path);
  if (!own) return;
  const state = session.store.getState();
  const shown = Object.entries(state.members)
    .filter(([, members]) => members[from])
    .some(([id]) => linksOwnImage(state.log.filter((l) => l.channel === `ws:${id}`), session.selfId, body.path) || linksOwnImage(savedLog(session, id), session.selfId, body.path));
  if (!shown) return;
  if (!copied) publishForRoom({ n: 0, path: own, size: 0 });
  session.serveFolder(ATTACHMENT_SHARE, roomAttachmentsDir(), [from]);
}

function savedLog(session: Session, wsId: string): readonly LogItem[] {
  try {
    return session.workspaces?.manager.loadHistory<LogItem>(wsId) ?? [];
  } catch {
    // Its file can't be read: only what's open counts.
    return [];
  }
}
