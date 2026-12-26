import { redactSecrets } from '../../shared/steps.js';

/**
 * A sentinel's words with nothing secret in them: the values of its own variables (it may print
 * one), and anything that looks like a key. A value shorter than MASK_MIN is left: it would take
 * ordinary words with it.
 */
export const MASK_MIN = 6;
const HIDDEN = '[redacted]';

/** Longest first, so one inside another never leaves its rest behind; as JSON writes it too. */
function maskValues(text: string, values: readonly string[]): string {
  const known = [...new Set(values.filter((v) => v.length >= MASK_MIN).flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  return known.reduce((t, v) => (t.includes(v) ? t.split(v).join(HIDDEN) : t), text);
}

export const cleanWords = (text: string, vars: Readonly<Record<string, string>> = {}): string => redactSecrets(maskValues(text, Object.values(vars)));
