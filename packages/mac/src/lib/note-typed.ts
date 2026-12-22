import type { SocketClient } from '@beluga/ipc/socket-client.js';

/**
 * You typed these words in a message box, and they go in this message: this computer hears it before
 * the message leaves, so a project you typed counts as mentioned to a factory's agent (BLG-1701). Text
 * from a button never comes here. Missing it only means one more question.
 */
export function noteTyped(home: SocketClient, typed: string, sent: string): void {
  if (typed.includes('@')) void home.call('machines.typed', typed, sent).catch(() => undefined);
}
