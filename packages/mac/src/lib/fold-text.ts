/** Longer than this, or on more than one line, a command shows its start, and "Show all" opens the rest. */
const SHORT = 160;

/** The start of a long command (or path), to show until it's opened; undefined when it's short enough to show whole. */
export function foldedStart(text: string): string | undefined {
  if (text.length <= SHORT && !text.includes('\n')) return undefined;
  return `${(text.split('\n')[0] ?? '').slice(0, SHORT)}…`;
}
