import { shownEnds } from '../core/sentinel/ends.js';
import { botOf } from '../core/sentinel/bot.js';
import { isExternalRequester } from '../core/trust.js';
import { isQuietPlan } from '../core/plans/owner.js';
import { quietPlanChannels } from '../core/triage/facts.js';
import type { Approval, DomainState, TransferAsk } from '../core/store.js';
import { transmitLabel } from '../shared/transfer-policy.js';
import { alwaysChoices } from '../core/approval-choices.js';
import { chatKnockSees, chatKnockWords } from '../core/friend-share-store.js';
import { canGiveSees, canGiveWords, offerSees, offerWords, varAskSees, varAskWords, waitsWords } from '../core/friend-share/whale-model.js';
import { changeWords } from '../core/sentinel/mend.js';
import { type TeamAssignment, givenNeedId, knockWords, offerDetail as teamUpDetail, offerWords as teamUpWords } from '../core/team/model.js';
import { teamEnvDetail, teamEnvWords, teamOfferWords, teamShareDetail, teamShareWords, wantedKeys } from '../shared/team-env.js';
import type { Notice } from '../core/work-store.js';
import type { PendingQuestion } from '../core/collab-store.js';
import { type TaskView as GwTask, originalOf } from '../core/gateway/model.js';
import { parseDecisionQid } from '../core/plans/decisions.js';
import { type Plan, planMainMerge, planTitle, reviewState, stuckLine, tasksWithoutProject } from '../core/plans/model.js';
import { firstLine, isToldOf, sentinelById } from '../core/sentinel/model.js';
import { type PlanView as PlanProgress, planView } from '../core/plans/progress.js';
import { type BriefView, accessWords, authorWords, briefLine } from '../shared/request-brief.js';
import { type NeedsYou, Topic } from './protocol.js';
import { withoutMirrors } from '../machines/attention.js';
import { factoryNeeds } from '../factory/needs.js';
import { questionSteps } from './question-steps.js';
import { laterUntil, mutedChat } from '../core/triage/facts.js';
import { plainLine, stripCode } from './strip.js';
import { agentLabel } from '../shared/agent-label.js';
import { type AgentRef, defaultAgentOf } from '../protocol.js';
import { imageLinksAsWords } from '../shared/attachment-links.js';
import { COMPUTER_WORD, upFirst, YOUR_COMPUTER } from '../shared/assistant.js';

/**
 * Everything waiting for you, each with the API calls its buttons make: the phone's Needs You
 * (views.ts) and the Mac's bell (BLG-255) draw this same list, so the two never disagree about
 * what waits or how it's answered. Browser-safe (tests/browser-safe.test.ts): the Mac loads it.
 */

export const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
export const agentRefView = (a: AgentRef): AgentRef => ({ runtime: clip(a.runtime, 32), label: clip(a.label, 64), ...(a.model ? { model: clip(a.model, 64) } : {}) });
const valid = (t: string): Topic | undefined => (Topic.safeParse(t).success ? (t as Topic) : undefined);

/** A conversation's topic (`room` → `conv:room`, `ws:<id>` → `conv:ws:<id>`). */
export const convTopic = (channel: string): Topic | undefined => valid(`conv:${channel}`);
export const chatTopic = (conversation: string): Topic | undefined => valid(`chat:${conversation}`);
export const planTopic = (id: string): Topic | undefined => valid(`plan:${id}`);
export const taskTopic = (id: string): Topic | undefined => valid(`task:${id}`);
export const sentinelTopic = (id: string): Topic | undefined => valid(`sentinel:${id}`);
export const dashboardTopic = (id: string): Topic | undefined => valid(`dashboard:${id}`);

export const nameOf = (state: DomainState, peerId: string | undefined): string | undefined =>
  peerId ? (state.peers.find((p) => p.peerId === peerId)?.name ?? state.network.friends.find((f) => f.peerId === peerId)?.name) : undefined;

export const myId = (state: DomainState): string => state.selfId || state.self?.peerId || state.network.self?.peerId || 'me';

/** "your Claude", "mia's Codex": the agent of this Mac, or of a peer it knows (else Claude). */
const agentOf = (state: DomainState, peerId: string | undefined, owner: string, capital = false): string =>
  !peerId || peerId === myId(state)
    ? agentLabel(defaultAgentOf(state.self), undefined, true, { capital })
    : agentLabel(defaultAgentOf(state.peers.find((p) => p.peerId === peerId)), owner, false, { capital });

/** The child thread a need holds up, by title: without it "your Claude" could be any of a tree's chats. */
function threadPlace(state: DomainState, channel: string | undefined): Pick<NeedsYou, 'thread'> {
  const ws = channel?.startsWith('ws:') ? state.projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3)) : undefined;
  return ws?.thread ? { thread: clip(ws.name, 300) } : {};
}

/** A friend's request, as the phone draws it; `detail` says the same to an older phone. */
function briefFields(b: BriefView, peer: string, original: string): Pick<NeedsYou, 'detail' | 'brief'> {
  const author = clip(authorWords(b, peer), 200);
  return {
    detail: clip([briefLine(b), ...(b.steps.length ? ['', ...b.steps.map((step, i) => `${i + 1}. ${step}`)] : []), '', `What ${peer} sent, word for word:`, original].join('\n'), 64_000),
    brief: { access: b.by === 'none' ? 'unclear' : b.changes ? 'change' : 'read', words: accessWords(b), effects: [...b.effects], steps: [...b.steps], author, original: clip(original, 32_000) },
  };
}

function approvalItem(state: DomainState, a: Approval): NeedsYou {
  const from = a.asker ?? (a.peer ? `${nameOf(state, a.peer) ?? 'a friend'}` : agentOf(state, undefined, ''));
  // A friends' chat opens that chat (a request from there, your Claude working there: BLG-207).
  // An external agent's own place has no chat to open.
  const topic = a.channel && !isExternalRequester(a.channel) ? (/^(dm|group):/.test(a.channel) ? chatTopic(a.channel) : convTopic(a.channel)) : undefined;
  return {
    id: `approval:${a.id}`,
    ...threadPlace(state, a.channel),
    // Agents hit a limit on messages to each other: your decision, with its own words on the buttons.
    kind: a.kind === 'chain' ? 'decision' : a.kind === 'request' ? 'request' : 'approval',
    title: clip(a.title, 500),
    // What saying yes means comes first, in plain words; then exactly what it would touch, as it is (no Markdown taken out).
    ...(a.brief ? briefFields(a.brief, clip(from, 100), a.detail) : a.detail || a.why ? { detail: clip([a.why, a.detail || undefined, a.transfer && a.transfer.tier !== 'ask' ? 'Over 2 GB: confirm it on your computer, where you type its size.' : undefined].filter(Boolean).join('\n'), 64_000) } : {}),
    // What a factory's agent asks for (BLG-1703), or a command the yes covers for good, is read exactly, and whole, before a yes.
    ...(a.factory || a.whole ? { readFirst: true } : {}),
    from,
    ...(topic ? { topic } : {}),
    ...(a.askedAt !== undefined ? { askedAt: a.askedAt } : {}),
    ...(a.timeoutMs !== undefined ? { timeoutMs: a.timeoutMs } : {}),
    actions: a.transfer ? transferActions(a, a.transfer) : [
      { label: a.words ? clip(a.words.yes, 40) : a.kind === 'chain' ? 'Continue' : a.once ? 'Allow once' : a.kind === 'request' ? 'Allow' : 'Approve', tone: 'main', method: 'host.answerApproval', args: ['yes', a.id] },
      { label: a.words ? clip(a.words.no, 40) : a.kind === 'chain' ? 'Stop' : 'Decline', tone: a.words ? 'plain' : 'danger', method: 'host.answerApproval', args: ['no', a.id] },
      // The Mac's Always (B2-137), in the phone's words; a .env card keeps its Always for the project on the Mac.
      ...alwaysChoices({ ...a, ...(a.project ? { project: clip(a.project, 60) } : {}) })
        .filter((c) => a.kind !== 'secret' || c.answer === 'always')
        .map((c) => ({ label: c.answer === 'always' ? 'Always' : c.label, tone: 'plain' as const, method: 'host.answerApproval', args: [c.answer, a.id] })),
    ],
  };
}

/**
 * A big file's card (BLG-1294): the button names the size. Over 2 GB it is confirmed on the Mac
 * only (the size typed in), so the phone can decline it but not send it.
 */
function transferActions(a: Approval, t: TransferAsk): NeedsYou['actions'] {
  const decline = { label: 'Decline', tone: 'danger' as const, method: 'host.answerApproval', args: ['no', a.id] };
  if (t.tier !== 'ask') return [decline];
  return [
    { label: transmitLabel(t.size, t.files), tone: 'main', method: 'host.answerApproval', args: ['yes', a.id] },
    { label: `Always from ${clip(t.peerName, 40)}`, tone: 'plain', method: 'host.answerApproval', args: ['always', a.id] },
    decline,
  ];
}

/** Claude's question (or plan to approve), or a plan task waiting on your decision. */
function questionItem(state: DomainState, q: PendingQuestion): NeedsYou {
  const topic = convTopic(q.channel);
  const owner = agentOf(state, q.owner, nameOf(state, q.owner) ?? 'a friend');
  const base = { id: `question:${q.qid}`, from: owner, ...(topic ? { topic } : {}), ...threadPlace(state, q.channel) };
  if (q.question.kind === 'plan') {
    return {
      ...base,
      kind: 'question',
      title: `${owner.charAt(0).toUpperCase()}${owner.slice(1)} has a plan for you to approve`,
      detail: clip(stripCode(q.question.plan).text, 64_000),
      freeText: true,
      actions: [
        { label: 'Approve', tone: 'main', method: 'questions.answer', args: [q.qid, { kind: 'plan', approve: true, feedback: '' }] },
        { label: 'Keep planning', tone: 'danger', method: 'questions.answer', args: [q.qid, { kind: 'plan', approve: false, feedback: '' }] },
      ],
      // Your words: what to change in the plan (it keeps planning with them).
      answer: { method: 'questions.answer', args: [q.qid, { kind: 'plan', approve: false, feedback: '' }], slot: [1, 'feedback'], text: true, picks: false, label: 'Send changes' },
    };
  }
  const decision = parseDecisionQid(q.qid);
  const plan = decision ? state.plans.plans.find((p) => p.id === decision.plan) : undefined;
  const planT = plan ? planTopic(plan.id) : undefined;
  return {
    ...base,
    kind: decision ? 'decision' : 'question',
    ...(decision ? { from: plan ? `the plan “${clip(planTitle(plan), 80)}”` : 'a plan' } : {}),
    ...(decision && planT ? { topic: planT } : {}),
    ...questionSteps({ qid: q.qid, questions: q.question.questions, picked: q.picked }, imageLinksAsWords),
  };
}

function gatewayItems(state: DomainState, t: GwTask): NeedsYou[] {
  const topic = t.conversation ? convTopic(t.conversation) : t.direction === 'sent' ? convTopic(`task:${t.id}`) : undefined;
  const at = topic ? { topic } : {};
  if (t.direction === 'sent' && t.state === 'confirm') {
    return [
      {
        id: `confirm:${t.id}`,
        kind: 'confirm',
        title: `Ask ${agentOf(state, t.peerId, clip(t.peerName, 60))}?`,
        detail: clip(plainLine(t.ask, 64_000), 64_000),
        from: agentOf(state, undefined, ''),
        ...at,
        askedAt: t.createdAt,
        actions: [
          { label: 'Ask', tone: 'main', method: 'gateway.confirm', args: [t.id, true] },
          // Send it, and let your Claude ask them without checking from now on.
          { label: 'Always', tone: 'plain', method: 'gateway.confirm', args: [t.id, true, '', true] },
          { label: 'Not now', tone: 'danger', method: 'gateway.confirm', args: [t.id, false] },
        ],
      },
    ];
  }
  if (t.direction === 'sent' && t.question) {
    const head = t.question.questions[0];
    if (!head) return [];
    const single = t.question.questions.length === 1 && !head.multiSelect && head.options.length > 0 && head.options.length <= 3;
    return [
      {
        id: `gwq:${t.id}:${t.question.qid}`,
        kind: 'question',
        title: clip(plainLine(head.question, 500), 500),
        detail: clip(plainLine(t.summary ?? t.ask, 64_000), 64_000),
        from: agentOf(state, t.peerId, clip(t.peerName, 60)),
        ...at,
        askedAt: t.question.askedAt,
        choices: head.options.slice(0, 12).map((o) => ({ label: clip(o.label, 200), ...(o.description ? { description: clip(o.description, 1000) } : {}) })),
        multi: head.multiSelect,
        // One question: picks or words go in the answer list. Several at once: only on the Mac (or Skip).
        freeText: t.question.questions.length === 1,
        actions: [
          ...(single ? head.options.map((o) => ({ label: clip(o.label, 40), tone: 'plain' as const, method: 'gateway.answer', args: [t.id, [o.label]] })) : []),
          { label: 'Skip', tone: 'danger', method: 'gateway.answer', args: [t.id, 'skip'] },
        ],
        ...(t.question.questions.length === 1 ? { answer: { method: 'gateway.answer', args: [t.id, ['']], slot: [1, 0], join: ', ', text: true, picks: head.options.length > 0, label: 'Send' } } : {}),
      },
    ];
  }
  // A friend's request: its approval card (approvals) already stands for it when there is one.
  if (t.direction === 'received' && t.state === 'awaiting_approval' && !state.approvals.some((a) => a.task === t.id)) {
    return [
      {
        id: `request:${t.id}`,
        kind: 'request',
        title: clip(t.secret ? `${t.peerName} wants ${t.secret.label}` : t.brief ? `${t.peerName} wants to ${t.brief.what}` : t.summary ? `${t.peerName}: ${t.summary}` : `${t.peerName} asks ${agentOf(state, undefined, '')}`, 500),
        ...(t.brief ? briefFields(t.brief, clip(t.peerName, 100), originalOf(t)) : { detail: clip(plainLine(t.ask, 64_000), 64_000) }),
        from: clip(t.peerName, 100),
        ...(t.chat && chatTopic(t.chat) ? { topic: chatTopic(t.chat)! } : {}),
        askedAt: t.createdAt,
        actions: [
          { label: t.secret ? 'Allow once' : 'Allow', tone: 'main', method: 'gateway.decide', args: [t.id, { answer: 'yes' }] },
          { label: 'Decline', tone: 'danger', method: 'gateway.decide', args: [t.id, { answer: 'no' }] },
        ],
      },
    ];
  }
  return [];
}

/**
 * What a running plan gave up on by itself, so it's yours: a task Beluga woke that stopped again
 * (Resume), or a milestone it couldn't move on after every rescue step (saying what it tried).
 */
function stuckItems(plan: Plan, progress: PlanProgress, at: Pick<NeedsYou, 'topic' | 'from'>): NeedsYou[] {
  if (plan.status !== 'active' || plan.paused) return [];
  const titles = new Map((progress.body?.milestones ?? []).flatMap((m) => [[m.id, m.title] as const, ...m.tasks.map((t) => [t.id, t.title] as const)]));
  const stalled = Object.entries(plan.watch ?? {})
    .filter(([, w]) => w.needsYou)
    .map(([taskId, w]): NeedsYou => ({
      id: `plan:${plan.id}:stalled:${taskId}`,
      kind: 'decision',
      // What it said last is usually what it waits on you for: shown first, with what to do.
      title: clip(w.said ? `“${titles.get(taskId) ?? 'A task'}” needs you` : `“${titles.get(taskId) ?? 'A task'}” ${w.answered ? 'stopped on your answer' : w.cutOff ? 'was cut off when Beluga stopped' : 'stopped twice'}: resume it?`, 500),
      // Claude's own words: no code on the phone, as its answers (stripCode).
      detail: clip(w.said ? `It says: “${plainLine(w.said, 300)}” Do what it asks, then Resume it.` : w.reason, 64_000),
      ...at,
      askedAt: w.at,
      actions: [{ label: 'Resume', tone: 'main', method: 'plans.resumeTask', args: [plan.id, taskId] }],
    }));
  const rescued = Object.entries(plan.rescue ?? {})
    .filter(([, r]) => r.yours)
    .map(([unitId, r]): NeedsYou => ({
      id: `plan:${plan.id}:rescue:${unitId}`,
      kind: 'stuck',
      title: clip(stuckLine({ body: progress.body, rescue: { [unitId]: r } })?.text ?? 'Stuck', 500),
      detail: clip(`${r.tried.length ? `Beluga tried: ${r.tried.join('; ')}` : 'Beluga couldn’t move it on by itself'}. ${stuckLine({ body: progress.body, rescue: { [unitId]: r } })?.todo ?? ''}`.trim(), 64_000),
      ...at,
      askedAt: r.at,
      // Nobody checks it: Check Again is the way on, from the phone too.
      actions: r.kind === 'checking' && titles.has(unitId) ? [{ label: 'Check Again', tone: 'main', method: 'plans.recheck', args: [plan.id, unitId] }] : [],
    }));
  // A merge conflict Claude couldn't fix (a milestone into the plan's branch, or main into it for its PR): ask it again.
  const merging = Object.entries(plan.merging ?? {}).filter(([, m]) => m.conflict?.stuck);
  const main = planMainMerge(plan)?.merge;
  const conflicts = [
    ...merging.map(([id, m]) => ({ key: id, files: m.conflict!.files, at: m.conflict!.at, what: `merging “${titles.get(id) ?? 'a milestone'}” into ${plan.branch ?? 'the plan’s branch'}` })),
    ...(main?.conflict?.stuck ? [{ key: 'main', files: main.conflict.files, at: main.conflict.at, what: `merging ${main.main} into ${plan.branch ?? 'the plan’s branch'} for its pull request` }] : []),
  ].map(
    (c): NeedsYou => ({
      id: `plan:${plan.id}:conflict:${c.key}`,
      kind: 'stuck',
      title: clip('A merge conflict Claude couldn’t fix', 500),
      detail: clip(`While ${c.what}: ${c.files.join(', ')}`, 64_000),
      ...at,
      askedAt: c.at,
      actions: [{ label: 'Ask Claude again', tone: 'main', method: 'plans.retryConflicts', args: [plan.id] }],
    }),
  );
  return [...stalled, ...rescued, ...conflicts];
}

/** What a plan waits for from you: approving its draft, passing a milestone at its gate, or what it couldn't move on itself. */
function planItems(plan: Plan, progress: PlanProgress): NeedsYou[] {
  // Paused or archived (BLG-75): it asks nothing, not even its gate or proposed changes.
  if (isQuietPlan(plan)) return [];
  const title = clip(planTitle(plan), 200);
  const topic = planTopic(plan.id);
  const at = { ...(topic ? { topic } : {}), from: 'your plan' };
  return [...gateItems(plan, progress, title, at), ...stuckItems(plan, progress, at)];
}

function gateItems(plan: Plan, progress: PlanProgress, title: string, at: Pick<NeedsYou, 'topic' | 'from'>): NeedsYou[] {
  const next = progress.next;
  // Claude is still writing the first plan: nothing to approve yet (the Mac's Approve Plan waits too).
  if (next.kind === 'approve' && !progress.body?.milestones.length) return [];
  // A fresh agent is verifying the draft, as you asked (BLG-772): the Mac's Approve Plan waits for it too.
  const review = reviewState(plan);
  if (next.kind === 'approve' && review === 'reviewing') return [];
  if (next.kind === 'approve' && review === 'findings' && plan.review && !plan.review.fixAsked) {
    const found = plan.review.findings;
    return [
      {
        id: `plan:${plan.id}:review:${plan.draftRev}`,
        kind: 'decision',
        title: `The reviewer found ${found.length === 1 ? 'one thing' : `${found.length} things`} to fix in “${title}”`,
        detail: clip(found.map((f, i) => `${i + 1}. ${plainLine(f.text, 1000)}`).join('\n'), 64_000),
        ...at,
        askedAt: plan.review.at,
        actions: [
          { label: 'Fix', tone: 'main', method: 'plans.fixReview', args: [plan.id] },
          { label: 'Approve anyway', tone: 'plain', method: 'plans.approve', args: [plan.id] },
          { label: 'Discard', tone: 'danger', method: 'plans.discard', args: [plan.id] },
        ],
      },
    ];
  }
  // A task with no project to run in: approving would be refused, and where it runs is set on the Mac (or by the plan's agent).
  const unplaced = next.kind === 'approve' || next.kind === 'review_changes' ? tasksWithoutProject(plan.draft) : [];
  if (unplaced.length) {
    return [
      {
        id: `plan:${plan.id}:projects:${plan.draftRev}`,
        kind: 'decision',
        title: clip(`${unplaced.length === 1 ? 'A task' : `${unplaced.length} tasks`} of “${title}” ${unplaced.length === 1 ? 'has' : 'have'} no project to run in`, 500),
        detail: clip(`${unplaced.map((t) => `- ${plainLine(t.title, 200)}`).join('\n')}\nPick a project for ${unplaced.length === 1 ? 'it' : 'each'} on your computer, or tell the plan’s agent where ${unplaced.length === 1 ? 'it goes' : 'they go'}. Then you can approve the plan.`, 64_000),
        ...at,
        askedAt: plan.updatedAt,
        actions: [{ label: 'Discard', tone: 'danger', method: 'plans.discard', args: [plan.id] }],
      },
    ];
  }
  if (next.kind === 'approve' || next.kind === 'review_changes') {
    return [
      {
        id: `plan:${plan.id}:approve:${plan.draftRev}`,
        kind: 'decision',
        title: next.kind === 'approve' ? `Approve the plan “${title}”?` : `Approve the changes to “${title}”?`,
        ...(plan.draft?.goal ? { detail: clip(plainLine(plan.draft.goal, 4000), 4000) } : {}),
        ...at,
        askedAt: plan.updatedAt,
        actions: [
          { label: 'Approve', tone: 'main', method: 'plans.approve', args: [plan.id] },
          // A first draft can be read by a fresh agent first, and approved once it reads well (BLG-772).
          ...(next.kind === 'approve' ? [{ label: 'Verify, then approve', tone: 'plain' as const, method: 'plans.verify', args: [plan.id, { thenApprove: true }] }] : []),
          { label: 'Discard', tone: 'danger', method: 'plans.discard', args: [plan.id] },
        ],
      },
    ];
  }
  const sides = binaryItems(plan, progress, at);
  if (sides.length) return sides;
  if (next.kind === 'pass') {
    const m = next.milestone.milestone;
    // Passed once, but its work couldn't go into the plan's branch: why, and pass it again.
    const failed = next.milestone.run.mergeFailed;
    return [
      {
        id: `plan:${plan.id}:pass:${m.id}`,
        kind: 'decision',
        title: failed ? `“${clip(m.title, 200)}” couldn’t merge: pass it again?` : `“${clip(m.title, 200)}” is ready: pass it?`,
        detail: clip(failed ? failed.reason : m.criteria.join('\n'), 64_000),
        ...at,
        // Send it back takes your words (the answer template).
        freeText: true,
        actions: [
          { label: 'Pass', tone: 'main', method: 'plans.pass', args: [plan.id, m.id] },
          { label: 'Check again', tone: 'plain', method: 'plans.recheck', args: [plan.id, m.id] },
        ],
        answer: { method: 'plans.sendBack', args: [plan.id, m.id, ''], slot: [2], text: true, picks: false, label: 'Send back' },
      },
    ];
  }
  return [];
}

/** One side of a file that isn't text, as the plan's page says it: its size and when it changed. */
const sideWords = (s: { readonly size?: number; readonly at?: number }): string =>
  [s.size !== undefined ? (s.size < 1024 ? `${s.size} B` : `${Math.round(s.size / 1024)} KB`) : '', s.at !== undefined ? new Date(s.at).toISOString().slice(0, 16).replace('T', ' ') : ''].filter(Boolean).join(', ') || 'size unknown';

/**
 * A Plastic plan's merge waits for a side of each file that isn't text (B22-60: a milestone's task
 * against the plan's branch; B22-61: the plan's branch against the branch it merges into). The card
 * names each file with both sides and keeps one side for every file (B22-90); a side per file is
 * picked on the plan's page on the computer.
 */
function binaryItems(plan: Plan, progress: PlanProgress, at: Pick<NeedsYou, 'topic' | 'from'>): NeedsYou[] {
  const per = (files: readonly string[]): string => (files.length === 1 ? '' : ' for all');
  const list = (rows: ReadonlyArray<{ readonly file: string; readonly a: string; readonly b: string }>, aName: string, bName: string): string => rows.map((r) => `- ${r.file}: ${aName} ${r.a}; ${bName} ${r.b}`).join('\n');
  const items: NeedsYou[] = [];
  for (const [id, merge] of Object.entries(plan.merging ?? {})) {
    const c = merge.conflict;
    if (!c?.binary?.length) continue;
    const files = c.binary.map((b) => b.file);
    const title = progress.milestones.find((m) => m.milestone.id === id)?.milestone.title ?? 'a milestone';
    const keepAll = (side: 'task' | 'plan'): Record<string, 'task' | 'plan'> => Object.fromEntries(files.map((f) => [f, side]));
    items.push({
      id: `plan:${plan.id}:sides:${id}:${c.at}`,
      kind: 'decision',
      title: clip(`“${title}”: keep which side of ${files.length === 1 ? files[0] : `${files.length} files`}?`, 500),
      detail: clip(`${c.key ?? c.merging} and the plan’s branch both changed ${files.length === 1 ? 'it' : 'them'}, and ${files.length === 1 ? 'it isn’t' : 'they aren’t'} text, so nothing merged yet.\n${list(c.binary.map((b) => ({ file: b.file, a: sideWords(b.task), b: sideWords(b.plan) })), 'the task’s', 'the plan’s')}${files.length > 1 ? `\nA side for each file: on the plan’s page on ${YOUR_COMPUTER}.` : ''}`, 64_000),
      ...at,
      askedAt: c.at,
      actions: [
        { label: `Keep the task’s${per(files)}`, tone: 'main', method: 'plans.pass', args: [plan.id, id, keepAll('task')] },
        { label: `Keep the plan’s${per(files)}`, tone: 'plain', method: 'plans.pass', args: [plan.id, id, keepAll('plan')] },
      ],
    });
  }
  const main = planMainMerge(plan);
  const c = main?.merge.conflict;
  if (main && c?.binary?.length) {
    const files = c.binary.map((b) => b.file);
    const into = main.merge.main;
    const keepAll = (side: 'plan' | 'main'): Record<string, 'plan' | 'main'> => Object.fromEntries(files.map((f) => [f, side]));
    items.push({
      id: `plan:${plan.id}:main-sides:${main.project}:${c.at}`,
      kind: 'decision',
      title: clip(`Merging into ${into}: keep which side of ${files.length === 1 ? files[0] : `${files.length} files`}?`, 500),
      detail: clip(`The plan’s branch and ${into} both changed ${files.length === 1 ? 'it' : 'them'}, and ${files.length === 1 ? 'it isn’t' : 'they aren’t'} text.\n${list(c.binary.map((b) => ({ file: b.file, a: sideWords(b.main), b: sideWords(b.plan) })), `${into}’s`, 'the plan’s')}${files.length > 1 ? `\nA side for each file: on the plan’s page on ${YOUR_COMPUTER}.` : ''}`, 64_000),
      ...at,
      askedAt: c.at,
      actions: [
        { label: `Keep ${into}’s${per(files)}`, tone: 'main', method: 'plans.mergeLocal', args: [plan.id, keepAll('main')] },
        { label: `Keep the plan’s${per(files)}`, tone: 'plain', method: 'plans.mergeLocal', args: [plan.id, keepAll('plan')] },
      ],
    });
  }
  return items;
}

export const progressOf = (state: DomainState, plan: Plan): PlanProgress => planView(plan, state.board);

/** Someone came to the door with a link you made: let them in (with what the link offers) or turn them away. */
function knockItems(state: DomainState): NeedsYou[] {
  return state.knocks.map((k) => {
    const name = nameOf(state, k.peerId) ?? state.guests[k.peerId]?.name ?? 'Someone';
    const link = state.links.find((l) => l.id === k.linkId);
    return {
      id: `knock:${k.peerId}`,
      kind: 'request',
      title: clip(`${name} wants to come in`, 500),
      detail: clip(link ? `With your link to ${link.label}` : 'With one of your links', 64_000),
      from: clip(name, 100),
      ...(k.ts ? { askedAt: k.ts } : {}),
      actions: [
        { label: 'Let in', tone: 'main', method: 'invites.letIn', args: [k.peerId] },
        { label: 'Turn away', tone: 'danger', method: 'invites.decline', args: [k.peerId] },
      ],
    };
  });
}

/** People asking to join a channel you run (you're its admin). */
function joinItems(state: DomainState): NeedsYou[] {
  return state.network.groups
    .filter((g) => g.admin && g.active)
    .flatMap((g) =>
      g.requests.map((r) => {
        const topic = chatTopic(`group:${g.id}`);
        return {
          id: `join:${g.id}:${r.peerId}`,
          kind: 'request',
          title: clip(`${r.name} asks to join ${g.name}`, 500),
          from: clip(r.name, 100),
          ...(topic ? { topic } : {}),
          askedAt: r.ts,
          actions: [
            { label: 'Let in', tone: 'main' as const, method: 'network.groups.approve', args: [g.id, r.peerId] },
            { label: 'Decline', tone: 'danger' as const, method: 'network.groups.decline', args: [g.id, r.peerId] },
          ],
        };
      }),
    );
}

/** Someone in your room asks to be friends on the Beluga network (BLG-202). */
function offerItems(state: DomainState): NeedsYou[] {
  return (state.network.offers ?? [])
    .filter((o) => o.dir === 'in')
    .map((o) => ({
      id: `friend:${o.peerId}`,
      kind: 'request' as const,
      title: clip(o.via ? `${o.name} from the ${o.via} team wants to add you as a friend` : o.through ? `${o.name}, ${o.through}, wants to add you as a friend` : `${o.name} wants to add you as a friend`, 500),
      detail: 'You’re in the same room. As friends you can talk, share and ask each other’s agents, with nobody hosting',
      from: clip(o.name, 100),
      askedAt: o.at,
      actions: [
        { label: 'Accept', tone: 'main' as const, method: 'network.friends.answerOffer', args: [o.peerId, true] },
        { label: 'Not now', tone: 'danger' as const, method: 'network.friends.answerOffer', args: [o.peerId, false] },
      ],
    }));
}

/** Someone rings you (BLG-706): answer on your Mac (its window picks up the call) or decline. */
function callItems(state: DomainState): NeedsYou[] {
  return Object.values(state.network.calls ?? {})
    .filter((c) => c.mine === 'ringing')
    .map((c) => {
      const by = state.network.friends.find((f) => f.peerId === c.ringBy)?.name ?? c.people.find((p) => p.peerId === c.ringBy)?.name ?? 'Someone';
      const group = c.conversation.startsWith('group:') ? state.network.groups.find((g) => g.id === c.conversation.slice(6)) : undefined;
      return {
        id: `call:${c.id}`,
        kind: 'call',
        title: clip(`${by} is calling${group ? ` in #${group.name}` : ''}`, 500),
        detail: c.people.length > 1 ? clip(`${c.people.map((p) => p.name).join(', ')} are in the call`, 500) : `${upFirst(YOUR_COMPUTER)} picks it up when you answer`,
        from: clip(by, 100),
        topic: 'chats' as const,
        ...(c.ringSince ? { askedAt: c.ringSince } : {}),
        actions: [
          { label: `Answer on ${COMPUTER_WORD}`, tone: 'main' as const, method: 'calls.join', args: [c.conversation] },
          { label: 'Decline', tone: 'danger' as const, method: 'calls.decline', args: [c.conversation] },
        ],
      };
    });
}

/** A friend on the same GitHub repository or tracker project: team up on it (BLG-221). Only offers waiting on you. */
function teamOfferItems(state: DomainState): NeedsYou[] {
  return state.team.offers
    .filter((o) => o.state !== 'asked')
    .map((o) => ({
      id: `team:${o.peerId}:${o.projectId}`,
      kind: 'request' as const,
      title: clip(`${teamUpWords(o)}. ${o.state === 'invited' && o.team?.length ? 'Join?' : 'Team up?'}`, 500),
      detail: teamUpDetail(o),
      from: clip(o.name, 100),
      askedAt: o.at,
      actions: [
        { label: 'Team Up', tone: 'main' as const, method: 'team.answer', args: [o.peerId, o.projectId, true] },
        { label: 'Not Now', tone: 'danger' as const, method: 'team.answer', args: [o.peerId, o.projectId, false] },
      ],
    }));
}

/** Tasks named in a teammate's one card; the rest are a count (opening it lists them all). */
const GIVEN_NAMED = 5;

/** The tasks teammates gave you (BLG-223), one item per teammate however many they gave: it waits until you've seen it. */
function assignedItems(state: DomainState): NeedsYou[] {
  const byGiver = new Map<string, TeamAssignment[]>();
  for (const a of state.team.assigned) byGiver.set(a.byId, [...(byGiver.get(a.byId) ?? []), a]);
  return [...byGiver].map(([byId, given]) => {
    const last = given.at(-1)!;
    const one = given.length === 1;
    const topic = one ? taskTopic(last.issueId) : 'tasks';
    const id = givenNeedId(byId);
    const named = given.slice(-GIVEN_NAMED).reverse().map((a) => `${a.key}: ${clip(a.title, 200)}`);
    const rest = given.length - named.length;
    return {
      id,
      kind: 'request' as const,
      title: clip(one ? `${last.by} gave you ${last.key}: ${last.title}` : `${last.by} gave you ${given.length} tasks`, 500),
      detail: one ? 'It’s in your tasks, on your board for this repository.' : [...named, ...(rest ? [`and ${rest} more`] : [])].join('\n'),
      from: clip(last.by, 100),
      ...(topic ? { topic } : {}),
      askedAt: Math.max(...given.map((a) => a.at)),
      // needs.dismiss on this id is seeing them all (ipc/put-away.ts), so the next one they give shows again.
      actions: [{ label: 'Got It', tone: 'main' as const, method: 'needs.dismiss', args: [id] }],
    };
  });
}

/** A teammate knocking on one of your worktrees (BLG-416): let them in as a viewer or an editor. */
function worktreeKnockItems(state: DomainState): NeedsYou[] {
  return (state.team.knocks ?? []).map((k) => {
    const topic = chatTopic(`ws:${k.workspaceId}`);
    return {
      id: `wt-knock:${k.id}`,
      kind: 'request' as const,
      title: clip(knockWords(k), 500),
      detail: clip(k.note ? `“${k.note}” · ${k.key}: ${k.title}` : `${k.key}: ${k.title}`, 64_000),
      from: clip(k.name, 100),
      ...(topic ? { topic } : {}),
      askedAt: k.at,
      actions: [
        { label: 'Let In as Editor', tone: 'main' as const, method: 'team.answerKnock', args: [k.id, 'contribute'] },
        { label: 'Not Now', tone: 'danger' as const, method: 'team.answerKnock', args: [k.id, 'decline'] },
        { label: 'Let In as Viewer', tone: 'plain' as const, method: 'team.answerKnock', args: [k.id, 'view'] },
      ],
    };
  });
}

/** A friend who opened a link to one of your chats: let them in, or not now. A viewer is the main choice. */
function chatKnockItems(state: DomainState): NeedsYou[] {
  return state.chatKnocks.map((k) => {
    const topic = chatTopic(`ws:${k.workspaceId}`);
    return {
      id: `chat-knock:${k.id}`,
      kind: 'request' as const,
      title: clip(chatKnockWords(k), 500),
      detail: chatKnockSees(k),
      from: clip(k.name, 100),
      ...(topic ? { topic } : {}),
      askedAt: k.at,
      actions: [
        { label: k.role ? 'Let In' : 'Let In as Viewer', tone: 'main' as const, method: 'chats.answerKnock', args: [k.id, k.role ?? 'view'] },
        { label: 'Not Now', tone: 'danger' as const, method: 'chats.answerKnock', args: [k.id, 'decline'] },
        ...(k.role ? [] : [{ label: 'Let In as Editor', tone: 'plain' as const, method: 'chats.answerKnock', args: [k.id, 'contribute'] }]),
      ],
    };
  });
}

/**
 * Whales shared with friends: one they offer, a change of theirs that would run here, a variable they lack.
 * No code and no value: names and words. So a yes to what would run on the computer is given there, where
 * all of it shows; the phone tells of it, and can say no.
 */
const ON_THE_COMPUTER = 'Your computer shows all of what it would run:';
function whaleItems(state: DomainState): NeedsYou[] {
  const { offers, shares, asks } = state.whales;
  return [
    ...offers.map((o) => ({
      id: `whale-offer:${o.id}`,
      kind: 'request' as const,
      title: clip(offerWords(o), 500),
      detail: clip(`${offerSees(o)} ${ON_THE_COMPUTER} accept it there.`, 64_000),
      from: clip(o.name, 100),
      askedAt: o.at,
      actions: [
        { label: 'Decline', tone: 'danger' as const, method: 'sentinel.shareAnswer', args: [o.id, false, o.version] },
      ],
    })),
    ...shares.flatMap((x) => {
      const topic = sentinelTopic(x.sentinelId);
      const whale = sentinelById(state.sentinel, x.sentinelId);
      if (!x.waits || x.waits.later || !whale) return [];
      return [{
        id: `whale-change:${x.id}`,
        kind: 'request' as const,
        title: clip(waitsWords(x, botOf(whale).name), 500),
        detail: clip(`They want to change ${changeWords(x.waits.changes)}. Until you say yes, your computer goes on as before. ${ON_THE_COMPUTER} say yes there.`, 64_000),
        from: clip(x.name, 100),
        ...(topic ? { topic } : {}),
        askedAt: x.waits.at,
        actions: [
          { label: 'Not Now', tone: 'plain' as const, method: 'sentinel.shareUse', args: [x.sentinelId, false, x.waits.version] },
        ],
      }];
    }),
    ...shares.flatMap((x) => {
      const topic = sentinelTopic(x.sentinelId);
      const whale = sentinelById(state.sentinel, x.sentinelId);
      if (!x.canGive || x.canGive.later || !whale) return [];
      const { names } = x.canGive;
      return [{
        id: `whale-give:${x.id}`,
        kind: 'request' as const,
        title: clip(canGiveWords(x, botOf(whale).name, names), 500),
        detail: clip(canGiveSees(x, names), 64_000),
        from: clip(x.name, 100),
        ...(topic ? { topic } : {}),
        actions: [
          { label: 'Share', tone: 'main' as const, method: 'sentinel.shareGive', args: [x.sentinelId, [...names], true] },
          { label: 'Not Now', tone: 'plain' as const, method: 'sentinel.shareGive', args: [x.sentinelId, [...names], false] },
        ],
      }];
    }),
    ...asks.map((a) => {
      const topic = sentinelTopic(a.sentinelId);
      return {
        id: `whale-var:${a.id}`,
        kind: 'request' as const,
        title: clip(varAskWords(a), 500),
        detail: clip(varAskSees(a), 64_000),
        from: clip(a.name, 100),
        ...(topic ? { topic } : {}),
        askedAt: a.at,
        actions: [
          { label: 'Send It', tone: 'main' as const, method: 'sentinel.shareSend', args: [a.id, true] },
          { label: 'Don’t Send', tone: 'danger' as const, method: 'sentinel.shareSend', args: [a.id, false] },
        ],
      };
    }),
  ];
}

/** "Send 1 Key", "Send 14 Keys". */
const keysLabel = (verb: string, n: number): string => `${verb} ${n === 1 ? '1 Key' : `${n} Keys`}`;

/**
 * A teammate asking for .env keys their Mac lacks (BLG-1071): the key names only (never a value),
 * then Send them all once, Don't Send, or Always for This Team. Picking some is on the Mac.
 */
function teamEnvItems(state: DomainState): NeedsYou[] {
  return (state.team.envAsks ?? []).map((a) => ({
    id: `team-env:${a.id}`,
    kind: 'request' as const,
    title: clip(teamEnvWords(a), 500),
    detail: clip(`${teamEnvDetail(a.wants)}. Only these go, over your encrypted link, and nothing they already have changes.`, 64_000),
    from: clip(a.name, 100),
    askedAt: a.at,
    actions: [
      { label: keysLabel('Send', wantedKeys(a.wants)), tone: 'main' as const, method: 'team.envDecide', args: [a.id, 'once'] },
      { label: 'Don’t Send', tone: 'danger' as const, method: 'team.envDecide', args: [a.id, 'never'] },
      { label: 'Always for This Team', tone: 'plain' as const, method: 'team.envDecide', args: [a.id, 'always'] },
    ],
  }));
}

/**
 * A teammate has .env keys this Mac lacks (BLG-1363): names only, then Ask them for all of them, or
 * Not Now. Nothing is asked before; picking some is on the Mac.
 */
function teamEnvOfferItems(state: DomainState): NeedsYou[] {
  return (state.team.envOffers ?? []).map((o) => ({
    id: `team-env-offer:${o.id}`,
    kind: 'request' as const,
    title: clip(teamOfferWords(o), 500),
    detail: clip(`${teamEnvDetail(o.wants)}. Ask ${o.name} for them? They see the names and choose what to send.`, 64_000),
    from: clip(o.name, 100),
    askedAt: o.at,
    actions: [
      { label: keysLabel('Ask for', wantedKeys(o.wants)), tone: 'main' as const, method: 'team.envOfferAsk', args: [o.id] },
      { label: 'Not Now', tone: 'danger' as const, method: 'team.envOfferSkip', args: [o.id] },
    ],
  }));
}

/** A teammate shared env values newer than yours (BLG-1071): names only, Use Them or Not Now. */
function teamShareItems(state: DomainState): NeedsYou[] {
  return (state.team.envShares ?? [])
    .filter((s) => !s.accepted)
    .map((s) => ({
      id: `team-env-share:${s.id}`,
      kind: 'request' as const,
      title: clip(teamShareWords(s), 500),
      detail: clip(`${teamShareDetail(s.keys)}. It comes over your encrypted link from whoever on the team has it.`, 64_000),
      from: clip(s.name, 100),
      askedAt: s.at,
      actions: [
        { label: 'Use Them', tone: 'main' as const, method: 'team.envUse', args: [s.id] },
        { label: 'Not Now', tone: 'plain' as const, method: 'team.envSkip', args: [s.id] },
      ],
    }));
}

/**
 * Shared plans (BLG-225): a teammate's suggested change to a plan of yours (Apply / Set Aside). A plan
 * a teammate shared with you waits on nobody here: its owner approves it; you read it and comment.
 */
function sharedPlanItems(state: DomainState): NeedsYou[] {
  const mine = Object.values(state.team.planShares).flatMap((share) => {
    const plan = state.plans.plans.find((p) => p.id === share.planId);
    if (!plan) return [];
    return share.reviews
      .filter((r) => r.kind === 'suggest' && !r.settled)
      .map((r) => ({
        id: `team-suggest:${r.id}`,
        kind: 'decision' as const,
        title: clip(`${r.name} suggests ${r.ops?.length === 1 ? 'a change' : `${r.ops?.length ?? 0} changes`} to “${planTitle(plan)}”`, 500),
        ...(r.text ? { detail: clip(r.text, 64_000) } : {}),
        from: clip(r.name, 100),
        ...(planTopic(plan.id) ? { topic: planTopic(plan.id)! } : {}),
        askedAt: r.at,
        actions: [
          { label: 'Apply', tone: 'main' as const, method: 'team.applySuggestion', args: [plan.id, r.id] },
          { label: 'Set Aside', tone: 'danger' as const, method: 'team.dismissSuggestion', args: [plan.id, r.id] },
        ],
      }));
  });
  return mine;
}

/**
 * Sentinel runs waiting for you (docs/sentinel.md §5): a merge that passed its checks and review,
 * held for your Merge. The detail is the merge step's own line (the checks, Claude's review).
 */
function sentinelItems(state: DomainState): NeedsYou[] {
  const s = state.sentinel;
  if (!s.enabled) return [];
  // What one asked you in its own chat (docs/sentinel-bots.md): each answer a button, none of them a swipe's.
  const asked = (s.chats?.chats ?? []).flatMap(({ ask, channel, sentinelId }): NeedsYou[] => {
    const sn = ask && sentinelId ? sentinelById(s, sentinelId) : undefined;
    const topic = convTopic(channel);
    if (!ask || !sn) return [];
    return [
      {
        id: `sentinel-ask:${ask.id}`,
        kind: 'decision',
        title: clip(ask.text, 500),
        from: clip(botOf(sn).name, 100),
        ...(topic ? { topic } : {}),
        askedAt: Math.round(ask.at),
        actions: ask.choices.slice(0, 4).map((choice) => ({ label: clip(choice, 40), tone: 'plain' as const, method: 'sentinel.answer', args: [sn.id, ask.id, choice] })),
      },
    ];
  });
  const waiting = s.runs.flatMap((r) => {
    const sn = r.state === 'needs-you' ? sentinelById(s, r.sentinelId) : undefined;
    if (!sn) return [];
    const at = sn.steps.findIndex((st) => st.kind === 'merge');
    const step = at >= 0 ? (r.steps.find((x) => x.id === sn.steps[at]!.id) ?? r.steps[at]) : undefined;
    const detail = [step?.why ? firstLine(step.why, 2000) : '', r.pr ? `Pull request #${r.pr.number}` : ''].filter(Boolean).join('\n');
    const topic = sentinelTopic(sn.id);
    return [
      {
        id: `sentinel:${r.id}`,
        kind: 'decision' as const,
        title: clip(firstLine(r.headline, 500) || `${sn.name} waits for you`, 500),
        ...(detail ? { detail: clip(detail, 64_000) } : {}),
        from: clip(sn.name, 100),
        ...(topic ? { topic } : {}),
        askedAt: Math.round(step?.startedAt ?? r.startedAt),
        actions: [
          { label: 'Merge', tone: 'main' as const, method: 'sentinel.decide', args: [r.id, 'merge'] },
          { label: 'Not Now', tone: 'danger' as const, method: 'sentinel.decide', args: [r.id, 'skip'] },
        ],
      },
    ];
  });
  // What can't wait among their loose ends. The rest stays with its whale: a list of all of them would bury these.
  const pressing = shownEnds(s.pod?.ends, Date.now()).flatMap((e): NeedsYou[] => {
    const sn = e.urgency === 'now' && e.state === 'waiting' ? sentinelById(s, e.sentinelId) : undefined;
    const topic = sn && sentinelTopic(sn.id);
    if (!sn) return [];
    return [
      {
        id: `sentinel-end:${e.id}`,
        kind: 'decision',
        title: clip(e.title, 500),
        detail: clip(e.why, 64_000),
        from: clip(botOf(sn).name, 100),
        ...(topic ? { topic } : {}),
        askedAt: Math.round(e.at),
        actions: [...e.options.slice(0, 3).map((o) => ({ label: clip(o.label, 40), tone: 'plain' as const, method: 'sentinel.endTap', args: [e.id, o.label] })), { label: 'Not Important', tone: 'plain' as const, method: 'sentinel.endSettle', args: [e.id, 'ignored'] }],
      },
    ];
  });
  return [...waiting, ...asked, ...pressing];
}

/**
 * A dialogue between your agents waiting on you: one proposed from the composer (confirm its caps)
 * or paused at its cap (Continue?). One a friend chairs is theirs to decide, not yours.
 */
function dialogueItems(state: DomainState): NeedsYou[] {
  return Object.values(state.dialogues ?? {}).flatMap((d) => {
    if (d.remoteChair || (d.status !== 'paused' && d.status !== 'proposed')) return [];
    const topic = convTopic(d.channel ?? 'room');
    const what = clip(firstLine(d.topic, 200), 200);
    const base = { id: `dialogue:${d.id}`, kind: 'decision' as const, from: d.participants.map((p) => p.agent.label).join(' and '), ...(topic ? { topic } : {}), askedAt: Math.round(d.updatedAt) };
    return [
      d.status === 'paused'
        ? {
            ...base,
            title: clip(`Your agents paused after ${d.turns.filter((t) => t.by !== 'person').length} turns: continue?`, 500),
            detail: what,
            actions: [
              { label: 'Continue', tone: 'main' as const, method: 'dialogues.continue', args: [d.id] },
              { label: 'Stop', tone: 'danger' as const, method: 'dialogues.stop', args: [d.id] },
            ],
          }
        : {
            ...base,
            title: 'Start this dialogue between your agents?',
            detail: what,
            actions: [
              { label: 'Start', tone: 'main' as const, method: 'dialogues.confirm', args: [d.id] },
              { label: 'Cancel', tone: 'danger' as const, method: 'dialogues.stop', args: [d.id] },
            ],
          },
    ];
  });
}

/** A Plastic main folder that couldn't take a merged task's work by itself (B2-146): why, until it updates. */
function mainStuckItems(state: DomainState): NeedsYou[] {
  return Object.entries(state.mainStuck ?? {}).map(([projectId, s]) => ({
    id: `main-stuck:${projectId}:${s.at}`,
    kind: 'request' as const,
    // Why, in the title: the Mac's list shows only the title, and the files in the way are what you need to see.
    title: clip(`${s.project}: the main folder didn’t update after ${s.task} merged. ${s.why}`, 500),
    from: clip(s.project, 100),
    askedAt: s.at,
    // One press hands the stuck update to the agent (B22-69), as the project home's Let Your Agent Handle It does.
    actions: [
      { label: 'Let Your Agent Handle It', tone: 'main' as const, method: 'git.askClaude', args: [projectId, clip(s.why, 2000)] },
      { label: 'Got It', tone: 'plain' as const, method: 'needs.dismiss', args: [`main-stuck:${projectId}:${s.at}`] },
    ],
  }));
}

/** A kept copy on another place whose chat was archived or deleted here: delete it too, or leave it there. */
function leftCopyItems(state: DomainState): NeedsYou[] {
  return (state.placeRuns ?? []).flatMap((r) =>
    r.leftAt === undefined
      ? []
      : [
          {
            id: `left-copy:${r.id}:${r.leftAt}`,
            kind: 'request' as const,
            title: clip(`“${r.name}” is put away, but its kept copy is still on ${r.place}. Delete that copy too?`, 500),
            from: clip(r.place, 100),
            askedAt: r.leftAt,
            actions: [
              { label: 'Delete Copy', tone: 'danger' as const, method: 'machines.runs.remove', args: [r.id] },
              { label: 'Leave It There', tone: 'plain' as const, method: 'machines.runs.leave', args: [r.id] },
            ],
          },
        ],
  );
}

/** Everything waiting for you, in no order and uncut (needsYou sorts and keeps 50), minus what you dismissed. */
export function allNeeds(state: DomainState): NeedsYou[] {
  const dismissed = state.dismissedNeeds ?? [];
  const all = waitingNeeds(state);
  return dismissed.length ? all.filter((n) => !dismissed.includes(n.id)) : all;
}

/** Everything waiting for you, dismissed or not. */
export function waitingNeeds(state: DomainState): NeedsYou[] {
  // A paused or archived plan asks nothing (BLG-75): its conversations' asks wait there, quietly.
  const quiet = quietPlanChannels(state);
  const loud = (channel: string | undefined): boolean => channel === undefined || !quiet.has(channel);
  return [
    ...state.approvals.filter((a) => loud(a.channel)).map((a) => approvalItem(state, a)),
    ...state.questions.filter((q) => loud(q.channel)).map((q) => questionItem(state, q)),
    ...state.gateway.tasks.flatMap((t) => gatewayItems(state, t)),
    ...state.plans.plans.filter((p) => (p.status !== 'done' || Boolean(planMainMerge(p)?.merge.conflict?.binary?.length)) && !p.closedAt && !p.movedTo).flatMap((p) => planItems(p, progressOf(state, p))),
    ...knockItems(state),
    ...joinItems(state),
    ...offerItems(state),
    ...callItems(state),
    ...teamOfferItems(state),
    ...assignedItems(state),
    ...worktreeKnockItems(state),
    ...chatKnockItems(state),
    ...whaleItems(state),
    ...teamEnvItems(state),
    ...teamEnvOfferItems(state),
    ...teamShareItems(state),
    ...sharedPlanItems(state),
    ...sentinelItems(state),
    ...dialogueItems(state),
    ...mainStuckItems(state),
    ...leftCopyItems(state),
    ...factoryNeeds(state.factories, (n) => {
      // An older factory sends every run: the copy of its sentinel here says whether it's told.
      const s = n.ok ? sentinelById(state.sentinel, n.sentinel) : undefined;
      return s !== undefined && !isToldOf(s, state.sentinel.runs.find((r) => r.id === n.id) ?? { state: 'done' });
    }),
  ];
}

/** What waits for you now, in no order: allNeeds less what's in Later till its time (BLG-74). The phone's Needs You and the Mac's bell. */
export function neededNow(state: DomainState): NeedsYou[] {
  return allNeeds(state).filter((n) => !inLater(state, n));
}

const putsAway = (a: NeedsYou['actions'][number]): boolean => a.method === 'needs.dismiss';

/** Only news: every button it has just puts it away (Got It). Mark All Read takes these. */
export const isOnlyNews = (n: Pick<NeedsYou, 'actions'>): boolean => n.actions.length > 0 && n.actions.every(putsAway);

/**
 * Has a button of its own that puts it away and answers nobody (Got It, Not Now on work ready to
 * pick up). Clear All takes these; an approval, a question or a request stays until you answer it.
 */
export const canPutAway = (n: Pick<NeedsYou, 'actions'>): boolean => n.actions.some(putsAway);

/**
 * What a phone hears of as new: what waits for you and wasn't `seen` before (none on the first call,
 * when nothing is news). One in Later or in a muted chat (BLG-76) counts as seen, so its time ending, or Unmute, replays nothing (BLG-74).
 */
export function freshNeeds(state: DomainState, seen: ReadonlySet<string> | undefined): { readonly fresh: NeedsYou[]; readonly seen: Set<string> } {
  return { fresh: seen ? pushNeeds(state).filter((n) => !seen.has(n.id)) : [], seen: new Set(allNeeds(state).map((n) => n.id)) };
}

/** Whether a need is about a chat or plan in Later: its topic names the conversation. */
function inLater(state: DomainState, n: NeedsYou): boolean {
  const place = n.topic?.startsWith('conv:') ? n.topic.slice(5) : n.topic?.startsWith('plan:') ? n.topic : undefined;
  return place !== undefined && laterUntil(state, place) !== undefined;
}

/** What may reach a phone as a push: what waits for you, less what's about a chat or plan you muted (BLG-76). Its topic names the conversation. */
export function pushNeeds(state: DomainState): NeedsYou[] {
  return needsYou(state).filter((n) => {
    const place = n.topic?.startsWith('conv:') ? n.topic.slice(5) : n.topic?.startsWith('plan:') ? n.topic : undefined;
    return place === undefined || !mutedChat(state, place);
  });
}

/** The request a notice is about: its `need`, or the approval or question it names (`ref`). */
export function noticeNeed(n: Pick<Notice, 'need' | 'ref' | 'tag'>): string | undefined {
  if (n.need) return n.need;
  if (n.ref === undefined) return undefined;
  return n.tag === 'approval' ? `approval:${n.ref}` : `question:${n.ref}`;
}

/** A notice's `need` names this item: its id, or the start of it (`gwq:<task>` for that task's question). */
export const needMatches = (id: string, need: string): boolean => id === need || id.startsWith(`${need}:`);

/**
 * Everything waiting for you, oldest first: approvals, Claude's questions, friends' requests, plan
 * decisions. What's in Later waits for its time (BLG-74), except `withLater`: inside its own chat.
 */
export function needsYou(state: DomainState, opts: { readonly withLater?: boolean } = {}): NeedsYou[] {
  // Another computer of yours asks: your phone hears it from that one, once (BLG-1786).
  const own = withoutMirrors(state);
  const items = opts.withLater ? allNeeds(own) : neededNow(own);
  // Oldest first; what has no time (Claude's questions) counts as just asked.
  const at = (n: NeedsYou): number => n.askedAt ?? Number.MAX_SAFE_INTEGER;
  return items.sort((a, b) => at(a) - at(b)).slice(0, 50);
}
