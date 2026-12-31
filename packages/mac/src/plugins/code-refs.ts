import { createContext } from 'react';

/** Codes a plugin's chat knows ("I-12"): shown as links in the messages, opened by the plugin (chat/Markdown.tsx). */
export interface KnownCodes {
  readonly has: (code: string) => boolean;
  readonly open: (code: string) => void;
}
export const CodeRefs = createContext<KnownCodes | undefined>(undefined);

/** This chat is on a plugin's own page (PluginChat.tsx): and what it says there while it is empty, when that isn't what any new chat says. */
export interface PluginPlace {
  readonly empty?: { readonly title: string; readonly detail: string } | undefined;
}
export const InPlugin = createContext<PluginPlace | undefined>(undefined);
