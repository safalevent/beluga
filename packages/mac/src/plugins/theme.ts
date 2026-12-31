/** Beluga's look, for a plugin's page: the tokens it is drawn with now, so the page follows your theme. */

const TOKENS = [
  '--accent', '--on-accent', '--bg', '--bg-raised', '--bg-sunken', '--bg-hover', '--bg-press', '--bg-selected', '--bg-sidebar', '--bg-sidebar-solid', '--code-bg',
  '--text', '--text-2', '--text-3', '--text-size', '--hairline', '--hairline-strong', '--ok', '--warn', '--error', '--error-fill', '--on-error-fill', '--info', '--claude', '--plan', '--epic', '--merged', '--subagent', '--worktree', '--radius', '--radius-l', '--radius-s',
  '--shadow-pop', '--font', '--font-mono',
  // The controls' own measures and faces (docs/mac-controls.md), the rows' heights, and how things move: a page's buttons and rows are Beluga's to the pixel.
  '--control', '--control-hover', '--control-press', '--control-bezel', '--control-edge', '--control-drop', '--control-disabled', '--control-accent', '--control-accent-hover', '--control-accent-press', '--control-accent-edge',
  '--control-h-large', '--control-h', '--control-h-small', '--control-radius-large', '--control-radius', '--control-radius-small', '--segment-track', '--segment-on', '--focus-ring', '--row', '--row-tall',
  '--ease-out', '--ease-spring', '--dur', '--dur-fast', '--dur-spring',
] as const;

export interface PageTheme {
  readonly dark: boolean;
  readonly tokens: Readonly<Record<string, string>>;
}

export function themeNow(): PageTheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const tokens = Object.fromEntries(TOKENS.flatMap((name) => {
    const value = style.getPropertyValue(name).trim();
    return value ? [[name, value]] : [];
  }));
  return { dark: root.dataset.theme === 'dark', tokens };
}

/** Called when the look may have changed: the window's own attributes, or a plugin's style sheet. */
export function onThemeChange(fn: () => void): () => void {
  let queued = 0;
  const soon = (): void => {
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(fn);
  };
  const seen = new MutationObserver(soon);
  seen.observe(document.documentElement, { attributes: true });
  seen.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => {
    cancelAnimationFrame(queued);
    seen.disconnect();
  };
}
