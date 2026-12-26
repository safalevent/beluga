import { useSyncExternalStore } from 'react';
import type { Approval } from '@beluga/core/store.js';

/** Approvals whose command must be read whole before a yes, and whose end was in view here. */
const read = new Set<string>();
const listeners = new Set<() => void>();

type Asked = Pick<Approval, 'id' | 'detail' | 'whole' | 'factory'>;
export const readsWhole = (a: Asked): boolean => Boolean(a.detail && (a.whole || a.factory));
/** No yes yet, from no screen, key or notification: the end of its command wasn't in view. */
export const unread = (a: Asked): boolean => readsWhole(a) && !read.has(a.id);

export function markRead(id: string): void {
  if (read.has(id)) return;
  read.add(id);
  for (const l of listeners) l();
}

export const useUnread = (a: Asked): boolean =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => unread(a),
  );
