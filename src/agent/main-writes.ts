import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSecretPath, realOf } from '../core/shares.js';
import { HARMLESS_REDIRECT, segments } from './read-only.js';

/**
 * What the owner approved one chat to change in its project's main folder, which is read-only
 * otherwise (policy.ts, askOnly). Resolved once, when it is asked for: a link made later at one of
 * these places doesn't take the approval with it.
 */
export interface MainWrites {
  /** Files and folders, absolute, where they really are. */
  readonly paths: readonly string[];
  /** Shell commands, as words: each runs as it is, with any arguments after it. What one changes can't be read from it. */
  readonly commands: ReadonlyArray<readonly string[]>;
}

const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (root: string, target: string): boolean => fold(target) === fold(root) || fold(target).startsWith(fold(root).replace(/[\\/]$/, '') + path.sep);

/** `target` is one of the approved places, or in one, where it really is. */
export const mayWrite = (writes: MainWrites, target: string): boolean => {
  const real = realOf(path.resolve(target));
  return writes.paths.some((p) => inside(p, real));
};

/** One plain word of a command, quoted or not. It must end at a space: `"a"/../b` is one word to the shell, never `a`. */
const WORD = /\s*(?:'([^']*)'|"([^"$`]*)"|([^\s'"$`\\]+))(?=\s|$)/y;

/** The first words of a simple command, or undefined when one isn't plain. */
function firstWords(segment: string, count: number): string[] | undefined {
  const out: string[] = [];
  WORD.lastIndex = 0;
  while (out.length < count) {
    const found = WORD.exec(segment);
    if (!found) return undefined;
    out.push(found[1] ?? found[2] ?? found[3]!);
  }
  return out;
}

/** Windows takes either slash and any letter case in a path. */
const sameWord = (a: string, b: string): boolean => a === b || (process.platform === 'win32' && path.win32.isAbsolute(b) && path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase());

/** One simple command starts with an approved one, word for word. */
export const runsApproved = (writes: MainWrites, segment: string): boolean =>
  writes.commands.some((command) => firstWords(segment, command.length)?.every((w, i) => sameWord(w, command[i]!)) === true);

/** Every part of the command line is an approved command (the caller checked it has no substitution or redirect). */
export const runsOnlyApproved = (writes: MainWrites, command: string): boolean => {
  const parts = segments(command.replace(HARMLESS_REDIRECT, ''));
  return Boolean(parts?.length) && parts!.every((s) => runsApproved(writes, s));
};

/** What was asked for, resolved and checked. Throws why it can't be approved. */
export function planMainWrites(root: string, asked: { readonly paths: readonly string[]; readonly commands?: readonly string[] }): MainWrites {
  const home = realOf(os.homedir());
  const main = realOf(root);
  const paths = asked.paths.map((raw) => {
    const named = path.resolve(root, raw.trim());
    const real = realOf(named);
    const from = (p: string, base: string): string => (inside(base, p) ? path.relative(base, p) : p);
    if (!raw.trim() || inside(real, main) || inside(real, home)) throw new Error(`"${raw}" is the whole project or a folder around it: name the files and folders the chat changes.`);
    // As a friend's request: what git, an editor or Claude Code runs by itself is no plain file.
    if ([named, real].some((p) => isSecretPath(p, real)) || [from(named, root), from(real, main)].some((p) => p.split(/[\\/]/).some((s) => /^\.(git|claude|vscode|husky|githooks)$/i.test(s)))) throw new Error(`"${raw}" holds secrets or settings that run commands: no chat may change it in the main folder.`);
    return real;
  });
  const commands = (asked.commands ?? []).map((raw) => {
    const refuse = (why: string): never => {
      throw new Error(`"${raw}" can't be approved: ${why}`);
    };
    const plain = process.platform === 'win32' ? raw.replace(/\\/g, '/') : raw;
    if (/[$`;|&<>(){}*?#~\n\\]/.test(plain)) refuse('give one plain command, with no shell signs.');
    const words = firstWords(plain, (plain.match(/'[^']*'|"[^"]*"|[^\s'"]+/g) ?? []).length) ?? refuse('give one plain command.');
    if (/^(git|cm)(\.exe)?$/i.test(path.basename(words[0] ?? ''))) refuse('a chat runs no git or cm of its own in the main folder.');
    // The script: its path is whole, so it is the same file from any folder, and the chat can't rewrite it.
    const files = words.filter((w) => path.isAbsolute(w) && existsSync(w) && statSync(w).isFile() && !/^(python|pythonw|py|node|bash|sh|pwsh|powershell|cmd)[\d.]*(\.exe)?$/i.test(path.basename(w)));
    if (!files.length) refuse('name the script it runs by its full path.');
    if (files.some((f) => mayWrite({ paths, commands: [] }, f))) refuse('its script is in a place the chat may change.');
    return words;
  });
  return { paths, commands };
}

/** The approved places and commands as a person reads them: a path in the project from its root. */
export function mainWritesLines(root: string, writes: MainWrites): { readonly paths: readonly string[]; readonly commands: readonly string[] } {
  const main = realOf(root);
  return {
    paths: writes.paths.map((p) => (inside(main, p) ? path.relative(main, p).split(path.sep).join('/') : p)),
    commands: writes.commands.map((c) => c.map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(' ')),
  };
}
