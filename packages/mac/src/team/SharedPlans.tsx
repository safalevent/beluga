import { type ReactNode, Suspense, lazy, useMemo, useState } from 'react';
import type { PlanReview, SharedPlan } from '@beluga/core/team/model.js';
import { teammatesOf } from '@beluga/core/team/model.js';
import { sharedPlanView } from '@beluga/core/team/shared-view.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Avatar, Button, Empty, IconButton, Segmented, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { ago } from '../tasks/tasks-model.js';
import { TonePill } from '../plans/marks.js';
import { type Display, PLAN_LAYOUT_KEY, readPlanLayout } from '../plans/plan-layout.js';
import type { Tone } from '../plans/plans-model.js';
import p from '../plans/plans.module.css';
import s from './shared-plans.module.css';
import { primaryKey } from '../lib/shortcuts-model.js';

const PlanCanvas = lazy(() => import('../plans/PlanCanvas.js'));

/**
 * Plans shared within a team (BLG-225). Yours: Share Plan with Team in the plan's •••, and Team
 * Reviews on its page (comments, approvals, suggested changes with Apply). A teammate's: listed in
 * Plans under "Shared by your team", and its own page, read-only (its owner approves it): the plan's
 * canvas or list, comments, and a change suggested to a task.
 */

function useSay(): <T>(p: Promise<T>, done?: string) => Promise<T | undefined> {
  const { client } = useBeluga();
  return async (pr, done) => {
    try {
      const r = await pr;
      if (done) toast(client, done, 'success');
      return r;
    } catch (err) {
      toast(client, err instanceof Error ? err.message : String(err), 'error');
      return undefined;
    }
  };
}

/** The plan's ••• items: Share Plan with Team / Stop Sharing with Team (only when a project of it is a team's). */
export function usePlanTeamItems(planId: string, projects: readonly string[]): readonly ActionItem[] {
  const mates = useApp((st) => projects.some((p) => teammatesOf(st.team, p).length > 0));
  const shared = useApp((st) => Boolean(st.team.planShares[planId]));
  const api = useApi();
  const say = useSay();
  if (!mates && !shared) return [];
  return [shared ? { label: 'Stop Sharing with Team', icon: 'people', separate: true, onSelect: () => void say(api.team.sharePlan(planId, false)) } : { label: 'Share Plan with Team', icon: 'people', separate: true, onSelect: () => void say(api.team.sharePlan(planId, true)) }];
}

const reviewWords = (r: PlanReview): string => (r.kind === 'approve' ? 'approved it' : r.kind === 'suggest' ? `suggests ${r.ops?.length === 1 ? 'a change' : `${r.ops?.length ?? 0} changes`}` : 'commented');

/** What one suggested op changes, in words. */
function opWords(op: unknown): string {
  const o = op as { op?: string; id?: string; patch?: { title?: string; goal?: string }; title?: string; milestone?: unknown };
  switch (o.op) {
    case 'update_task':
      return `Change ${o.id}${o.patch?.title ? ` to “${o.patch.title}”` : ''}${o.patch?.goal ? `: ${o.patch.goal}` : ''}`;
    case 'add_task':
      return 'Add a task';
    case 'remove_task':
      return `Take out ${o.id}`;
    case 'retitle':
      return `Rename the plan${o.title ? ` “${o.title}”` : ''}`;
    default:
      return o.op ? o.op.replace(/_/g, ' ') : 'A change';
  }
}

function ReviewRow({ r, trailing }: { r: PlanReview; trailing?: ReactNode }) {
  return (
    <li className={s.review}>
      <Avatar name={r.name} id={r.by} size={22} />
      <div className={s.reviewMain}>
        <div className={s.reviewHead}>
          <strong>{r.name}</strong> {reviewWords(r)}
          {r.kind === 'approve' ? <Icon name="check" size={12} /> : null}
          <span className={s.when}>{ago(r.at)}</span>
          {r.settled ? <span className={s.settled}>{r.settled === 'applied' ? 'Applied' : 'Set aside'}</span> : null}
        </div>
        {r.text ? <div className={s.reviewText}>{r.text}</div> : null}
        {r.ops?.length ? (
          <ul className={s.ops}>
            {r.ops.map((op, i) => (
              <li key={i}>{opWords(op)}</li>
            ))}
          </ul>
        ) : null}
      </div>
      {trailing ? <span className={s.reviewButtons}>{trailing}</span> : null}
    </li>
  );
}

/** Your plan's reviews from the team: Apply on a suggestion (Set Aside in its •••). */
export function TeamReviews({ planId }: { planId: string }) {
  const share = useApp((st) => st.team.planShares[planId], sameDeep);
  const api = useApi();
  const say = useSay();
  if (!share) return null;
  const names = share.peers.length ? `Shared with your team` : 'Shared with your team (nobody can open it yet)';
  return (
    <section className={s.panel} aria-label="Team reviews">
      <div className={s.panelHead}>
        <Icon name="people" size={13} />
        <span>{names}</span>
        <span className={s.when}>{share.reviews.length ? `${share.reviews.length} review${share.reviews.length === 1 ? '' : 's'}` : 'No reviews yet'}</span>
      </div>
      {share.reviews.length ? (
        <ul className={s.reviews}>
          {share.reviews.map((r) => (
            <ReviewRow
              key={r.id}
              r={r}
              trailing={
                r.kind === 'suggest' && !r.settled ? (
                  <>
                    <Button size="small" variant="primary" onClick={() => void say(api.team.applySuggestion(planId, r.id), 'Applied the suggestion')}>
                      Apply
                    </Button>
                    <ActionsDropdown items={[{ label: 'Set Aside', onSelect: () => void say(api.team.dismissSuggestion(planId, r.id)) }]}>
                      <IconButton size="small" icon="more" label="More" />
                    </ActionsDropdown>
                  </>
                ) : undefined
              }
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const STATUS: Readonly<Record<SharedPlan['status'], { readonly label: string; readonly tone: Tone }>> = {
  draft: { label: 'Draft', tone: 'muted' },
  active: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
};

const taskCount = (plan: SharedPlan): number => plan.body.milestones.reduce((n, m) => n + m.tasks.length, 0);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Shared by your team" in Plans: teammates' plans for this project. */
export function SharedPlansList({ projectId }: { projectId: string }) {
  const plans = useApp((st) => st.team.plans.filter((x) => x.projectId === projectId), sameDeep);
  const actions = useActions();
  if (!plans.length) return null;
  return (
    <section className={s.shared} aria-label="Plans shared by your team">
      <div className={s.sharedHead}>
        <Icon name="people" size={13} />
        <span>Shared by your team</span>
        <span className={s.count}>{plans.length}</span>
      </div>
      <ul className={cx(p.rows, s.sharedRows)}>
        {plans.map((plan) => (
          <li key={`${plan.owner}/${plan.id}`}>
            <button type="button" className={p.row} onClick={() => actions.run({ type: 'view', view: { kind: 'team_plan', owner: plan.owner, id: plan.id } })} aria-label={`${plan.title}, shared by ${plan.ownerName}`}>
              <Avatar name={plan.ownerName} id={plan.owner} size={28} />
              <span className={p.rowMain}>
                <span className={p.rowTitle}>{plan.title}</span>
                <span className={p.rowSub}>
                  {plan.ownerName}’s plan · {plural(plan.body.milestones.length, 'milestone')} · {plural(taskCount(plan), 'task')}
                </span>
              </span>
              <TonePill tone={STATUS[plan.status].tone}>{STATUS[plan.status].label}</TonePill>
              <span className={p.rowWhen}>{ago(plan.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type SharedTask = SharedPlan['body']['milestones'][number]['tasks'][number];

function taskOf(plan: SharedPlan, id: string | undefined): SharedTask | undefined {
  return id ? plan.body.milestones.flatMap((m) => m.tasks).find((t) => t.id === id) : undefined;
}

function readDisplay(): Display {
  try {
    return readPlanLayout(JSON.parse(localStorage.getItem(PLAN_LAYOUT_KEY) ?? '{}')).display;
  } catch {
    return 'graph';
  }
}

const NONE: ReadonlySet<string> = new Set();
const NO_KEYS: ReadonlyMap<string, string> = new Map();
const noop = (): void => undefined;

/**
 * A teammate's plan, read-only: the same canvas (or list) as your own plans, drawn as written. Its
 * owner approves it; here you read it, comment, and suggest a change to a task you pick.
 */
export function SharedPlanPage({ owner, id }: { owner: string; id: string }) {
  const plan = useApp((st) => st.team.plans.find((x) => x.owner === owner && x.id === id), sameDeep);
  const actions = useActions();
  const [display, setDisplay] = useState<Display>(readDisplay);
  const [picked, setPicked] = useState<string | undefined>();
  const view = useMemo(() => (plan ? sharedPlanView(plan) : undefined), [plan]);
  if (!plan || !view) return <Empty icon="flag" title="This plan isn’t shared with you any more" detail="Its owner stopped sharing it, or left the team." />;
  const back = (): void => actions.run({ type: 'view', view: { kind: 'plans', projectId: plan.projectId } });
  const status = STATUS[plan.status];
  const task = taskOf(plan, picked);
  return (
    <div className={s.page}>
      <header className={s.head}>
        <IconButton size="small" icon="back" label="All Plans" onClick={back} />
        <div className={s.headMain}>
          <h1 className={s.title}>{plan.title}</h1>
          <div className={s.meta}>
            <Avatar name={plan.ownerName} id={plan.owner} size={14} />
            <span>
              {plan.ownerName}’s plan · {plural(plan.body.milestones.length, 'milestone')} · {plural(taskCount(plan), 'task')} · updated {ago(plan.updatedAt)}
            </span>
          </div>
        </div>
        <TonePill tone={status.tone}>{status.label}</TonePill>
        <span className={s.readOnly} title={`${plan.ownerName} approves and runs it. You can comment and suggest changes.`}>
          <Icon name="eye" size={12} />
          Read-only
        </span>
      </header>
      <div className={s.split}>
        <div className={p.stage}>
          <div className={p.stageTools} data-list={display === 'outline' || undefined}>
            <Segmented<Display>
              size="small"
              label="Show"
              value={display}
              onChange={setDisplay}
              options={[
                { value: 'graph', label: 'Canvas', hint: 'The plan as a graph' },
                { value: 'outline', label: 'List', hint: 'Milestone by milestone' },
              ]}
            />
          </div>
          {display === 'graph' ? (
            <Suspense fallback={<div className={p.canvasNote}>Laying out…</div>}>
              <PlanCanvas view={view} keys={NO_KEYS} selected={picked} onSelect={setPicked} onStart={noop} startable={NONE} />
            </Suspense>
          ) : (
            <SharedOutline plan={plan} picked={picked} onPick={setPicked} />
          )}
        </div>
        <aside className={s.side} aria-label="About this plan">
          {plan.body.goal ? (
            <section className={s.card}>
              <div className={s.cardHead}>Goal</div>
              <p className={s.goal}>{plan.body.goal}</p>
              <p className={s.hint}>Drawn as {plan.ownerName} wrote it. Progress stays on their computer.</p>
            </section>
          ) : null}
          {task ? <PickedTask key={task.id} plan={plan} task={task} onClose={() => setPicked(undefined)} /> : <p className={s.hint}>Pick a task to read it or suggest a change.</p>}
          <Discussion plan={plan} />
        </aside>
      </div>
    </div>
  );
}

/** The plan milestone by milestone, for reading: a task picks like on the canvas. */
function SharedOutline({ plan, picked, onPick }: { plan: SharedPlan; picked?: string; onPick: (id: string | undefined) => void }) {
  return (
    <ol className={s.milestones}>
      {plan.body.milestones.map((m) => (
        <li key={m.id} className={s.milestone}>
          <div className={s.mTitle}>
            <Icon name="flag" size={13} />
            {m.title}
          </div>
          {m.goal ? <div className={s.mGoal}>{m.goal}</div> : null}
          {m.criteria.length ? (
            <ul className={s.criteria}>
              {m.criteria.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          ) : null}
          <ul className={s.tasks}>
            {m.tasks.map((t) => (
              <li key={t.id}>
                <button type="button" className={cx(s.task, picked === t.id && s.taskPicked)} onClick={() => onPick(picked === t.id ? undefined : t.id)} aria-pressed={picked === t.id}>
                  <span className={s.taskLine}>
                    <Icon name="task" size={12} />
                    <span className={s.taskTitle}>{t.title}</span>
                    {t.assignee === 'me' ? <span className={s.when}>for {plan.ownerName}</span> : null}
                  </span>
                  {t.goal ? <span className={s.taskGoal}>{t.goal}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

/** The task you picked: what it's for, and Suggest a Change. */
function PickedTask({ plan, task, onClose }: { plan: SharedPlan; task: SharedTask; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className={s.card} aria-label={task.title}>
      <div className={s.cardTop}>
        <Icon name="task" size={13} />
        <strong className={s.cardTitle}>{task.title}</strong>
        <IconButton size="small" icon="x" label="Close" onClick={onClose} />
      </div>
      {task.goal ? <p className={s.goal}>{task.goal}</p> : null}
      {task.acceptance.length ? (
        <ul className={s.criteria}>
          {task.acceptance.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <Suggest plan={plan} task={task} onDone={() => setEditing(false)} />
      ) : (
        <div className={s.suggestBar}>
          <Button size="small" icon="pencil" onClick={() => setEditing(true)}>
            Suggest a Change
          </Button>
        </div>
      )}
    </section>
  );
}

/** What the team said about the plan, and your comment to its owner. */
function Discussion({ plan }: { plan: SharedPlan }) {
  const api = useApi();
  const say = useSay();
  const [comment, setComment] = useState('');
  const send = (): void => {
    if (!comment.trim()) return;
    void say(api.team.reviewPlan(plan.owner, plan.id, { kind: 'comment', text: comment.trim() })).then((r) => r && setComment(''));
  };
  return (
    <section className={s.card} aria-label="Comments">
      <div className={s.cardHead}>
        <span>Comments</span>
        <span className={s.when}>{plan.reviews.length || ''}</span>
      </div>
      {plan.reviews.length ? (
        <ul className={s.reviews}>
          {plan.reviews.map((r) => (
            <ReviewRow key={r.id} r={r} />
          ))}
        </ul>
      ) : (
        <p className={s.hint}>No comments yet.</p>
      )}
      <div className={s.compose}>
        <textarea
          className={s.input}
          value={comment}
          placeholder={`Comment for ${plan.ownerName}…`}
          rows={2}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && primaryKey(e)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <Button size="small" disabled={!comment.trim()} onClick={send}>
          Comment
        </Button>
      </div>
    </section>
  );
}

/** A change to one task, suggested: its title and goal as you'd have them. */
function Suggest({ plan, task, onDone }: { plan: SharedPlan; task: SharedTask; onDone: () => void }) {
  const api = useApi();
  const say = useSay();
  const [title, setTitle] = useState(task.title);
  const [goal, setGoal] = useState(task.goal ?? '');
  const [why, setWhy] = useState('');
  const changed = title.trim() !== task.title || goal.trim() !== (task.goal ?? '');
  const go = (): void => {
    const patch = { ...(title.trim() !== task.title ? { title: title.trim() } : {}), ...(goal.trim() !== (task.goal ?? '') ? { goal: goal.trim() } : {}) };
    void say(api.team.reviewPlan(plan.owner, plan.id, { kind: 'suggest', ops: [{ op: 'update_task', id: task.id, patch }], ...(why.trim() ? { text: why.trim() } : {}) }), `Suggested to ${plan.ownerName}`).then((r) => r && onDone());
  };
  return (
    <div className={s.suggest}>
      <input className={s.input} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
      <textarea className={s.input} value={goal} rows={3} onChange={(e) => setGoal(e.target.value)} aria-label="Goal" placeholder="What it’s for" />
      <input className={s.input} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why (optional)" aria-label="Why" />
      <div className={s.suggestBar}>
        <Button size="small" variant="quiet" onClick={onDone}>
          Cancel
        </Button>
        <Button size="small" variant="primary" disabled={!changed || !title.trim()} onClick={go}>
          Suggest
        </Button>
      </div>
    </div>
  );
}
