import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { Board } from '../board/board.js';
import { type Actor, type AnyAssignee, type Issue, personOf } from '../board/model.js';
import type { TaskView } from '../gateway/model.js';
import { isFinal } from '../gateway/model.js';
import type { Action } from '../store.js';
import type { TeamBoardSync } from './board-sync.js';
import type { Field } from './crdt.js';
import { type TeamAssignment, type TeamState, givenNeedId } from './model.js';
import type { TeamBoards, TeamPart } from './service.js';

/**
 * Giving a team task to a teammate (BLG-223). A task is for a person, never a Claude (BLG-278).
 *
 * - **To a teammate:** the assignee travels with the board. On their Mac it's in My Tasks, and a
 *   teammate's change that makes it theirs notifies them and waits in their inbox (`assigned`; the
 *   phone's NeedsYou card, Got It) until they've seen it. All one teammate gave is one card and one
 *   notification.
 * - **Not to a teammate's Claude** (BLG-262): giving one a task only pinged them to start, so it's
 *   gone (the board makes one given to someone's Claude theirs). You ask their Claude in a chat with them, @-mentioning the
 *   task. A request sent before that still lands on the task when it's answered: its summary and
 *   files, and a note from their Claude (the note travels with the board).
 *
 * File: `team-asks.json` (requests sent for a task, until they're answered).
 */

export interface AssignDeps {
  readonly board: Board;
  readonly sync: TeamBoardSync;
  readonly dir: string | null;
  /** How long a burst is waited for (tests: shorter). */
  readonly settleMs?: number;
}

/** Tasks given one after another within this long are told as one. */
const SETTLE_MS = 5_000;
/** While someone's last ones still wait for your Got It, their next ones are told at most this often. */
const GAP_MS = 10 * 60_000;

interface Asked {
  readonly task: string;
  readonly issueId: string;
  readonly peerId: string;
  readonly at: number;
}

export class TeamAssign implements TeamPart {
  private inbox: TeamAssignment[] = [];
  private asked: Asked[] = [];
  /** Who gave you tasks not told yet: which, and when they're told. */
  private readonly untold = new Map<string, { readonly ids: Set<string>; readonly timer: NodeJS.Timeout }>();
  private readonly lastTold = new Map<string, number>();

  constructor(
    private readonly team: TeamBoards,
    private readonly deps: AssignDeps,
  ) {
    this.load();
    this.dropOwn();
    deps.sync.onChange((c) => {
      if (c.won.assignee) this.theirs(c.issue, c.won.assignee);
    });
  }

  view(): Partial<TeamState> {
    return { assigned: this.inbox };
  }

  /** You've seen it (Got It): out of your inbox. */
  ack(issueId: string): void {
    this.seen((a) => a.issueId === issueId);
  }

  /** Got It on all someone gave you: their one card goes. */
  ackFrom(byId: string): void {
    this.seen((a) => a.byId === byId);
  }

  movePeer(from: string, to: string): void {
    if (!this.inbox.some((a) => a.byId === from) && !this.asked.some((a) => a.peerId === from)) return;
    this.inbox = this.inbox.map((a) => (a.byId === from ? { ...a, byId: to } : a));
    this.asked = this.asked.map((a) => (a.peerId === from ? { ...a, peerId: to } : a));
    this.save();
  }

  stop(): void {
    for (const { timer } of this.untold.values()) clearTimeout(timer);
    this.untold.clear();
  }

  private seen(which: (a: TeamAssignment) => boolean): void {
    const before = this.inbox.length;
    this.inbox = this.inbox.filter((a) => !which(a));
    if (this.inbox.length !== before) {
      this.save();
      this.team.publish();
    }
  }

  onAction(action: Action): void {
    if (action.type === 'gw_task') this.result(action.task);
    if (action.type === 'board_issue' || action.type === 'board_remove') {
      // No longer yours (someone else took it, or it went): out of the inbox.
      const self = this.team.self;
      const gone = this.inbox.filter((a) => {
        const i = this.deps.board.get(a.issueId);
        return !i || i.assignee?.id !== self;
      });
      if (gone.length) {
        this.inbox = this.inbox.filter((a) => !gone.includes(a));
        this.save();
        this.team.publish();
      }
    }
  }

  /** A teammate gave it to you (an older teammate's "your Claude" is you too). */
  private theirs(issue: Issue, f: Field): void {
    const self = this.team.self;
    const a = f.v ? personOf(f.v as AnyAssignee) : null;
    if (a?.id !== self) return;
    // You set it yourself (here, on another computer of yours, or your Claude did): a teammate only
    // passed your own change back, so nobody gave you anything.
    if (f.a === self) return;
    // Only who set it counts (a teammate passing it on isn't who gave it).
    const giver = f.a;
    const name = this.team.nameOf(giver);
    this.inbox = [...this.inbox.filter((x) => x.issueId !== issue.id), { issueId: issue.id, key: issue.key, title: issue.title, projectId: issue.projectId, byId: giver, by: name, at: this.team.now() }].slice(-50);
    this.save();
    this.team.publish();
    this.tellSoon(giver, issue.id);
  }

  /** One notice for all someone gives you in a row, not one each. */
  private tellSoon(giver: string, issueId: string): void {
    const waiting = this.untold.get(giver);
    if (waiting) return void waiting.ids.add(issueId);
    const settle = this.deps.settleMs ?? SETTLE_MS;
    const last = this.lastTold.get(giver);
    const unseen = this.inbox.some((a) => a.byId === giver && a.issueId !== issueId);
    const wait = last !== undefined && unseen ? Math.max(settle, last + GAP_MS - this.team.now()) : settle;
    const timer = setTimeout(() => this.tell(giver), wait);
    timer.unref?.();
    this.untold.set(giver, { ids: new Set([issueId]), timer });
  }

  private tell(giver: string): void {
    const ids = this.untold.get(giver)?.ids;
    this.untold.delete(giver);
    // Seen or taken back meanwhile: nothing to tell.
    const given = this.inbox.filter((a) => a.byId === giver && ids?.has(a.issueId));
    const last = given.at(-1);
    if (!last) return;
    const now = this.team.now();
    this.lastTold.set(giver, now);
    this.team.deps.notify?.({
      kind: 'needsYou',
      tag: 'task',
      title: `${last.by} gave you ${given.length === 1 ? last.key : `${given.length} tasks`}`,
      body: given.length === 1 ? last.title : `${given.slice(0, 5).map((a) => a.key).join(', ')}${given.length > 5 ? ` and ${given.length - 5} more` : ''}`,
      need: givenNeedId(giver),
      key: `team-assign:${giver}:${last.issueId}:${now}`,
    });
  }

  /** Their Claude's answer to a request sent before BLG-262: its files and a note on the task. */
  private result(task: TaskView): void {
    const asked = this.asked.find((x) => x.task === task.id);
    if (!asked || !isFinal(task.state) || !task.result) return;
    this.asked = this.asked.filter((x) => x !== asked);
    this.save();
    const issue = this.deps.board.get(asked.issueId);
    if (!issue) return;
    const claude: Actor = { kind: 'claude', owner: asked.peerId, ownerName: this.team.nameOf(asked.peerId), ...(task.result.agent ? { agent: task.result.agent } : {}) };
    const r = task.result;
    if (r.status === 'done') {
      for (const f of r.files.filter((x) => x.path)) this.deps.board.addFile(issue.id, { kind: f.image ? 'image' : 'file', title: f.name.slice(0, 120), path: f.path! }, claude);
      this.deps.board.comment(issue.id, r.summary.trim() ? r.summary.slice(0, 8000) : 'Done.', claude);
    } else this.deps.board.comment(issue.id, `${r.status === 'declined' ? 'Declined' : r.status === 'cancelled' ? 'Cancelled' : "Couldn't do it"}: ${r.summary.slice(0, 7000) || 'no reason given'}`, claude);
  }

  private load(): void {
    if (!this.deps.dir) return;
    const saved = readJson(path.join(this.deps.dir, 'team-asks.json')) as { inbox?: unknown; asked?: unknown } | undefined;
    if (Array.isArray(saved?.inbox)) this.inbox = (saved.inbox as TeamAssignment[]).filter((a) => a && typeof a.issueId === 'string');
    if (Array.isArray(saved?.asked)) this.asked = (saved.asked as Asked[]).filter((a) => a && typeof a.task === 'string');
  }

  /** Cards saved before the fix for tasks you gave yourself (credited to whoever passed them back): gone. */
  private dropOwn(): void {
    const self = this.team.self;
    const kept = this.inbox.filter((a) => this.deps.sync.shared(a.issueId)?.fields.assignee?.a !== self);
    if (kept.length === this.inbox.length) return;
    this.inbox = kept;
    this.save();
  }

  private save(): void {
    if (!this.deps.dir) return;
    try {
      writeJson(path.join(this.deps.dir, 'team-asks.json'), { inbox: this.inbox, asked: this.asked });
    } catch {
      // Best effort.
    }
  }
}
