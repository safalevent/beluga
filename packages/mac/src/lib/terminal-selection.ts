/**
 * Text selected in a terminal, for the selection bar (BLG-1236): where it is on screen and how it
 * goes into the chat. xterm keeps its own selection (not the page's), so the terminal reports it.
 */
import { fenceFor, lineCount } from '../chat/pasted-text.js';
import type { Box } from './selection-bar.js';

/** The event a terminal sends when its selection settles (detail) or goes away (no detail). */
export const TERM_SELECTION_EVENT = 'beluga:term-selection';

export interface TermSelection {
  readonly text: string;
  readonly box: Box;
  /** Where the pointer let go, across the window. */
  readonly x: number;
}

/** A selection's ends in the buffer (xterm's getSelectionPosition: 0-based columns and rows). */
export interface BufferRange {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}

/** The terminal's screen: its box in the window, its size in cells and the first row it shows. */
export interface TermScreen {
  readonly box: Box;
  readonly cols: number;
  readonly rows: number;
  readonly viewportY: number;
}

/** Longer than this is cut, keeping its end (where an error's last lines are). */
const BLOCK_MAX = 4000;

/**
 * The box the selected rows fill on screen, kept inside the terminal (a selection that runs above
 * or below what's shown ends at its edge).
 */
export function selectionBox(range: BufferRange, screen: TermScreen): Box {
  const rowH = (screen.box.bottom - screen.box.top) / Math.max(1, screen.rows);
  const clamp = (row: number): number => Math.min(screen.rows, Math.max(0, row));
  const first = clamp(range.start.y - screen.viewportY);
  const last = clamp(range.end.y - screen.viewportY + 1);
  return { left: screen.box.left, right: screen.box.right, top: screen.box.top + first * rowH, bottom: screen.box.top + Math.max(first + 1, last) * rowH };
}

/** Terminal text tidied: padding at line ends and blank lines around it dropped, spacing inside kept. */
export function cleanTerminalText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start]) start++;
  while (end > start && !lines[end - 1]) end--;
  return lines.slice(start, end).join('\n');
}

/** Terminal text as a fenced code block, a long one cut (keeping its end, where an error's last lines are). */
export function terminalBlock(text: string, max = BLOCK_MAX): string {
  let body = cleanTerminalText(text);
  if (body.length > max) body = `…${body.slice(body.length - max).replace(/^[^\n]*\n/, '\n')}`;
  const fence = fenceFor(body);
  return `${fence}\n${body}\n${fence}`;
}

/** What a terminal chip says: "Terminal · 3 lines". */
export function snippetLabel(text: string): string {
  const lines = lineCount(text);
  return `Terminal · ${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'}`;
}

/** A terminal chip in the sent message: a short intro, then the lines as they were. */
export function snippetWords(text: string): string {
  return `From the terminal:\n${terminalBlock(text, Number.POSITIVE_INFINITY)}`;
}

/** Most of a chip's text its hover shows: a huge selection is cut, never drawn whole. */
export const PEEK_LINES = 400;
export const PEEK_CHARS = 20_000;

/** What a chip's hover shows: the start of its text, and how many lines it leaves out. */
export function peekOf(text: string): { readonly shown: string; readonly moreLines: number } {
  let shown = text.length > PEEK_CHARS ? text.slice(0, PEEK_CHARS) : text;
  const lines = shown.split('\n');
  if (lines.length > PEEK_LINES) shown = lines.slice(0, PEEK_LINES).join('\n');
  if (shown.length === text.length) return { shown, moreLines: 0 };
  return { shown, moreLines: Math.max(1, lineCount(text) - lineCount(shown)) };
}

/** Terminal selections on their way to the message box shown now (it may open a moment later). */
const waitingSnippets: string[] = [];
const snippetBoxes = new Set<() => boolean>();

/** A terminal selection goes to the message box on screen as a chip (or waits for one to show). */
export function putSnippet(text: string): void {
  const clean = cleanTerminalText(text);
  if (!clean) return;
  waitingSnippets.push(clean);
  for (const give of snippetBoxes) if (give()) break;
}

/** A box takes the waiting selections while it's on screen: `give` → true when it took them. */
export function takeSnippets(onScreen: () => boolean): readonly string[] {
  if (!waitingSnippets.length || !onScreen()) return [];
  return waitingSnippets.splice(0);
}

/** A box listens for selections: `give` takes them if it's on screen. → stop listening. */
export function listenForSnippets(give: () => boolean): () => void {
  snippetBoxes.add(give);
  return () => void snippetBoxes.delete(give);
}

/** Where the agent's own terminal takes pasted text, per worktree (terminal mode has no message box). */
const agentInputs = new Map<string, (text: string) => void>();

export function setAgentInput(wsId: string, paste: (text: string) => void): () => void {
  agentInputs.set(wsId, paste);
  // Only its own: a terminal made again since then keeps its place.
  return () => void (agentInputs.get(wsId) === paste && agentInputs.delete(wsId));
}

export function agentInput(wsId: string): ((text: string) => void) | undefined {
  return agentInputs.get(wsId);
}
