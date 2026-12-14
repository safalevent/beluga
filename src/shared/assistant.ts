/**
 * "Your Mac" (BLG-47): your own Claude that isn't tied to any project or worktree, the same on the
 * phone and the Mac (core/assistant). Since BLG-102 it holds several chats, shown as tabs on the
 * Mac: each its own conversation (channel) and Claude session, deletable for good. Browser-safe:
 * the screens, the phone's views and the daemon all name them by these channels.
 */
import { chatMentionsAsTitles } from './chat-ref.js';
export const ASSISTANT_CHANNEL = 'mac:assistant';

/** Which kind of computer Beluga runs on (its channels keep saying `mac:` everywhere). */
export type ComputerKind = 'mac' | 'windows' | 'linux';

/** A platform as Node or a browser says it ("darwin", "win32", "MacIntel", "Linux x86_64") → its kind. */
export const computerKindOf = (platform: string): ComputerKind => (/win/i.test(platform) && !/darwin/i.test(platform) ? 'windows' : /linux|x11|cros/i.test(platform) ? 'linux' : 'mac');

/**
 * The computer this runs on: the window's in the app, the process's in the daemon.
 * $BELUGA_COMPUTER picks one (the tests are a Mac's wherever they run).
 */
function computerHere(): ComputerKind {
  const set = typeof process !== 'undefined' ? process.env?.BELUGA_COMPUTER : undefined;
  if (set === 'mac' || set === 'windows' || set === 'linux') return set;
  if (typeof window !== 'undefined' && typeof navigator !== 'undefined') return computerKindOf(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`);
  return typeof process !== 'undefined' ? computerKindOf(process.platform) : 'mac';
}

export const COMPUTER: ComputerKind = computerHere();

/** Your own Claude's name for this computer: "Your Mac", "Your Linux", "Your Windows". */
export const assistantTitleFor = (kind: ComputerKind): string => (kind === 'windows' ? 'Your Windows' : kind === 'linux' ? 'Your Linux' : 'Your Mac');
export const ASSISTANT_TITLE = assistantTitleFor(COMPUTER);

/** The computer in a sentence: "this Mac", "this PC", "this Linux" (Beluga is as much at home on each). */
export const thisComputerFor = (kind: ComputerKind): string => `this ${computerWordFor(kind)}`;
export const THIS_COMPUTER = thisComputerFor(COMPUTER);

/** The computer's own word, for "your own Mac" or "the PC" (#526): Mac, PC, Linux. */
export function computerWordFor(kind: ComputerKind): string {
  return kind === 'windows' ? 'PC' : kind === 'linux' ? 'Linux' : 'Mac';
}
export const COMPUTER_WORD = computerWordFor(COMPUTER);

/** Yours in a sentence: "your Mac", "your PC", "your Linux". */
export const YOUR_COMPUTER = `your ${COMPUTER_WORD}`;

/** The computer as against the phone: "the Mac", "the PC", "the Linux". */
export const THE_COMPUTER = `the ${COMPUTER_WORD}`;

/** A phrase at the start of a sentence: "This Mac", "Your PC". */
export const upFirst = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** Where your files are shown (BLG-629): Finder on a Mac, File Explorer on Windows, Files on Linux. */
export const fileManagerFor = (kind: ComputerKind): string => (kind === 'windows' ? 'File Explorer' : kind === 'linux' ? 'Files' : 'Finder');
export const FILE_MANAGER = fileManagerFor(COMPUTER);

/** The first chat: the one conversation there was before BLG-102, keeping its channel `mac:assistant`. */
export const FIRST_CHAT = 'main';

/** A chat's id: short, lowercase letters and digits (it's part of the channel and of a folder's name). */
export const CHAT_ID = /^[a-z0-9]{1,24}$/;

/** A chat's channel: `mac:assistant` for the first, `mac:assistant:<id>` for the others. */
export const assistantChannel = (chat: string): string => (chat === FIRST_CHAT ? ASSISTANT_CHANNEL : `${ASSISTANT_CHANNEL}:${chat}`);

/** The chat a channel is, if it's one of Your Mac's. */
export function assistantChatOf(channel: string | undefined): string | undefined {
  if (channel === ASSISTANT_CHANNEL) return FIRST_CHAT;
  if (!channel?.startsWith(`${ASSISTANT_CHANNEL}:`)) return undefined;
  const id = channel.slice(ASSISTANT_CHANNEL.length + 1);
  return CHAT_ID.test(id) && id !== FIRST_CHAT ? id : undefined;
}

export const isAssistant = (channel: string | undefined): boolean => assistantChatOf(channel) !== undefined;

/** One of Your Mac's chats, as the screens see it. */
export interface AssistantChat {
  readonly id: string;
  readonly channel: string;
  readonly createdAt: number;
  /** Beluga's own (BLG-568: a sentinel's run or ask): found from its run, not a tab of yours (BLG-566), not counted in Open chats. */
  readonly auto?: true;
  /** An Ask chat (BLG-63): a question about past work, answered read-only from your chats. */
  readonly ask?: true;
}

/** Your own chats, the tabs: Beluga's own are shown only while open (Open Chat on a sentinel's run). */
export const tabChats = (a: AssistantChats): readonly AssistantChat[] => a.chats.filter((c) => !c.auto || c.id === a.active);

/** Your Mac's chats, in tab order, and the one open (persisted in ~/.beluga/assistant/chats.json). */
export interface AssistantChats {
  readonly chats: readonly AssistantChat[];
  readonly active: string;
  /**
   * With `yourMacInChats` on: each of your chats that moved into Chats → the plain chat it became
   * (its workspace id; '' for one that had nothing in it). An old channel of one goes there.
   */
  readonly moved?: Readonly<Record<string, string>>;
}

export const NO_ASSISTANT_CHATS: AssistantChats = { chats: [], active: FIRST_CHAT };

/** The channel of the chat open now (the first chat's when there are none yet). */
export const activeAssistantChannel = (a: AssistantChats): string => a.chats.find((c) => c.id === a.active)?.channel ?? a.chats[0]?.channel ?? ASSISTANT_CHANNEL;

/** A chat's tab name: the first line you wrote in it, short; "New chat" until then. A chat it names shows by its title, not its ref. */
export function assistantChatTitle(channel: string, log: ReadonlyArray<{ readonly channel: string; readonly type: string; readonly byAgent?: boolean; readonly text?: string }>, max = 28): string {
  const first = log.find((l) => l.channel === channel && l.type === 'chat' && !l.byAgent && l.text?.trim());
  const line = chatMentionsAsTitles(first?.text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  if (!line) return 'New chat';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** What macChatTarget reads: the proposal's switch, Your Mac's chats, the plain chats and when each last spoke. */
interface TargetSource {
  readonly prefs: { readonly yourMacInChats?: boolean };
  readonly assistant: AssistantChats;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly root: string; readonly workspaces: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly archived?: boolean; readonly pending?: boolean; readonly createdAt: number }> }>;
  readonly log: ReadonlyArray<{ readonly channel: string; readonly ts: number }>;
}

/**
 * Where a message to one of Your Mac's channels goes with `yourMacInChats` on (its chats moved into
 * Chats): a moved chat's plain chat (`ws:<id>`), or `new` for a new plain chat. `newest`: the phone's
 * Ask your Mac, which goes on in the plain chat you used last (a new one when there is none).
 * Undefined: as it is (the proposal is off, it isn't Your Mac's, or it is a chat Your Mac still has,
 * as a sentinel's run's).
 */
export function macChatTarget(state: TargetSource, channel: string, opts: { readonly newest?: boolean } = {}): string | undefined {
  const id = assistantChatOf(channel);
  if (!state.prefs.yourMacInChats || id === undefined || state.assistant.chats.some((c) => c.id === id)) return undefined;
  const plain = state.projects.find((p) => p.id === 'chats' && !p.root)?.workspaces.filter((w) => w.kind === 'chat' && !w.archived && !w.pending) ?? [];
  const moved = state.assistant.moved?.[id];
  if (moved && plain.some((w) => w.id === moved)) return `ws:${moved}`;
  if (!opts.newest || !plain.length) return 'new';
  const last = new Map<string, number>();
  for (const l of state.log) if (l.channel.startsWith('ws:')) last.set(l.channel, Math.max(last.get(l.channel) ?? 0, l.ts));
  const when = (w: (typeof plain)[number]): number => last.get(`ws:${w.id}`) ?? w.createdAt;
  return `ws:${[...plain].sort((a, b) => when(b) - when(a))[0]!.id}`;
}
