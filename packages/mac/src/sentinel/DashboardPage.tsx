import { useMemo, useState } from 'react';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { type Dashboard, type Tile, dashboardMarkdown, dashboardSentinels, tileSentinelOf } from '@beluga/core/sentinel/dashboard-model.js';
import { COMPARE, COMPARE_WORDS, type Compare } from '@beluga/core/sentinel/metrics.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import type { Args } from '@beluga/ipc/api.js';
import { Attention } from '../chat/Attention.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, IconButton, Tip } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { openSheet } from '../lib/sheets.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { CreatureFace } from './bot/Creature.js';
import { BoardGrid } from './board/BoardGrid.js';
import { Wall } from './board/Wall.js';
import { CREATURE_TINTS, coatOf } from '@beluga/shared/creature.js';
import { useDark } from '../lib/use-dark.js';
import { tileSource } from './board/tile-source.js';
import { draftsOf, refreshLine, tileWords } from './numbers-model.js';
import { askLine, inScope, namedLine } from './sentinel-model.js';
import { useSentinelActions, useSentinelState } from './use-sentinel.js';
import { DashGlyph } from './DashGlyph.js';
import { FedBy } from './FedBy.js';
import { useClock } from '../lib/window-active.js';
import n from './numbers.module.css';

/**
 * At a glance (docs/sentinel.md §10, BLG-300): the board on Sentinel's page. Anything your
 * sentinels keep or bring back, as tiles: numbers with their change, series, tables, a step's
 * latest output, a headline or a report. Tiles sit in a grid of six columns, picked up anywhere on
 * them and sized by their edges (board/BoardGrid.tsx); each shows who fills it, and they can be
 * grouped by who fills them. The
 * board picker goes between boards; compare sets every tile at once; Refresh runs the sentinels it
 * draws from one at a time; Add takes a description or lets you pick. Everything saves at once.
 */

/** The boards' names (the picker), and the one shown: the one asked for, else the first. */
export function Board({ id, onPick, scope, children }: { id?: string; onPick: (id: string) => void; scope?: string; children?: React.ReactNode }) {
  const state = useSentinelState();
  const all = state.dashboards ?? [];
  const current = all.find((d) => d.id === id) ?? all[0];
  if (!current) return <NoBoard>{children}</NoBoard>;
  return (
    <Page key={current.id} d={current} all={all} onPick={onPick} {...(scope ? { scope } : {})}>
      {children}
    </Page>
  );
}

/** Group the board's tiles by project (kept for this Mac). */
const GROUPED = 'sentinel.board.grouped';
const readGrouped = (): boolean => {
  try {
    return localStorage.getItem(GROUPED) === '1';
  } catch {
    return false;
  }
};

/** No dashboard yet: what goes here, and the first tile (its dashboard is made for it). Your sentinels stay one switch away. */
function NoBoard({ children }: { children?: React.ReactNode }) {
  return (
    <section className={n.glance} aria-label="Dashboard">
      <div className={n.noBoard} data-testid="board-empty">
        {/* What one looks like, before there is one. */}
        <span className={n.noBoardTiles} aria-hidden="true">
          <i />
          <i />
          <i />
          <i data-wide="" />
          <i />
        </span>
        <strong>Your whales’ results, in one place</strong>
        <span>Revenue, open pull requests, how fast your site answers, who runs next. Each tile changes when its whale runs.</span>
        <Button variant="primary" icon="plus" onClick={() => openSheet({ kind: 'new_dashboard' })}>
          Pick a Dashboard
        </Button>
      </div>
      {children}
    </section>
  );
}

/** A section's heading on Sentinel's page: its name, a hairline, and what acts on it at the end. */
export function SectionHead({ title, count, children }: { title: string; count?: number; children?: React.ReactNode }) {
  return (
    <div className={n.sectionHead}>
      <span className={n.sectionTitle}>
        {title}
        {count ? <span className={n.sectionCount}>{count}</span> : null}
      </span>
      <span className={n.sectionRule} />
      {children}
    </div>
  );
}

function Page({ d, all, onPick, scope, children }: { d: Dashboard; all: readonly Dashboard[]; onPick: (id: string) => void; scope?: string; children?: React.ReactNode }) {
  const api = useApi();
  const allProjects = useApp((st) => st.projects);
  const projects = useMemo(() => allProjects.filter((p) => p.root && !p.error), [allProjects]);
  const [grouped, setGrouped] = useState(readGrouped);
  const group = (on: boolean): void => {
    setGrouped(on);
    try {
      localStorage.setItem(GROUPED, on ? '1' : '0');
    } catch {
      // Not kept: it still groups now.
    }
  };
  const { client } = useBeluga();
  const a = useSentinelActions();
  const state = useSentinelState();
  const refreshing = state.refreshing?.[d.id];
  const now = useClock(true, 30_000);
  const dark = useDark();
  const [renaming, setRenaming] = useState(false);
  const save = (patch: Args<'dashboard.update'>[1]): void => void a.act(() => api.dashboard.update(d.id, patch));
  const sentinels = dashboardSentinels(d).filter((sid) => state.items.some((i) => i.id === sid && !i.paused));
  const copyMarkdown = (): void => void copyText(dashboardMarkdown(d, (tile) => tileWords(state, d, tile))).then(() => toast(client, `Copied ${d.name} as Markdown`, 'success'));
  const newBoard = (): void => openSheet({ kind: 'new_dashboard' });
  const [wall, setWall] = useState(false);
  const more: ActionItem[] = [
    { label: 'Rename…', icon: 'pencil', onSelect: () => setRenaming(true) },
    { label: 'Copy as Markdown', icon: 'copy', onSelect: copyMarkdown },
    {
      label: 'Colour',
      icon: 'palette',
      onSelect: () => undefined,
      submenu: [{ label: 'Of who fills each tile', checked: !d.tint, onSelect: () => save({ tint: null }) }, ...CREATURE_TINTS.map((x, i) => ({ label: x.charAt(0).toUpperCase() + x.slice(1), swatch: coatOf(x, dark).body, ...(i ? {} : { separate: true }), checked: d.tint === x, onSelect: () => save({ tint: x }) }))],
    },
    { label: 'Group by Who Fills It', icon: 'rows', checked: grouped, hint: 'Each one’s tiles under its name (drag tiles in the board as one)', onSelect: () => group(!grouped) },
    { label: 'New Dashboard', icon: 'plus', separate: true, onSelect: newBoard },
    {
      label: 'Delete Dashboard…',
      danger: true,
      separate: true,
      onSelect: () =>
        openSheet({
          kind: 'confirm',
          title: `Delete “${d.name}”?`,
          message: 'Its tiles go; the numbers stay with their whales, and other dashboards keep theirs.',
          confirm: 'Delete Dashboard',
          destructive: true,
          run: () => void a.act(() => api.dashboard.remove(d.id), `Deleted ${d.name}`),
        }),
    },
  ];
  return (
    <section className={n.glance} data-dashboard={d.id} aria-label="Dashboard">
      <div className={n.dashHead}>
        {renaming ? (
          <RenameTab
            name={d.name}
            done={(name) => {
              setRenaming(false);
              if (name && name !== d.name) save({ name });
            }}
          />
        ) : (
          <PickMenu<string>
            label="Dashboards"
            choices={all.map((x) => ({ value: x.id, label: x.name, mark: <DashGlyph d={x} />, hint: `${x.tiles.length} ${x.tiles.length === 1 ? 'tile' : 'tiles'}` }))}
            chosen={[d.id]}
            onPick={onPick}
            actions={[{ label: 'New Dashboard', icon: 'plus', onSelect: newBoard }]}
          >
            <button type="button" className={n.dashName} aria-label={`Dashboard: ${d.name}`} onDoubleClick={() => setRenaming(true)}>
              {d.name}
              <Icon name="chevronDown" size={10} />
            </button>
          </PickMenu>
        )}
        <FedBy d={d} state={state} now={now} />
        <span className={n.sectionGap} />
        <PickMenu<Compare> label="Compare every tile with" choices={COMPARE.map((c) => ({ value: c, label: COMPARE_WORDS[c] }))} chosen={[d.compare]} onPick={(compare) => save({ compare })}>
          <button type="button" className={n.headPick} aria-label={`Compare: ${COMPARE_WORDS[d.compare]}`}>
            {COMPARE_WORDS[d.compare]}
            <Icon name="chevronDown" size={10} />
          </button>
        </PickMenu>
        {refreshing ? (
          <span className={n.fetching} role="status" data-testid="dashboard-fetching">
            <Icon name="refresh" size={12} />
            {refreshLine(refreshing)}
          </span>
        ) : (
          <Tip label={sentinels.length ? `Run its ${sentinels.length === 1 ? 'whale' : `${sentinels.length} whales`} now, one at a time` : 'Its whales are paused or gone'}>
            <IconButton size="small" icon="refresh" label="Refresh" disabled={!sentinels.length} onClick={() => void a.act(() => api.dashboard.refresh(d.id))} />
          </Tip>
        )}
        <IconButton size="small" icon="expand" label="Full Screen" onClick={() => setWall(true)} />
        <ActionsDropdown items={more}>
          <IconButton size="small" icon="more" label={`More for ${d.name}`} />
        </ActionsDropdown>
      </div>
      {wall ? <Wall d={d} state={state} close={() => setWall(false)} /> : null}
      <AskLine d={d} />
      {scope ? (
        <BoardGrid d={d} state={state} projects={projects} tiles={d.tiles.filter((x) => x.kind !== 'divider' && inScope({ projectId: tileSource(state, x, projects)?.id }, scope) && tileSource(state, x, projects))} />
      ) : grouped ? (
        <GroupedGrid d={d} state={state} projects={projects} />
      ) : (
        <BoardGrid d={d} state={state} projects={projects} />
      )}
      {children}
    </section>
  );
}

function RenameTab({ name, done }: { name: string; done: (name: string) => void }) {
  const [text, setText] = useState(name);
  return (
    <input
      className={n.tabInput}
      value={text}
      aria-label="Dashboard name"
      autoFocus
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(text.trim());
        if (e.key === 'Escape') done(name);
      }}
    />
  );
}

/**
 * Your Claude building this dashboard (Add a Tile by description): its last line while it works and
 * its answer after, with Open Chat; and the draft sentinels it set up to fetch what nothing kept yet,
 * each with Review and Turn On (nothing runs before you've seen it).
 */
function AskLine({ d }: { d: Dashboard }) {
  const a = useSentinelActions();
  const ask = useApp((st) => st.sentinel.dashboardAsks?.[d.id]);
  const live = useApp((st) => (ask?.state === 'writing' ? activityOf(st.log, ask.channel) : undefined));
  const drafts = useApp((st) => draftsOf(st.sentinel, d.id), (x, y) => JSON.stringify(x) === JSON.stringify(y));
  const line = askLine(ask, live);
  const items = useApp((st) => st.sentinel.items);
  return (
    <>
      {line && ask ? (
        <div className={n.describeLine} role="status" aria-live="polite" data-testid="dashboard-ask">
          <Icon name={line.who === 'done' ? 'check' : line.who === 'claude' ? 'claude' : 'alert'} size={12} />
          <span>{namedLine(line.text, (id) => items.find((i) => i.id === id)?.name)}</span>
          <Button size="small" variant="quiet" onClick={() => a.openChannel(ask.channel)}>
            Open Chat
          </Button>
        </div>
      ) : null}
      {/* What Claude needs your OK for while it builds this (it works in a quiet chat of its own). */}
      {ask ? <Attention channel={ask.channel} /> : null}
      {drafts.map((x) => (
        <div key={x.id} className={n.draft} data-testid="dashboard-draft" data-sentinel={x.id}>
          <CreatureFace bot={botOf(x)} mood="asleep" size={30} />
          <span className={n.draftText}>
            <strong>{botOf(x).name}</strong> will fetch it (“{x.name}”). It’s asleep: nothing runs until you turn it on.
          </span>
          <Button size="small" variant="quiet" onClick={() => a.open(x.id)}>
            Review
          </Button>
          <Button size="small" variant="primary" icon="play" onClick={() => void a.setPaused(x, false)}>
            Turn On
          </Button>
        </div>
      ))}
    </>
  );
}

/** Tiles under the name of who fills them (the board's own order inside each); dividers are left out, and tiles aren't dragged here. */
function GroupedGrid({ d, state, projects }: { d: Dashboard; state: SentinelState; projects: ReadonlyArray<{ readonly id: string; readonly name: string }> }) {
  const a = useSentinelActions();
  const groups = new Map<string, Tile[]>();
  for (const tile of d.tiles) {
    if (tile.kind === 'divider') continue;
    const id = tileSentinelOf(tile) ?? '';
    groups.set(id, [...(groups.get(id) ?? []), tile]);
  }
  return (
    <>
      {[...groups].map(([id, tiles]) => {
        const item = state.items.find((x) => x.id === id);
        const name = item ? botOf(item).name : 'Everyone';
        return (
          <div key={id} className={n.tileGroup} role="group" aria-label={item?.name ?? name}>
            <div className={n.tileGroupHead}>
              {item ? <CreatureFace bot={botOf(item)} mood="idle" size={22} /> : null}
              {item ? (
                <button type="button" className={n.groupName} onClick={() => a.open(item.id)}>
                  {name}
                </button>
              ) : (
                name
              )}
            </div>
            <BoardGrid d={d} state={state} tiles={tiles} projects={projects} />
          </div>
        );
      })}
    </>
  );
}
