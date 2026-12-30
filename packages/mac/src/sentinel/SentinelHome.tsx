import { RemoteList } from '../machines/RemoteList.js';
import { remoteDashboards, remoteSentinels } from '../machines/remote-work.js';
import { useComputerSources } from '../factory/sidebar/use-sidebar-work.js';
import { SharedByTeam } from './place.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_RUN_AT_ONCE, type Sentinel, type SentinelState } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Empty, IconButton } from '../components/ui.js';
import { projectsOf } from './step-parts.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { isShortcut } from '../lib/shortcuts.js';
import { currentSheet, openSheet } from '../lib/sheets.js';
import { useClock } from '../lib/window-active.js';
import { closeGallery, openGallery, useGallery } from './board/gallery.js';
import { WidgetGallery } from './board/WidgetGallery.js';
import { Board } from './DashboardPage.js';
import { HomeHead, type HomeTab } from './HomeHead.js';
import { RunStrip } from './RunStrip.js';
import { coatStyle } from './bot/Creature.js';
import { Moved } from './bot/Moved.js';
import { FactoryCare } from '../factory/page/care.js';
import { PodOffers } from './ends/Offers.js';
import { Together, sawPod } from './ends/Together.js';
import { PodNeeds } from './friend/FriendNeeds.js';
import { Offers } from './friend/Offers.js';
import { Pod } from './bot/Pod.js';
import { useDark } from '../lib/use-dark.js';
import { NewOne } from './bot/NewOne.js';
import { CoverAsk } from './CoverAsk.js';
import { WhalePlaces } from './places/WhalePlaces.js';
import { HiddenHere, useHiddenWhales } from './HiddenHere.js';
import { FirstMeeting } from './bot/FirstMeeting.js';
import { PodChat, PodChatTools } from './bot/PodChat.js';
import { SidePanel } from './SidePanel.js';
import { filterSentinels, needsOf } from './sentinel-model.js';
import { lastDashboard, showDashboard, useRunsFolder, useSentinelActions, useSentinelState, useShownDashboard } from './use-sentinel.js';
import s from './home.module.css';
import { thisComputer } from '../lib/os-words.js';
import { useOpenFolderLabel } from '../lib/remote-open.js';

/**
 * Sentinel (docs/sentinel-bots.md): three tabs. Sentinels: every one you have as itself
 * (bot/Pod.tsx), who waits for you first, the next one among them (bot/NewOne.tsx is where it
 * starts), and the day's runs on a strip. Dashboards: the numbers they keep, as pictures.
 * Chat: all of them at once. With none
 * yet, the page is the first meeting: say what you want, and the first one takes it.
 *
 * The views `sentinel`, `dashboard` and `sentinel_chat` all land here (old links, ⌘K and Back keep
 * working): `dashboard` picks the board, `sentinel_chat` opens that chat. The page
 * stays mounted between them, so the board and the find field stay as you left them.
 */

export function SentinelHome() {
  const state = useSentinelState();
  const view = useApp((st) => st.view);
  const actions = useActions();
  // Sentinels do, dashboards show: one at a time, as the view says.
  const board = view.kind === 'dashboard' ? (view.id ?? '') : undefined;
  const chatting = view.kind === 'sentinel_chat';
  const tab: HomeTab = chatting ? 'chat' : board === undefined ? 'sentinels' : 'dashboards';
  const lastChat = state.chats?.active;
  const go = (next: HomeTab, id?: string): void => actions.run({ type: 'view', view: next === 'chat' ? { kind: 'sentinel_chat', ...(lastChat ? { chat: lastChat } : {}) } : next === 'dashboards' ? { kind: 'dashboard', ...(id ? { id } : {}) } : { kind: 'sentinel' } });
  // A friend's offer is something to look at too, before there is a whale of your own.
  const offered = useApp((st) => st.whales.offers.length > 0);
  const any = state.items.length > 0 || offered;
  const [query, setQuery] = useState('');
  // The widgets, beside the board they are for; they go when you leave it.
  const galleryFor = useGallery();
  const shownBoard = useShownDashboard();
  const gallery = tab === 'dashboards' ? state.dashboards?.find((x) => x.id === galleryFor && x.id === shownBoard) : undefined;
  useEffect(() => {
    if (galleryFor && (tab !== 'dashboards' || (shownBoard && shownBoard !== galleryFor))) closeGallery();
  }, [galleryFor, tab, shownBoard]);
  // A dashboard with a colour has it on its ground, a breath of it.
  const dark = useDark();
  const wash = tab === 'dashboards' ? state.dashboards?.find((x) => x.id === shownBoard)?.tint : undefined;

  if (!state.enabled) return <Empty icon="sentinel" title="Your pod needs the Beluga app" detail={`Your whales run on ${thisComputer()}, as you: open the Beluga app to make one.`} />;
  // A new one has a page of its own too, the first and every next.
  if ((!any && !chatting) || (view.kind === 'sentinel' && view.making)) {
    return <div className={s.home}>{any ? <NewOne {...(view.kind === 'sentinel' && view.projectId ? { projectId: view.projectId } : {})} /> : <FirstMeeting />}</div>;
  }
  return (
    <div className={s.home}>
      <div className={s.main}>
        <HomeHead tab={tab} onTab={go}>
          {tab === 'chat' ? <PodChatTools /> : tab === 'dashboards' ? <AddWidgets /> : <PodTools state={state} query={query} onQuery={setQuery} />}
        </HomeHead>
        {/* Each tab starts at its top. The chat scrolls by itself. */}
        {view.kind === 'sentinel_chat' ? <PodChat key={view.chat ?? 'main'} /> : <div key={tab} className={s.page} {...(wash ? { style: { ...coatStyle(wash, dark), '--canvas': 'color-mix(in srgb, var(--coat) 11%, var(--bg-sunken))' } as React.CSSProperties } : {})}>
          {tab === 'dashboards' ? <Dashboards state={state} board={board || undefined} go={go} /> : <Lived state={state} query={query} />}
        </div>}
      </div>
      {gallery ? (
        <SidePanel key="widgets" label="Widgets" keep="sentinel.widgets.width" wide={404}>
          <WidgetGallery d={gallery} />
        </SidePanel>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- lived in

type Go = (tab: HomeTab, board?: string) => void;

/** The dashboards' one main action. A new whale has no button up here: the next one is a card among the others (bot/Pod.tsx). */
function AddWidgets() {
  const dashboard = useShownDashboard();
  const adding = useGallery() !== undefined;
  if (!dashboard) return null;
  return (
    <Button variant="primary" size="small" icon="plus" aria-pressed={adding} onClick={() => (adding ? closeGallery() : openGallery(dashboard))}>
      Add Widgets
    </Button>
  );
}

/** Finding one, and what is for all of them. */
function PodTools({ state, query, onQuery }: { state: SentinelState; query: string; onQuery: (query: string) => void }) {
  const a = useSentinelActions();
  const folder = useRunsFolder();
  const slackOn = useApp((st) => st.slack.link !== 'off');
  const find = useRef<HTMLInputElement>(null);
  // ⌘F finds, ⌘N makes one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || currentSheet()) return;
      const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="combobox"], [role="dialog"]');
      if (isShortcut('page-filter', e) && !typing) {
        e.preventDefault();
        find.current?.focus();
        find.current?.select();
      } else if (isShortcut('page-new', e) && (!typing || e.metaKey || e.ctrlKey || e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        a.openNew();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // On another computer: its runs folder in your editor over Remote-SSH, else its path copied (BLG-852).
  const runsFolder = useOpenFolderLabel('Open the Runs Folder', 'Copy the Runs Folder’s Path');
  const more: ActionItem[] = [
    {
      label: 'Run at Once',
      icon: 'claude',
      submenu: Array.from({ length: MAX_RUN_AT_ONCE }, (_, i) => i + 1).map((n) => ({ label: n === 1 ? '1 at a time' : `${n} at once`, checked: state.runAtOnce === n, onSelect: () => void a.act(() => a.api.setRunAtOnce(n)) })),
      onSelect: () => undefined,
    },
    { label: 'Variables…', icon: 'key', hint: 'What every whale can use', onSelect: () => openSheet({ kind: 'pod_env' }) },
    ...(slackOn ? [{ label: 'Add Whales to Slack…', icon: 'slack' as const, hint: 'Each with its own name and face', onSelect: () => openSheet({ kind: 'whales_to_slack' }) }] : []),
    ...(folder ? [{ label: runsFolder, icon: 'folder' as const, hint: 'Each run’s outputs and report', onSelect: () => a.openFolder(folder) }] : []),
  ];
  return (
    <>
      <label className={s.find}>
        <Icon name="search" size={12} />
        <input
          ref={find}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Find a whale"
          aria-label="Find a whale"
          onKeyDown={(e) => {
            if (e.key === 'Escape') (onQuery(''), (e.target as HTMLInputElement).blur());
          }}
        />
      </label>
      <ActionsDropdown items={more}>
        <IconButton size="small" icon="more" label="More for Your Pod" />
      </ActionsDropdown>
    </>
  );
}

/** The dashboards: tiles only, each fed by a step of a sentinel. */
function Dashboards({ state, board, go }: { state: SentinelState; board: string | undefined; go: Go }) {
  const a = useSentinelActions();
  // None named: the one you looked at last.
  const current = state.dashboards?.find((d) => d.id === (board ?? lastDashboard())) ?? state.dashboards?.[0];
  useEffect(() => {
    showDashboard(current?.id);
    return () => showDashboard(undefined);
  }, [current?.id]);
  return (
    <>
      <Board {...(current ? { id: current.id } : {})} onPick={(id) => go('dashboards', id)} />
      <RemoteDashboards />
    </>
  );
}

function Lived({ state, query }: { state: SentinelState; query: string }) {
  const allProjects = useApp((st) => st.projects);
  const projects = useMemo(() => allProjects.filter((p) => p.root && !p.error), [allProjects]);
  const a = useSentinelActions();
  const now = useClock(true, 30_000);

  // Yours, not a project's: finding one by a project it works in is a matter of typing its name.
  const nameIn = (x: Sentinel): readonly string[] => projectsOf(x, projects).flatMap((id) => projects.find((p) => p.id === id)?.name ?? []);
  const { ids: hidden } = useHiddenWhales();
  // One that waits for you shows, hidden or not; and so does one you look for by name.
  const waits = new Set(needsOf(state).map((n) => n.sentinel.id));
  const here = query ? state.items : state.items.filter((x) => !hidden.includes(x.id) || waits.has(x.id));
  const shown = filterSentinels(here, { show: 'all', query, alsoBy: nameIn });
  // While you are here you see it: you are away from when you leave.
  useEffect(() => sawPod, []);
  return (
    <>
      {query ? null : <Together state={state} now={now} />}
      {query ? null : <CoverAsk />}
      {query ? null : <Offers />}
      {query ? null : <FactoryCare />}
      {query ? null : <PodNeeds items={state.items} />}
      {query ? null : <Moved items={state.items} />}
      <section aria-label="Watching">
        {!shown.length && query ? (
          <div className={s.nothing}>{`Nobody called “${query}”.`}</div>
        ) : (
          <Pod items={shown} state={state} now={now} next={!query} />
        )}
      </section>
      {query ? null : <PodOffers />}
      {query ? null : <RunStrip state={state} now={now} a={a} />}
      {query ? null : <SharedByTeam />}
      {query ? null : (
        <div className={s.cover}>
          <WhalePlaces />
        </div>
      )}
      {query ? null : <HiddenHere items={state.items.filter((x) => !waits.has(x.id))} />}
      {/* Sentinels and dashboards on your computers (BLG-785). */}
      <RemoteSentinels />
    </>
  );
}

/** Your computers' sentinels, tagged. */
function RemoteSentinels() {
  const sources = useComputerSources();
  // A factory's are in your own list (they're copied here), and what teammates share is one folded line.
  const sentinels = useMemo(
    () => [
      ...remoteSentinels(sources).map((t) => ({ ...t, item: { id: t.item.id, title: t.item.name, sub: [t.item.project, t.item.paused ? 'paused' : undefined].filter(Boolean).join(' · '), page: { kind: 'sentinel_page' as const, id: t.item.id } } })),
    ],
    [sources],
  );
  return <RemoteList title="Whales on your computers" rows={sentinels} />;
}

function RemoteDashboards() {
  const sources = useComputerSources();
  const dashboards = useMemo(() => remoteDashboards(sources).map((t) => ({ ...t, item: { id: t.item.id, title: t.item.name, page: { kind: 'dashboard' as const, id: t.item.id } } })), [sources]);
  return <RemoteList title="Dashboards on your computers" rows={dashboards} />;
}
