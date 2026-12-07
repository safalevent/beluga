/**
 * A task's link: `beluga://task/BLG-12`. It opens that task in the Mac app (as a deep link, or a
 * click in a chat message). Only the key travels: whoever opens it finds the task on their own board.
 */

export const TASK_LINK_PREFIX = 'beluga://task/';
const KEY = /^[A-Za-z][A-Za-z0-9]{0,11}-\d{1,6}$/;

/** The link for a task's key, or undefined when the key isn't one. */
export function taskLink(key: string): string | undefined {
  const k = key.trim().toUpperCase();
  return KEY.test(k) ? `${TASK_LINK_PREFIX}${k}` : undefined;
}

/** The key a task link names; undefined for any other link, or a malformed one. */
export function taskLinkOf(url: string): string | undefined {
  if (!url.startsWith(TASK_LINK_PREFIX)) return undefined;
  const k = url.slice(TASK_LINK_PREFIX.length).replace(/\/$/, '').toUpperCase();
  return KEY.test(k) ? k : undefined;
}
