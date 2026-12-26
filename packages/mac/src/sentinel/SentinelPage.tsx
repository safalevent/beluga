import { useRef, useState } from 'react';
import { ACCESS, ACCESS_INFO, type Access, CLAUDE_CHANGED, CLAUDE_CHANGED_BANNER, DEFAULT_KEEP_CHATS, KEEP_CHATS, KEEP_CHATS_INFO, type KeepChats, FIRST_SENTINEL_CHAT, sentinelChatChannel, NOTIFY_WHERE, RUN_STATE_INFO, type RunSummary, type Sentinel, type SentinelPatch, TIME_LIMITS, accessRank, awayWords, runsOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { recipeById } from '@beluga/core/sentinel/recipes.js';
import { Icon } from '../components/Icon.js';
import { Select } from '../components/Select.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Empty, IconButton, Tip, cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { RunsOnLabel } from '../chat/RunsOn.js';
import { useSentinelMoveTo } from './move-to.js';
import { useActions } from '../lib/actions.js';
import { type HoodPart, HoodParts } from './HoodParts.js';
import { useDark } from '../lib/use-dark.js';
import { SidePanel } from './SidePanel.js';
import { coatStyle } from './bot/Creature.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Inside } from './inside/Inside.js';
import { goToStep, wantsStep } from './step-parts.js';
import { BotChat, BotHead } from './bot/BotChat.js';
import { MemoryCard } from './bot/MemoryCard.js';
import b from './bot/bot.module.css';
import home from './home.module.css';
import { useSwipeBack } from '../tasks/use-swipe-back.js';
import { SwipeBackEdge } from '../tasks/SwipeBackEdge.js';
import { ago } from '../tasks/tasks-model.js';
import { ClaudeMark } from './marks.js';
import { PipelineCard } from './SentinelCards.js';
import { DataCard } from './DataCard.js';
import { NumbersCard } from './NumbersCard.js';
import {
  NOTIFY_LABEL,
  PAUSE_AFTER_CHOICES,
  PER_DAY_CHOICES,
  accessSentence,
  askLine,
  byWords,
  chatPlaceOf,
  dotStrip,
  durationText,
  headlineOf,
  iconOf,
  pauseAfterLabel,
  perDayLabel,
  runDuration,
  whenText,
} from './sentinel-model.js';
import { useDraft } from './use-draft.js';
import { AccountsBanner, FollowedBanner, LockButton, PlaceTag, WhoSees, useShareItem } from './place.js';
import { useStepModels, withModel } from './StepModels.js';
import { useClock } from '../lib/window-active.js';
import { useRunsFolder, useSentinelActions, useSentinelState } from './use-sentinel.js';
import t from '../tasks/tasks.module.css';
import s from './sentinel.module.css';
import { shortcutKeys } from '../lib/shortcuts.js';
import { primaryKey } from '../lib/shortcuts-model.js';
import { useOpenFolderLabel } from '../lib/remote-open.js';

/**
 * A sentinel (docs/sentinel-bots.md): its own chat, with who it is on top. What it does step by step,
 * its runs, what it keeps and its limits are in Details, beside the chat: everything there saves at
 * once, and none of it is needed to use it. A teammate's you follow has only that half.
 */
export function SentinelPage({ id }: { id: string }) {
  const state = useSentinelState();
  const item = state.items.find((x) => x.id === id);
  if (!state.enabled) return <Empty icon="sentinel" title="Your pod needs the Beluga app" />;
  if (!item) return <Empty icon="sentinel" title="This whale isn’t here anymore" detail="It may have been deleted." />;
  return <Page item={item} />;
}

function Page({ item }: { item: Sentinel }) {
  const wrap = useRef<HTMLDivElement>(null);
  const a = useSentinelActions();
  const back = (): void => a.openList();
  const swipe = useSwipeBack(wrap, back);
  const theirs = item.from?.edit === false;
  const details = useApp((st) => st.view.kind === 'sentinel_page' && Boolean(st.view.details));
  return (
    <div ref={wrap} className={home.home} data-sentinel-page={item.id}>
      <SwipeBackEdge progress={swipe} />
      {theirs ? (
        <div className={b.theirs}>
          <BotHead item={item} />
          <FollowedBanner item={item} />
          <NumbersCard item={item} />
          <History item={item} />
        </div>
      ) : (
        <>
          <BotChat item={item} />
          {details ? (
            <SidePanel label={`${botOf(item).name}’s details`} keep="sentinel.details.width" wide={DETAILS_WIDTH}>
              <Details item={item} close={() => a.open(item.id)} />
            </SidePanel>
          ) : null}
        </>
      )}
    </div>
  );
}

const DETAILS_WIDTH = 480;

/**
 * Beside its chat: what it would tell you about itself (inside/Inside.tsx), and under the hood, for
 * whoever wants them, the parts it is made of.
 */
function Details({ item, close }: { item: Sentinel; close: () => void }) {
  const a = useSentinelActions();
  // A step someone asked to see (a dashboard's tile) is under the hood, on the first part.
  const [part, setPart] = useState<HoodPart | undefined>(() => (wantsStep(item.id) ? 'steps' : undefined));
  const dark = useDark();
  const save = (patch: SentinelPatch): void => void a.act(() => a.update(item.id, patch));
  const under = (next: HoodPart, stepId?: string): void => {
    if (stepId) goToStep(item.id, stepId);
    setPart(next);
  };
  if (!part) return <Inside item={item} save={save} close={close} onHood={under} />;
  return (
    <div className={b.details} style={coatStyle(botOf(item).tint, dark)}>
      <div className={b.detailsHead}>
        <div className={b.detailsTitle}>
          <IconButton size="small" icon="back" label={`Back to ${botOf(item).name}`} onClick={() => setPart(undefined)} />
          <h2>Under the Hood</h2>
          <IconButton size="small" icon="x" label="Close Details" onClick={close} />
        </div>
        <HoodParts item={item} part={part} onPart={setPart} />
      </div>
      <div className={b.detailsBody} key={part}>
        {part === 'steps' ? (
          <>
            <AccountsBanner item={item} save={save} />
            <PipelineCard item={item} save={save} />
          </>
        ) : part === 'runs' ? (
          <History item={item} />
        ) : part === 'memory' ? (
          <>
            <MemoryCard item={item} save={save} />
            <NumbersCard item={item} />
            {/* Its kept files are the owner's, and on the factory. */}
            {item.from?.mine === false ? null : <DataCard item={item} />}
          </>
        ) : (
          <Properties item={item} save={save} />
        )}
      </div>
    </div>
  );
}

/** The runs: a dot strip of the last 30, then each as a row (when, by what, how it went, how long). */
function History({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  const a = useSentinelActions();
  const now = useClock(true, 15_000);
  const runs = runsOf(state, item.id);
  const dots = dotStrip(runs);
  const liveName = (r: RunSummary): string | undefined => {
    const step = state.live[r.id]?.stepId;
    return step ? item.steps.find((x) => x.id === step)?.name : undefined;
  };
  return (
    <section className={s.card} aria-label="History">
      <header className={s.cardHead}>
        <h3 className={s.cardTitle}>History</h3>
        <span className={t.grow} />
        {runs.length ? <span className={s.hint}>{runs.length === 1 ? '1 run' : `the last ${runs.length} runs`}</span> : null}
      </header>
      {!runs.length ? (
        <p className={s.empty}>No runs yet. Run Now tries it once.</p>
      ) : (
        <>
          <div className={s.strip} role="list" aria-label="The last runs, oldest first">
            {dots.map((d) => (
              <Tip key={d.id} label={d.label}>
                <button type="button" role="listitem" className={s.stripDot} data-tone={d.tone} aria-label={d.label} onClick={() => a.openRun(d.id)} />
              </Tip>
            ))}
          </div>
          <div className={s.runs} role="list">
            {runs.map((r) => {
              const live = r.state === 'running' ? liveName(r) : undefined;
              return (
                <button
                  key={r.id}
                  type="button"
                  role="listitem"
                  className={s.run}
                  data-run={r.id}
                  onClick={() => a.openRun(r.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && primaryKey(e)) {
                      e.preventDefault();
                      const channel = r.channel ?? r.steps.find((x) => x.channel)?.channel;
                      if (chatPlaceOf(channel)) a.openChannel(channel);
                    }
                  }}
                >
                  <i data-tone={RUN_STATE_INFO[r.state].tone} title={RUN_STATE_INFO[r.state].label} aria-label={RUN_STATE_INFO[r.state].label} role="img" />
                  <span className={cx(s.runHeadline, live && s.runLive)}>{live ? `${live}…` : headlineOf(r)}</span>
                  <span className={s.runTook}>{durationText(runDuration(r, now))}</span>
                  <span className={s.runWhen}>
                    {whenText(r.startedAt, now)} · {byWords(r, state)}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function Properties({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const all = useApp((st) => st.projects);
  const { entries, valueOf, choiceOf } = useStepModels(item);
  const plastic = Boolean(all.find((p) => p.id === item.projectId)?.plastic);
  // The one every agent step shares; undefined when they differ.
  const picks = new Set(item.steps.flatMap((x) => (x.kind === 'claude' ? [valueOf(x)] : [])));
  const claudeSteps = picks.size > 0;
  const limits: number[] = TIME_LIMITS.includes(item.limits.minutes as (typeof TIME_LIMITS)[number]) ? [...TIME_LIMITS] : [...TIME_LIMITS, item.limits.minutes].sort((x, y) => x - y);
  const perDay: number[] = PER_DAY_CHOICES.includes(item.limits.perDay ?? 0) ? [...PER_DAY_CHOICES] : [...PER_DAY_CHOICES, item.limits.perDay!].sort((x, y) => x - y);
  const pauseAfter: number[] = PAUSE_AFTER_CHOICES.includes(item.limits.pauseAfter) ? [...PAUSE_AFTER_CHOICES] : [...PAUSE_AFTER_CHOICES, item.limits.pauseAfter].sort((x, y) => x - y);
  return (
    <section className={b.limits} aria-label="Limits">
      {item.from?.mine ? (
        <Prop label="Who sees it">
          <WhoSees item={item} />
        </Prop>
      ) : null}
      <Prop label="Access">
        <Select<Access>
          label="Access"
          size="small"
          value={item.access}
          options={ACCESS.map((x) => ({ value: x, label: ACCESS_INFO[x].label, description: accessSentence(x, item.steps, plastic) }))}
          onChange={(access) => {
            // Less access than its steps need: say which step, before it's refused.
            if (accessRank(access) < accessRank(item.access)) {
              const needs = item.steps.find((st) => (st.kind === 'merge' && access !== 'ship') || ((st.kind === 'pr' || (st.kind === 'claude' && st.where === 'worktree')) && access === 'look'));
              if (needs) return void a.act(() => Promise.reject(new Error(`“${needs.name}” needs more than ${ACCESS_INFO[access].label}: remove it first`)));
            }
            save({ access });
          }}
        />
      </Prop>
      <p className={s.accessHint}>
        {accessSentence(item.access, item.steps, plastic)}.
      </p>
      {claudeSteps ? (
        <Prop label="Model">
          <Select label="Agent and model for every agent step" size="small" value={picks.size === 1 ? [...picks][0]! : 'mixed'} placeholder="One per step" options={entries} onChange={(v) => save({ steps: withModel(item.steps, choiceOf(v)) })} />
        </Prop>
      ) : null}
      <Prop label="Time limit">
        <Select label="Time limit" size="small" value={String(item.limits.minutes)} options={limits.map((n) => ({ value: String(n), label: n < 60 ? `${n} minutes` : n === 60 ? '1 hour' : `${n / 60} hours`, description: 'Per run; the agent is stopped and the run fails as timed out' }))} onChange={(v) => save({ limits: { minutes: Number(v) } })} />
      </Prop>
      <Prop label="Runs per day">
        <Select label="Runs per day" size="small" value={String(item.limits.perDay ?? 0)} options={perDay.map((n) => ({ value: String(n), label: perDayLabel(n) }))} onChange={(v) => save({ limits: { perDay: Number(v) } })} />
      </Prop>
      <Prop label="Pause after">
        <Select label="Pause after" size="small" value={String(item.limits.pauseAfter)} options={pauseAfter.map((n) => ({ value: String(n), label: pauseAfterLabel(n) }))} onChange={(v) => save({ limits: { pauseAfter: Number(v) } })} />
      </Prop>
      {claudeSteps ? (
        <Prop label="Keep chats">
          <Select<KeepChats>
            label="Which runs’ chats to keep"
            size="small"
            value={item.keepChats ?? DEFAULT_KEEP_CHATS}
            options={KEEP_CHATS.map((k) => ({ value: k, label: KEEP_CHATS_INFO[k].label, description: KEEP_CHATS_INFO[k].description }))}
            onChange={(keepChats) => save({ keepChats })}
          />
        </Prop>
      ) : null}
      <Prop label="Notify">
        <Select label="Notify" size="small" value={item.notify} options={NOTIFY_WHERE.map((n) => ({ value: n, label: NOTIFY_LABEL[n], description: n === 'off' ? 'Only failures and pausing still tell you' : 'When a run ends (a Notify step says more)' }))} onChange={(notify) => save({ notify })} />
      </Prop>
      <div className={t.propsRule} />
      <Prop label="Id" quiet>
        <span className={cx(t.propStatic, t.mono, 'selectable')}>{item.id}</span>
      </Prop>
      {item.recipe ? (
        <Prop label="Recipe" quiet>
          <span className={t.propStatic}>{recipeById(item.recipe)?.name ?? item.recipe}</span>
        </Prop>
      ) : null}
      <Prop label="Created" quiet>
        <span className={t.propStatic}>{ago(item.createdAt)}</span>
      </Prop>
      <Prop label="Changed" quiet>
        <span className={t.propStatic}>{[ago(item.updatedAt), item.changedBy?.name && `by ${item.changedBy.name}`].filter(Boolean).join(' ')}</span>
      </Prop>
    </section>
  );
}

function Prop({ label, children, quiet }: { label: string; children: React.ReactNode; quiet?: boolean }) {
  return (
    <div className={cx(t.prop, quiet && t.propStaticRow)}>
      <span className={t.propLabel}>{label}</span>
      <div className={t.propControl}>{children}</div>
    </div>
  );
}
