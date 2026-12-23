import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Decision } from './access.js';
import { type TaskView, approvalTitle } from './model.js';
import { NEEDS, PeerId, TASK_KINDS, TaskId } from './protocol.js';
import type { ApproveOpts, Pending } from './serve.js';

/**
 * A friend's ask runs on one computer of yours (own-asks.ts), which may not be the one you sit at.
 * So what it asks you shows on the computer you use too (BLG-1786), over the channel only your own
 * computers can open:
 *
 *  - The computer the ask runs on shows its card as ever, and sends it (`gw.wait`) to the computers
 *    in use, or to all when none is known to be (machines/own-work.ts askShowsOn). While it waits,
 *    one that comes into use, or links again, gets it too.
 *  - A computer that shows it sends your answer back (`gw.answer`). It decides nothing itself: trust,
 *    rules and running stay with the computer the ask is on, which takes the first answer.
 *  - Answered, expired or cancelled, it's taken back everywhere (`gw.over`). A card whose computer
 *    goes away goes with it, unanswered: nothing here ever counts as a no but your own.
 *
 * An older Beluga doesn't know these channels: it's never sent them, and its asks show only there.
 */

export const WAIT = 'gw.wait';
export const ANSWER = 'gw.answer';
export const OVER = 'gw.over';

const Id = z.string().min(1).max(100);

/** The request as another computer shows it: what the sheet and the pop-up say, never how it runs. */
const Shown = z.object({
  id: TaskId,
  peerId: PeerId,
  peerName: z.string().max(200),
  kind: z.enum(TASK_KINDS),
  ask: z.string().max(100_000),
  summary: z.string().max(1000).optional(),
  needs: z.array(z.enum(NEEDS)).max(NEEDS.length),
  project: z.string().max(200).optional(),
  expects: z.union([z.literal('files'), z.record(z.string(), z.unknown())]).optional(),
  deadline: z.number().optional(),
  command: z.string().max(8000).optional(),
  cwd: z.string().max(4096).optional(),
  timeoutSec: z.number().optional(),
  path: z.string().max(4096).optional(),
  by: z.enum(['agent', 'person']),
  via: z.string().max(200).optional(),
  chat: z.string().max(200).optional(),
  folder: z.string().max(4096).optional(),
  secret: z.object({ kind: z.enum(['ssh-key', 'dotenv', 'cloud', 'token', 'secret']), label: z.string().max(1000) }).optional(),
  createdAt: z.number(),
});

/** Too long for these limits: it isn't cut (you'd approve what you didn't read), it shows only where it runs. */
const Wait = z.object({
  id: Id,
  /** The computer it runs on, by name. */
  on: z.string().min(1).max(200),
  kind: z.enum(['request', 'tool']),
  title: z.string().max(10_000),
  detail: z.string().max(200_000),
  peer: PeerId,
  once: z.boolean().optional(),
  conversation: z.string().max(200).optional(),
  /** The request itself; a step of one that already runs has none. */
  task: Shown.optional(),
});
type Wait = z.infer<typeof Wait>;
const Answered = z.object({ id: Id, decision: Decision });
const Over = z.object({ id: Id });

/** Your other computers, while your network is on. */
export interface OwnApprovalsPort {
  /** The computers (addresses) to show what waits here on, now. */
  targets(): readonly string[];
  send(channel: string, payload: unknown, to: string): number;
}

export interface OwnApprovalsDeps {
  /** This computer's name, as your others show it. */
  readonly name: () => string;
  /** Show a card here. */
  readonly show: (kind: 'request' | 'tool', title: string, detail: string, peer: string, task?: string, opts?: ApproveOpts) => Pending;
  /** Show another computer's request here, or take it away. Never kept on disk. */
  readonly put: (task: TaskView) => void;
  readonly drop: (id: string) => void;
  /** This computer has that task itself. */
  readonly has: (id: string) => boolean;
}

/** What waits for you here. */
export interface Asking {
  /** This computer's card for it, when it has an id (your other computers' apps know it by that). */
  readonly id?: string | undefined;
  readonly kind: 'request' | 'tool';
  readonly title: string;
  readonly detail: string;
  readonly opts: ApproveOpts;
  readonly task: TaskView;
}

interface Out {
  readonly wait: Wait;
  readonly to: Set<string>;
  readonly resolve: (d: Decision) => void;
}

interface Here {
  readonly id: string;
  readonly from: string;
  readonly on: string;
  readonly task?: string;
  pending?: Pending;
}

export class OwnApprovals {
  private port: OwnApprovalsPort | undefined;
  /** What waits here, and which computers show it. */
  private readonly out = new Map<string, Out>();
  /** Other computers' asks shown here, by computer and id. */
  private readonly here = new Map<string, Here>();

  constructor(private readonly deps: OwnApprovalsDeps) {}

  /** Your network came up, or went (nothing can be answered from here then). */
  attach(port: OwnApprovalsPort | undefined): void {
    this.port = port;
    for (const h of [...this.here.values()]) this.clear(h);
    for (const o of this.out.values()) o.to.clear();
    this.sync();
  }

  // ---- the computer the ask is on

  /** Ask you on your other computers too. `done` when it's settled, however it was. */
  ask(a: Asking): { readonly answer: Promise<Decision>; readonly done: () => void } {
    const id = a.id ?? randomUUID();
    const on = this.deps.name().slice(0, 200) || 'your other computer';
    const task = { ...a.task, runsOn: on };
    const wait = Wait.safeParse({
      id,
      on,
      kind: a.kind,
      title: a.kind === 'request' ? approvalTitle(task) : `On ${on}: ${a.title}`,
      detail: a.detail,
      peer: a.task.peerId,
      ...(a.opts.once ? { once: true } : {}),
      ...(a.opts.conversation ? { conversation: a.opts.conversation } : {}),
      ...(a.kind === 'request' ? { task } : {}),
    });
    let resolve!: (d: Decision) => void;
    const answer = new Promise<Decision>((r) => (resolve = r));
    if (!wait.success) return { answer, done: () => undefined };
    const entry: Out = { wait: wait.data, to: new Set(), resolve };
    this.out.set(id, entry);
    this.sync();
    return {
      answer,
      done: () => {
        this.out.delete(id);
        for (const addr of entry.to) this.port?.send(OVER, { id }, addr);
      },
    };
  }

  /** Show what waits here on the computers that should show it now and don't yet. */
  sync(): void {
    if (!this.port || !this.out.size) return;
    const targets = this.port.targets();
    for (const o of this.out.values()) for (const addr of targets) if (!o.to.has(addr) && this.port.send(WAIT, o.wait, addr) > 0) o.to.add(addr);
  }

  // ---- the computer that shows it

  /** Your answer on the request sheet of another computer's request. → whether it's one shown here. */
  decide(taskId: string, decision: Decision): boolean {
    const h = [...this.here.values()].find((x) => x.task === taskId);
    if (!h) return false;
    if (!this.reply(h, decision)) throw new Error(`${h.on} can’t be reached now. Answer it there, or try again`);
    this.clear(h);
    return true;
  }

  private reply(h: Here, decision: Decision): boolean {
    return (this.port?.send(ANSWER, { id: h.id, decision }, h.from) ?? 0) > 0;
  }

  private showHere(from: string, w: Wait): void {
    const key = `${from}:${w.id}`;
    if (this.here.has(key) || (w.task && this.deps.has(w.task.id))) return;
    const h: Here = { id: w.id, from, on: w.on, ...(w.task ? { task: w.task.id } : {}) };
    this.here.set(key, h);
    if (w.task) this.deps.put({ ...w.task, direction: 'received', state: 'awaiting_approval', steps: [], updatedAt: w.task.createdAt, runsOn: w.on, mirrored: true } as TaskView);
    const pending = this.deps.show(w.kind, w.title, w.detail, w.peer, w.task?.id, { ...(w.once ? { once: true } : {}), ...(w.conversation ? { conversation: w.conversation } : {}), mirror: w.id });
    h.pending = pending;
    // Too many cards wait here: none was shown, and that is no answer.
    if (notShown(pending)) return this.clear(h);
    void pending.answer.then((answer) => {
      if (this.here.get(key) !== h) return;
      // Nobody answered here: the computer it's on says when it's over.
      if (!pending.expired?.()) this.reply(h, Decision.parse({ answer }));
      this.clear(h);
    });
  }

  private clear(h: Here): void {
    const key = `${h.from}:${h.id}`;
    if (this.here.get(key) !== h) return;
    // Gone from the list first: the card's own "no" as it's taken back is not your answer.
    this.here.delete(key);
    h.pending?.withdraw();
    if (h.task) this.deps.drop(h.task);
  }

  // ---- your other computers

  /** A frame from another computer of yours. → whether it was one of these. */
  heard(from: string, channel: string, payload: unknown): boolean {
    if (channel === WAIT) {
      const w = Wait.safeParse(payload);
      if (w.success) this.showHere(from, w.data);
      return true;
    }
    if (channel === ANSWER) {
      const a = Answered.safeParse(payload);
      const o = a.success ? this.out.get(a.data.id) : undefined;
      // Only from a computer it was shown on, and only the first: after that it's no longer waiting.
      if (a.success && o?.to.has(from)) o.resolve(a.data.decision);
      return true;
    }
    if (channel === OVER) {
      const o = Over.safeParse(payload);
      const h = o.success ? this.here.get(`${from}:${o.data.id}`) : undefined;
      if (h) this.clear(h);
      return true;
    }
    return false;
  }

  /** A computer of yours linked or went: its cards go with it, and it gets what waits here again when it's back. */
  sibling(addr: string, up: boolean): void {
    if (!up) for (const h of [...this.here.values()]) if (h.from === addr) this.clear(h);
    for (const o of this.out.values()) o.to.delete(addr);
    if (up) this.sync();
  }
}

/** The card couldn't be shown (too many wait already): its instant no is nobody's. */
export const notShown = (p: Pending): boolean => 'id' in p && p.id === undefined;
