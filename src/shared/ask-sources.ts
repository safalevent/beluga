/**
 * An Ask chat's Sources (BLG-64): the chats its answers used, from its runs' search_chats and
 * read_chat steps and the `chat:` chips in its answers. Cited chats come first, in the order the
 * answers cite them; then the chats read but not cited yet, so the list grows while an answer
 * streams. Each has its excerpt, the message Open jumps to, its date and its archived mark.
 * Browser-safe and pure: the daemon derives the list, the screens only draw it.
 */

/** One step of an Ask chat's run, as its record keeps it. */
export interface AskStep {
  readonly tool?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly output?: string;
}

/** One answer of an Ask chat: its text so far and its steps. */
export interface AskTurn {
  readonly answer: string;
  readonly steps: readonly AskStep[];
}

export interface AskSource {
  /** The chat (`<owner>/<channel>`), as its chip names it. */
  readonly ref: string;
  readonly title?: string;
  readonly excerpt?: string;
  /** The message the excerpt is from: Open jumps to it. */
  readonly pos?: string;
  /** When that message was said (else the chat's last activity), ISO. */
  readonly ts?: string;
  readonly archived?: true;
  /** The answer cites it with a chip (else it was only read so far). */
  readonly cited: boolean;
}

const SEARCH = 'mcp__beluga_chats__search_chats';
const READ = 'mcp__beluga_chats__read_chat';
const CHIP = /`chat:([^`\s]+)`/g;
/** The most characters of an excerpt kept. */
const EXCERPT_MAX = 240;

interface Hit {
  readonly ref: string;
  readonly title?: string;
  readonly state?: string;
  readonly lastActivity?: string;
  readonly excerpts?: ReadonlyArray<{ readonly pos?: string; readonly after?: string; readonly ts?: string; readonly text?: string }>;
}
interface Page {
  readonly ref?: string;
  readonly title?: string;
  readonly items?: ReadonlyArray<{ readonly pos?: string; readonly ts?: string; readonly text?: string }>;
}

/** The chats an Ask chat's answers used, cited first in citation order, then the ones only read. */
export function askSources(turns: readonly AskTurn[]): AskSource[] {
  const hits = new Map<string, Hit>();
  const reads = new Map<string, { after?: string; page: Page }>();
  const cited: string[] = [];
  for (const turn of turns) {
    for (const step of turn.steps) {
      if (step.tool === SEARCH) for (const hit of dataOf<{ chats?: Hit[] }>(step.output)?.chats ?? []) if (hit.ref && !hits.has(hit.ref)) hits.set(hit.ref, hit);
      if (step.tool === READ) {
        const page = dataOf<Page>(step.output);
        const ref = refOf(page?.ref ?? step.input?.ref);
        const after = typeof step.input?.after === 'string' ? step.input.after : undefined;
        if (page && ref && !reads.has(ref)) reads.set(ref, { ...(after ? { after } : {}), page });
      }
    }
    for (const m of turn.answer.matchAll(CHIP)) if (!cited.includes(m[1]!)) cited.push(m[1]!);
  }
  const order = [...cited, ...[...reads.keys()].filter((ref) => !cited.includes(ref))];
  return order.map((ref) => sourceOf(ref, cited.includes(ref), hits.get(ref), reads.get(ref)));
}

function sourceOf(ref: string, cited: boolean, hit: Hit | undefined, read: { after?: string; page: Page } | undefined): AskSource {
  // The search's excerpt the read went on from, else its best; else what the read page starts with.
  const excerpt = hit?.excerpts?.find((e) => read?.after !== undefined && e.after === read.after) ?? hit?.excerpts?.[0];
  const first = read?.page.items?.[0];
  const said = excerpt ?? first;
  const title = hit?.title ?? read?.page.title;
  const ts = said?.ts ?? hit?.lastActivity;
  return {
    ref,
    ...(title ? { title } : {}),
    ...(said?.text ? { excerpt: cut(said.text) } : {}),
    ...(said?.pos ? { pos: said.pos } : {}),
    ...(ts ? { ts } : {}),
    ...(hit?.state === 'archived' ? { archived: true as const } : {}),
    cited,
  };
}

/** What a chat tool's answer holds: the JSON inside its data fence; undefined when cut or not data. */
function dataOf<T>(output: string | undefined): T | undefined {
  if (!output) return undefined;
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(output.slice(start, end + 1)) as T;
  } catch {
    return undefined;
  }
}

const refOf = (raw: unknown): string | undefined => (typeof raw === 'string' && raw.trim() ? raw.trim().replace(/^chat:/, '') : undefined);

const cut = (text: string): string => {
  // Plain words: no Markdown marks (bold, code) in a quote.
  const flat = text.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_MAX ? `${flat.slice(0, EXCERPT_MAX - 1).trimEnd()}…` : flat;
};
