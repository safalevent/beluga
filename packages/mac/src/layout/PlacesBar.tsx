import { type ReactElement, type ReactNode, useEffect, useRef } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { newShares } from '@beluga/core/store.js';
import { overviewNews } from '@beluga/ui/workspace-models.js';
import { Icon, type IconName } from '../components/Icon.js';
import { type ActionItem, ActionsContext } from '../components/SpecMenu.js';
import { Badge, Dot, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { macTabs } from '../lib/go.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { sameDeep } from '../lib/stable.js';
import { useWorkPlace } from '../work/WorkNav.js';
import { usePluginBadges } from '../plugins/badges.js';
import { PlaceIcon } from '../plugins/PluginIcon.js';
import type { PlaceSpot } from '../plugins/place-choice.js';
import { type BarPlace, type PlaceLine, type Places, modeOfScreen, movedOrder, placeOfMode, placesOf, spotOf, takesSidebar } from '../plugins/places.js';
import { usePlugins } from '../plugins/use-plugins.js';
import { type PlaceMark, type SidebarMode, modeOfView, runChatOf, sentinelPlace } from './places-model.js';
import { Row } from './sidebar-parts.js';
import s from './PlacesBar.module.css';

/**
 * The places of the sidebar, in its bottom card: Chats, Work (plans and boards, BLG-197), Sentinel and
 * Files (BLG-205). A tile picks what the sidebar lists (its mode, kept across restarts) and opens the
 * place's page. Your plugins add, replace, hide and order places (plugins/places.ts). What has news says so on its icon, in its hint and in its name for a screen reader.
 */
export function PlacesBar() {
  const actions = useActions();
  const work = useWorkPlace();
  const mode = useSidebarMode();
  const { overview, files, sentinel } = useApp(placesNow, sameDeep);
  const pick = (next: SidebarMode, open: () => void) => () => {
    setPrefs({ sidebarMode: next });
    open();
  };
  // Sentinel opens on the dashboard you looked at last (SentinelHome).
  const go = (kind: 'overview' | 'dashboard' | 'files') => () => actions.run({ type: 'view', view: { kind } });
  // Out of Chats, the Overview's row is out of sight: its count shows on the Chats tile.
  const news = mode === 'chats' ? 0 : overview.count;
  const { bar, row } = usePlaces();
  const tile = (x: BarPlace): ReactNode => {
    if ('place' in x) return <PluginTile key={x.mode} of={x} selected={mode === x.mode} />;
    switch (x.own) {
      case 'chats':
        return (
          <Place key="chats" id="chats" icon="chat" label={x.label ?? 'Chats'} hint="Chats, worktrees and channels" selected={mode === 'chats'} said={news ? `${news} new` : undefined} onClick={pick('chats', go('overview'))}>
            <Badge count={news} urgent={overview.urgent} />
          </Place>
        );
      case 'work':
        return work ? <Place key="work" id="work" icon="task" label={x.label ?? 'Work'} hint={work.hint} selected={mode === 'work'} onClick={pick('work', work.open)} /> : null;
      case 'sentinel':
        return (
          <Place key="sentinel" id="sentinel" icon="sentinel" label={x.label ?? 'Pod'} hint={sentinel.tip} selected={mode === 'sentinel'} said={sentinel.mark && MARK_WORDS[sentinel.mark]} mark={sentinel.mark} onClick={pick('sentinel', go('dashboard'))}>
            {sentinel.mark ? <Mark mark={sentinel.mark} /> : null}
          </Place>
        );
      case 'files':
        return (
          <Place key="files" id="files" icon="folder" label={x.label ?? 'Files'} hint={files.hint} selected={mode === 'files'} said={files.count ? `${files.count} new` : undefined} onClick={pick('files', go('files'))}>
            <Badge count={files.count} />
          </Place>
        );
    }
  };
  return (
    <>
      <Line line={bar} tile={tile} picked={mode} label="Places" />
      {row.places.length ? <Line line={row} tile={tile} picked={mode} label="Your plugins" slim /> : null}
    </>
  );
}

/** One line of places, as wide as the card: side by side, scrolling, or small until the pointer is there. */
function Line({ line, tile, picked, label, slim }: { line: PlaceLine; tile: (x: BarPlace) => ReactNode; picked: SidebarMode; label: string; /** Its names stand beside the icons. */ slim?: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const scrolls = line.style === 'scroll';
  // The picked place is never out of sight in a row that scrolls (opened from ⌘K, say).
  useEffect(() => {
    if (scrolls) row.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [scrolls, picked]);
  // A wheel that only turns up and down moves it sideways.
  useEffect(() => {
    const el = row.current;
    if (!el || !scrolls) return;
    const turn = (e: WheelEvent): void => {
      if (e.deltaX || !e.deltaY || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', turn, { passive: false });
    return () => el.removeEventListener('wheel', turn);
  }, [scrolls]);
  return (
    <div ref={row} className={cx(s.bar, slim && s.slim)} role="group" aria-label={label} {...(line.style === 'fit' ? {} : { 'data-bar': line.style })}>
      {line.places.map((x) => (
        <PlaceMenu key={x.mode} of={x}>
          {tile(x)}
        </PlaceMenu>
      ))}
    </div>
  );
}

/** What a click on a plugin's place does: its page, and the sidebar when the place has one to show. */
function usePluginPlace({ mode, plugin, place }: PluginPlace): { readonly open: () => void; readonly count: number } {
  const actions = useActions();
  const choice = usePrefs();
  const count = usePluginBadges().get(mode) ?? 0;
  const open = (): void => {
    if (takesSidebar(plugin, place, choice)) setPrefs({ sidebarMode: mode });
    // A list of its own with no screen changes only the sidebar.
    if (place.screen) actions.run({ type: 'view', view: { kind: 'plugin', plugin: plugin.id, screen: place.screen } });
  };
  return { open, count };
}

function PluginTile({ of, selected }: { of: PluginPlace; selected: boolean }) {
  const { plugin, place } = of;
  const { open, count } = usePluginPlace(of);
  return (
    <Place id={place.id} icon={<PlaceIcon plugin={plugin} icon={place.icon} size={16} />} label={place.label} hint={place.hint ?? plugin.name} selected={selected} said={count ? `${count} new` : undefined} onClick={open}>
      <Badge count={count} />
    </Place>
  );
}

/** The places you (or their plugins) put at the top of the sidebar, whatever it lists. */
export function PlaceRows() {
  const { side } = usePlaces();
  if (!side.length) return null;
  return (
    <div className={s.rows} role="group" aria-label="Your plugins" data-place-rows>
      {side.map((x) =>
        'place' in x ? (
          <PlaceMenu key={x.mode} of={x}>
            <PlaceRow of={x} />
          </PlaceMenu>
        ) : null,
      )}
    </div>
  );
}

function PlaceRow({ of }: { of: PluginPlace }) {
  const { plugin, place } = of;
  const { open, count } = usePluginPlace(of);
  const mode = useSidebarMode();
  const onPage = useApp((st) => st.view.kind === 'plugin' && st.view.plugin === plugin.id && st.view.screen === place.screen);
  const selected = onPage || mode === of.mode;
  return (
    <Row
      icon={<PlaceIcon plugin={plugin} icon={place.icon} size={14} />}
      label={place.label}
      detail={place.hint ?? plugin.name}
      selected={selected}
      aria-label={count ? `${place.label}, ${count} new` : place.label}
      aria-current={selected ? 'page' : undefined}
      data-place={place.id}
      onClick={open}
      trailing={<Badge count={count} />}
    />
  );
}

type PluginPlace = Extract<BarPlace, { place: unknown }>;

const SPOT_NAMES: ReadonlyArray<readonly [PlaceSpot, string]> = [
  ['bar', 'In the Bottom Bar'],
  ['row', 'On a Row of Its Own'],
  ['sidebar', 'In the Sidebar'],
  ['hidden', 'Hidden'],
];

/** The right-click on a place: where it goes, and a step either way. */
function PlaceMenu({ of, children }: { of: BarPlace; children: ReactNode }) {
  const { ui } = useBeluga();
  const places = usePlaces();
  const items = (): ActionItem[] => {
    const move = (label: string, by: -1 | 1): ActionItem => {
      const next = movedOrder(places, of.mode, by);
      return { label, disabled: !next, onSelect: () => next && setPrefs({ placesOrder: next }) };
    };
    const upright = places.side.some((x) => x.mode === of.mode);
    const steps = [move(upright ? 'Move Up' : 'Move Left', -1), move(upright ? 'Move Down' : 'Move Right', 1)];
    if (!('place' in of)) return steps;
    const { plugin, place } = of;
    const now = spotOf(plugin.id, place, getPrefs());
    return [
      ...SPOT_NAMES.map(([spot, label]): ActionItem => ({ label, checked: now === spot, onSelect: () => setPrefs({ placeAt: { ...getPrefs().placeAt, [plugin.id]: spot } }) })),
      { ...steps[0]!, separate: true },
      steps[1]!,
      { label: 'Plugin Settings…', icon: 'gear', separate: true, onSelect: () => ui.patch({ settings: 'plugins' }) },
    ];
  };
  return (
    <ActionsContext items={items}>
      <span className={s.holder}>{children}</span>
    </ActionsContext>
  );
}

/** The sidebar's places as they are now, to look at while you change them (Settings › Plugins). */
export function PlacesPreview() {
  return (
    <div className={s.preview} aria-hidden="true" inert>
      <PlaceRows />
      <span className={s.previewList} />
      <div className={s.previewCard}>
        <PlacesBar />
      </div>
    </div>
  );
}

/** All places, as your plugins and you put them. */
const usePlaces = (): Places => placesOf(usePlugins(), usePrefs());

/**
 * The sidebar's mode: the tile you picked, or the one whose page is open (a plan opened from ⌘K puts
 * Work in the sidebar). Work off (no tasks, no plans): Chats.
 */
export function useSidebarMode(): SidebarMode {
  const prefs = usePrefs();
  const picked = prefs.sidebarMode;
  const workOn = useApp((st) => st.board.enabled || st.plans.enabled);
  const plugins = usePlugins();
  // A plugin's place goes with it, and gives the sidebar back when you move it out of the bar.
  if (picked.startsWith('plugin:')) {
    const at = placeOfMode(plugins, picked);
    return at && takesSidebar(at.plugin, at.place, prefs) ? picked : 'chats';
  }
  return picked === 'work' && !workOn ? 'chats' : picked;
}

/**
 * Puts the mode of the page you open in the sidebar (places-model.ts, modeOfView). Not the page the
 * window starts on: the mode you left stays after a restart.
 */
export function useModeFollowsPage(): void {
  const view = useApp((st) => st.view);
  const runs = useApp((st) => st.sentinel.runs);
  const last = useRef(view);
  const plugins = usePlugins();
  useEffect(() => {
    if (view === last.current) return;
    last.current = view;
    const now = getPrefs().sidebarMode;
    const next = view.kind === 'plugin' ? (modeOfScreen(plugins, view.plugin, view.screen, getPrefs()) ?? now) : modeOfView(view, now, (channel) => runs.some((r) => runChatOf(r) === channel));
    if (next !== now) setPrefs({ sidebarMode: next });
    // Only a new page moves it: runs coming and going don't.
  }, [view]);
}

/** The Overview, as a row under Channels in Chats mode: its name and its count of news. */
export function OverviewRow() {
  const actions = useActions();
  const overview = useApp(overviewNow, sameDeep);
  return (
    <Row
      icon={<Icon name="grid" size={14} />}
      label={overview.label}
      detail={overview.hint}
      selected={overview.selected}
      aria-label={overview.count ? `${overview.label}, ${overview.count} new` : overview.label}
      aria-current={overview.selected ? 'page' : undefined}
      onClick={() => actions.run({ type: 'view', view: { kind: 'overview' } })}
      trailing={<Badge count={overview.count} urgent={overview.urgent} />}
    />
  );
}

const MARK_WORDS: Readonly<Record<PlaceMark, string>> = { needs: 'needs you', problem: 'has a problem', live: 'running' };

/** Only what the bar shows: drawn again when that changes, not on every streamed event (KLD-48). */
function placesNow(state: AppState) {
  const files = macTabs(state).find((t) => t.kind === 'files');
  return {
    overview: overviewNow(state),
    files: { hint: files?.hint ?? 'Your files and shared folders', count: newShares(state) },
    sentinel: sentinelPlace(state),
  };
}

/** The Overview's row (and the Chats tile's count): its name, hint and news. */
function overviewNow(state: AppState) {
  const overview = macTabs(state).find((t) => t.kind === 'overview');
  const news = overviewNews(state);
  const inOverview = state.view.kind === 'overview';
  return { label: overview?.label ?? 'Overview', hint: overview?.hint ?? 'Overview', selected: inOverview, count: inOverview ? 0 : news.count, urgent: news.urgent };
}

/** `said`: what its mark means, after its name for a screen reader ("Sentinel, needs you"). */
function Place({ id, icon, label, hint, selected, said, mark, onClick, children }: { /** Its name for a plugin's styles (`data-place`). */ id: string; icon: IconName | ReactElement; label: string; hint: string; selected: boolean; said?: string | undefined; mark?: PlaceMark | undefined; onClick: () => void; children?: ReactNode }) {
  return (
    <Tip label={hint} side="top">
      <button type="button" className={cx(s.place, selected && s.selected)} aria-label={said ? `${label}, ${said}` : label} aria-current={selected ? 'page' : undefined} data-place={id} data-place-mark={mark} onClick={onClick}>
        <span className={cx(s.icon, mark && s.marked)}>
          {typeof icon === 'string' ? <Icon name={icon} size={16} /> : icon}
          <span className={s.mark}>{children}</span>
        </span>
        <span className={s.label}>{label}</span>
      </button>
    </Tip>
  );
}

function Mark({ mark }: { mark: PlaceMark }) {
  // Solid, like the counts beside it: an outlined triangle this small tangled with the whale's tail.
  if (mark === 'problem') {
    return (
      <svg className={s.problem} width={10} height={10} viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="5" />
        <path d="M5 2.5v2.9M5 7.4v.01" />
      </svg>
    );
  }
  // Running: a small breathing dot. The 13px dot matrix was too big for the icon's corner and sat on the icon.
  if (mark === 'live') return <span className={s.breathe}><Dot tone="claude" /></span>;
  return <Dot tone="warn" />;
}
