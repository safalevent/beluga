import * as Popover from '@radix-ui/react-popover';
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { Tip, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { sameDeep } from '../lib/stable.js';
import { conversationEntries } from './attention-model.js';
import { type ChatFilter, FILTER_GROUPS, type FilterOptions, NO_FILTER, chipText, entryFacts, filterCount, filterOptions, filterView, firstGroup, optionCounts } from './chat-filter.js';
import { Row } from './sidebar-parts.js';
import side from './Sidebar.module.css';
import s from './ChatFilter.module.css';

/**
 * The sidebar's chat filter: a button beside the search field opens a two-pane menu (the groups
 * on the left, a group's options with how many rows each shows on the right), and each group that
 * has options on is a chip under the field ("Type is Worktree, Plan"). It
 * hides the conversation rows that don't pass (chat-filter.ts), never Your Mac, the places, Friends
 * or Groups. Saved on this Mac only.
 */

type Group = (typeof FILTER_GROUPS)[number];
const GROUP_TITLES: Readonly<Record<Group, string>> = { type: 'Type', status: 'Status', project: 'Project', agent: 'Agent', started: 'Started by' };
const GROUP_ICONS: Readonly<Record<Group, IconName>> = { type: 'rows', status: 'clock', project: 'folder', agent: 'bot', started: 'person' };
const SEARCH_WORDS: Readonly<Record<Group, string>> = { type: 'Filter types…', status: 'Filter statuses…', project: 'Filter projects…', agent: 'Filter agents…', started: 'Filter starters…' };

/** Each type's icon and colour (a tinted square in the menu): the app's own tokens. */
const TYPE_LOOK: Readonly<Record<string, { readonly icon: IconName; readonly tone: string }>> = {
  chat: { icon: 'chat', tone: 'var(--accent)' },
  question: { icon: 'folder', tone: 'var(--text-2)' },
  worktree: { icon: 'branch', tone: 'var(--worktree)' },
  plan: { icon: 'flag', tone: 'var(--plan)' },
  shared: { icon: 'people', tone: 'var(--info)' },
  message: { icon: 'person', tone: 'var(--subagent)' },
  sentinel: { icon: 'sentinel', tone: 'var(--warn)' },
};
const STATUS_ICONS: Readonly<Record<string, IconName>> = { needs: 'hand', unread: 'inbox', working: 'pulse', pr: 'pr', later: 'clock' };
const STARTER_ICONS: Readonly<Record<string, IconName>> = { me: 'person', agent: 'plug', friend: 'people' };

/** The filter, whether it's on, and how to change it. */
export function useChatFilter(): { readonly filter: ChatFilter; readonly on: boolean } {
  const filter = usePrefs().chatFilter;
  return { filter, on: filterCount(filter) > 0 };
}

/**
 * Whether a row that is no conversation (Activity, Requests) shows: never while a filter is on, as no
 * filter's options match it, unless you are on its page (as the chat you're in always shows). One rule
 * for wherever the sidebar draws them: under the places, or in the categories.
 */
export function useNotChatRowShows(here: boolean): boolean {
  return !useChatFilter().on || here;
}

/** Which rows show: every one while the filter is off. Only what the lists need, drawn again when that changes (KLD-48). */
export function useFilterView(): { readonly on: boolean; readonly shows: (channel: string) => boolean; readonly hasProject: (id: string) => boolean; readonly none: boolean } {
  const { filter, on } = useChatFilter();
  const view = useApp((st) => (on ? viewOf(st, filter) : undefined), sameDeep);
  return useMemo(() => {
    if (!view) return { on: false, shows: () => true, hasProject: () => true, none: false };
    const channels = new Set(view.channels);
    const projects = new Set(view.projects);
    return { on: true, shows: (c) => channels.has(c), hasProject: (id) => projects.has(id), none: view.matches === 0 };
  }, [view]);
}

const viewOf = (st: AppState, filter: ChatFilter) => {
  const v = filterView(st, filter);
  return { channels: [...v.channels].sort(), projects: [...v.projects].sort(), matches: v.matches };
};

/** Whether the menu is open: the filter button and the "+ Filter" chip open the same one. */
const menu = (() => {
  let open = false;
  const listeners = new Set<() => void>();
  return {
    get: () => open,
    set: (v: boolean) => {
      open = v;
      for (const l of listeners) l();
    },
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  };
})();
const useMenuOpen = (): boolean => useSyncExternalStore(menu.subscribe, menu.get);

/** The group whose option you changed last, this session: the menu opens on it. */
let lastGroup: Group | undefined;

const setGroup = (filter: ChatFilter, group: Group, keys: readonly string[]): void => {
  lastGroup = group;
  setPrefs({ chatFilter: { ...filter, [group]: keys } });
};
const toggle = (filter: ChatFilter, group: Group, key: string): void => setGroup(filter, group, filter[group].includes(key as never) ? filter[group].filter((k) => k !== key) : [...filter[group], key]);
const clear = (): void => setPrefs({ chatFilter: NO_FILTER });

/** The button beside the search field, with how many options are on at its corner. */
export function FilterButton() {
  const { filter, on } = useChatFilter();
  const open = useMenuOpen();
  const count = filterCount(filter);
  const label = on ? `Filter chats, ${count} on` : 'Filter chats';
  return (
    <Popover.Root open={open} onOpenChange={menu.set}>
      <Tip label={label}>
        <Popover.Trigger asChild>
          <button type="button" className={cx(s.button, on && s.buttonOn)} aria-label={label} data-filter-count={count || undefined}>
            <Icon name="filter" size={14} />
            {on ? <span className={s.count}>{count}</span> : null}
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        {/* At the button's right edge, so it starts at the search field's left and runs over the page; kept inside the window. */}
        <Popover.Content className={s.card} side="bottom" align="end" sideOffset={6} collisionPadding={8} aria-label="Filter chats" onOpenAutoFocus={(e) => e.preventDefault()}>
          <FilterMenu filter={filter} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

interface Item {
  readonly group: Group;
  readonly key: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly count: number;
  /** A model under its agent. */
  readonly inner?: boolean;
}

/** The menu's two panes: the groups, then the options of the one picked, with a search over them. */
function FilterMenu({ filter }: { filter: ChatFilter }) {
  const data = useApp((st) => {
    const rows = conversationEntries(st).map((e) => entryFacts(st, e));
    return { options: filterOptions(st, rows, filter, st.prefs.chatCategories), counts: optionCounts(rows, filter) };
  }, sameDeep);
  const [group, setGroupShown] = useState<Group>(() => firstGroup(filter, lastGroup));
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const groupsRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const items = useMemo(() => itemsOf(group, data.options, data.counts).filter((i) => i.label.toLowerCase().includes(query.trim().toLowerCase())), [group, data, query]);
  useEffect(() => setActive(0), [group, query]);
  // It opens on the group's list, ready for the arrows.
  useEffect(() => {
    groupsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, []);

  const focusOption = (at: number): void => {
    const n = Math.max(0, Math.min(items.length - 1, at));
    setActive(n);
    listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[n]?.focus();
  };
  const focusGroup = (g: Group): void => {
    setGroupShown(g);
    setQuery('');
    requestAnimationFrame(() => groupsRef.current?.querySelector<HTMLElement>(`[data-group="${g}"]`)?.focus());
  };
  /** A letter typed anywhere in the menu goes to the search field. */
  const typeToSearch = (e: KeyboardEvent): boolean => {
    if (e.key.length !== 1 || e.key === ' ' || e.metaKey || e.ctrlKey || e.altKey) return false;
    e.preventDefault();
    setQuery((q) => q + e.key);
    search.current?.focus();
    return true;
  };
  const onGroupsKey = (e: KeyboardEvent): void => {
    const at = FILTER_GROUPS.indexOf(group);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusGroup(FILTER_GROUPS[(at + (e.key === 'ArrowDown' ? 1 : FILTER_GROUPS.length - 1)) % FILTER_GROUPS.length]!);
    } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      e.preventDefault();
      focusOption(active);
    } else typeToSearch(e);
  };
  const onListKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (e.key === 'ArrowUp' && active === 0) search.current?.focus();
      else focusOption(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusGroup(group);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const item = items[active];
      if (item) toggle(filter, item.group, item.key);
    } else typeToSearch(e);
  };

  return (
    <div className={s.menu}>
      <div ref={groupsRef} className={s.groups} role="listbox" aria-label="Filter groups" aria-orientation="vertical" onKeyDown={onGroupsKey}>
        {FILTER_GROUPS.map((g) => {
          const on = filter[g].length;
          return (
            <div key={g} role="option" aria-selected={g === group} tabIndex={g === group ? 0 : -1} data-group={g} className={cx(s.groupRow, g === group && s.groupOn)} onClick={() => (setGroupShown(g), setQuery(''))}>
              <Icon name={GROUP_ICONS[g]} size={14} />
              <span className={s.groupName}>{GROUP_TITLES[g]}</span>
              {on ? <span className={s.pill} aria-label={`${on} on`}>{on}</span> : null}
            </div>
          );
        })}
      </div>
      <div className={s.pane}>
        <div className={s.search}>
          <Icon name="search" size={12} />
          <input
            ref={search}
            className={cx(s.searchInput, 'selectable')}
            value={query}
            placeholder={SEARCH_WORDS[group]}
            aria-label={SEARCH_WORDS[group]}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                focusOption(0);
              } else if (e.key === 'Escape' && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }
            }}
          />
        </div>
        <div ref={listRef} className={s.options} role="listbox" aria-multiselectable="true" aria-label={GROUP_TITLES[group]} onKeyDown={onListKey}>
          {items.length ? (
            items.map((item, at) => {
              const checked = (filter[item.group] as readonly string[]).includes(item.key);
              return (
                <div
                  key={`${item.group}:${item.key}`}
                  role="option"
                  aria-selected={checked}
                  aria-checked={checked}
                  tabIndex={at === active ? 0 : -1}
                  className={cx(s.option, item.inner && s.inner, checked && s.optionOn)}
                  onClick={() => (setActive(at), toggle(filter, item.group, item.key))}
                  onFocus={() => setActive(at)}
                >
                  <span className={s.check} aria-hidden="true">
                    {checked ? <Icon name="check" size={11} /> : null}
                  </span>
                  {item.icon}
                  <span className={s.optionLabel}>{item.label}</span>
                  <span className={s.optionCount}>{item.count}</span>
                </div>
              );
            })
          ) : (
            <div className={s.empty}>{query ? 'Nothing matches' : 'No chats have one'}</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** A group's options as the right pane lists them: each with its icon and how many rows it shows now. */
function itemsOf(group: Group, options: FilterOptions, counts: ReturnType<typeof optionCounts>): Item[] {
  const n = (key: string): number => counts[group][key] ?? 0;
  switch (group) {
    case 'type':
      return options.type.map((o) => ({ group, key: o.key, label: o.label, count: n(o.key), icon: <TypeIcon type={o.key} /> }));
    case 'status':
      return options.status.map((o) => ({ group, key: o.key, label: o.label, count: n(o.key), icon: <Icon name={STATUS_ICONS[o.key] ?? 'clock'} size={13} className={s.plainIcon} /> }));
    case 'project':
      return options.project.map((o) => ({ group, key: o.key, label: o.label, count: n(o.key), icon: o.key ? <ProjectIcon id={o.key} name={o.label} size={16} /> : <Icon name="chat" size={13} className={s.plainIcon} /> }));
    case 'agent':
      return options.agent.flatMap((a) => [
        { group, key: a.key, label: a.label, count: n(a.key), icon: <Icon name={runtimeMark(a.key)} size={13} className={s.plainIcon} /> },
        ...a.models.map((m) => ({ group, key: m.key, label: m.label, count: n(m.key), inner: true, icon: <span className={s.noIcon} /> })),
      ]);
    case 'started':
      return options.started.map((o) => ({ group, key: o.key, label: o.label, count: n(o.key), icon: <Icon name={STARTER_ICONS[o.key] ?? 'person'} size={13} className={s.plainIcon} /> }));
  }
}

/** A type's icon in a square of its colour. */
function TypeIcon({ type }: { type: string }) {
  const look = TYPE_LOOK[type] ?? { icon: 'chat' as IconName, tone: 'var(--text-2)' };
  return (
    <span className={s.typeIcon} style={{ '--tone': look.tone } as React.CSSProperties}>
      <Icon name={look.icon} size={12} />
    </span>
  );
}

/** Each group that has options on, as a sentence chip ("Type is Worktree, Plan") with ×, then "+ Filter". */
export function FilterChips() {
  const { filter, on } = useChatFilter();
  const labels = useApp((st) => (on ? chipLabels(st, filter) : undefined), sameDeep);
  if (!on || !labels) return null;
  return (
    <div className={s.chips} role="group" aria-label="Filters on">
      {FILTER_GROUPS.filter((g) => filter[g].length).map((g) => {
        const text = chipText(GROUP_TITLES[g], filter[g].map((k) => labels[`${g}:${k}`] ?? k));
        return (
          <span key={g} className={s.chip} title={text}>
            <span className={s.chipLabel}>
              {GROUP_TITLES[g]} is <b>{text.slice(GROUP_TITLES[g].length + 4)}</b>
            </span>
            <button type="button" className={s.chipX} aria-label={`Remove the filter ${text}`} onClick={() => setGroup(filter, g, [])}>
              <Icon name="x" size={9} />
            </button>
          </span>
        );
      })}
      <button type="button" className={cx(s.chip, s.addChip)} onClick={() => menu.set(true)}>
        <Icon name="plus" size={10} />
        Filter
      </button>
    </div>
  );
}

/** What each option on says, by "group:key": "Worktree", "bob-api", "Claude · Opus 5.5". */
function chipLabels(st: AppState, filter: ChatFilter): Record<string, string> {
  const options = filterOptions(st, conversationEntries(st).map((e) => entryFacts(st, e)), filter, st.prefs.chatCategories);
  return Object.fromEntries([
    ...(['type', 'status', 'project', 'started'] as const).flatMap((g) => (options[g] as ReadonlyArray<{ key: string; label: string }>).map((o) => [`${g}:${o.key}`, o.label] as const)),
    ...options.agent.flatMap((a) => [[`agent:${a.key}`, a.label] as const, ...a.models.map((m) => [`agent:${m.key}`, `${a.label} · ${m.label}`] as const)]),
  ]);
}

/** No row passes: one quiet row that says so, and clears. */
export function NoMatchRow() {
  return <Row className={side.hintRow} icon={<Icon name="filter" size={13} />} label="No chats match. Clear filters" data-no-match="" onClick={clear} />;
}
