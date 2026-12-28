/**
 * Work that holds the thread for tens of milliseconds, started by several at once (three chats that begin a
 * turn together): each `await turn()` lets one go on, and timers and messages run before the next one.
 */
export function takeTurns(): () => Promise<void> {
  let last = Promise.resolve();
  return () => (last = last.then(() => new Promise<void>((resolve) => setImmediate(resolve))));
}
