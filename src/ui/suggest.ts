import { COMMANDS } from '../core/commands.js';
import type { Location } from '../core/store.js';
import { type FsEntry, type PeerInfo, defaultAgentOf } from '../protocol.js';
import { agentLabel, agentName } from '../shared/agent-label.js';
import type { ClaudeSkill } from '../shared/skills.js';
import type { AgentMark } from '../shared/agent-marks.js';
import type { AgentTag } from '../shared/agent-tags.js';
import { chatMention, parseChatRef } from '../shared/chat-ref.js';
import type { PlaceTag, TaggedPlace } from '../shared/place-mentions.js';
import type { TaskMention } from '../shared/task-refs.js';
import { type Match, type Section, type Tier, MAX_ELSEWHERE_SUGGESTIONS, MAX_TASK_SUGGESTIONS, bestFirst, type FileIndex, indexFiles, matchTasks, nameOf, plain, rank, rankFiles, rankTitles, section } from './mention-rank.js';

/** What a suggestion is (the list shows its icon). */
export type SuggestionKind = 'command' | 'skill' | 'claude' | 'person' | 'project' | 'workspace' | 'folder' | 'file' | 'task' | 'chat' | 'option' | 'key' | 'place';

export interface Suggestion {
  /** What the list shows. */
  readonly label: string;
  /** Short explanation shown next to the label. */
  readonly hint: string;
  /** The full buffer after accepting this suggestion. */
  readonly value: string;
  /**
   * What Enter does while this suggestion is selected:
   * 'complete' fills it in (keep typing), 'submit' fills it in and sends it.
   */
  readonly enter: 'complete' | 'submit';
  /** A task on the board ("@BLG-24"): the list shows it with its status, in a Tasks section. */
  readonly task?: TaskMention;
  /** What it is, for its icon (and its section: Claude's skills come under their own heading). */
  readonly kind?: SuggestionKind;
  /** An agent's tag ("@bob:codex", BLG-520): its mark, drawn instead of the kind's icon. */
  readonly mark?: AgentMark;
  /** A factory or a computer ("@lucebox"): the list shows its mark, in a Places section. */
  readonly place?: TaggedPlace;
  /** Where the caret goes in `value` once picked (unset: the end); see suggestAt and caretAfter. */
  readonly caret?: number;
}

/**
 * Where a box's caret is, for its suggestions: undefined is the end (or not known), a number a
 * place in the words being typed at, false a place the caret was moved to (nothing is offered there).
 */
export type CaretAt = number | undefined | false;

/**
 * Suggestions for what's typed up to the caret: `list` as ever at the end; in the middle of the
 * words only an "@…" that ends at the caret (a space or line after it). Picking one fills it in
 * there and keeps the words after it.
 */
export function suggestAt<T extends Suggestion>(buffer: string, caret: CaretAt, list: (head: string) => readonly T[]): T[] {
  if (caret === undefined || (caret !== false && caret >= buffer.length)) return [...list(buffer)];
  if (caret === false) return [];
  const head = buffer.slice(0, caret);
  const after = buffer.slice(caret);
  if (head.startsWith('/') || !/^\s/.test(after) || !typingMention(head)) return [];
  return list(head)
    .filter((s) => s.enter === 'complete' && s.value.startsWith(head.slice(0, head.lastIndexOf('@'))))
    .map((s) => {
      // Its own space, and one already there: one is enough, the caret after it.
      const both = s.value.endsWith(' ') && after.startsWith(' ');
      const filled = both ? s.value.slice(0, -1) : s.value;
      return { ...s, value: filled + after, caret: filled.length + (both ? 1 : 0) };
    });
}

/** Where the caret goes once `sug` is picked and the box wrote it as `written` (shorter, for a chat's chip): before the same words after it. */
export const caretAfter = (sug: Suggestion, written: string): number => written.length - (sug.value.length - (sug.caret ?? sug.value.length));

export interface SuggestContext {
  readonly peers: readonly PeerInfo[];
  readonly selfId: string;
  readonly dirCache?: Readonly<Record<string, readonly FsEntry[]>>;
  /** Lists folders on this computer for "/project add <path>" (entries' size = 1 marks a git project). */
  readonly listLocalDirs?: (dir: string) => readonly FsEntry[];
  /** "@workspace" targets, offered in the main chat. */
  readonly workspaces?: ReadonlyArray<{ readonly label: string; readonly hint: string }>;
  /** Friends on the Beluga network: "@mia" anywhere in a message asks your Claude to reach mia's Claude. */
  readonly friends?: ReadonlyArray<{ readonly name: string; readonly online: boolean }>;
  /** Your projects ("@bob-api"). */
  readonly projects?: ReadonlyArray<{ readonly name: string }>;
  /** A folder's entries in this conversation's worktree ("@src/auth.ts"); undefined while not loaded. */
  readonly entries?: (dir: string) => readonly FsEntry[] | undefined;
  /** Every file of that worktree, so a name finds it in any folder; undefined while not loaded. `truncated`: there are more. */
  readonly files?: { readonly files: readonly string[]; readonly truncated: boolean } | undefined;
  /** Tasks on the board ("@BLG-24", "@24", "@login"); those marked `elsewhere` are another project's. */
  readonly tasks?: readonly TaskMention[];
  /** Chats it can name ("@login" → "@Fix the login (chat: <ref>)"); left out where it can't name any. */
  readonly chats?: ReadonlyArray<{ readonly title: string; readonly ref: string; readonly hint: string }>;
  /** Claude's skills and custom commands in this conversation ("/frontend-design"). */
  readonly skills?: readonly ClaudeSkill[];
  /** How this conversation's agent takes them (its runtime's `skills` capability): 'mapped' (Codex) says what doesn't carry over. */
  readonly skillsOn?: 'native' | 'mapped';
  /** Beluga's commands this conversation's agent doesn't have (shared/runtime-fallbacks.ts: /btw on Codex), left out of the list. */
  readonly without?: readonly string[];
  /** The room's agent tags ("@codex", "@bob:codex"; shared/agent-tags.ts roomAgentTags), in the room only (BLG-520). */
  readonly agentTags?: readonly AgentTag[];
  /**
   * What "@claude" does here, when it says more than "ask your agent": in a friend's worktree, yours
   * reading theirs from afar, or yours in your copy. `owner`: that friend's agent there, offered
   * right under it ("@claude:<owner>") with its own words, instead of where friends' agents go.
   */
  readonly claudeHere?: { readonly hint: string; readonly owner?: { readonly name: string; readonly hint: string } };
  /** The factories you're in and your computers ("@lucebox"; shared/place-mentions.ts placeTags). */
  readonly places?: readonly PlaceTag[];
  /** Keys kept for this chat (BLG-965): first after "@", as `$NAME` (the agent reads it from its environment). */
  readonly keys?: readonly string[];
}

/** How a friend is written in a message: "@mia" ("@Mia Chen" → "@MiaChen", "@Zoë" stays). */
export const friendMention = (name: string): string => `@${name.replace(/[^\p{L}\p{N}_.-]+/gu, '')}`;

/**
 * The "@…" being typed at the end of the box, without the @ (undefined: not typing a mention). Any
 * other mark counts inside a word ("@don't", "@Q&A"), never after it: "@mia?" is a finished name.
 */
export const typedMention = (buffer: string): string | undefined => /(?:^|\s)@((?:[\p{L}\p{M}\p{N}_.:/+-]|[^\s@\p{L}\p{M}\p{N}_.:/+-](?=[\p{L}\p{N}]))*)$/u.exec(buffer)?.[1];

/** The words after an "@" once there's a space or the like in them: maybe a chat's name ("@Fix the lo"). Undefined for a plain "@…". */
const typedChatName = (buffer: string): string | undefined => (typedMention(buffer) === undefined ? /(?:^|\s)@([\p{L}\p{N}][^\n@]{0,79})$/u.exec(buffer)?.[1] : undefined);

/** Whether an "@…" is being typed at the end of the box, a chat's name with spaces included. */
export const typingMention = (buffer: string): boolean => typedMention(buffer) !== undefined || typedChatName(buffer) !== undefined;

/** The worktree folder a typed "@src/au" lists ('' for the top), if it's a path at all. */
export function mentionDir(buffer: string): string | undefined {
  const token = typedMention(buffer);
  if (token === undefined || token.startsWith('/') || token.includes('..') || token.includes(':')) return undefined;
  const slash = token.lastIndexOf('/');
  return slash < 0 ? '' : token.slice(0, slash);
}

/** Folders and files of the worktree for "@src/au" (only once something is typed). */
function pathMentions(token: string, before: string, ctx: SuggestContext): Section<Suggestion> {
  const dir = mentionDir(`@${token}`);
  if (dir === undefined || !ctx.entries || !token) return section([], (e: Suggestion) => e);
  const partial = token.slice(dir ? dir.length + 1 : 0);
  const prefix = dir ? `${dir}/` : '';
  // The whole list leaves out what git ignores; a folder's own listing doesn't.
  const here = ctx.files && !ctx.files.truncated ? listed(ctx.files.files, prefix) : (ctx.entries(dir) ?? []).filter((e) => !e.name.startsWith('.'));
  const near = section(offered(partial, here, (e) => [e.name]).slice(0, 40), (e): Suggestion => {
    const label = `@${prefix}${e.name}${e.dir ? '/' : ''}`;
    return { label, hint: e.dir ? 'folder' : 'file', value: `${before}${label}${e.dir ? '' : ' '}`, enter: 'complete', kind: e.dir ? 'folder' : 'file' };
  });
  if (dir || !ctx.files) return near;
  const found = rankFiles(token, readyFiles(ctx.files.files).deep)
    .slice(0, MAX_FOUND_FILES)
    // Some file starts with nearly any word: that alone never puts files above people, tasks and chats.
    .map((m) => ({ ...m, tier: m.tier === 0 ? m.tier : (Math.max(m.tier, 2) as Tier) }));
  const deep = section(found, (p): Suggestion => ({ label: `@${nameOf(p)}`, hint: p.slice(0, p.lastIndexOf('/')), value: `${before}@${p} `, enter: 'complete', kind: 'file' }));
  return { tier: Math.min(near.tier, deep.tier) as Tier, rows: bestFirst([near, deep]) };
}
/** How many files of other folders the "@" list offers at once. */
const MAX_FOUND_FILES = 12;

type Listed = ReadonlyArray<{ readonly name: string; readonly dir: boolean }>;
/** What a list of files is searched by, made once for each list: the files of other folders, and each folder opened so far. */
const ready = new WeakMap<readonly string[], { readonly deep: FileIndex; readonly folders: Map<string, Listed> }>();
function readyFiles(files: readonly string[]): { readonly deep: FileIndex; readonly folders: Map<string, Listed> } {
  let made = ready.get(files);
  if (!made) ready.set(files, (made = { deep: indexFiles(files.filter((p) => p.includes('/'))), folders: new Map() }));
  return made;
}
function listed(files: readonly string[], prefix: string): Listed {
  const { folders } = readyFiles(files);
  const rows = folders.get(prefix) ?? inFolder(files, prefix);
  folders.set(prefix, rows);
  return rows;
}

/** The folders, then the files, right inside a folder ("src/", or "" for the top). */
function inFolder(files: readonly string[], prefix: string): Listed {
  const dirs = new Set<string>();
  const names: string[] = [];
  for (const f of files) {
    if (!f.startsWith(prefix)) continue;
    const slash = f.indexOf('/', prefix.length);
    if (slash < 0) names.push(f.slice(prefix.length));
    else dirs.add(f.slice(prefix.length, slash));
  }
  return [...[...dirs].map((name) => ({ name, dir: true })), ...names.map((name) => ({ name, dir: false }))];
}

/** What matches, best first; all of them, as given, while nothing is typed. */
const offered = <T>(typed: string, items: readonly T[], textsOf: (item: T) => readonly string[]): Match<T>[] => (typed ? rank(typed, items, textsOf) : items.map((item) => ({ item, tier: 1 })));

/** The folder being typed after "/project add" (or folder): "~/Proj" → "~/". */
function splitTyped(typed: string): { dir: string; partial: string } {
  const raw = typed || '~/';
  const slash = raw.lastIndexOf('/');
  return { dir: (slash >= 0 ? raw.slice(0, slash + 1) : '') || './', partial: (slash >= 0 ? raw.slice(slash + 1) : raw).toLowerCase() };
}

/** Which folder on this computer to list for what's typed (undefined: not typing a project path). */
export function localDirOf(buffer: string): string | undefined {
  const m = /^\/project (add|folder) (.*)$/i.exec(buffer);
  return m ? splitTyped(m[2] ?? '').dir : undefined;
}

/** Folder completion for adding projects: "~/Proj" → "~/Projects/". */
function localPathSuggestions(sub: string, typed: string, ctx: SuggestContext): Suggestion[] {
  if (!ctx.listLocalDirs) return [];
  const { dir: listed, partial } = splitTyped(typed);
  const dir = listed === './' && !typed.includes('/') ? '' : listed;
  return ctx
    .listLocalDirs(listed)
    .filter((e) => e.dir && !e.name.startsWith('.') && e.name.toLowerCase().startsWith(partial))
    .map((e) => ({
      label: `${e.name}/`,
      hint: e.size === 1 ? 'git project · Enter adds it' : 'folder',
      value: `/project ${sub} ${dir}${e.name}${e.size === 1 && sub === 'add' ? '' : '/'}`,
      enter: e.size === 1 && sub === 'add' ? ('submit' as const) : ('complete' as const),
      kind: 'folder' as const,
    }));
}

const MAX = 300;
const MAX_CHAT_SUGGESTIONS = 6;
/** How many suggestions are visible at once; the list scrolls to follow the highlight. */
export const VISIBLE_SUGGESTIONS = 7;

/** The slice of suggestions to draw so the highlighted one is always in view. */
export function suggestionWindow(total: number, selected: number): { start: number; end: number; above: number; below: number; rows: number } {
  const visible = Math.min(total, VISIBLE_SUGGESTIONS);
  const start = Math.max(0, Math.min(selected - Math.floor(visible / 2), total - visible));
  const end = start + visible;
  const above = start;
  const below = total - end;
  return { start, end, above, below, rows: visible + (total > VISIBLE_SUGGESTIONS ? 1 : 0) };
}
const PEER_COMMANDS = new Set(['follow', 'trust', 'untrust']);
const OPEN_SPEC = /^\/(?:open|e|get) ([\w.-]+):([\w.-]+)\/(.*)$/;

const BELUGA_COMMANDS = new Set(COMMANDS.map((c) => c.name));

/**
 * Beluga's commands, then Claude's skills and custom commands. A skill matches from the start of
 * its name or of any part of it ("/mig" finds "supabase:migrate"); one that shares a Beluga
 * command's name is sent as "//name" (straight to Claude).
 */
function commandSuggestions(buffer: string, ctx: SuggestContext): Suggestion[] {
  const typed = buffer.slice(1).toLowerCase();
  const ours = COMMANDS.filter((c) => c.name.startsWith(typed) && !ctx.without?.includes(c.name)).map((c) => ({
    label: `/${c.name}${c.args ? ` ${c.args}` : ''}`,
    hint: c.desc,
    value: `/${c.name}${c.args ? ' ' : ''}`,
    enter: 'complete' as const,
    kind: 'command' as const,
  }));
  const parts = (name: string): string[] => name.toLowerCase().split(/[:_-]/);
  const skills = (ctx.skills ?? [])
    .filter((k) => k.name.toLowerCase().startsWith(typed) || parts(k.name).some((p) => p.startsWith(typed)))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(typed)) - Number(!b.name.toLowerCase().startsWith(typed)))
    .map((k) => ({
      label: `/${k.name}${k.args ? ` ${k.args}` : ''}`,
      hint: [k.description || (k.kind === 'skill' ? 'skill' : 'command'), ctx.skillsOn === 'mapped' ? k.onCodex : undefined].filter(Boolean).join(' · '),
      value: `${BELUGA_COMMANDS.has(k.name.toLowerCase()) ? '//' : '/'}${k.name} `,
      enter: 'complete' as const,
      kind: 'skill' as const,
    }));
  return [...ours, ...skills];
}

/** The folder whose contents should be suggested for the current `/open` buffer. */
export function openTarget(buffer: string, peers: readonly PeerInfo[]): Location | undefined {
  const m = OPEN_SPEC.exec(buffer);
  if (!m) return undefined;
  const peer = peers.find((p) => p.name.toLowerCase() === m[1]?.toLowerCase());
  if (!peer || !peer.shares.some((s) => s.name === m[2])) return undefined;
  const rest = m[3] ?? '';
  return { owner: peer.peerId, share: m[2] as string, path: rest.includes('/') ? rest.slice(0, rest.lastIndexOf('/')) : '' };
}

function openSuggestions(partial: string, ctx: SuggestContext): Suggestion[] {
  const target = openTarget(`/open ${partial}`, ctx.peers);
  if (!target) {
    return ctx.peers
      .flatMap((p) => p.shares.map((s) => `${p.name}:${s.name}/`))
      .filter((spec) => spec.toLowerCase().startsWith(partial.toLowerCase()))
      .map((spec) => ({ label: spec, hint: 'shared folder', value: `/open ${spec}`, enter: 'complete' as const, kind: 'folder' as const }));
  }
  const entries = ctx.dirCache?.[`${target.owner}:${target.share}/${target.path}`] ?? [];
  const typed = partial.slice(partial.lastIndexOf('/') + 1).toLowerCase();
  const prefix = partial.slice(0, partial.lastIndexOf('/') + 1);
  return entries
    .filter((e) => e.name.toLowerCase().startsWith(typed))
    .map((e) => ({
      label: `${e.name}${e.dir ? '/' : ''}`,
      hint: e.dir ? 'folder' : 'file',
      value: `/open ${prefix}${e.name}${e.dir ? '/' : ''}`,
      enter: e.dir ? ('complete' as const) : ('submit' as const),
      kind: e.dir ? ('folder' as const) : ('file' as const),
    }));
}

function argumentSuggestions(cmd: string, partial: string, ctx: SuggestContext): Suggestion[] {
  const lower = partial.toLowerCase();
  if (PEER_COMMANDS.has(cmd)) {
    return ctx.peers
      .filter((p) => p.peerId !== ctx.selfId && p.name.toLowerCase().startsWith(lower))
      .map((p) => ({ label: p.name, hint: p.agent ? `has ${agentName(defaultAgentOf(p))} on` : '', value: `/${cmd} ${p.name}`, enter: 'submit' as const, kind: 'person' as const }));
  }
  // "/invite @ata": your friends by name, to add to the chat, project or worktree you're in (BLG-203).
  if (cmd === 'invite') {
    const typed = lower.replace(/^@/, '');
    return (ctx.friends ?? [])
      .filter((f) => friendMention(f.name).length > 1 && friendMention(f.name).slice(1).toLowerCase().startsWith(typed))
      .map((f) => ({ label: friendMention(f.name), hint: `add ${f.name} here`, value: `/invite ${friendMention(f.name)}`, enter: 'submit' as const }));
  }
  if (cmd === 'open' || cmd === 'e' || cmd === 'get') return openSuggestions(partial, ctx).map((s) => ({ ...s, value: s.value.replace(/^\/open /, `/${cmd} `) }));
  if (cmd === 'policy') {
    const opts = { ask: 'approve each request', auto: 'run without asking', deny: 'refuse all requests' } as const;
    return (Object.keys(opts) as Array<keyof typeof opts>)
      .filter((k) => k.startsWith(lower))
      .map((k) => ({ label: k, hint: opts[k], value: `/policy ${k}`, enter: 'submit' as const, kind: 'option' as const }));
  }
  return [];
}

function mentionSuggestions(buffer: string, ctx: SuggestContext): Suggestion[] {
  const typed = typedMention(buffer);
  if (typed === undefined) return [];
  const before = buffer.slice(0, buffer.length - typed.length - 1);
  // Inside a folder: only what's in it ("@src/" → "@src/auth.ts").
  if (typed.includes('/')) return [...pathMentions(typed, before, ctx).rows];
  // In a friend's worktree their agent comes right under yours, with its own words (not again below).
  const owner = ctx.claudeHere?.owner;
  const notOwner = (name: string): boolean => owner === undefined || name.toLowerCase() !== owner.name.toLowerCase();
  // `name`: a person's name in full, matched too.
  const options: Array<{ label: string; hint: string; kind: SuggestionKind; name?: string; mark?: AgentMark }> = [
    { label: '@claude', hint: ctx.claudeHere?.hint ?? 'ask your agent', kind: 'claude' },
    ...(owner && friendMention(owner.name).length > 1 ? [{ label: `@claude:${friendMention(owner.name).slice(1)}`, hint: owner.hint, kind: 'claude' as const }] : []),
    // Each agent by name, with its mark (BLG-520): yours ("@codex"), then each person's ("@bob:codex").
    ...(ctx.agentTags ?? []).map((t) => ({ label: t.tag, hint: t.hint, kind: 'claude' as const, mark: t.mark })),
    ...ctx.peers
      .filter((p) => p.agent && p.peerId !== ctx.selfId && notOwner(p.name))
      .map((p) => ({ label: `@claude:${p.name}`, hint: `ask ${agentLabel(defaultAgentOf(p), p.name, false)} (on their machine)`, kind: 'claude' as const })),
    ...(ctx.peers.length > 1 ? [{ label: '@claudes', hint: 'ask every agent in the room', kind: 'claude' as const }] : []),
    // Each friend twice: their Claude ("@claude:ata", asked on their Mac) and the person ("@ata", only named: nobody messages them).
    ...(ctx.friends ?? [])
      .filter((f) => friendMention(f.name).length > 1 && notOwner(f.name) && !ctx.peers.some((p) => p.agent && p.peerId !== ctx.selfId && p.name.toLowerCase() === f.name.toLowerCase()))
      .map((f) => ({ label: `@claude:${friendMention(f.name).slice(1)}`, hint: `ask ${f.name}'s agent, on their computer${f.online ? '' : ' (offline: it goes when they’re back)'}`, kind: 'claude' as const })),
    ...(ctx.friends ?? [])
      .filter((f) => friendMention(f.name).length > 1)
      .map((f) => ({ label: friendMention(f.name), hint: `${f.name}, the person: only named, not messaged`, kind: 'person' as const, name: f.name })),
    ...(ctx.projects ?? []).map((p) => ({ label: `@${p.name}`, hint: 'a project', kind: 'project' as const })),
    // Only at the start: "@add-auth …" sends the whole message to that workspace's Claude.
    ...(before.trim() ? [] : (ctx.workspaces ?? []).map((w) => ({ ...w, kind: 'workspace' as const }))),
  ];
  // The very name included ("@mia" completes to itself, so Return never picks a neighbour), tasks' keys too.
  const named = section(offered(typed, options, (o) => [o.label.slice(1), ...(o.name ? [o.name] : [])]), ({ name: _name, ...o }): Suggestion => ({ ...o, value: `${before}${o.label} `, enter: 'complete' }));
  const seen = new Set(named.rows.map((o) => o.label.toLowerCase()));
  const asTask = (t: TaskMention): Suggestion => ({ label: `@${t.key}`, hint: t.title, value: `${before}@${t.key} `, enter: 'complete', task: t, kind: 'task' });
  const all = (ctx.tasks ?? []).filter((t) => !seen.has(`@${t.key}`.toLowerCase()));
  const tasks = section(matchTasks(typed, all.filter((t) => !t.elsewhere), MAX_TASK_SUGGESTIONS), asTask);
  // Other projects' tasks: only on a close match, and last, under their own heading.
  const elsewhere = matchTasks(typed, all.filter((t) => t.elsewhere), MAX_ELSEWHERE_SUGGESTIONS, { strict: true }).map((m) => asTask(m.item));
  const files = pathMentions(typed, before, ctx);
  const paths = { ...files, rows: files.rows.filter((o) => !seen.has(o.value.slice(before.length).trimEnd().toLowerCase())) };
  return [...bestFirst([keyMentions(typed, before, ctx), named, placeMentions(typed, before, ctx.places), tasks, chatMentions(typed, before, ctx.chats), paths]), ...elsewhere];
}

/** The places a typed "@…" may mean: by the tag or the name ("@mini" finds Mac mini). */
function placeMentions(typed: string, before: string, places: SuggestContext['places']): Section<Suggestion> {
  return section(offered(typed, places ?? [], ({ tag, place }) => [tag, tag.slice(tag.indexOf(':') + 1), place.name]), ({ tag, place }) => ({ label: `@${tag}`, hint: `${place.kind === 'factory' ? 'Factory' : 'Computer'} · ${place.online ? 'online' : 'offline'}`, value: `${before}@${tag} `, enter: 'complete', kind: 'place', place }));
}

/** This chat's keys a typed "@…" may mean (a lone @ lists them all, "@open" finds OPENAI_API_KEY): first, as you're likely to want one. */
function keyMentions(typed: string, before: string, ctx: SuggestContext): Section<Suggestion> {
  return section(offered(typed, ctx.keys ?? [], (k) => [k]).slice(0, MAX_KEY_SUGGESTIONS), (k) => ({ label: `$${k}`, hint: 'a key kept for this chat: its name goes, never the key', value: `${before}$${k} `, enter: 'complete', kind: 'key' }));
}
const MAX_KEY_SUGGESTIONS = 4;

/**
 * The chats a typed "@…" may mean, best first (as tasks: a word of the title, nothing for a lone @).
 * Also a friends' conversation's box (network/chat-model.ts).
 */
export function chatMentions(typed: string, before: string, chats: SuggestContext['chats']): Section<Suggestion> {
  const named = (chats ?? []).flatMap((c) => {
    const ref = parseChatRef(c.ref);
    return ref ? [{ ...c, words: chatMention(c.title, ref) }] : [];
  });
  return section(rankTitles(typed, named, (c) => c.title).slice(0, MAX_CHAT_SUGGESTIONS), (c) => ({ label: `@${c.title}`, hint: c.hint, value: `${before}${c.words} `, enter: 'complete', kind: 'chat' }));
}

/**
 * Only people, for a box that names who it's about (New Task): "@mi" offers "@MiaChen". No
 * commands, no Claudes, no projects; each person once, in the order given (the team first).
 */
export function peopleSuggestions(buffer: string, people: ReadonlyArray<{ readonly name: string; readonly hint: string }>): Suggestion[] {
  const typed = typedMention(buffer);
  if (typed === undefined || typed.includes('/') || typed.includes(':')) return [];
  const token = `@${typed}`.toLowerCase();
  const before = buffer.slice(0, buffer.length - token.length);
  const seen = new Set<string>();
  const others = people
    .map((p) => ({ label: friendMention(p.name), hint: p.hint, name: p.name }))
    .filter((p) => {
      const handle = p.label.toLowerCase();
      if (p.label.length < 2 || seen.has(handle) || handle === token) return false;
      seen.add(handle);
      return true;
    });
  // "@chen" finds Mia Chen too.
  return offered(typed, others, (p) => [p.label.slice(1), p.name])
    .map(({ item: p }) => ({ label: p.label, hint: p.hint, value: `${before}${p.label} `, enter: 'complete' as const, kind: 'person' as const }))
    .slice(0, MAX);
}

/**
 * The chats an "@…" with spaces in it may mean ("@Fix the lo" → "Fix the login"): only those whose
 * title has these very words in a row, as the rest of a message is typed after an "@" too. Nothing
 * right after a whole name (`names`, without the @): "@mia " is done, so Return sends.
 */
export function spacedChatMentions(buffer: string, chats: SuggestContext['chats'], names: () => readonly string[]): Suggestion[] {
  const typed = typedChatName(buffer);
  if (typed === undefined || !chats?.length) return [];
  const flat = (s: string): string => plain(s).toLowerCase().replace(/[-_.\s]+/g, ' ');
  const words = flat(typed);
  const before = buffer.slice(0, buffer.length - typed.length - 1);
  const found = chats.flatMap((c) => {
    const title = flat(c.title);
    const at = [...title.matchAll(/[\p{L}\p{N}]+/gu)].find((w) => title.startsWith(words, w.index))?.index;
    const ref = parseChatRef(c.ref);
    const mention = ref && chatMention(c.title, ref);
    return at === undefined || !mention ? [] : [{ at, row: { label: `@${c.title}`, hint: c.hint, value: `${before}${mention} `, enter: 'complete' as const, kind: 'chat' as const } }];
  });
  const word = typed.trimEnd().toLowerCase();
  if (!found.length || (word !== typed.toLowerCase() && names().some((n) => n.toLowerCase() === word))) return [];
  // Titles that start with the words first.
  return found
    .sort((a, b) => Number(a.at > 0) - Number(b.at > 0))
    .slice(0, MAX_CHAT_SUGGESTIONS)
    .map((f) => f.row);
}

/** Every one-word name an "@" can fill in here, without the @. */
const namesOf = (ctx: SuggestContext): string[] => [
  'claude',
  'claudes',
  ...ctx.peers.flatMap((p) => [p.name, `claude:${p.name}`]),
  ...(ctx.agentTags ?? []).map((t) => t.tag.slice(1)),
  ...(ctx.friends ?? []).map((f) => friendMention(f.name).slice(1)),
  ...(ctx.projects ?? []).map((p) => p.name),
  ...(ctx.workspaces ?? []).map((w) => w.label.slice(1)),
  ...(ctx.places ?? []).map((p) => p.tag),
  ...(ctx.tasks ?? []).map((t) => t.key),
  ...(ctx.entries?.('') ?? []).map((e) => e.name),
];

/** Autocomplete for the composer: /commands, their arguments (incl. file paths), and @mentions. */
export function suggest(buffer: string, ctx: SuggestContext): Suggestion[] {
  if (buffer.startsWith('/') && !buffer.startsWith('//')) {
    const space = buffer.indexOf(' ');
    if (space === -1) return commandSuggestions(buffer, ctx).slice(0, MAX);
    const cmd = buffer.slice(1, space).toLowerCase();
    const rest = buffer.slice(space + 1);
    const project = /^(add|folder) (.*)$/.exec(rest);
    if (cmd === 'project' && project) return localPathSuggestions(project[1] ?? 'add', project[2] ?? '', ctx);
    if (cmd === 'project') {
      return [
        { label: 'add <path>', hint: 'add one git project', value: '/project add ~/', enter: 'complete' as const },
        { label: 'folder <path>', hint: 'watch a folder of projects', value: '/project folder ~/', enter: 'complete' as const },
      ].filter((s) => s.label.startsWith(rest));
    }
    if (rest.includes(' ')) return [];
    return argumentSuggestions(cmd, rest, ctx).slice(0, MAX);
  }
  return [...mentionSuggestions(buffer, ctx), ...spacedChatMentions(buffer, ctx.chats, () => namesOf(ctx))].slice(0, MAX);
}
