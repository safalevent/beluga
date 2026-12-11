import type { PendingQuestion } from '../core/collab-store.js';
import type { BelugaClient } from '../ipc/client.js';
import type { SharedTab } from '../core/store.js';
import { SKIPPED_ANSWER, chosenOf, isSettled, joinTicks, multiKey, questionAt, ticksAnswer } from '../shared/question-group.js';
import { runInviteUiAction } from './invite-actions.js';
import type { MenuContext } from './menu-actions.js';
import type { MenuKind } from './menus.js';
import type { UiAction } from './workspace-models.js';

/** The question a card is showing now: the one you went to (`at`), else the first not answered yet. */
export function currentQuestion(q: PendingQuestion, at?: number) {
  return q.question.kind === 'question' ? q.question.questions[questionAt(q.question.questions, q.picked, at)] : undefined;
}

/** Record one answer. A question asked alone goes to Claude with it; a group waits for Send, so you can still go back. */
function record(client: BelugaClient, q: PendingQuestion, question: string, answer: string): void {
  void client.api.questions.pick(q.qid, question, answer);
  if (q.question.kind === 'question' && q.question.questions.length === 1) void client.api.questions.answer(q.qid, { kind: 'answers', answers: { [question]: answer } });
}

/** A click (or number key) on a question card. → whether you're done with the question on it: the card moves on. */
export function answerQuestion(client: BelugaClient, action: Extract<UiAction, { type: 'answer' }>): boolean {
  const q = client.store.getState().questions.find((x) => x.qid === action.qid);
  if (!q) return false;
  const answer = client.api.questions.answer;
  const questions = q.question.kind === 'question' ? q.question.questions : [];
  const current = questions.find((x) => x.question === action.question) ?? currentQuestion(q);
  switch (action.pick) {
    case 'skip':
      void answer(q.qid, { kind: 'skip' });
      return true;
    case 'approve':
      void answer(q.qid, { kind: 'plan', approve: true, feedback: '' });
      return true;
    case 'revise':
      void answer(q.qid, { kind: 'plan', approve: false, feedback: '' });
      return true;
    case 'send':
      if (!isSettled(questions, q.picked)) return false;
      void answer(q.qid, { kind: 'answers', answers: Object.fromEntries(questions.map((x) => [x.question, q.picked[x.question]!])) });
      return true;
    case 'skip_one':
      if (!current) return false;
      record(client, q, current.question, SKIPPED_ANSWER);
      return true;
    case 'done':
      if (!current) return false;
      record(client, q, current.question, ticksAnswer(chosenOf(q.picked, current)));
      return true;
    case 'option': {
      if (!current || !action.label) return false;
      if (!current.multiSelect) {
        record(client, q, current.question, action.label);
        return true;
      }
      // Multi-select: toggle, then "Done" goes on. Back on one already answered, each toggle changes its answer.
      const chosen = new Set(chosenOf(q.picked, current));
      if (chosen.has(action.label)) chosen.delete(action.label);
      else chosen.add(action.label);
      void client.api.questions.pick(q.qid, multiKey(current.question), joinTicks(chosen));
      if (q.picked[current.question] !== undefined) void client.api.questions.pick(q.qid, current.question, ticksAnswer(chosen));
      return false;
    }
  }
}

/** Typed text while a card is waiting: your own answer (to the question you went to), or what to change in the plan. */
export function answerTyped(client: BelugaClient, q: PendingQuestion, text: string, at?: number): void {
  if (q.question.kind === 'plan') return void client.api.questions.answer(q.qid, { kind: 'plan', approve: false, feedback: text });
  const current = currentQuestion(q, at);
  if (current) record(client, q, current.question, text);
}

/** Number keys pick options on the card (1 = first option). */
export function answerByNumber(client: BelugaClient, q: PendingQuestion, n: number): boolean {
  const current = currentQuestion(q);
  const option = current?.options[n - 1];
  if (!option) return false;
  answerQuestion(client, { type: 'answer', qid: q.qid, pick: 'option', label: option.label, question: current?.question });
  return true;
}

/** Open a workspace someone shared with you: its chat, files, read-only shell, or what changed. */
export function openShared(client: BelugaClient, owner: string, id: string, tab: SharedTab = 'chat'): void {
  const latest = client.store.getState();
  const w = latest.shared.find((x) => x.owner === owner && x.id === id);
  if (!w) return;
  client.store.dispatch({ type: 'view', view: { kind: 'shared', owner, id, tab } });
  if (tab === 'files') void client.api.files.browseTo({ owner, share: w.share, path: '' });
  // The shell starts by listing the top folder, so there's something to click right away.
  if (tab === 'terminal' && !latest.shells[id]?.entries.length) void client.api.shell.run(id, 'ls');
  if (tab === 'diff') void client.api.diff.load(id);
}

function runWorkspaceShare(ctx: MenuContext, wsId: string, id: string): boolean {
  const sharing = ctx.client.api.sharing;
  const [verb, peerId] = id.split(':') as [string, string | undefined];
  if (!peerId) return false;
  if (verb === 'ws-contribute' || verb === 'ws-view') {
    void sharing.invite(wsId, peerId, verb === 'ws-contribute' ? 'contribute' : 'view');
    ctx.patchUi({ menu: { menu: { kind: 'ws_share', id: wsId }, selected: 0 } });
    return true;
  }
  if (verb === 'ws-remove') {
    void sharing.remove(wsId, peerId);
    ctx.patchUi({ menu: { menu: { kind: 'ws_share', id: wsId }, selected: 0 } });
    return true;
  }
  return false;
}

/** Menu options for sharing, people and the room. Returns false when it isn't one of these. */
export function runCollabOption(ctx: MenuContext, menu: MenuKind, id: string): boolean {
  const { client, patchUi, typeInto } = ctx;
  const { api } = client;
  const latest = client.store.getState();
  if (menu.kind === 'ws_share' && runWorkspaceShare(ctx, menu.id, id)) return true;
  if (menu.kind === 'invite_person' && id.startsWith('inv:')) {
    void api.sharing.invite(id.slice(4), menu.peerId, 'contribute');
    return true;
  }
  if (menu.kind === 'share_folder' && id.startsWith('sf-dir:')) {
    patchUi({ menu: { menu: { kind: 'share_who', dir: id.slice('sf-dir:'.length) }, selected: 0 } });
    return true;
  }
  if (menu.kind === 'share_folder' && id.startsWith('sf-stop:')) {
    void api.session.unshareFolder(id.slice('sf-stop:'.length));
    return true;
  }
  if (menu.kind === 'share_who') {
    if (id === 'sw-all' || id === 'sw-all-rw') void api.session.shareFolder(menu.dir, id === 'sw-all-rw');
    else if (id.startsWith('sw-peer:')) void api.session.shareFolder(menu.dir, false, [id.slice('sw-peer:'.length)]);
    else return false;
    return true;
  }
  const peer = menu.kind === 'person' ? latest.peers[menu.index] : undefined;
  switch (id) {
    case 'sf-type':
      typeInto('/share ~/');
      return true;
    case 'sh-chat':
    case 'sh-files':
      if (menu.kind === 'shared') openShared(client, menu.owner, menu.id, id === 'sh-files' ? 'files' : 'chat');
      return true;
    case 'sh-leave':
      if (menu.kind === 'shared') void api.sharing.leave(menu.owner, menu.id);
      return true;
    case 'clear-everyone':
    case 'clear-mine':
    case 'clear-fresh':
      if (menu.kind === 'clear') void api.session.clearChat(menu.channel, { everyone: id === 'clear-everyone', fresh: id === 'clear-fresh' });
      return true;
    case 'person-invite-ws':
      if (peer) patchUi({ menu: { menu: { kind: 'invite_person', peerId: peer.peerId }, selected: 0 } });
      return true;
    case 'person-share':
    case 'share-folder':
      patchUi({ menu: { menu: { kind: 'share_folder', launchDir: client.launchDir, mine: latest.myShares }, selected: 0 } });
      return true;
    case 'person-remove':
      if (peer) void api.session.removePerson(peer.peerId);
      return true;
    case 'room-new-link':
      void api.session.newInviteLink();
      return true;
    case 'room-close':
    case 'room-open':
      void api.session.setRoomOpen(id === 'room-open');
      return true;
    case 'leave-room':
      void api.session.quit();
      return true;
    default:
      return false;
  }
}

/** UI actions for collaboration (question cards, shared workspaces, plan mode, sharing). */
export function runCollabUiAction(ctx: MenuContext, action: UiAction): boolean {
  const { client, patchUi } = ctx;
  if (runInviteUiAction(client, action)) return true;
  switch (action.type) {
    case 'answer':
      if (answerQuestion(client, action)) patchUi({ askAt: undefined });
      if (action.pick === 'approve' || action.pick === 'revise') patchUi({ planFull: undefined, planScroll: 0 });
      return true;
    case 'question_at':
      patchUi({ askAt: action.at === undefined ? undefined : { qid: action.qid, at: action.at } });
      return true;
    case 'plan_full':
      patchUi({ planFull: action.qid, planScroll: 0, focus: 'chat' });
      return true;
    case 'plan_toggle':
      void client.api.session.setPlanMode(action.channel, !client.store.getState().planMode[action.channel]);
      return true;
    case 'open_shared':
      openShared(client, action.owner, action.id, action.tab);
      patchUi({ focus: action.tab === 'files' ? 'files' : action.tab === 'diff' ? 'main' : 'chat', chatScroll: 0, ...(action.tab === 'diff' || action.tab === 'files' ? { entered: true } : {}) });
      return true;
    case 'shared_menu':
      patchUi({ menu: { menu: { kind: 'shared', owner: action.owner, id: action.id }, selected: 0 } });
      return true;
    case 'ws':
      if (action.action !== 'share') return false;
      patchUi({ menu: { menu: { kind: 'ws_share', id: action.id }, selected: 0 } });
      return true;
    default:
      return false;
  }
}
