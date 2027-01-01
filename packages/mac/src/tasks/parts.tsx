import { activityOf } from '@beluga/ui/workspace-models.js';
import { liveFrom } from '@beluga/core/plans/progress.js';
import { planEpicOf, planTitle } from '@beluga/core/plans/model.js';
import { pulseOf, pulseWords } from '@beluga/core/plans/watchdog.js';
import { type Issue, PRIORITIES, PRIORITY_INFO, PROVIDER_INFO, STATUS_INFO, boardOf, stageOf, stagesOf, isArchived, isOpen, isStartable, worktreeDoing, worktreeOf } from '@beluga/core/board/model.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Dot, IconButton, Tip, cx } from '../components/ui.js';
import { copyText } from '../lib/copy.js';
import { taskAsMarkdown } from '@beluga/core/board/task-copy.js';
import { taskLink } from '@beluga/shared/task-link.js';
import { useApp, useBeluga, toast } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { useClock } from '../plans/use-plans.js';
import { WaitingLine } from '../plans/WaitingLine.js';
import { LabelChip, PrChip } from './marks.js';
import { doneCount, dueText, onIt, onItTip, onItWords, toggleOpened } from './tasks-model.js';
import { OnBoardChip, RepoChip, useSeveralRepos, useVisitingFrom } from './boards.js';
import { blockersOf, doneOf, issueAt, kidsOf } from './board-index.js';
import type { AppState, LogItem } from '@beluga/core/store.js';
import { revealSubTasks, setTasksPrefs, tuckSubTasks, useTaskActions, useTasksPrefs } from './use-tasks.js';
import { ownPlaceWords, teammatesOf, workingOn } from '@beluga/core/team/model.js';
import { sameDeep } from '../lib/stable.js';
import { askAboutTask } from '../network/chat-model.js';
import { draftIn } from '../network/NetComposer.js';
import { IssueMark } from '../issues/task-bits.js';
import { useStartWithIn } from '../components/agent-options.js';
import { type StartMode, canPlanTasks, startModes, startOptsOn } from './use-task-start.js';
import { usePlaces } from '../machines/places.js';
import { moveTargets, startPlace } from './task-place-model.js';
import { useMyAgent } from '../lib/agent-words.js';
import { agentName } from '@beluga/shared/agent-label.js';
import type { AgentRef } from '@beluga/protocol.js';
import t from './tasks.module.css';
import { PersonButton } from '../network/PersonProfile.js';

const NONE: readonly never[] = [];

/** Who's working where, worked out once per log (every card on the board reads the same one). */
const lives = new WeakMap<readonly LogItem[], ReturnType<typeof liveFrom>>();
function liveOf(log: readonly LogItem[]): ReturnType<typeof liveFrom> {
  let live = lives.get(log);
  if (!live) lives.set(log, (live = liveFrom({ log, questions: [], approvals: [] })));
  return live;
}

/**
 * What a row and a card show besides the title: sub-tasks done, what blocks it, its worktree, labels, due date, pull request. `presence`: whether Claude at work there shows here (a card shows it under itself, in OnItLine).
 * `labelIcons`: labels as their icons alone, the name on hover (a list row: a quieter line).
 */
export function IssueMeta({ issue, compact, labels = true, labelIcons = false, progress: ring = true, presence = true }: { issue: Issue; compact?: boolean; labels?: boolean; labelIcons?: boolean; progress?: boolean; presence?: boolean }) {
  // Only what this issue shows, as plain values: a change elsewhere on the board doesn't render every card again.
  const done = useApp((s) => doneOf(s.board, issue).done);
  const total = useApp((s) => doneOf(s.board, issue).total);
  const progress = { done, total };
  // On a board of several repos: which one it runs in.
  const several = useSeveralRepos(issue);
  // On a repo's board from another board: which one it lives on.
  const from = useVisitingFrom(issue);
  // The epic it's part of (its parent).
  const epicKey = useApp((s) => (issue.parent ? issueAt(s.board, issue.parent)?.key : undefined));
  const epicTitle = useApp((s) => (issue.parent ? issueAt(s.board, issue.parent)?.title : undefined));
  const blocked = useApp((s) => blockersOf(s.board, issue).length);
  const waitsOn = useApp((s) => blockersOf(s.board, issue).map((b) => `${b.key} ${b.title}`).join(', '));
  const blockedBy = useApp((s) => blockersOf(s.board, issue).map((b) => b.key).join(', '));
  const last = worktreeOf(issue);
  const worktree = useApp((s) => (last && s.projects.some((p) => p.workspaces.some((w) => w.id === last && !w.archived)) ? last : undefined));
  const running = useApp((s) => (worktree ? activityOf(s.log, `ws:${worktree}`).running : false));
  // What its Claude is doing right now, and the messages waiting for it (the head Claude's, yours).
  // (Each read builds them anew: compared by value, or the store would re-render forever.)
  const run = useApp((s) => (worktree && running ? liveOf(s.log).run?.(`ws:${worktree}`) : undefined), sameDeep);
  const waiting = useApp((s) => (worktree && STATUS_INFO[issue.status].open ? liveOf(s.log).waiting?.(`ws:${worktree}`) : undefined), sameDeep) ?? NONE;
  const pulse = running ? pulseOf(run, false, undefined) : undefined;
  const now = useClock(pulse?.kind === 'working' || pulse?.kind === 'command');
  const doing = pulse && !compact ? pulseWords(pulse, now).sub : undefined;
  const due = issue.due ? dueText(issue.due) : undefined;
  // The plan (and milestone) it's part of.
  const plan = useApp((s) => (issue.plan ? s.plans.plans.find((x) => x.id === issue.plan!.id) : undefined));
  const milestone = plan && issue.plan ? (plan.body ?? plan.draft)?.milestones.find((m) => m.id === issue.plan!.milestone)?.title : undefined;
  // A plan's own epic, or one of its milestones'.
  // (Its plan and milestone apart: planEpicOf makes a new object each time, and a snapshot must stay the same.)
  const planEpic = (s: AppState) => (issue.origin === 'plan' && !issue.plan ? planEpicOf(s.plans, issue.id) : undefined);
  const epicPlan = useApp((s) => planEpic(s)?.plan);
  const epicMilestone = useApp((s) => planEpic(s)?.milestone);
  const epic = epicPlan ? { plan: epicPlan, milestone: epicMilestone } : undefined;
  return (
    <span className={cx(t.meta, compact && t.metaCompact)}>
      {issue.drafting ? (
        <span className={t.writing} aria-live="polite">
          <Dot tone="claude" live />
          The agent is writing…
        </span>
      ) : null}
      {issue.needsChecks && STATUS_INFO[issue.status].open ? (
        <Tip label="Kept out of review: an acceptance criterion is neither ticked nor explained">
          <span className={t.needsChecks}>Needs its checks</span>
        </Tip>
      ) : null}
      {plan && milestone ? (
        <Tip label={`Part of the plan “${(plan.body ?? plan.draft)?.title ?? ''}”, milestone “${milestone}”`}>
          <span className={t.planMark}>
            <Icon name="flag" size={11} />
            {compact ? null : milestone}
          </span>
        </Tip>
      ) : null}
      {epic ? (
        <Tip label={epic.milestone ? `A milestone of the plan “${planTitle(epic.plan)}”: its tasks are under it` : 'A plan: its milestones are under it, and their tasks under them'}>
          <span className={t.planMark}>
            <Icon name="flag" size={11} />
            {compact ? null : epic.milestone ? 'Milestone' : 'Plan'}
          </span>
        </Tip>
      ) : null}
      {blocked && STATUS_INFO[issue.status].open ? (
        <Tip label={`Waits on ${waitsOn}`}>
          <span className={t.blocked}>
            <Icon name="stopSign" size={11} />
            {compact ? blocked : `Blocked by ${blockedBy}`}
          </span>
        </Tip>
      ) : null}
      {epicKey ? (
        <Tip label={`Part of the epic ${epicKey} ${epicTitle ?? ''}`}>
          <span className={t.epicOf}>
            <Icon name="epic" size={11} />
            {epicKey}
          </span>
        </Tip>
      ) : null}
      {ring && progress.total ? (
        <Tip label={`${progress.done} of ${progress.total} sub-tasks done`}>
          <span className={t.progress}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="6" cy="6" r="4.6" className={t.progressTrack} />
              <circle cx="6" cy="6" r="4.6" className={t.progressDone} strokeDasharray={`${(progress.done / progress.total) * 28.9} 28.9`} transform="rotate(-90 6 6)" />
            </svg>
            {progress.done}/{progress.total}
          </span>
        </Tip>
      ) : null}
      <IssueMark issue={issue} compact={compact} />
      {from ? <OnBoardChip boardId={from} compact={compact} /> : null}
      {/* A plan's epics run nowhere: their tasks say where. */}
      {several && !from && !epic ? <RepoChip projectId={issue.projectId} compact={compact} /> : null}
      {labels ? issue.labels.slice(0, compact ? 3 : 4).map((l) => <LabelChip key={l} label={l} projectId={boardOf(issue)} iconOnly={compact || labelIcons} />) : null}
      {due ? (
        <span className={cx(t.due, due.late && STATUS_INFO[issue.status].open && t.dueLate)}>
          <Icon name="calendar" size={11} />
          {due.text}
        </span>
      ) : null}
      {!presence ? null : running ? (
        <Tip label={doing ? `Agent: ${doing}` : 'The agent is working on it'}>
          <span className={t.working}>
            <Dot tone="claude" live />
            {doing ? <span className={t.nowStep}>{doing}</span> : null}
          </span>
        </Tip>
      ) : worktree && !issue.pr ? (
        <Tip label={issue.branch ? `In worktree on ${issue.branch}` : 'Has a worktree'}>
          <span className={t.worktreeMark}>
            <Icon name="branch" size={11} />
          </span>
        </Tip>
      ) : null}
      {issue.pr ? <PrChip pr={issue.pr} /> : null}
      {waiting.length ? <WaitingLine waiting={waiting} /> : null}
    </span>
  );
}

/**
 * Who's on a task right now, under its card (BLG-278): their avatars, a soft ring turning round each
 * one whose Claude is at work, and a line moving along the card's bottom edge while any is. Who it's
 * for is the avatar on top; this is who's doing it (you, from your worktree; teammates, from theirs).
 */
export function OnItLine({ issue, self }: { issue: Issue; self: { readonly id: string; readonly name: string } }) {
  const last = worktreeOf(issue);
  const worktree = useApp((s) => (last && STATUS_INFO[issue.status].open && s.projects.some((p) => p.workspaces.some((w) => w.id === last && !w.archived)) ? last : undefined));
  const running = useApp((s) => (worktree ? activityOf(s.log, `ws:${worktree}`).running : false));
  const run = useApp((s) => (worktree && running ? liveOf(s.log).run?.(`ws:${worktree}`) : undefined), sameDeep);
  // What it's doing is only in the tooltip, as of now: the card just says working (no ticking step and timer on every card).
  const pulse = running ? pulseOf(run, false, undefined) : undefined;
  const doing = pulse ? pulseWords(pulse, Date.now()).sub : undefined;
  const mates = useApp((s) => (STATUS_INFO[issue.status].open ? workingOn(s.team, issue.id) : NONE), sameDeep);
  const people = onIt(self, { here: Boolean(worktree), running }, mates);
  // On another computer of yours, or where that one started it (BLG-1901).
  const elsewhere = useApp((s) => (STATUS_INFO[issue.status].open ? ownPlaceWords(s.team, issue.id) : undefined));
  if (!people.length && !elsewhere) return null;
  const live = people.some((p) => p.running);
  return (
    <div className={t.onIt}>
      <span className={t.onItFaces}>
        {people.slice(0, 3).map((p) => (
          <Tip key={p.peerId} label={onItTip(p, p.you ? doing : undefined)}>
            <span className={cx(t.onItFace, p.running && t.onItLive)} aria-label={onItTip(p, p.you ? doing : undefined)}>
              {p.you ? (
                <Avatar name={p.name} id={p.peerId} size={16} />
              ) : (
                <PersonButton peerId={p.peerId} name={p.name}>
                  <Avatar name={p.name} id={p.peerId} size={16} />
                </PersonButton>
              )}
            </span>
          </Tip>
        ))}
      </span>
      {elsewhere ? <Icon name="laptop" size={12} /> : null}
      <span className={t.onItWords}>{[people.length ? onItWords(people) : undefined, elsewhere].filter(Boolean).join(' · ')}</span>
      {live ? <span className={t.onItSheen} aria-hidden="true" /> : null}
    </div>
  );
}

/** An epic's sub-tasks done, as a bar across its card (canceled ones left out). */
export function EpicBar({ issue }: { issue: Issue }) {
  const done = useApp((s) => doneOf(s.board, issue).done);
  const total = useApp((s) => doneOf(s.board, issue).total);
  const all = useApp((s) => kidsOf(s.board, issue).length);
  const words = total ? `${done} of ${total} done` : `${all} sub-task${all === 1 ? '' : 's'}, all canceled`;
  return (
    <span className={t.epicBar} role="img" aria-label={`Sub-tasks: ${words}`}>
      <span className={t.epicTrack}>
        <span className={t.epicFill} style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </span>
      <span className={t.epicCount}>{words}</span>
      <TuckButton issue={issue} />
    </span>
  );
}

/**
 * The eye on an epic: its sub-tasks start tucked under it (the epic's card stands for them); the
 * eye pops them out, one after another, or tucks them back the same way, last one first. Always there, never behind a menu;
 * tinted, with how many, while they're tucked away. Your choice alone: others' boards don't change.
 */
export function TuckButton({ issue }: { issue: Issue }) {
  const opened = useTasksPrefs().opened;
  const away = !opened.includes(issue.id);
  const n = useApp((s) => kidsOf(s.board, issue).length);
  const label = away ? `Show its ${n} sub-task${n === 1 ? '' : 's'}` : 'Tuck its sub-tasks under it';
  // A press here isn't the card's: no drag, no opening the task.
  const stop = (e: { stopPropagation: () => void }): void => e.stopPropagation();
  return (
    <Tip label={label}>
      <button
        type="button"
        className={cx(t.tuck, away && t.tuckAway)}
        aria-label={label}
        aria-pressed={away}
        onPointerDown={stop}
        onMouseDown={stop}
        onKeyDown={stop}
        onClick={(e) => {
          e.stopPropagation();
          if (!away) return tuckSubTasks(issue.id, n);
          revealSubTasks([issue.id]);
          setTasksPrefs({ opened: toggleOpened(opened, issue.id) });
        }}
      >
        <Icon name={away ? 'eyeOff' : 'eye'} size={12} />
        {away ? <span>{n}</span> : null}
      </button>
    </Tip>
  );
}

/** Right-click (and ⋯) on a task: open it, its worktree, start one (or reopen a finished one), change it, copy, delete. */
/**
 * Whether a project's tasks reach anyone but you (teammates on its team board, or Linear or Jira): only
 * then is a task's privacy worth offering (BLG-501). Its words when it does: who'd see it.
 */
export function useSharedWith(): (projectId: string) => string | undefined {
  const team = useApp((s) => s.team);
  const sync = useApp((s) => s.board.sync);
  return (projectId) => {
    const mates = teammatesOf(team, projectId).map((m) => m.name);
    const tracker = sync?.[projectId] ? PROVIDER_INFO[sync[projectId]!.provider].label : undefined;
    const all = [...mates, ...(tracker ? [tracker] : [])];
    return all.length ? (all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`) : undefined;
  };
}

/** A private task's lock (BLG-501): beside its key, or with the word on a task's page. */
export function PrivateMark({ issue, labelled }: { readonly issue: Pick<Issue, 'private'>; readonly labelled?: boolean }) {
  if (!issue.private) return null;
  return (
    <Tip label="Private: only you see it. Share with Team from its ⋯ when it’s ready">
      <span className={cx(t.privateTag, labelled && t.labelled)} aria-label="Private">
        <Icon name="lock" size={11} />
        {labelled ? 'Private' : null}
      </span>
    </Tip>
  );
}

/** Make Private or Share with Team, as the one item a task's menu has for it (BLG-501). */
export function privacyItem(issue: Issue, sharedWith: string | undefined, setPrivate: (on: boolean) => void): ActionItem[] {
  if (issue.private) return [{ label: 'Share with Team', icon: 'people', hint: sharedWith ? 'Everyone on the team will see it' : 'Teammates will see it once you team up', onSelect: () => setPrivate(false) }];
  if (!sharedWith) return [];
  return [{ label: 'Make Private', icon: 'lock', hint: 'Only you; the team won’t see it', onSelect: () => setPrivate(true) }];
}

export function useIssueMenu(): (issue: Issue) => ActionItem[] {
  const { api, act, open, openWorktree } = useTaskActions();
  const { client } = useBeluga();
  const projects = useApp((s) => s.projects);
  const team = useApp((s) => s.team);
  const friends = useApp((s) => s.network.friends);
  const startWith = useStartWithIn();
  const mine = useMyAgent();
  const plans = useApp((s) => s.plans.plans);
  /** Its own agent, else its plan's (BLG-497); none: yours. */
  const ownAgent = (issue: Issue): AgentRef | undefined => issue.agent ?? (issue.plan ? plans.find((p) => p.id === issue.plan!.id)?.agent : undefined);
  const plansOn = useApp((s) => s.plans.enabled);
  // Start runs it where Run New Work On says (BLG-1666), with your Runs With pick on a factory.
  const places = usePlaces();
  const runOn = useApp((s) => s.prefs.runOn);
  const startIt = (issue: Issue, agent: AgentRef | undefined, mode?: StartMode): void => void act(() => api.start(issue.id, { claude: true, ...(agent ? { agent } : {}), ...(mode ? { mode } : {}), ...startOptsOn(startPlace(runOn, places)) }));
  /** Move To ▸ (BLG-1666): its worktree to This Mac, a computer or a factory, with Continue On's move. */
  const moveToMenu = (issue: Issue, hasWorktreeHere: boolean): ActionItem[] => {
    const to = moveTargets(issue, hasWorktreeHere, places);
    if (!to.length) return [];
    return [{ label: 'Move To', icon: 'arrowRight', submenu: to.map((p) => ({ label: p.name, icon: p.kind === 'factory' ? ('factory' as const) : ('laptop' as const), onSelect: () => void act(() => api.moveTo(issue.id, p.id === 'here' ? 'here' : p.id), `Moving ${issue.key} to ${p.name}`) })), onSelect: () => undefined }];
  };
  /** Start with ▸ (BLG-506): every agent and model, this start only; "your agent" over its own is yours by name. */
  const startWithMenu = (issue: Issue): ActionItem => {
    const own = ownAgent(issue);
    return { label: 'Start with', icon: 'play', submenu: startWith(issue.projectId)(own, (a) => startIt(issue, a ?? (own ? mine : undefined)), ''), onSelect: () => undefined };
  };
  const sharedWith = useSharedWith();
  /** Your chat with a teammate, the task in the box (BLG-263: you ask, nothing is given to their Claude). */
  const askIn = (issue: Issue): ActionItem[] => {
    const mates = teammatesOf(team, issue.projectId).filter((m) => friends.some((f) => f.peerId === m.peerId));
    // Private: nothing to ask a teammate about.
    if (!mates.length || issue.private) return [];
    const go = (peerId: string, text: string): void => {
      draftIn(`dm:${peerId}`, text);
      client.store.dispatch({ type: 'view', view: { kind: 'conversation', id: `dm:${peerId}` } });
    };
    return [
      {
        label: 'Ask in a Chat',
        icon: 'chat',
        separate: true,
        submenu: mates.flatMap((m) => [
          { label: `${m.name}’s agent`, hint: `@claude:… @${issue.key}`, onSelect: () => go(m.peerId, askAboutTask(issue.key, m.name, true)) },
          { label: m.name, hint: `@${issue.key}`, onSelect: () => go(m.peerId, askAboutTask(issue.key, m.name, false)) },
        ]),
        onSelect: () => undefined,
      },
    ];
  };
  /** Copy ▸: the whole task as Markdown, its title, key, both, or its link (BLG-1209). */
  const copyMenu = (issue: Issue): ActionItem => {
    const copy = (text: string, said: string): void => void copyText(text).then(() => toast(client, said, 'success'));
    const link = taskLink(issue.key);
    return {
      label: 'Copy',
      icon: 'copy',
      separate: true,
      submenu: [
        { label: 'Task as Markdown', hint: 'Title, details and the whole brief', onSelect: () => copy(taskAsMarkdown(issue), `Copied ${issue.key}`) },
        { label: 'Title', onSelect: () => copy(issue.title, 'Title copied') },
        { label: 'Key', hint: issue.key, onSelect: () => copy(issue.key, `Copied ${issue.key}`) },
        { label: 'Title and Key', onSelect: () => copy(`${issue.key} ${issue.title}`, 'Copied') },
        ...(link ? [{ label: 'Link', icon: 'link' as const, hint: 'Opens it in Beluga', onSelect: () => copy(link, 'Link copied') }] : []),
      ],
      onSelect: () => undefined,
    };
  };
  return (issue) => {
    // Only a worktree that's still here (an archived one can be restored from its page): its own, or one carrying its work.
    const worktree = worktreeDoing(issue, (id) => projects.some((p) => p.workspaces.some((w) => w.id === id && !w.archived)));
    const startable = isStartable(issue);
    // Archived: its words to read, back out of the Archive, or gone for good.
    if (isArchived(issue)) {
      return [
        { label: 'Open', icon: 'task', onSelect: () => open(issue) },
        { label: 'Restore from Archive', icon: 'refresh', separate: true, onSelect: () => void act(() => api.unarchive(issue.id), `${issue.key} is back on the board`) },
        copyMenu(issue),
        { label: 'Delete for Good…', danger: true, separate: true, onSelect: () => confirmDelete(issue, () => void act(() => api.remove(issue.id), `Deleted ${issue.key}`)) },
      ];
    }
    return [
      { label: 'Open', icon: 'task', onSelect: () => open(issue) },
      ...(worktree
        ? [{ label: 'Open Worktree', icon: 'branch' as const, onSelect: () => openWorktree(worktree) }]
        : startable
          ? [
              // Its agent is still writing it: starting waits for the brief (BLG-598).
              { label: 'Start', icon: 'play' as const, hint: issue.drafting ? 'Once its brief is written' : `A new worktree, ${ownAgent(issue) ? agentName(ownAgent(issue)) : 'your agent'} working on it`, disabled: Boolean(issue.drafting), onSelect: () => startIt(issue, ownAgent(issue)) },
              // Planning first (Plan First, Advanced Planning), with its own agent.
              ...startModes(canPlanTasks(issue, plansOn), (m) => startIt(issue, ownAgent(issue), m)).map((it) => ({ ...it, disabled: Boolean(issue.drafting) })),
              { ...startWithMenu(issue), disabled: Boolean(issue.drafting) },
              { label: 'Start Worktree Only', icon: 'branch' as const, hint: 'Without the agent', disabled: Boolean(issue.drafting), onSelect: () => void act(() => api.start(issue.id, {})) },
            ]
          : []),
      ...moveToMenu(issue, Boolean(worktree)),
      // Finished (or canceled) work starts again only deliberately: back to Ready, then Start.
      ...(startable ? [] : [{ label: 'Reopen the Task', icon: 'refresh' as const, onSelect: () => void act(() => api.update(issue.id, { status: 'todo' }), `Reopened ${issue.key}`) }]),
      ...askIn(issue),
      {
        label: 'Status',
        separate: true,
        // Read when the menu opens: a hook on the whole board would draw every row again on any change.
        submenu: stagesOf(client.store.getState().board, boardOf(issue)).map((s, _n, stages) => ({ label: s.name, checked: stageOf(issue, stages).id === s.id, onSelect: () => void act(() => api.move(issue.id, s.id)) })),
        onSelect: () => undefined,
      },
      {
        label: 'Priority',
        submenu: PRIORITIES.map((p) => ({ label: PRIORITY_INFO[p].label, checked: issue.priority === p, onSelect: () => void act(() => api.update(issue.id, { priority: p })) })),
        onSelect: () => undefined,
      },
      { label: 'Add Sub-task…', icon: 'plus', onSelect: () => openSheet({ kind: 'new_task', projectId: issue.projectId, parent: issue.id }) },
      ...privacyItem(issue, sharedWith(issue.projectId), (on) => void act(() => api.setPrivate(issue.id, on), on ? `${issue.key} is private: only you see it` : `Shared ${issue.key} with the team`)),
      ...(isOpen(issue.status) ? [] : [{ label: 'Archive', icon: 'archive' as const, hint: 'Off the board; its files let go', onSelect: () => void act(() => api.archive(issue.id), `Archived ${issue.key}`) }]),
      copyMenu(issue),
      { label: 'Delete Task…', danger: true, onSelect: () => confirmDelete(issue, () => void act(() => api.remove(issue.id), `Deleted ${issue.key}`)) },
    ];
  };
}

function confirmDelete(issue: Issue, run: () => void): void {
  openSheet({
    kind: 'confirm',
    title: `Delete ${issue.key}?`,
    message: `“${issue.title}”, its brief and its history go away. Its sub-tasks stay, as tasks of their own. Its worktree isn't touched.`,
    confirm: 'Delete Task',
    destructive: true,
    run,
  });
}

/** Done's one click: every Done task in the project to the Archive (shown while there are any). */
export function ArchiveDoneButton({ projectId }: { projectId?: string }) {
  const { api, act } = useTaskActions();
  const n = useApp((s) => doneCount(s.board, projectId));
  if (!n || !projectId) return null;
  return <IconButton size="small" icon="archive" label={`Archive ${n} Done ${n === 1 ? 'Task' : 'Tasks'}`} onClick={() => void act(() => api.archiveDone(projectId), `Archived ${n} done ${n === 1 ? 'task' : 'tasks'}: they’re in the Archive`)} />;
}
