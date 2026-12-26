import { randomBytes } from 'node:crypto';
import type { Mesh } from '../../net/mesh/mesh.js';
import { type ShareMsg, isWhaleMsg, parseShareFrame } from './protocol.js';

/**
 * The demo's friend with a chat to knock on: a direct message of theirs names it, it isn't shared with
 * you, and once you knock they let you in as a viewer after a moment (unless you take it back first).
 */

const CHAT = { id: 'bob-launch-notes', name: 'launch-notes' };
/** Long enough to see the knock wait, and to take it back. */
const ANSWER_MS = 8_000;

export function demoKnockFriend(mesh: Mesh, you: string): () => void {
  const waiting = new Map<string, NodeJS.Timeout>();
  const send = (m: ShareMsg): void => void mesh.sendShare(you, { f: randomBytes(9).toString('base64url'), m });
  const letIn = (knock: string): void => {
    waiting.delete(knock);
    send({ k: 'project', id: 'bob-launch', name: 'launch', role: 'view', worktrees: [CHAT], members: [{ peerId: you, name: 'you', role: 'view' }] });
    send({ k: 'chat_knock_answer', id: knock, answer: 'view' });
  };
  const onShare = (from: string, raw: unknown): void => {
    const frame = from === you ? parseShareFrame(raw) : undefined;
    if (!frame || !('m' in frame) || isWhaleMsg(frame.m)) return;
    const { m } = frame;
    if (m.k !== 'chat_knock' && m.k !== 'chat_knock_cancel') return;
    mesh.sendShare(you, { ack: frame.f });
    clearTimeout(waiting.get(m.id));
    waiting.delete(m.id);
    if (m.k === 'chat_knock' && m.ws === CHAT.id) waiting.set(m.id, setTimeout(() => letIn(m.id), ANSWER_MS).unref());
  };
  mesh.on('share', onShare);
  mesh.sendDm(you, `The launch plan is in chat:${mesh.peerId}/ws:${CHAT.id}`);
  return () => {
    mesh.off('share', onShare);
    for (const t of waiting.values()) clearTimeout(t);
  };
}
