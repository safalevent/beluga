import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { type IconName, isIconName } from '../components/Icon.js';

/**
 * What a plugin's page puts in the window's own toolbar (`beluga.toolbar`): its tabs in the middle,
 * its buttons and menus at the right, drawn with Beluga's own controls. The page says what they are
 * and which tab is open; a click goes back to it as the event `toolbar`. Names only, never markup.
 */

const id = z.string().min(1).max(60);
const label = z.string().trim().min(1).max(60);
/** One of Beluga's icons by name; one it doesn't know is left out. */
const icon = z.string().max(40).optional();
const hint = z.string().max(160).optional();

/** A row of a menu. */
export const ItemSchema = z.object({ id, label, icon, hint, checked: z.boolean().optional(), danger: z.boolean().optional(), disabled: z.boolean().optional(), separate: z.boolean().optional() });
const TabSchema = z.object({ id, label, icon, hint, count: z.number().int().min(0).max(99_999).optional() });
const ButtonSchema = z.object({
  id,
  label,
  icon,
  hint,
  /** Its words beside the icon, not only in its tip. */
  words: z.boolean().optional(),
  /** The one thing to do here: in the accent. */
  primary: z.boolean().optional(),
  active: z.boolean().optional(),
  /** How many things in it wait for you. */
  count: z.number().int().min(0).max(99_999).optional(),
  /** Something works in it. */
  live: z.boolean().optional(),
  disabled: z.boolean().optional(),
  /** A menu under it. */
  items: z.array(ItemSchema).max(30).optional(),
});
const ToolbarSchema = z.object({
  /** What the page shows now, after the project: in place of the screen's own title. */
  title: z.string().trim().max(80).optional(),
  tabs: z.array(TabSchema).max(12).default([]), tab: z.string().max(60).default(''), buttons: z.array(ButtonSchema).max(6).default([]),
});

export const iconOf = (name: string | undefined): { readonly icon: IconName } | undefined => (name && isIconName(name) ? { icon: name } : undefined);
/** Without the keys that are there but say nothing (exactOptionalPropertyTypes). */
export const defined = <T extends object>(o: T): { [K in keyof T]: NonNullable<T[K]> } => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]: NonNullable<T[K]> };

export type PluginToolbar = z.infer<typeof ToolbarSchema>;
export type ToolbarButton = PluginToolbar['buttons'][number];

export interface ShownToolbar extends PluginToolbar {
  /** Tells the page what was picked. */
  readonly pick: (id: string) => void;
}

/** What a page sent, or the reason it can't be drawn. */
export function readToolbar(raw: unknown): PluginToolbar {
  const r = ToolbarSchema.safeParse(raw ?? {});
  if (!r.success) throw new Error(`toolbar: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join(', ')}`);
  const ids = [...r.data.tabs, ...r.data.buttons, ...r.data.buttons.flatMap((b) => b.items ?? [])].map((x) => x.id);
  if (new Set(ids).size !== ids.length) throw new Error('toolbar: two of its tabs, buttons or menu items have the same id');
  return r.data;
}

/** About as wide as its tabs are with their words: under it they keep only their icons. */
export const tabsWidth = (tabs: PluginToolbar['tabs']): number => tabs.reduce((w, t) => w + t.label.length * 7 + (t.icon ? 40 : 22) + (t.count ? 24 : 0), 8);

const keyOf = (plugin: string, screen: string): string => `${plugin}/${screen}`;
let shown: ReadonlyMap<string, ShownToolbar> = new Map();
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));

export function setToolbar(plugin: string, screen: string, toolbar: ShownToolbar | undefined): void {
  const key = keyOf(plugin, screen);
  if (!toolbar && !shown.has(key)) return;
  shown = new Map([...[...shown].filter(([k]) => k !== key), ...(toolbar ? [[key, toolbar] as const] : [])]);
  for (const l of [...listeners]) l();
}

export const useToolbar = (plugin: string, screen: string): ShownToolbar | undefined => useSyncExternalStore(subscribe, () => shown.get(keyOf(plugin, screen)));
