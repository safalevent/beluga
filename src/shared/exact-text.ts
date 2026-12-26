/** Characters that draw nothing, look like a plain space, turn the text around or have no picture in any font, in every plane (tags, variation selectors): only a space, a tab and a line break stay. */
const UNSEEN = /(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc]/gu;
/** In a command, every character outside plain ASCII: one can look like another, and one that no font here has draws as a space. */
const NOT_ASCII = /[^ -~]/gu;

/**
 * What a person must read before a yes covers it (Approval.whole, a factory's ask): every line break shows
 * (↵), and characters that draw nothing, look like a space or turn the text around show as their code, so no part of it
 * is out of sight. For showing only, never for running. The store keeps a card's text this way, so
 * every screen has it. Browser-safe.
 */
export const exactText = (text: string, unseen: RegExp = UNSEEN): string =>
  text.replace(unseen, (c) => (c === '\n' ? '↵\n' : c === '\t' ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`));

/** The same for a command (Approval.whole), with a code for each character that isn't plain ASCII too. */
export const exactCommand = (command: string): string => exactText(command, NOT_ASCII);
