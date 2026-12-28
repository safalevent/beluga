import type { LogItem } from '../core/store.js';

/**
 * One request that moves into a worktree is one turn to you, though it runs as two: Beluga ends the
 * run that called work_in_project and starts the next one in the worktree (core/turn-moves.ts). Both
 * screens draw those runs as one card, and Beluga's lines about the move as quiet steps in it.
 * Browser-safe and pure: the log keeps every run and line as it was, so older chats read the same way.
 */

type AgentCard = Extract<LogItem, { type: 'agent' }>;

/** Beluga's words about a move. Written and recognized here only, so the two can't drift apart. */
export const makingLine = (project: string): string => `Making a worktree in ${project}…`;
export const workingLine = (project: string, first: boolean, where: string): string => `${first ? 'Working' : 'Also working'} in ${project} · ${where}`;
export const goesOnLine = (project: string, task: string): string => `Beluga asked the agent to go on in ${project}: ${task}`;
export const movedAnswer = (names: readonly string[]): string => `The work goes on in the ${names.length > 1 ? 'worktrees' : 'worktree'} ${names.map((n) => `“${n}”`).join(' and ')}.`;
/** The id of a line that starts a run (Session.noticeToOwnClaude): this, then the run's request id. */
export const NOTICE_ID = 'notice-';

const MAKING = /^Making a worktree in .+…$/;
const WORKING = /^(?:Working|Also working) in .+ · /;
const GOES_ON = /^Beluga asked the agent to go on in (.+?): /;
const MOVED_ANSWER = /^The work goes on in the worktrees? “/;
const MOVE_STEP = /\b(?:work_in_project|continue_in_worktree)\b/;

/** A line of Beluga's about the move, as a step of the turn. */
export interface MoveNote {
  readonly id: string;
  readonly text: string;
  readonly ts: number;
}

export interface JoinedTurn {
  /** The runs it is made of, oldest first, as the log has them (one: only its lines were taken in). */
  readonly cards: readonly AgentCard[];
  readonly notes: readonly MoveNote[];
}

/** The runs behind a card (itself, when it is just one). */
export const cardsOf = (card: AgentCard): readonly AgentCard[] => card.joined?.cards ?? [card];

const hasMoveStep = (card: AgentCard): boolean => card.steps.some((x) => MOVE_STEP.test(x));
/** It called for the move itself. */
const asksToMove = (card: AgentCard): boolean => hasMoveStep(card) || MOVED_ANSWER.test(card.text);
/** The run was going on at this moment. */
const during = (card: AgentCard, ts: number): boolean => ts >= card.ts && ts <= (card.endTs ?? (card.status === 'done' ? card.ts : Infinity));

/** A turn being put together. */
interface Draft {
  readonly cards: readonly AgentCard[];
  readonly notes: readonly MoveNote[];
  /** Its last run got a worktree (Beluga said so while it ran). */
  readonly moved: boolean;
}

/** What its last run said as it ended, when that was the agent's own words: said on the way now. */
const lastWords = (card: AgentCard): { text: string; ts: number }[] => {
  const text = card.text.trim();
  return !text || text === '(done)' || MOVED_ANSWER.test(text) ? [] : [{ text: card.text, ts: card.endTs ?? card.ts }];
};

function cardFrom({ cards, notes }: Draft): AgentCard {
  const first = cards[0]!;
  const last = cards.at(-1)!;
  if (cards.length === 1) return notes.length ? { ...first, joined: { cards, notes } } : first;
  const remarks = cards.flatMap((c) => [...(c.remarks ?? []), ...(c === last ? [] : lastWords(c))]);
  return {
    ...last,
    // It began, and was asked for, where the first run was; how it stands is the last one's.
    id: first.id,
    ts: first.ts,
    requesterName: first.requesterName,
    ...(first.requester !== undefined ? { requester: first.requester } : {}),
    ...(first.origin ? { origin: first.origin } : {}),
    ...(first.prompt !== undefined ? { prompt: first.prompt } : {}),
    steps: cards.flatMap((c) => c.steps),
    subagents: cards.flatMap((c) => c.subagents),
    ...(remarks.length ? { remarks } : {}),
    joined: { cards, notes },
  };
}

/** Joined cards as last made, by their last run: the same object while what's in them is the same (so a row's memo holds). */
const made = new WeakMap<AgentCard, { readonly draft: Draft; readonly card: AgentCard }>();
const same = <T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean): boolean => a.length === b.length && a.every((x, i) => eq(x, b[i]!));
function cardOnce(draft: Draft): AgentCard {
  const last = draft.cards.at(-1)!;
  const was = made.get(last);
  if (was && same(was.draft.cards, draft.cards, (x, y) => x === y) && same(was.draft.notes, draft.notes, (x, y) => x.id === y.id && x.text === y.text)) return was.card;
  const card = cardFrom(draft);
  made.set(last, { draft, card });
  return card;
}

/**
 * The conversation's items (as sent, in drawn order) with each run Beluga started after a move
 * joined to the one that asked for it, and the move's lines in the turn they are about. Anything a
 * person said or ran in between keeps the runs apart; every other line (a worktree that couldn't be
 * made, questions you answered, a move you made yourself) stays a row of its own.
 */
export function joinMovedTurns(items: readonly LogItem[]): readonly LogItem[] {
  if (!items.some((l) => l.type === 'system' && (MAKING.test(l.text) || WORKING.test(l.text) || GOES_ON.test(l.text)))) return items;
  const started = new Set(items.flatMap((l) => (l.type === 'agent' && l.status !== 'queued' ? [l.requestId] : [])));
  /** Hand-off lines waiting for the run they start. */
  const handOffs = new Map<string, MoveNote>();
  const out: Array<Draft | LogItem> = [];
  /** Moves a run asked for whose hand-off hasn't come yet. */
  let handing = 0;
  /** Where the newest turn is in `out`, and whether anyone spoke since. */
  let at = -1;
  let spoken = false;
  const turn = (): Draft | undefined => (at >= 0 ? (out[at] as Draft) : undefined);
  const note = (n: MoveNote, moved = false): void => {
    const t = turn()!;
    out[at] = { ...t, notes: [...t.notes, n], moved: t.moved || moved };
  };
  for (const l of items) {
    if (l.type === 'system') {
      const now = turn()?.cards.at(-1);
      const n: MoveNote = { id: l.id, text: l.text, ts: l.ts };
      const goesOn = l.id.startsWith(NOTICE_ID) ? GOES_ON.exec(l.text) : null;
      if (goesOn && !handing) {
        // You moved the chat yourself (Work in a Project…): the line is the only place that says your task.
        out.push(l);
      } else if (goesOn) {
        handing--;
        const request = l.id.slice(NOTICE_ID.length);
        const short = { ...n, text: `Went on in ${goesOn[1]}` };
        if (started.has(request)) handOffs.set(request, short);
        else if (now) note(short);
        else out.push(l);
      } else if (now && during(now, l.ts) && MAKING.test(l.text)) {
        // Its own step ("Got a worktree for this change") says it already.
        if (!hasMoveStep(now)) note(n);
      } else if (now && during(now, l.ts) && WORKING.test(l.text)) {
        note(n, asksToMove(now));
        if (asksToMove(now)) handing++;
      }
      else out.push(l);
      continue;
    }
    if (l.type !== 'agent') {
      out.push(l);
      spoken = true;
      continue;
    }
    if (l.status === 'queued') {
      // It waits its turn: what goes on is still the turn before it.
      out.push(l);
      spoken = true;
      continue;
    }
    const handOff = handOffs.get(l.requestId);
    const before = turn();
    const asked = before?.cards.at(-1);
    const joins = handOff && before && asked && !spoken && before.moved && asked.status === 'done' && asked.owner === l.owner;
    if (joins) {
      out[at] = { cards: [...before.cards, l], notes: [...before.notes, handOff], moved: false };
      continue;
    }
    at = out.push({ cards: [l], notes: handOff ? [handOff] : [], moved: false }) - 1;
    spoken = false;
  }
  return out.map((x) => ('cards' in x ? cardOnce(x) : x));
}
