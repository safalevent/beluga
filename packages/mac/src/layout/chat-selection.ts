import type { ChatCategory } from '../../../../src/core/triage/model.js';

export interface ChatSelection {
  readonly anchor?: string;
  readonly ids: readonly string[];
}

export interface ChatRow {
  readonly id: string;
  readonly folded?: boolean;
}

export interface BatchChat {
  readonly id: string;
  readonly name: string;
}

export interface ChatBatchResult {
  readonly succeeded: readonly string[];
  readonly failed: ReadonlyArray<BatchChat & { readonly reason: string }>;
}

export const emptyChatSelection: ChatSelection = { ids: [] };

/** Actions that apply independently to many chats and worktrees. Each asks once for the whole batch. */
export const chatBulkActions = [
  { id: 'archive', label: 'Archive', done: 'Archived', icon: 'archive' },
  { id: 'delete', label: 'Delete', done: 'Deleted', icon: 'x' },
] as const;

export type BulkActionId = (typeof chatBulkActions)[number]['id'];

/** How many of each kind are picked: the sidebar picks chats and worktrees together. */
export interface PickedKinds {
  readonly chats: number;
  readonly worktrees: number;
}

/** What the confirmation says an archive or a delete does to the picked chats and worktrees. */
export function bulkMessage(action: BulkActionId, kinds: PickedKinds): string {
  const parts: string[] = [];
  if (action === 'archive') {
    if (kinds.chats) parts.push(`${kinds.chats === 1 ? 'The chat’s conversation stays' : 'The chats’ conversations stay'} in Archived.`);
    if (kinds.worktrees) parts.push(`${kinds.worktrees === 1 ? 'The worktree keeps' : 'The worktrees keep'} your uncommitted work, branches and conversations. Restore ${kinds.worktrees === 1 ? 'it' : 'them'} from Worktrees › Archived.`);
    return parts.join(' ');
  }
  if (kinds.chats) parts.push(`${kinds.chats === 1 ? 'The chat goes' : 'The chats go'} with ${kinds.chats === 1 ? 'its conversation' : 'their conversations'}.`);
  if (kinds.worktrees) parts.push(`${kinds.worktrees === 1 ? 'The worktree goes' : 'The worktrees go'} with ${kinds.worktrees === 1 ? 'its folder, the branch Beluga made and its conversation' : 'their folders, the branches Beluga made and their conversations'}.`);
  return [...parts, 'You can’t undo this.'].join(' ');
}

/**
 * "3 chats", "2 worktrees", or "1 chat and 2 worktrees" for the bar; `title` for menus: "3 Chats",
 * "2 Worktrees", and "3 Items" for a mix, so a menu line stays short.
 */
export function pickedWords(kinds: PickedKinds, title = false): string {
  const { chats, worktrees } = kinds;
  if (title) {
    if (!worktrees) return chatCount(chats, 'Chat');
    if (!chats) return chatCount(worktrees, 'Worktree');
    return chatCount(chats + worktrees, 'Item');
  }
  if (!worktrees) return chatCount(chats);
  if (!chats) return chatCount(worktrees, 'worktree');
  return `${chatCount(chats)} and ${chatCount(worktrees, 'worktree')}`;
}

/** A picked chat's place in the categories, and why Settle refuses it (a hand is up). */
export interface PickedTriage {
  readonly channel: string;
  readonly category: ChatCategory;
  readonly refusal?: string;
}

/** The channels each triage action of the picked chats goes to: an empty list hides the action. */
export interface BulkTriage {
  readonly later: readonly string[];
  readonly showAgain: readonly string[];
  readonly settle: readonly string[];
  readonly unsettle: readonly string[];
}

/** One chat's triage menu, for many: each action goes to the chats it applies to. With the categories off, only Remind Me Later and Show Again Now. */
export function bulkTriage(picked: readonly PickedTriage[], categories: boolean): BulkTriage {
  const where = (test: (p: PickedTriage) => boolean): string[] => picked.filter(test).map((p) => p.channel);
  return {
    later: where((p) => p.category !== 'snoozed'),
    showAgain: where((p) => p.category === 'snoozed'),
    settle: categories ? where((p) => p.category !== 'settled' && !p.refusal) : [],
    unsettle: categories ? where((p) => p.category === 'settled') : [],
  };
}

/** "1 chat", "3 chats"; `word` "Chat" for menu titles. */
export const chatCount = (n: number, word = 'chat'): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const selectionOf = (anchor: string | undefined, ids: readonly string[]): ChatSelection => (anchor === undefined ? { ids } : { anchor, ids });

/** A plain click opens a row; Shift+click picks a range from the anchor; Cmd+click picks or drops one row. */
export type ClickHow = 'open' | 'range' | 'toggle';

/** The click's modifiers, as Finder reads them: Cmd (or Ctrl off the Mac) before Shift. */
export const clickHow = (event: { readonly shiftKey: boolean; readonly metaKey?: boolean; readonly ctrlKey?: boolean }): ClickHow =>
  event.metaKey || event.ctrlKey ? 'toggle' : event.shiftKey ? 'range' : 'open';

/** Only Shift+click and Cmd+click make a selection. The anchor stays at the last plain click or Cmd+click. */
export function clickChat(selection: ChatSelection, visible: readonly string[], id: string, how: ClickHow): ChatSelection {
  if (!visible.includes(id)) return emptyChatSelection;
  // The same empty list each time, so a plain click doesn't draw every row again.
  if (how === 'open') return { anchor: id, ids: emptyChatSelection.ids };
  if (how === 'toggle') {
    const picked = selection.ids.includes(id) ? selection.ids.filter((x) => x !== id) : [...selection.ids, id];
    // In screen order, as a range is.
    return { anchor: id, ids: [...new Set(visible)].filter((x) => picked.includes(x)) };
  }
  // A chat can have two rows (its category, and its project): the range is the shortest between a row of each, never all that lies between two lists.
  const rowsOf = (chat: string | undefined): number[] => visible.flatMap((x, at) => (x === chat ? [at] : []));
  const ranges = rowsOf(selection.anchor).flatMap((a) => rowsOf(id).map((b) => [Math.min(a, b), Math.max(a, b)] as const));
  if (!ranges.length) return { anchor: id, ids: [id] };
  const [from, to] = ranges.reduce((best, r) => (r[1] - r[0] < best[1] - best[0] ? r : best));
  return selectionOf(selection.anchor, [...new Set(visible.slice(from, to + 1))]);
}

/** A click elsewhere or Escape: no chats selected, but the next Shift+click still starts from the last clicked chat. */
export function clearChatSelection(selection: ChatSelection): ChatSelection {
  return selection.ids.length ? selectionOf(selection.anchor, emptyChatSelection.ids) : selection;
}

export interface RowBox {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
}

export interface ChatJoin {
  readonly up: boolean;
  readonly down: boolean;
}

/** Selected rows that touch on screen read as one box: which sides of each row the box goes on past. */
export function chatJoins(selected: readonly RowBox[]): ReadonlyMap<string, ChatJoin> {
  const touches = (above: RowBox, below: RowBox): boolean => above !== below && Math.abs(above.bottom - below.top) <= 1;
  return new Map(selected.map((box) => [box.id, { up: selected.some((other) => touches(other, box)), down: selected.some((other) => touches(box, other)) }]));
}

/** The row's `data-chat-join`: "up", "down", "up down", or nothing. */
export const joinValue = (join: ChatJoin | undefined): string => [join?.up && 'up', join?.down && 'down'].filter(Boolean).join(' ');

/** The chats' rows in screen order: one drawn twice (its category, and its project) is here twice. */
export function visibleChatIds(rows: readonly ChatRow[]): string[] {
  return rows.filter((row) => !row.folded).map((row) => row.id);
}

export function retainVisibleChats(selection: ChatSelection, visible: readonly string[]): ChatSelection {
  const ids = selection.ids.filter((id) => visible.includes(id));
  const anchor = selection.anchor !== undefined && visible.includes(selection.anchor) ? selection.anchor : undefined;
  if (ids.length === selection.ids.length && anchor === selection.anchor) return selection;
  return selectionOf(anchor, ids);
}

/** Attempt every chat, including after a rejection or an unsuccessful API result. */
export async function runChatBatch<T extends BatchChat>(chats: readonly T[], apply: (chat: T) => Promise<boolean>): Promise<ChatBatchResult> {
  const succeeded: string[] = [];
  const failed: Array<BatchChat & { readonly reason: string }> = [];
  for (const chat of chats) {
    try {
      if (await apply(chat)) succeeded.push(chat.id);
      else failed.push({ id: chat.id, name: chat.name, reason: 'The action did not complete.' });
    } catch (error) {
      failed.push({ id: chat.id, name: chat.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { succeeded, failed };
}

export interface ChatSelectionState {
  readonly selection: ChatSelection;
  readonly busy: boolean;
}

export interface ChatSelectionStore {
  readonly get: () => ChatSelectionState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly click: (visible: readonly string[], id: string, how: ClickHow) => void;
  readonly clear: () => void;
  readonly retain: (visible: readonly string[]) => void;
  /** → how it went; undefined when another batch is still running. */
  readonly run: <T extends BatchChat>(chats: readonly T[], apply: (chat: T) => Promise<boolean>) => Promise<ChatBatchResult | undefined>;
}

/** The sidebar's selection and its batch, outside React. */
export function chatSelectionStore(): ChatSelectionStore {
  let state: ChatSelectionState = { selection: emptyChatSelection, busy: false };
  const listeners = new Set<() => void>();
  const set = (next: ChatSelectionState): void => {
    if (next.selection === state.selection && next.busy === state.busy) return;
    state = next;
    for (const listener of listeners) listener();
  };
  // While a batch runs, its chats stay the selection: only the anchor follows clicks, for the next range.
  const edit = (next: ChatSelection): void => {
    const current = state.selection;
    if (!state.busy) set({ ...state, selection: next });
    else if (next.anchor !== current.anchor) set({ ...state, selection: selectionOf(next.anchor, current.ids) });
  };
  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    click: (visible, id, how) => edit(clickChat(state.selection, visible, id, how)),
    clear: () => edit(clearChatSelection(state.selection)),
    retain: (visible) => set({ ...state, selection: retainVisibleChats(state.selection, visible) }),
    run: async (chats, apply) => {
      if (state.busy) return undefined;
      set({ ...state, busy: true });
      let failed: readonly string[] = state.selection.ids;
      try {
        const result = await runChatBatch(chats, apply);
        failed = result.failed.map((chat) => chat.id);
        return result;
      } finally {
        // The chats that failed stay selected, to look at or try again.
        set({ busy: false, selection: selectionOf(state.selection.anchor, failed) });
      }
    },
  };
}
