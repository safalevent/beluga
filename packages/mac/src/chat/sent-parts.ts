import { imageLinksIn } from '@beluga/shared/attachment-links.js';
import { splitStarters } from '@beluga/shared/starters.js';
import { isAbsolutePath } from '@beluga/shared/os-path.js';

/**
 * A message you sent, taken apart to edit it (EditPrompt): your words, and what went with them, so
 * the box shows thumbnails and chips instead of links and paths. The reverse of the box's `take`
 * (use-attachments.tsx), which writes the words, then the images with no place in them, then the
 * files' paths (one per line), then long pastes. (Pure.)
 */
export interface SentParts {
  /** Your words. An image placed among them is still its link. */
  readonly words: string;
  /** The links of the images that close the message. */
  readonly images: readonly string[];
  /** Paths of the files and folders attached. */
  readonly files: readonly string[];
  /** Long pastes as the message has them: what it is, its first lines and its file. */
  readonly pastes: readonly string[];
  /** The starter prompts' block, exactly as sent (''): it goes after the edited message again. */
  readonly starters: string;
}

const PASTE = /(?:^|\n\n)(Pasted text \([^\n]*\), in the file below\.[^\n]*\n(`{3,})text\n(?:(?!\n\2\n)[\s\S])*\n\2\n`[^`\n]+`)\s*$/;
const PATHS = /(?:^|\n\n)((?:`[^`\n]+`\n)*`[^`\n]+`)\s*$/;

export function sentParts(text: string): SentParts {
  const { words: said, starters } = splitStarters(text);
  const tail = starters.length ? text.trimEnd().slice(said.length) : '';
  let words = said;
  const pastes: string[] = [];
  for (let m = PASTE.exec(words); m; m = PASTE.exec(words)) {
    pastes.unshift(m[1]!);
    words = words.slice(0, m.index);
  }
  let files: string[] = [];
  const block = PATHS.exec(words);
  const paths = block?.[1]!.split('\n').map((line) => line.slice(1, -1)) ?? [];
  if (block && paths.every(isAbsolutePath)) {
    files = paths;
    words = words.slice(0, block.index);
  }
  const images: string[] = [];
  for (const link of imageLinksIn(words).reverse()) {
    if (words.slice(link.end).trim()) break;
    images.unshift(words.slice(link.start, link.end));
    words = words.slice(0, link.start);
  }
  return { words: words.trimEnd(), images, files, pastes, starters: tail };
}
