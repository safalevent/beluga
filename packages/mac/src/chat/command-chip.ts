import { COMMANDS } from '../../../../src/core/commands.js';

/**
 * A command or skill picked from the / list ("/review ", "//frontend-design ") shows as a chip at
 * the start of the box. Its words stay in the box (the message still starts "/name"); the chip
 * covers them and the space after, so it reads as picked. Pure.
 */

/** "/" or "//", a name, then a space: only at the very start of the box. */
const LEADING = /^\/\/?([\p{L}\p{N}_][\p{L}\p{N}_:.-]*) /u;

/** Beluga's own commands, by name: always known. */
export const BELUGA_COMMAND_NAMES: readonly string[] = COMMANDS.map((c) => c.name);

/** The command or skill the box starts with, when it names one known here. */
export function leadingCommand(text: string, names: ReadonlySet<string>): { readonly raw: string; readonly name: string } | undefined {
  const m = LEADING.exec(text);
  if (!m) return undefined;
  const name = m[1]!;
  return names.has(name) || names.has(name.toLowerCase()) ? { raw: m[0], name } : undefined;
}
