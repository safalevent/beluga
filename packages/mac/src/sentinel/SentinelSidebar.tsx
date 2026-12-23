import { useMemo } from 'react';
import type { RunSummary, Sentinel } from '@beluga/core/sentinel/model.js';
import { RUN_STATE_INFO } from '@beluga/core/sentinel/model.js';
import { shownChannel } from '@beluga/core/store.js';
import { Icon } from '../components/Icon.js';
import { Dot, IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp } from '../lib/beluga.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { runChatOf, sentinelRunGroups } from '../layout/places-model.js';
import { Row, Section } from '../layout/sidebar-parts.js';
import { openSheet } from '../lib/sheets.js';
import { DashGlyph } from './DashGlyph.js';
import { ago } from '../tasks/tasks-model.js';
import { type Need, brokenWords, clockOf, headlineOf, iconOf, needsOf, nextText } from './sentinel-model.js';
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
 * needs you, then one line per sentinel with when it runs next; the paused ones folded at the end.
 * A sentinel's name opens its page. Its runs show when you open it (the chevron, on hover); a run
 * opens its chat (its page when it had none).
 */
export function SentinelSidebar() {
  const enabled = useApp((s) => s.sentinel.enabled);
  const actions = useActions();
  // The lists themselves (the same until they change), not a deep look at every run on each event (KLD-48).
  const state = useApp((s) => s.sentinel);
  const { items, runs, nextAt } = state;
  const groups = useMemo(() => sentinelRunGroups({ items, runs }), [items, runs]);
  const list = useApp((s) => s.view.kind === 'sentinel' || (s.view.kind === 'sentinel_chat' && !s.view.about && s.view.board === undefined));
  const folded = usePrefs().folded;
  if (!enabled) return <div className={x.sideNone}>Sentinel needs the Beluga app</div>;
  if (!groups.length) return <div className={x.sideNone}>No sentinels yet</div>;
  const needs = new Map(needsOf(state).map((n) => [n.sentinel.id, n]));
  const waiting = groups.filter((g) => needs.has(g.sentinel.id));
  const on = groups.filter((g) => !needs.has(g.sentinel.id) && !g.sentinel.paused);
  const paused = groups.filter((g) => !needs.has(g.sentinel.id) && g.sentinel.paused);
  const pausedOpen = folded.includes(PAUSED_OPEN);
  const row = (g: (typeof groups)[number]): React.ReactNode => <SentinelGroup key={g.sentinel.id} sentinel={g.sentinel} runs={g.runs} next={nextAt[g.sentinel.id]} need={needs.get(g.sentinel.id)} />;
  return (
    <>
      <DashboardRows />
      {waiting.length ? (
        <Section id="sentinel-needs" title="Needs You" count={waiting.length}>
          {waiting.map(row)}
        </Section>
      ) : null}
      <Section id="sentinel-list" title="Sentinels" count={groups.length} action={<IconButton size="small" icon="plus" label="New Sentinel" onClick={() => openSheet({ kind: 'new_sentinel' })} />}>
        <div role="group" aria-label="Sentinels and their runs">
          <Row icon={<Icon name="rows" size={14} />} label="All Sentinels" selected={list} data-all-sentinels="" onClick={() => actions.run({ type: 'view', view: { kind: 'sentinel' } })} />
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
          {pausedOpen ? paused.map(row) : null}
        </div>
      </Section>
    </>
  );
}

/** Your dashboards, above the sentinels that feed them: a place of their own, not part of one. */
function DashboardRows() {
  const actions = useActions();
  const api = useApi();
  const a = useSentinelActions();
  const dashboards = useApp((s) => s.sentinel.dashboards);
  const shown = useShownDashboard();
  const open = (id?: string): void => actions.run({ type: 'view', view: { kind: 'dashboard', ...(id ? { id } : {}) } });
  const add = (): void => void a.act(() => api.dashboard.create(dashboards?.length ? `Dashboard ${dashboards.length + 1}` : 'Overview')).then((d) => d && open(d.id));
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

/** What the end of a sentinel's one line says: what it waits for, that it runs, or when it runs next. */
function sideWord(sentinel: Sentinel, last: RunSummary | undefined, next: number | undefined, need: Need | undefined, now: number): string | undefined {
  if (need) return need.kind === 'merge' ? (need.run.pr ? `Merge #${need.run.pr.number}` : 'Waits') : need.kind === 'draft' ? 'New' : need.kind === 'changed' ? 'Changed' : need.kind === 'failing' ? 'Stopped' : 'Can’t watch';
  if (sentinel.paused) return undefined;
  if (last?.state === 'running') return 'Running';
  // Within a day the clock says it all; "tomorrow" is for the row's hint.
  return next === undefined ? undefined : next - now < DAY ? clockOf(next) : nextText(next, now).replace(/ .*$/, '');
}

function SentinelGroup({ sentinel, runs, next, need }: { sentinel: Sentinel; runs: readonly RunSummary[]; next: number | undefined; need: Need | undefined }) {
  const a = useSentinelActions();
  const open = usePrefs().openSentinels.includes(sentinel.id);
  const selected = useApp((s) => s.view.kind === 'sentinel_page' && s.view.id === sentinel.id);
  const last = runs[0];
  const toggle = (): void => {
    const rest = getPrefs().openSentinels.filter((id) => id !== sentinel.id);
    setPrefs({ openSentinels: open ? rest : [...rest, sentinel.id] });
  };
  const word = sideWord(sentinel, last, next, need, Date.now());
  const live = last?.state === 'running';
  // Quiet while all is well: a dot only for a run going now or one that failed.
  const dot = live ? <Dot tone="claude" live /> : !need && last?.state === 'failed' ? <Dot tone="error" /> : null;
  const trailing = (
    <span className={x.sideTrail}>
      {dot}
      {word ? (
        <span className={x.sideWord} data-need={need?.kind}>
          {word}
        </span>
      ) : null}
      {runs.length ? <IconButton size="small" className={x.sideOpen} icon={open ? 'chevronDown' : 'chevronRight'} label={open ? `Hide ${sentinel.name}’s runs` : `Show ${sentinel.name}’s runs`} aria-expanded={open} onClick={(e) => (e.stopPropagation(), toggle())} /> : null}
    </span>
  );
  return (
    <div className={x.sideGroup}>
      <Row
        icon={<Icon name={iconOf(sentinel.icon)} size={14} />}
        label={sentinel.name}
        selected={selected}
        className={cx(x.sideRow, sentinel.paused && !need && x.sidePaused)}
        data-sentinel-row={sentinel.id}
        detail={[need?.title, sentinelSummary(sentinel, last, next, Date.now()), sentinel.from ? `runs on ${sentinel.from.name}` : undefined].filter(Boolean).join(' · ')}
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
