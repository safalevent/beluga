import { usePhoneLayout } from '../lib/phone-layout.js';
import { RemoteList } from '../machines/RemoteList.js';
import { remoteDashboards, remoteSentinels } from '../machines/remote-work.js';
import { useComputerSources } from '../factory/sidebar/use-sidebar-work.js';
import { SharedByTeam } from './place.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FIRST_SENTINEL_CHAT, MAX_RUN_AT_ONCE, type Sentinel, type SentinelState, sentinelChatChannel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { HereMark } from '../machines/HereMark.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Empty, IconButton, Tip } from '../components/ui.js';
import { projectsOf } from './step-parts.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { settleInto } from '../lib/nav.js';
import type { View } from '@beluga/core/store.js';
import { isShortcut, shortcutKeys } from '../lib/shortcuts.js';
import { currentSheet, openSheet } from '../lib/sheets.js';
import { useClock } from '../lib/window-active.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { Board } from './DashboardPage.js';
import { HomeHead, type HomeTab } from './HomeHead.js';
import { NeedsYou } from './NeedsYou.js';
import { Reports } from './Reports.js';
import { RunStrip } from './RunStrip.js';
import { SentinelTable } from './SentinelTable.js';
import { AskPanel, SentinelChat } from './SentinelChat.js';
import { Showcase } from './Showcase.js';
import { MAC_SCOPE, ON_FACTORY, filterSentinels, inScope, needsOf, scopesOf } from './sentinel-model.js';
import { lastDashboard, showDashboard, useRunsFolder, useSentinelActions, useSentinelState, useShownDashboard } from './use-sentinel.js';
import s from './home.module.css';
import { thisComputer } from '../lib/os-words.js';
import { useOpenFolderLabel } from '../lib/remote-open.js';

/**
 * Sentinel (docs/sentinel.md §10): two halves, each a tab. Dashboards, the one it opens on: what
 * your sentinels bring back, fed by their steps, under what needs you. Sentinels: what needs you, the
 * day's runs on a strip, every sentinel as a row, then their latest reports. Asking Claude (to set one up, change one, or put
 * something on the board) opens the Sentinel chat as a panel beside the page, where its approvals
 * show too. With nothing set up yet, the page says what a sentinel is and offers starting points.
 *
 * The views `sentinel`, `dashboard` and `sentinel_chat` all land here (old links, ⌘K and Back keep
 * working): `dashboard` picks the board, `sentinel_chat` opens the panel on that chat. The page
 * stays mounted between them, so the project, the board and the find field stay as you left them.
 */

const ALL = 'all';
/** On the dashboards, what needs you takes this many lines at most. */
const NEEDS_FIRST = 2;

export function SentinelHome() {
  const state = useSentinelState();
  const view = useApp((st) => st.view);
  const actions = useActions();
  const [scope, setScope] = useState<string | undefined>(view.kind === 'sentinel' ? view.projectId : undefined);
  const asking = view.kind === 'sentinel_chat';
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  // Sentinels do, dashboards show: one at a time, as the view says (the chat beside it keeps the one you were on).
  const board = view.kind === 'dashboard' ? (view.id ?? '') : asking ? view.board : undefined;
  const tab: HomeTab = board === undefined ? 'sentinels' : 'dashboards';
  useEffect(() => {
    if (view.kind === 'sentinel' && view.projectId !== undefined) setScope(view.projectId);
  }, [view]);
  /** One of the two, as a view: the page alone, or with the chat beside it. */
  const viewOf = (next: HomeTab, id: string | undefined, chat: string | undefined): View => {
    if (chat !== undefined) return { kind: 'sentinel_chat', chat, ...(next === 'dashboards' ? { board: id ?? '' } : {}) };
    return next === 'dashboards' ? { kind: 'dashboard', ...(id ? { id } : {}) } : { kind: 'sentinel', ...(scope ? { projectId: scope } : {}) };
  };
  const go = (next: HomeTab, id?: string): void => actions.run({ type: 'view', view: viewOf(next, id, asking ? (view.chat ?? active) : undefined) });
  // Once you ask, Ask Sentinel stays docked on the right until you close it.
  const docked = useAskDocked();
  const phone = usePhoneLayout();
  const any = state.items.length > 0;
  // The last sentinel just went (deleted, with the chat docked beside the list): back to the first
  // visit, not into a conversation that was only open beside the page.
  const hadAny = useRef(any);
  useLayoutEffect(() => {
    const emptied = hadAny.current && !any;
    hadAny.current = any;
    if (emptied && asking) return void actions.run({ type: 'view', view: { kind: 'sentinel' } });
    if (asking) setAskDocked(true);
    // Not on a phone (BLG-8): there it would cover the page you came to see; it opens when you ask.
    else if (docked && !phone && any && (view.kind === 'sentinel' || view.kind === 'dashboard')) settleInto(() => actions.run({ type: 'view', view: viewOf(tab, board, active) }));
  }, [view, docked, any, phone]);
  const close = (): void => {
    setAskDocked(false);
    settleInto(() => actions.run({ type: 'view', view: viewOf(tab, board, undefined) }));
  };

  if (!state.enabled) return <Empty icon="sentinel" title="Sentinel needs the Beluga app" detail={`Sentinels run on ${thisComputer()}, as you: open the Beluga app to make one.`} />;
  // Nothing set up yet: the conversation is the page (BLG-590). Once your agent makes the first
  // sentinel, the page shows it and the chat moves aside, docked on the right.
  if (!any && asking) {
    return (
      <div className={s.home} data-asking>
        <div className={s.middle} data-testid="sentinel-first-chat">
          <SentinelChat key={view.chat ?? 'main'} onClose={() => actions.run({ type: 'view', view: { kind: 'sentinel' } })} />
        </div>
      </div>
    );
  }
  return (
    <div className={s.home} data-asking={asking || undefined}>
      <div className={s.main}>
        {any ? (
          <HomeHead tab={tab} onTab={go}>
            <HeadActions tab={tab} scope={scope} />
          </HomeHead>
        ) : null}
        {/* Each half starts at its top. */}
        <div key={tab} className={s.page}>
          {!any ? <FirstVisit /> : tab === 'dashboards' ? <Dashboards state={state} board={board || undefined} go={go} /> : <Lived state={state} scope={scope} setScope={setScope} />}
        </div>
      </div>
      {asking ? (
        <AskPanel>
          <SentinelChat key={view.chat ?? 'main'} onClose={close} />
        </AskPanel>
      ) : null}
    </div>
  );
}

/** Whether Ask Sentinel is docked beside the page: once you ask, until you close it (kept on this Mac). The dashboards have the whole width before that. */
const DOCKED = 'sentinel.ask.docked';
const dockListeners = new Set<() => void>();
const readDocked = (): boolean => {
  try {
    return localStorage.getItem(DOCKED) === '1';
  } catch {
    return false;
  }
};
function setAskDocked(on: boolean): void {
  if (readDocked() === on) return;
  try {
    localStorage.setItem(DOCKED, on ? '1' : '0');
  } catch {
    // Not kept: it still follows now.
  }
  for (const l of [...dockListeners]) l();
}
const useAskDocked = (): boolean =>
  useSyncExternalStore((l) => {
    dockListeners.add(l);
    return () => void dockListeners.delete(l);
  }, readDocked);

/** Open the Sentinel chat beside the page, and send it this (when there's something to send). */
function useAsk(): (text?: string) => void {
  const api = useApi();
  const { client } = useBeluga();
  const actions = useActions();
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  return (text) => {
    const said = text?.trim();
    if (said) void api.session.submit(said, { channel: sentinelChatChannel(active) });
    const now = client.store.getState().view;
    actions.run({ type: 'view', view: { kind: 'sentinel_chat', chat: active, ...(now.kind === 'dashboard' ? { board: now.id ?? '' } : {}) } });
  };
}

// ---------------------------------------------------------------- lived in

type Go = (tab: HomeTab, board?: string) => void;

/** What you can do on this half: ask your agent (while its chat is closed), and the one main action. */
function HeadActions({ tab, scope }: { tab: HomeTab; scope: string | undefined }) {
  const ask = useAsk();
  const asking = useApp((st) => st.view.kind === 'sentinel_chat');
  const dashboard = useShownDashboard();
  return (
    <>
      {asking ? null : (
        <Tip label={tab === 'dashboards' ? 'Say what you want to see; your agent sets up what brings it' : 'Say what you want watched; your agent sets it up beside this page'}>
          <Button size="small" icon="claude" onClick={() => ask()}>
            Ask Your Agent
          </Button>
        </Tip>
      )}
      {tab === 'sentinels' ? (
        <Tip label="Describe one, start from a recipe, or build it step by step" keys={shortcutKeys('page-new')}>
          <Button variant="primary" size="small" icon="plus" onClick={() => openSheet({ kind: 'new_sentinel', ...(scope && !scope.startsWith(ON_FACTORY) ? { projectId: scope } : {}) })}>
            New Sentinel
          </Button>
        </Tip>
      ) : dashboard ? (
        <Button variant="primary" size="small" icon="plus" onClick={() => openSheet({ kind: 'add_tile', dashboardId: dashboard })}>
          Add a Tile
        </Button>
      ) : null}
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
      <NeedsYou needs={needsOf(state)} a={a} most={NEEDS_FIRST} onAll={() => go('sentinels')} />
      <Board {...(current ? { id: current.id } : {})} onPick={(id) => go('dashboards', id)} />
      <RemoteDashboards />
    </>
  );
}

function Lived({ state: all, scope, setScope }: { state: SentinelState; scope: string | undefined; setScope: (s: string | undefined) => void }) {
  const allProjects = useApp((st) => st.projects);
  const projects = useMemo(() => allProjects.filter((p) => p.root && !p.error), [allProjects]);
  const a = useSentinelActions();
  const folder = useRunsFolder();
  const now = useClock(true, 30_000);
  const [query, setQuery] = useState('');
  const find = useRef<HTMLInputElement>(null);

  // ⌘F finds, ⌘N makes a sentinel (in this project when one is picked).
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
        openSheet({ kind: 'new_sentinel', ...(scope ? { projectId: scope } : {}) });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [scope]);

  const worksIn = (x: Sentinel): readonly string[] => projectsOf(x, projects);
  const scopes = scopesOf(all.items, projects, worksIn);
  // A project that no longer has sentinels falls back to all of them.
  const here = scopes.find((x) => x.value === scope) ?? scopes[0]!;
  const scoped = here.value;
  // What the switch picked: a project's, with every sentinel that works in it on some step.
  const state: SentinelState = scoped ? { ...all, items: all.items.filter((x) => (scoped === MAC_SCOPE ? !x.from && !worksIn(x).length : inScope(x, scoped) || worksIn(x).includes(scoped))) } : all;
  const shown = filterSentinels(state.items, { show: 'all', query });
  // A sentinel on a computer: its runs folder in your editor over Remote-SSH, else its path copied (BLG-852).
  const runsFolder = useOpenFolderLabel('Open the Runs Folder', 'Copy the Runs Folder’s Path');
  const more: ActionItem[] = [
    {
      label: 'Run at Once',
      icon: 'claude',
      submenu: Array.from({ length: MAX_RUN_AT_ONCE }, (_, i) => i + 1).map((n) => ({ label: n === 1 ? '1 at a time' : `${n} at once`, checked: state.runAtOnce === n, onSelect: () => void a.act(() => a.api.setRunAtOnce(n)) })),
      onSelect: () => undefined,
    },
    ...(folder ? [{ label: runsFolder, icon: 'folder' as const, hint: 'Each run’s outputs and report', onSelect: () => a.openFolder(folder) }] : []),
  ];
  return (
    <>
      {/* Whatever is picked or typed below: what waits for you isn't filtered away. */}
      <NeedsYou needs={needsOf(all)} a={a} />
      <div className={s.bar}>
        <PickMenu<string>
          label="Project"
          choices={scopes.map((x) => ({
            value: x.value ?? ALL,
            label: x.label,
            hint: String(x.count),
            mark: x.value === undefined ? <Icon name="grid" size={14} /> : x.value.startsWith(ON_FACTORY) ? <Icon name="factory" size={14} /> : x.value === MAC_SCOPE ? <HereMark size={14} /> : <ProjectIcon id={x.value} name={x.label} size={16} />,
          }))}
          chosen={[scoped ?? ALL]}
          onPick={(v) => setScope(v === ALL ? undefined : v)}
        >
          <button type="button" className={s.pick} aria-label={`Project: ${here.label}`}>
            {scoped?.startsWith(ON_FACTORY) ? <Icon name="factory" size={14} /> : scoped && scoped !== MAC_SCOPE ? <ProjectIcon id={scoped} name={here.label} size={16} /> : scoped === MAC_SCOPE ? <HereMark size={14} /> : <Icon name="grid" size={14} />}
            <span>{here.label}</span>
            <span className={s.count}>{here.count}</span>
            <Icon name="chevronDown" size={10} />
          </button>
        </PickMenu>
        <label className={s.find}>
          <Icon name="search" size={12} />
          <input
            ref={find}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a sentinel"
            aria-label="Find a sentinel"
            onKeyDown={(e) => {
              if (e.key === 'Escape') (setQuery(''), (e.target as HTMLInputElement).blur());
            }}
          />
        </label>
        <span className={s.grow} />
        <ActionsDropdown items={more}>
          <IconButton size="small" icon="more" label="More for Sentinel" />
        </ActionsDropdown>
      </div>

      {query ? null : <RunStrip state={state} now={now} a={a} />}

      <section aria-label="Watching">
        {!shown.length ? (
          <div className={s.nothing}>{query ? `Nothing called “${query}”${scoped ? ` in ${here.label}` : ''}.` : `No sentinels in ${here.label}.`}</div>
        ) : (
          <SentinelTable items={shown} state={state} now={now} a={a} projects={projects} />
        )}
      </section>
      {query ? null : <SharedByTeam />}
      {query ? null : <Reports state={state} now={now} a={a} />}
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
  return <RemoteList title="Sentinels on your computers" rows={sentinels} />;
}

function RemoteDashboards() {
  const sources = useComputerSources();
  const dashboards = useMemo(() => remoteDashboards(sources).map((t) => ({ ...t, item: { id: t.item.id, title: t.item.name, page: { kind: 'dashboard' as const, id: t.item.id } } })), [sources]);
  return <RemoteList title="Dashboards on your computers" rows={dashboards} />;
}

// ---------------------------------------------------------------- the first visit

/** One-tap ideas under the box: the first lets Claude look at your projects and suggest. */
const IDEAS: ReadonlyArray<{ readonly label: string; readonly icon: Parameters<typeof Icon>[0]['name']; readonly prompt: string }> = [
  { label: 'Suggest Some for Me', icon: 'sparkles', prompt: 'I’m new to Sentinel. Look at my projects and what they use, and suggest three watchers that would help me, each in one plain line. Set them up, with a board for their numbers, when I say yes.' },
  { label: 'Make Me a Dashboard', icon: 'gauge', prompt: 'Make me a dashboard with the numbers that matter for my projects, and set up what keeps them fresh.' },
  { label: 'A Morning Brief', icon: 'clock', prompt: 'Every weekday morning, tell me on my phone what changed in my projects and what needs me first.' },
  { label: 'Watch My Website', icon: 'pulse', prompt: 'Check my website every 5 minutes and tell me the moment it stops answering, and when it’s back.' },
  { label: 'Fix Failing Tests', icon: 'wrench', prompt: 'When the tests fail on GitHub for one of my projects, have the agent fix it and open a pull request for me to merge.' },
];

/**
 * Nothing set up yet (BLG-334): shown before it's explained. What Sentinel can do as a few scenes,
 * a box to say what you want, a few one-tap ideas (the first has Claude look and suggest), and every
 * recipe one tap away. Under forty words before the scenes.
 */
function FirstVisit() {
  const ask = useAsk();
  // A conversation already under way (you went back to this page from it): one click returns to it.
  const talked = useApp((st) => {
    const channel = sentinelChatChannel(st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
    return st.log.some((l) => l.channel === channel);
  });
  const [words, setWords] = useState('');
  const send = (): void => {
    if (!words.trim()) return;
    ask(words);
    setWords('');
  };
  return (
    <div className={s.first} data-testid="sentinel-first">
      <h1 className={s.firstTitle}>Let your agent keep an eye on things</h1>
      <p className={s.lede}>Say what you want to see or keep an eye on. Your agent builds the dashboard, watcher or pipeline for you; nothing runs until you turn it on.</p>
      <Showcase onPick={(slide) => ask(slide.prompt)} />
      <div className={s.composer}>
        <textarea
          className={s.composerText}
          value={words}
          rows={2}
          placeholder="Every morning, tell me what changed and what needs me first…"
          aria-label="What should Beluga keep an eye on?"
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className={s.composerRow}>
          <span className={s.composerHint}>Your agent asks before anything new can run</span>
          <span className={s.grow} />
          <IconButton size="small" icon="send" label="Ask Your Agent" className={s.send} disabled={!words.trim()} onClick={send} />
        </div>
      </div>
      <div className={s.ideas} role="list" aria-label="Ideas">
        {IDEAS.map((x, i) => (
          <button key={x.label} type="button" role="listitem" className={s.idea} data-lead={i === 0 || undefined} onClick={() => ask(x.prompt)}>
            <Icon name={x.icon} size={13} />
            {x.label}
          </button>
        ))}
      </div>
      <div className={s.firstFoot}>
        {talked ? (
          <button type="button" className={s.link} onClick={() => ask()}>
            Back to your conversation
          </button>
        ) : null}
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'recipe' })}>
          Every recipe
        </button>
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'build' })}>
          Build one step by step
        </button>
      </div>
    </div>
  );
}

