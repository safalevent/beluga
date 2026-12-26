/**
 * Another person's words, to be shown where an own agent's Markdown is (a friend's whale's report, or a
 * run of yours on their computer: core/friend-share/whales.ts). What Beluga or a browser would act on is
 * taken out: views and blocks that read files, databases or addresses of this computer, pictures (one can
 * be a path here), and HTML. The words stay. One pass over the text, whatever is in it. Pure.
 */

/** The kinds of block that only colour text. Any other, however it is written, is plain. */
const PLAIN_BLOCK = /^[a-z0-9+#]{1,20}$/i;
const ACTS = /^(?:beluga|mermaid)/i;
/** More than anyone reads: the rest is cut. */
export const INERT_MAX = 400_000;

const FENCE = /`{3,}|~{3,}/;
const FENCES = /`{3,}|~{3,}/g;

/** A line with a fence in it, wherever it stands (in a list, a quote): one that colours text stays; of any other the words go on as plain lines of the block. */
function fenceLine(line: string): string {
  const fence = FENCE.exec(line);
  if (!fence) return line;
  const at = fence.index + fence[0].length;
  const kind = line.slice(at).trim();
  return !kind || (PLAIN_BLOCK.test(kind) && !ACTS.test(kind)) ? line : `${line.slice(0, at)}\n${kind.replace(FENCES, '')}`;
}

export function inertText(text: string): string {
  const cut = text.length > INERT_MAX ? `${text.slice(0, INERT_MAX)}\n…` : text;
  return (
    cut
      // Markdown ends a line at each of these.
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(fenceLine)
      .join('\n')
      // A picture becomes its link: nothing loads by itself, from here or anywhere.
      // Each run of marks is read once: looked for with a bracket after it, a long one would take its length squared.
      .replace(/!+(\[?)/g, (marks: string, opens: string) => opens || marks)
      .replace(/<(?=[a-z/!?])(?!https?:)/gi, '&lt;')
  );
}

/** One line of it: a headline, a reason. */
export const inertLine = (text: string): string => inertText(text.slice(0, 4_000)).replace(/\s+/g, ' ').trim();
