// Types for scripts/check-computer-wording.mjs (used by the tests).

export const MAC_WORDS: RegExp;
export const NAME_FALLBACK: RegExp;
export const FACTORY_WORDS: RegExp;
export const FACTORY_DIRS: readonly string[];
export const MARKER: string;
export const CHECKED_DIRS: readonly string[];
export const EXEMPT_FILES: readonly string[];
export const EXEMPT_DIRS: readonly string[];
export function isChecked(rel: string): boolean;
export function offendingLines(lines: readonly string[], only?: ReadonlySet<number>, opts?: { factory?: boolean }): Array<{ line: number; text: string }>;
export function addedLines(diff: string): Map<string, Set<number>>;
export function check(root: string, opts?: { base?: string; all?: boolean }): string[];
