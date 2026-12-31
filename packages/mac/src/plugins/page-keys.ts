import { z } from 'zod';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { Actions } from '../lib/actions.js';
import type { UiStore } from '../lib/beluga.js';
import { runMenuItem } from '../lib/native.js';
import { navBack, navForward } from '../lib/nav.js';
import { fromKey, getBindings, isRecording } from '../lib/shortcuts.js';
import { shortcutFor } from '../lib/shortcuts-model.js';

/**
 * Beluga's shortcuts while the keyboard is in a plugin's page: the window hears no key pressed in a
 * frame, so the page's script passes on those the page didn't use itself. A page can make one up, so
 * only the ones that go somewhere are taken: never one that answers a request, sends or merges.
 */
const GOES = ['palette', 'settings', 'new-chat', 'inbox', 'find', 'sidebar-search', 'toggle-sidebar', 'go-overview', 'go-tasks', 'go-search', 'go-usage', 'go-files', 'go-issues', 'go-actions', 'go-sentinel', 'go-dashboard', 'nav-back', 'nav-forward', 'zoom-in', 'zoom-out', 'zoom-reset'];

const Press = z.object({ key: z.string().max(40), code: z.string().max(40), metaKey: z.boolean(), ctrlKey: z.boolean(), altKey: z.boolean(), shiftKey: z.boolean() });

export function keyFromPage(raw: unknown, client: SocketClient, ui: UiStore, actions: Actions): void {
  const press = Press.safeParse(raw);
  if (!press.success || isRecording()) return;
  const id = shortcutFor(getBindings(), press.data, GOES);
  if (id) fromKey(id, () => void (id === 'nav-back' ? navBack() : id === 'nav-forward' ? navForward() : runMenuItem(id, client, ui, actions)));
}
