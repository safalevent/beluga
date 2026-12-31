/**
 * What a plugin's pages and mod hear from the rest of the window: a command picked in ⌘K, and what a
 * notification of the plugin that was clicked is about. Nothing here needs the window to load.
 */

const COMMAND = 'beluga:plugin-command';
interface CommandFor {
  readonly plugin: string;
  readonly command: string;
  /** The screen it opens: only that screen's page hears it. */
  readonly screen?: string;
  /** What the page hears: a command, or what a notification it was opened from is about. */
  readonly event?: 'open';
}
/** A screen's command, until its page is there to hear it (its program may still start). */
let held: (CommandFor & { readonly until: number }) | undefined;
const HOLD_MS = 60_000;

/** A command of a plugin was picked in ⌘K: its pages and its mod hear it; one with a screen, the page of that screen. */
export function sendCommand(plugin: string, command: string, screen?: string): void {
  const detail: CommandFor = { plugin, command, ...(screen ? { screen } : {}) };
  held = screen ? { ...detail, until: Date.now() + HOLD_MS } : undefined;
  document.dispatchEvent(new CustomEvent(COMMAND, { detail }));
}
/** A notification of a plugin was clicked: the page of its screen hears what it is about. */
export function sendOpen(plugin: string, screen: string, ref: string): void {
  const detail: CommandFor = { plugin, command: ref, screen, event: 'open' };
  held = { ...detail, until: Date.now() + HOLD_MS };
  document.dispatchEvent(new CustomEvent(COMMAND, { detail }));
}
/** What waits for this screen's page, once. */
export function takeCommand(plugin: string, screen: string | undefined): { readonly event: 'command' | 'open'; readonly data: unknown } | undefined {
  if (!held || !screen || held.plugin !== plugin || held.screen !== screen) return undefined;
  const { command, until, event } = held;
  held = undefined;
  if (Date.now() >= until) return undefined;
  return event === 'open' ? { event, data: { ref: command } } : { event: 'command', data: command };
}
export function onCommand(plugin: string, fn: (command: string, screen?: string) => void): () => void {
  const l = (e: Event): void => {
    const d = (e as CustomEvent<CommandFor>).detail;
    if (d.plugin === plugin) fn(d.command, d.screen);
  };
  document.addEventListener(COMMAND, l);
  return () => document.removeEventListener(COMMAND, l);
}
