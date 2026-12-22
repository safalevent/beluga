// Types for scripts/patch-hyperdht.mjs (used by the tests).

export const MARKER: string;
export function patchConnect(source: string): string | undefined;
export function patchNat(source: string): string | undefined;
export function patchAll(roots: readonly string[]): Array<{ file: string; result: 'patched' | 'already' | 'anchor-missing' }>;
