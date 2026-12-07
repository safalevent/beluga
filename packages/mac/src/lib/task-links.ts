import { findIssue } from '@beluga/core/board/model.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { useActions } from './actions.js';
import { toast } from './beluga.js';

type Actions = Pick<ReturnType<typeof useActions>, 'run'>;

/**
 * Opens a task's link (beluga://task/BLG-12, from Copy ▸ Link): the task with that key on this
 * board. A key the board doesn't have stays where you are, with a toast.
 */
export function openTaskLink(client: SocketClient, actions: Actions, key: string): void {
  const issue = findIssue(client.store.getState().board, key);
  if (!issue) return void toast(client, `No task ${key} on this board: deleted, or on someone else's`, 'info');
  actions.run({ type: 'view', view: { kind: 'task', id: issue.id } });
}
