/**
 * What the sidebar lists: the conversations, Work's plans and boards, Sentinel's runs, or Files'
 * folders (the tiles of its bar of places, PlacesBar.tsx). Apart from places-model.ts so the UI
 * prefs (lib/prefs.ts) read it without loading the rest.
 */
export type SidebarMode = 'chats' | 'work' | 'sentinel' | 'files' | PluginMode;

/** A place one of your plugins brought (`plugin:<plugin>/<place>`, src/plugins/places.ts). */
export type PluginMode = `plugin:${string}`;

const MODES: ReadonlySet<string> = new Set<SidebarMode>(['chats', 'work', 'sentinel', 'files']);

/** A saved mode (UI prefs), or Chats for anything else. */
export const sidebarModeOf = (raw: unknown): SidebarMode => (typeof raw === 'string' && (MODES.has(raw) || raw.startsWith('plugin:')) ? (raw as SidebarMode) : 'chats');
