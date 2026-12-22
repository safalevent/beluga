import path from 'node:path';
import { CHROME_TOOL_PREFIX, isChromeTool } from '../agent/chrome.js';
import type { OwnTool, OwnToolList } from '../agent/own-tools.js';
import { mentionsSecret } from '../agent/policy.js';
import { expandPath } from '../core/remote-work.js';
import type { AppToolResult } from '../shared/mcp-apps.js';
import { type AnswerPicture, MAX_TOOL_ANSWER_CHARS } from '../shared/computer-ask.js';
import { redactSecrets, redactTokens } from '../shared/steps.js';
import { pictureToSend } from './asked-pictures.js';

/**
 * Your own tools as a factory's agent finds and calls them (BLG-1703): the words it reads, the words
 * your card shows, and what is never called. Pure; factory-asks.ts decides with it.
 */

const MAX_FOUND = 4;
const MAX_DESCRIPTION = 700;
const MAX_SCHEMA = 5_000;

/**
 * Of Chrome, what reads and works a page as you would. Not its JavaScript, network log, console,
 * uploads or batches: those reach the sign-ins a page keeps, or files, or hide what they do.
 */
const CHROME_TOOLS: ReadonlySet<string> = new Set(['tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp', 'navigate', 'read_page', 'get_page_text', 'find', 'form_input', 'computer', 'resize_window']);

export const chromeToolAllowed = (name: string): boolean => CHROME_TOOLS.has(name.slice(CHROME_TOOL_PREFIX.length));

/** Only web pages: a file or a page of the browser's own would go around what is never sent. */
export function chromePageRefused(name: string, input: Readonly<Record<string, unknown>>): boolean {
  if (name !== `${CHROME_TOOL_PREFIX}navigate`) return false;
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  return !/^(https?:\/\/[^\s]+|back|forward|(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]\S*)?)$/i.test(url);
}

/** The tools an agent may hear of. */
export const offered = (list: OwnToolList): readonly OwnTool[] => list.tools.filter((t) => !isChromeTool(t.name) || chromeToolAllowed(t.name));

/** A server in a few words: "plugin:slack:slack" is slack, "claude.ai Linear" is Linear. */
export function serverLabel(server: string): string {
  if (server === 'claude-in-chrome') return 'Chrome';
  return server.replace(/^claude\.ai /, '').split(':').at(-1) || server;
}
export const toolLabel = (tool: OwnTool): string => tool.name.split('__').slice(2).join('__');

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

/** The best matches first: a word in the tool's or the server's name counts for more than one in its description. */
export function findTools(tools: readonly OwnTool[], query: string): readonly OwnTool[] {
  const exact = tools.find((t) => t.name === query.trim());
  if (exact) return [exact];
  const words = [...new Set(wordsOf(query))];
  const scored = tools.map((tool) => {
    const name = wordsOf(toolLabel(tool));
    const server = wordsOf(serverLabel(tool.server));
    const about = new Set(wordsOf(tool.description));
    const score = words.reduce((sum, w) => sum + (name.includes(w) ? 4 : name.some((n) => n.startsWith(w) || w.startsWith(n)) ? 2 : 0) + (server.includes(w) ? 3 : 0) + (about.has(w) ? 1 : 0), 0);
    return { tool, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, MAX_FOUND).map((s) => s.tool);
}

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/** What the agent reads of a search: a few tools with how to call them, and which servers there are. */
export function foundText(list: OwnToolList, query: string): string {
  const tools = offered(list);
  const found = findTools(tools, query);
  const servers = [...new Set(tools.map((t) => t.server))].map((s) => `${serverLabel(s)} (${tools.filter((t) => t.server === s).length})`);
  // A server's own words may hold a key: known kinds are left out.
  return redactTokens([
    ...found.map((t) => `${t.name}\n${cut(t.description.trim(), MAX_DESCRIPTION)}\ninput: ${schemaText(t.input)}`),
    ...(found.length ? [] : [query.trim() ? 'No tool matches. Try other words, or a server’s name.' : 'Say what to look for.']),
    `Their servers: ${servers.join(', ') || 'none'}.${list.without.length ? ` Not usable now: ${[...new Set(list.without.map((s) => `${serverLabel(s.server)} (${s.status === 'needs-auth' ? 'they need to sign in there' : s.status})`))].join(', ')}.` : ''}`,
  ].join('\n\n'));
}

/** The input's schema; a long one without its descriptions, and then only its fields' names. */
function schemaText(schema: Readonly<Record<string, unknown>>): string {
  const whole = JSON.stringify(schema);
  if (whole.length <= MAX_SCHEMA) return whole;
  const bare = JSON.stringify(schema, (key, value: unknown) => (key === 'description' && typeof value === 'string' ? undefined : value));
  if (bare.length <= MAX_SCHEMA) return bare;
  const fields = Object.keys((schema.properties ?? {}) as Record<string, unknown>);
  return cut(JSON.stringify({ type: 'object', fields, required: schema.required }), MAX_SCHEMA);
}

/** Exactly the input, with nothing in it that hides or pushes the rest out of sight. */
export function inputShown(input: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(input, null, 2)
    .replace(/[\p{Cf}\u2028\u2029\u0085]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)
    .replace(/(?<=\S)[^\S\n]{8,}/gu, (s) => ` [${s.length} spaces] `);
}

/** What a card shows: the tool, and its whole input. A long one says how long, as the card scrolls. */
export function callShown(tool: OwnTool, input: Readonly<Record<string, unknown>>): string {
  const shown = inputShown(input);
  const lines = shown.split('\n').length;
  return `${toolLabel(tool)}${lines > 8 || shown.length > 500 ? ` (long input: ${lines} lines, ${shown.length} characters; read to the end)` : ''}\n${shown}`;
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) => [...(Array.isArray(value) ? [] : [key]), ...strings(v)]);
}

/**
 * Every path an input's values may be to a server that reads files, however it is written: its dots
 * worked out, its %-signs too, from any folder a server may start in. A plain web address is none.
 */
export function pathsIn(input: Readonly<Record<string, unknown>>, roots: readonly string[], home: string): string[] {
  return strings(input).flatMap((raw) => {
    const given = raw.trim();
    if (!given || (/^https?:\/\//i.test(given) && !decoded(given).split(/[\\/]/).includes('..'))) return [];
    const plain = given.replace(/^file:\/\/(localhost(?=\/))?/i, '');
    return [...new Set([plain, decoded(plain)])].flatMap((text) => {
      if (path.isAbsolute(text) || /^~([\\/]|$)/.test(text)) return [path.normalize(expandPath(text, home))];
      // Words with spaces and no slash are a message, not a path.
      return /\s/.test(text) && !/[\\/]/.test(text) ? [] : [home, ...roots].map((r) => path.resolve(r, text));
    });
  });
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Its words name a key, a sign-in or a .env file (a message may): asked for each time. */
export const namesSecret = (input: Readonly<Record<string, unknown>>): boolean => strings(input).some((s) => mentionsSecret(s));

/** A picture in a tool's answer, on its own or in a resource: its base64. */
function pictureIn(c: AppToolResult['content'][number]): string | undefined {
  if (c.type === 'image') return typeof c.data === 'string' ? c.data : '';
  const inside = c.resource as { mimeType?: unknown; blob?: unknown } | undefined;
  return typeof inside?.blob === 'string' && typeof inside.mimeType === 'string' && inside.mimeType.startsWith('image/') ? inside.blob : undefined;
}

/**
 * A tool's answer to send: its text with known keys and tokens left out, what isn't text said, and
 * its pictures when the run's model reads them (`withPictures`). What a picture shows can't be left out.
 */
export function toolAnswer(result: AppToolResult, withPictures: boolean): { readonly text: string; readonly pictures?: readonly AnswerPicture[] } {
  const { parts, pictures } = result.content.reduce<{ readonly parts: readonly string[]; readonly pictures: readonly AnswerPicture[] }>(
    (said, c) => {
      const add = (text: string) => ({ ...said, parts: [...said.parts, text] });
      if (typeof c.text === 'string') return add(c.text);
      const inside = (c.resource as { text?: unknown } | undefined)?.text;
      if (typeof inside === 'string') return add(inside);
      const data = withPictures ? pictureIn(c) : undefined;
      if (data !== undefined) {
        const picture = pictureToSend(data, said.pictures);
        return typeof picture === 'string' ? add(`[image left out: ${picture}]`) : { parts: [...said.parts, `[image ${said.pictures.length + 1}]`], pictures: [...said.pictures, picture] };
      }
      return add(c.type === 'resource_link' && typeof c.uri === 'string' ? c.uri : `[${c.type} left out: only text is sent]`);
    },
    { parts: [], pictures: [] },
  );
  const text = redactSecrets(parts.join('\n') || (result.structuredContent !== undefined ? JSON.stringify(result.structuredContent) : '') || '(no answer)');
  const kept = text.length > MAX_TOOL_ANSWER_CHARS ? `${text.slice(0, MAX_TOOL_ANSWER_CHARS)}\n[cut: ${text.length} characters in all]` : text;
  return { text: result.isError ? `The tool failed:\n${kept}` : kept, ...(pictures.length ? { pictures } : {}) };
}
