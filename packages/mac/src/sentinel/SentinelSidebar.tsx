import { useMemo } from 'react';
import type { RunSummary, Sentinel } from '@beluga/core/sentinel/model.js';
import { RUN_STATE_INFO } from '@beluga/core/sentinel/model.js';
import { shownChannel } from '@beluga/core/store.js';
import { Icon } from '../components/Icon.js';
import { Dot, IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { runChatOf, sentinelRunGroups } from '../layout/places-model.js';
import { Row, Section } from '../layout/sidebar-parts.js';
import { botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { CreatureFace } from './bot/Creature.js';
import { DashGlyph } from './DashGlyph.js';
import { ago } from '../tasks/tasks-model.js';
import { brokenWords, clockOf, headlineOf, isRunning, needsOf, nextText } from './sentinel-model.js';
import { SideFriends, useFriendWaits } from './friend/SideFriends.js';
import { SideNeeds } from './SideNeeds.js';
import { useSentinelActions, useShownDashboard } from './use-sentinel.js';
import x from './sentinel.module.css';

/** Runs listed under an opened sentinel; the rest are on its page. */
const RUNS_SHOWN = 5;
const DAY = 86_400_000;

type DotTone = Parameters<typeof Dot>[0]['tone'];

/** A run state's dot: its tone, with the quiet ones grey. */
const dotTone = (state: RunSummary['state']): DotTone => {
  const tone = RUN_STATE_INFO[state].tone;
  return tone === 'neutral' ? 'muted' : tone;
};

/** In prefs.folded, turned around: the paused ones are folded until you open them. */
const PAUSED_OPEN = 'sentinel-paused-open';

/**
 * The sidebar in Sentinel mode: your dashboards first (each with its tiles as its icon), then what
 * needs you with its answers (SideNeeds.tsx), then each sentinel by its name (its job is in the hint),
 * with Running or when it runs next; the paused ones folded at the end.
 * A sentinel's name opens its page. Its runs show when you open it (the chevron, on hover); a run
 * opens its chat (its page when it had none).
 */
export function SentinelSidebar() {
  const enabled = useApp((s) => s.sentinel.enabled);
  const actions = useActions();
  // The lists themselves (the same until they change), not a deep look at every run on each event (KLD-48).
  const state = useApp((s) => s.sentinel);
  const { items, runs, nextAt } = state;
  const hidden = useApp((s) => s.prefs.hiddenWhales);
  const all = useMemo(() => sentinelRunGroups({ items, runs }), [items, runs]);
  const groups = useMemo(() => all.filter((g) => !hidden.includes(g.sentinel.id)), [all, hidden]);
  const list = useApp((s) => s.view.kind === 'sentinel' && !s.view.making);
  const chatting = useApp((s) => s.view.kind === 'sentinel_chat');
  const folded = usePrefs().folded;
  const waits = useFriendWaits();
  if (!enabled) return <div className={x.sideNone}>Your pod needs the Beluga app</div>;
  if (!all.length && !waits.length) return <div className={x.sideNone}>No whales yet</div>;
  const needs = new Map(needsOf(state).map((n) => [n.sentinel.id, n]));
  const on = groups.filter((g) => !needs.has(g.sentinel.id) && !g.sentinel.paused);
  const paused = groups.filter((g) => !needs.has(g.sentinel.id) && g.sentinel.paused);
  const pausedOpen = folded.includes(PAUSED_OPEN);
  const row = (g: (typeof groups)[number]): React.ReactNode => <SentinelGroup key={g.sentinel.id} sentinel={g.sentinel} runs={g.runs} next={nextAt[g.sentinel.id]} />;
  return (
    <>
      <DashboardRows />
      {needs.size || waits.length ? (
        <Section id="sentinel-needs" title="Needs You" count={needs.size + waits.length}>
          <SideFriends waits={waits} />
          <SideNeeds needs={[...needs.values()]} state={state} />
        </Section>
      ) : null}
      <Section id="sentinel-list" title="Pod" count={groups.length} action={<IconButton size="small" icon="plus" label="New Whale" onClick={() => actions.run({ type: 'view', view: { kind: 'sentinel', making: true } })} />}>
        <div role="group" aria-label="Whales and their runs">
          <Row
            icon={<Icon name="rows" size={14} />}
            label="All Whales"
            selected={list || chatting}
            data-all-sentinels=""
            onClick={() => actions.run({ type: 'view', view: { kind: 'sentinel' } })}
            trailing={
              <IconButton
                size="small"
                icon="chat"
                label="Talk to all your whales"
                aria-pressed={chatting}
                data-pod-chat=""
                onClick={(e) => {
                  e.stopPropagation();
                  actions.run({ type: 'view', view: { kind: 'sentinel_chat', ...(state.chats?.active ? { chat: state.chats.active } : {}) } });
                }}
              />
            }
          />
          {on.map(row)}
          {paused.length ? (
            <Row
              icon={<Icon name={pausedOpen ? 'chevronDown' : 'chevronRight'} size={11} />}
              className={x.sideMore}
              label={`${paused.length} paused`}
              aria-expanded={pausedOpen}
              onClick={() => setPrefs({ folded: pausedOpen ? folded.filter((f) => f !== PAUSED_OPEN) : [...folded, PAUSED_OPEN] })}
            />
          ) : null}
          {/* Folded, one you ran by hand still shows while it runs. */}
          {(pausedOpen ? paused : paused.filter((g) => runNow(g.runs))).map(row)}
        </div>
      </Section>
    </>
  );
}

/** Your dashboards, above the sentinels that feed them: a place of their own, not part of one. */
function DashboardRows() {
  const actions = useActions();
  const dashboards = useApp((s) => s.sentinel.dashboards);
  const shown = useShownDashboard();
  const open = (id?: string): void => actions.run({ type: 'view', view: { kind: 'dashboard', ...(id ? { id } : {}) } });
  const add = (): void => openSheet({ kind: 'new_dashboard' });
  return (
    <Section id="sentinel-dashboards" title="Dashboards" action={<IconButton size="small" icon="plus" label="New Dashboard" onClick={add} />}>
      {dashboards?.length ? (
        dashboards.map((d) => <Row key={d.id} icon={<DashGlyph d={d} />} label={d.name} selected={shown === d.id} data-dashboard-row={d.id} onClick={() => open(d.id)} />)
      ) : (
        <Row icon={<Icon name="gauge" size={14} />} className={x.sideMore} label="No dashboards yet" onClick={() => open()} />
      )}
    </Section>
  );
}

/** A sentinel's row in words, on hover: why it stopped, that it's paused, or its last run and next one. */
export function sentinelSummary(sentinel: Sentinel, last: RunSummary | undefined, next: number | undefined, now: number): string {
  const broken = brokenWords(sentinel);
  if (broken) return broken;
  const lastText = last ? `${RUN_STATE_INFO[last.state].label} ${ago(last.startedAt, now)}` : undefined;
  if (sentinel.paused) return lastText ? `Paused · ${lastText}` : 'Paused';
  const nextPart = next !== undefined ? `next ${nextText(next, now)}` : undefined;
  if (!lastText) return nextPart ? `No runs yet · ${nextPart}` : 'No runs yet';
  return nextPart ? `${lastText} · ${nextPart}` : lastText;
}

/** The run it is at now: the one going, else one that waits its turn. */
const runNow = (runs: readonly RunSummary[]): RunSummary | undefined => runs.find((r) => r.state === 'running') ?? runs.find((r) => isRunning(r.state));

/** What the end of a sentinel's row says: when it runs next. */
function sideWord(sentinel: Sentinel, next: number | undefined, now: number): string | undefined {
  if (sentinel.paused || next === undefined) return undefined;
  // Within a day the clock says it all; "tomorrow" is for the row's hint.
  return next - now < DAY ? clockOf(next) : nextText(next, now).replace(/ .*$/, '');
}

function SentinelGroup({ sentinel, runs, next }: { sentinel: Sentinel; runs: readonly RunSummary[]; next: number | undefined }) {
  const a = useSentinelActions();
  const me = botOf(sentinel);
  const open = usePrefs().openSentinels.includes(sentinel.id);
  const selected = useApp((s) => s.view.kind === 'sentinel_page' && s.view.id === sentinel.id);
  const last = runs[0];
  const toggle = (): void => {
    const rest = getPrefs().openSentinels.filter((id) => id !== sentinel.id);
    setPrefs({ openSentinels: open ? rest : [...rest, sentinel.id] });
  };
  const current = runNow(runs);
  const live = current?.state === 'running';
  // The row is its name alone: its job, or the step it is at, is in the row's hint.
  const step = useApp((s) => (live ? s.sentinel.live[current.id]?.stepId : undefined));
  const doing = live ? (sentinel.steps.find((x) => x.id === step) ?? sentinel.steps[0])?.name : undefined;
  const now = Date.now();
  const word = current ? undefined : sideWord(sentinel, next, now);
  const nextHint = next === undefined ? undefined : `Next run ${nextText(next, now)}`;
  // Quiet while all is well. A run going now says so in words; one that failed is a mark of another shape, as the two colors are close.
  const mark = current ? (
    <span className={x.sideNow} data-live={live || undefined}>
      {live ? <Dot tone="claude" live /> : null}
      {RUN_STATE_INFO[current.state].label}
    </span>
  ) : last?.state === 'failed' ? (
    <span className={x.sideFailed} role="img" title="Last run failed" aria-label="Last run failed">
      <Icon name="alert" size={12} />
    </span>
  ) : null;
  const trailing = (
    <span className={x.sideTrail}>
      {sentinel.from ? <Icon name="factory" size={11} className={x.sidePlace} /> : null}
      {mark}
      {word ? (
        <span className={x.sideWord} role="img" title={nextHint} aria-label={nextHint}>
          {word}
        </span>
      ) : null}
      {runs.length ? <IconButton size="small" className={x.sideOpen} icon={open ? 'chevronDown' : 'chevronRight'} label={open ? `Hide ${me.name}’s runs` : `Show ${me.name}’s runs`} aria-expanded={open} onClick={(e) => (e.stopPropagation(), toggle())} /> : null}
    </span>
  );
  return (
    <div className={x.sideGroup}>
      <Row
        icon={<CreatureFace bot={me} mood={live ? 'working' : sentinel.paused ? 'asleep' : 'idle'} size={22} className={x.sideFace} />}
        label={<span className={x.sideWho}>{me.name}</span>}
        selected={selected}
        className={cx(x.sideRow, sentinel.paused && x.sidePaused)}
        data-sentinel-row={sentinel.id}
        detail={[isNewborn(sentinel) ? 'New' : sentinel.name, doing ? `${doing}…` : undefined, sentinelSummary(sentinel, last, next, Date.now()), sentinel.from ? `runs on ${sentinel.from.name}` : undefined].filter(Boolean).join(' · ')}
        onClick={() => a.open(sentinel.id)}
        trailing={trailing}
      />
      {open ? runs.slice(0, RUNS_SHOWN).map((run) => <RunLine key={run.id} run={run} />) : null}
      {open && runs.length > RUNS_SHOWN ? <Row indent={1} className={x.sideMore} label={`All ${runs.length} runs`} onClick={() => a.open(sentinel.id)} /> : null}
    </div>
  );
}

/** One run: a dot for how it went, what it came back with, and when. */
function RunLine({ run }: { run: RunSummary }) {
  const a = useSentinelActions();
  const chat = runChatOf(run);
  const selected = useApp((s) => (s.view.kind === 'sentinel_run' && s.view.runId === run.id) || (chat !== undefined && shownChannel(s.view) === chat));
  return (
    <Row
      indent={1}
      icon={<Dot tone={dotTone(run.state)} />}
      label={headlineOf(run)}
      selected={selected}
      className={x.sideRun}
      data-run-row={run.id}
      detail={`${RUN_STATE_INFO[run.state].label} · ${new Date(run.startedAt).toLocaleString()}`}
      onClick={() => (chat ? a.openChannel(chat) : a.openRun(run.id))}
      trailing={<span className={x.sideWhen}>{ago(run.startedAt)}</span>}
    />
  );
}
