import { useSyncExternalStore } from 'react';
import { BELUGA_REPO } from '@beluga/plugins/guide.js';
import type { PluginView } from '@beluga/plugins/model.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { withStarters } from '@beluga/shared/starters.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import type { Actions } from '../lib/actions.js';

/**
 * The chat that changes a plugin (PluginBuilder.tsx): whether it is open beside its page, what its
 * agent is told, and how one is started. One for each plugin, kept with it, so it remembers.
 */

/** The page of a plugin that has none of its own: only its chat. No screen of a manifest can have this name. */
export const NO_SCREEN = '~change';

let open: ReadonlySet<string> = new Set();
let words: ReadonlyMap<string, { readonly n: number; readonly text: string }> = new Map();
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));

export function setBuilder(plugin: string, on: boolean): void {
  if (open.has(plugin) === on) return;
  open = new Set(on ? [...open, plugin] : [...open].filter((x) => x !== plugin));
  for (const l of [...listeners]) l();
}
export const useBuilder = (plugin: string): boolean => useSyncExternalStore(subscribe, () => open.has(plugin));

/** Words for the box of a plugin's chat: yours to change and send. */
export function putWords(plugin: string, text: string): void {
  words = new Map([...words, [plugin, { n: (words.get(plugin)?.n ?? 0) + 1, text }]]);
  for (const l of [...listeners]) l();
}
export const useWords = (plugin: string): { readonly n: number; readonly text: string } | undefined => useSyncExternalStore(subscribe, () => words.get(plugin));
/** They are in the box. */
export const wordsWritten = (plugin: string): void => void (words = new Map([...words].map(([k, w]) => [k, k === plugin ? { ...w, text: '' } : w])));

/** Goes to the plugin's page with its chat open beside it. */
export function changePlugin(actions: Actions, plugin: PluginView): void {
  setBuilder(plugin.id, true);
  const screens = plugin.manifest?.screens ?? [];
  const first = plugin.manifest?.sidebar?.places.find((p) => p.screen)?.screen ?? screens[0]?.id;
  actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: first ?? NO_SCREEN } });
}

/**
 * What goes with the first message, for the agent: the guide itself is in the folder it works in.
 * `project`: the folder is one of your projects, whose main folder no agent changes: it works in a worktree then.
 */
export const builderNote = (p: Pick<PluginView, 'id' | 'name' | 'dir'>, project?: string): { readonly title: string; readonly text: string } => ({
  title: `How to change ${p.name}`,
  text: [
    ...(project
      ? [`You change the user's Beluga plugin "${p.name}" (id ${p.id}). Its folder is the main folder of their project ${project}: ${p.dir}. Work in a worktree of it. Beluga shows the plugin from the main folder, so tell the user that they see a change once it is merged there and the plugin is reloaded.`]
      : [`You change the user's Beluga plugin "${p.name}" (id ${p.id}). Your working folder is the plugin's: ${p.dir}. Change its files there, directly: it is no project, so never call work_in_project and make no worktree. Nothing outside the folder is yours to change.`]),
    'Read AGENTS.md there, or call plugin_guide. Read NOTES.md when there is one.',
    'Change the files, call plugin_reload, and read what it answers. The user sees the new version beside this chat at once, so work in small steps that each work.',
    'What the user keeps in the plugin must still be there after your change: look with plugin_data before you change how it is kept.',
    'Only the user can allow a new ability (a permission, a program, a mod, an address). Prefer to do without one. When it needs one, say which and why, and tell them to click Look… on the page.',
    `When what they ask for would be good for everyone who uses Beluga, say so once, and offer to write an issue or a pull request for ${BELUGA_REPO}.`,
  ].join('\n'),
});

/** Its chat, while it is still there. */
export const chatOf = (client: SocketClient, plugin: PluginView): string | undefined => (plugin.chat && findWorkspace(client.store.getState().projects, plugin.chat) ? plugin.chat : undefined);

/** Starts the chat with your words, in the plugin's folder. */
export async function startBuilding(client: SocketClient, plugin: PluginView, words: string): Promise<void> {
  const { title, text } = builderNote(plugin);
  const made = (await client.api.workspaces.startChat('chats', withStarters(words, [{ title, body: text }]), plugin.dir, { stay: true })) as { id?: string } | undefined;
  if (!made?.id) throw new Error('The chat didn’t start. Your words are in its box: send them again.');
  await client.api.plugins.keepChat(plugin.id, made.id);
}
