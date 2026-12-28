import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { normalizeBody } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { PlanDecisions, answerText, decisionQid } from '../src/core/plans/decisions.js';
import { QuestionBroker } from '../src/core/questions.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-11: a plan task that's yours is a decision in the plan's conversation, never a worktree. */

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

const BODY: BodyInput = {
  title: 'Payments',
  goal: 'Take payments',
  milestones: [
    {
      id: 'setup',
      title: 'Set up',
      criteria: [],
      tasks: [
        { id: 'providers', title: 'Pick the providers', assignee: 'me', decision: { question: 'Which providers at launch?', options: [{ label: 'Stripe' }, { label: 'Apple Pay', description: 'Cards in Wallet' }, { label: 'PayPal' }], multi: true } },
        { id: 'keys', title: 'Live keys', assignee: 'me', acceptance: ['Keys in the keychain'] },
        { id: 'checkout', title: 'Checkout page', blockedBy: ['providers'] },
      ],
    },
  ],
};

function setup() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
  let n = 0;
  const made: string[] = [];
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string) => {
      made.push(name);
      const w = ws(`w${++n}`, projectId, name);
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat', { askOnly: true } as Partial<Workspace>);
      add(w);
      return w;
    },
    renameChat: async () => undefined,
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const asked: Array<{ prompt: string; channel: string }> = [];
  // As launch.ts wires it: the pilot's forYou hook puts the cards up at once.
  let decisions: PlanDecisions | undefined;
  const forYou: string[] = [];
  const work = new PlansWork({
    store,
    plans,
    board: boardWork,
    controller,
    askClaude: (prompt, channel) => void asked.push({ prompt, channel }),
    intend: () => undefined,
    delayMs: 0,
    git: null,
    forYou: (_plan, tasks) => {
      forYou.push(...tasks.map((t) => t.task.id));
      decisions?.sync(true);
    },
  });
  const questions = new QuestionBroker({ store, selfId: () => 'p-me', send: () => true, timeoutMs: () => 60_000, toast: () => undefined });
  let scheduled = 0;
  // The head Claude's line: what it was told and hasn't started on yet, by request id.
  const told: Array<{ id: string; prompt: string; channel: string }> = [];
  const inLine = new Set<string>();
  decisions = new PlanDecisions({
    store,
    plans,
    board: boardWork,
    questions,
    askClaude: (prompt, channel) => {
      asked.push({ prompt, channel });
      const id = `r${told.length + 1}`;
      told.push({ id, prompt, channel });
      inLine.add(id);
      return id;
    },
    rewriteQueued: (id, prompt) => {
      const at = told.findIndex((m) => m.id === id);
      if (at < 0 || !inLine.has(id)) return false;
      told[at] = { ...told[at]!, prompt };
      return true;
    },
    schedule: () => {
      scheduled++;
      work.pilot.schedule();
    },
  });
  return { store, board, plans, work, questions, decisions: decisions!, asked, told, inLine, made, forYou, scheduled: () => scheduled };
}

async function approved(t: ReturnType<typeof setup>) {
  const plan = await t.work.create({ projectId: 'api', goal: 'Take payments' });
  t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY);
  t.work.approve(plan.id);
  await tick(5);
  return t.plans.need(plan.id);
}

describe('a plan task’s decision as Claude writes it', () => {
  it('is kept for a task of yours (trimmed, options deduplicated, at most 6), and dropped for Claude’s', () => {
    const body = normalizeBody({
      title: 'P',
      goal: '',
      milestones: [
        {
          title: 'M',
          tasks: [
            { id: 'a', title: 'A', assignee: 'me', decision: { question: '  Which?  ', options: [{ label: 'x' }, { label: 'x' }, ...'abcdefgh'.split('').map((label) => ({ label }))] } },
            { id: 'b', title: 'B', decision: { question: 'Ignored', options: [] } },
          ],
        },
      ],
    });
    const [a, b] = body.milestones[0]!.tasks;
    expect(a!.decision!.question).toBe('Which?');
    expect(a!.decision!.options.map((o) => o.label)).toEqual(['x', 'a', 'b', 'c', 'd', 'e']);
    expect(b!.decision).toBeUndefined();
  });
});

describe('the decision card', () => {
  it('reads your answer: picks or your own words, nothing for a skip or an empty pick', () => {
    expect(answerText({ kind: 'answers', answers: { q: 'Stripe, PayPal' } })).toBe('Stripe, PayPal');
    expect(answerText({ kind: 'answers', answers: { q: '  my own idea ' } })).toBe('my own idea');
    expect(answerText({ kind: 'answers', answers: { q: '(none)' } })).toBeUndefined();
    expect(answerText({ kind: 'skip' })).toBeUndefined();
  });
});

describe('a task of yours in a running plan', () => {
  it('your answer goes on the task, the task is done, what waited on it starts, and the head Claude hears it', async () => {
    const t = setup();
    const plan = await approved(t);
    const qid = decisionQid(plan.id, 'providers');
    // A skip leaves it waiting: it's yours to answer.
    t.questions.answer(qid, { kind: 'skip' });
    expect(t.store.getState().questions.some((q) => q.qid === qid)).toBe(true);
    t.questions.answer(qid, { kind: 'answers', answers: { 'Which providers at launch?': 'Stripe, Apple Pay' } });
    expect(t.store.getState().questions.some((q) => q.qid === qid)).toBe(false);
    const issue = t.board.get(t.plans.need(plan.id).body!.milestones[0]!.tasks[0]!.issueId!)!;
    expect(issue.status).toBe('done');
    expect(issue.brief.decisions).toContain('Stripe, Apple Pay');
    expect(issue.activity.some((a) => a.body?.includes('Decided: Stripe, Apple Pay'))).toBe(true);
    expect(t.asked.some((a) => a.channel === plan.home && a.prompt.includes('Stripe, Apple Pay'))).toBe(true);
    expect(t.scheduled()).toBeGreaterThan(0);
    // The checkout task waited on it: now it's Claude's to start, in a worktree.
    await tick(20);
    expect(t.made.length).toBe(1);
  });
});

