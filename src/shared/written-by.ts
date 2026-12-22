/**
 * Who wrote a message in a chat several people type in. On a factory every message is kept under the
 * factory's own id (`from`), so the member who sent it is kept beside it (`by`), set by the factory
 * from the link's certificate, never from what the caller says. Browser-safe and pure.
 */
export interface WrittenBy {
  /** The member's peer id there. */
  readonly id: string;
  readonly name: string;
}

interface Written {
  readonly from: string;
  readonly name: string;
  readonly by?: WrittenBy;
}

/** Who is looking: the id of the computer the chat is on, and on a factory, who you are there. */
export interface ChatViewer {
  readonly selfId: string;
  readonly member?: string | undefined;
  /** The chat is another member's: a message that names no writer (from before it was kept) isn't taken for yours. */
  readonly othersChat?: boolean;
}

export interface Writer extends WrittenBy {
  readonly mine: boolean;
}

export function writerOf(item: Written, viewer: ChatViewer): Writer {
  if (item.by) return { ...item.by, mine: item.by.id === viewer.member };
  return { id: item.from, name: item.name, mine: item.from === viewer.selfId && !viewer.othersChat };
}
