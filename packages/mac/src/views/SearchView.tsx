import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Empty, cx } from '../components/ui.js';
import { Marked, MarkedPlace } from '../components/Marked.js';
import { useActions } from '../lib/actions.js';
import { ActionsContext } from '../components/SpecMenu.js';
import { copyText } from '../lib/copy.js';
import { useApi, useApp, useBeluga, useUi } from '../lib/beluga.js';
import s from './lists.module.css';

/** Search every conversation (yours and the ones shared with you): one row per chat, best first; jump to a message. */
export function SearchView() {
  const api = useApi();
  const actions = useActions();
  const { client, ui } = useBeluga();
  const from = useUi((u) => u.searchQuery);
  const search = useApp((st) => st.search);
  const [query, setQuery] = useState(search.query);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  // Arrow keys move the selection; keep it in view.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [search.cursor]);
  // The sidebar's field searches too: both show the same hits, so this box takes up its query.
  useEffect(() => {
    if (from === undefined) return;
    setQuery(from);
    ui.patch({ searchQuery: undefined });
  }, [from, ui]);
  useEffect(() => {
    const t = setTimeout(() => void api.workbench.search(query), 120);
    return () => clearTimeout(t);
  }, [query]);
  const open = (i: number, excerpt?: number): void => {
    client.store.dispatch({ type: 'search_cursor', cursor: i });
    actions.run({ type: 'search_hit', index: i, ...(excerpt !== undefined ? { excerpt } : {}) });
  };
  return (
    <div className={s.page}>
      <div className={s.searchBox}>
        <Icon name="search" size={15} />
        <input
          ref={input}
          className="selectable"
          value={query}
          placeholder="Search every conversation"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              client.store.dispatch({ type: 'search_cursor', cursor: search.cursor + (e.key === 'ArrowDown' ? 1 : -1) });
            } else if (e.key === 'Enter' && search.hits.length) open(search.cursor);
          }}
        />
        {search.query ? (
          <span className={s.dim}>
            {search.hits.length} of {search.searched} conversations
          </span>
        ) : null}
      </div>
      {!query.trim() ? (
        <Empty icon="search" title="Find anything anyone said" detail="Every conversation: the room, your workspaces (archived ones too), and workspaces shared with you." />
      ) : !search.hits.length ? (
        <Empty icon="search" title="No matches" detail={`Nothing says “${query}”.`} />
      ) : (
        <div ref={list} className={s.list} role="listbox">
          {search.hits.map((h, i) => (
            <ActionsContext
              key={h.channel}
              items={[
                { label: 'Open Conversation', icon: 'chat', onSelect: () => open(i) },
                ...(h.excerpts[0] ? [{ label: 'Copy Excerpt', icon: 'copy' as const, separate: true, onSelect: () => void copyText(h.excerpts[0]!.text).then(() => client.store.dispatch({ type: 'toast', text: 'Copied the excerpt', level: 'success' })) }] : []),
              ]}
            >
              <div role="option" aria-selected={i === search.cursor} className={cx(s.hit, i === search.cursor && s.hitOn)} onClick={() => open(i)}>
                <div className={s.hitHead}>
                  <span className={cx(s.place, s.snippet)}>
                    <MarkedPlace place={h.place} title={h.title} ranges={h.titleRanges} />
                  </span>
                  {h.archived ? <span className={s.dim}>archived</span> : null}
                  <span className={s.when}>{new Date(h.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                {h.excerpts.map((e, x) => (
                  <div
                    key={e.id ?? x}
                    className={`${s.snippet} selectable`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      open(i, x);
                    }}
                  >
                    {e.who ? <span className={s.dim}>{e.who}: </span> : null}
                    <Marked text={e.text} ranges={e.ranges} />
                  </div>
                ))}
                {h.count > h.excerpts.length ? <div className={s.dim}>{plural(h.count - h.excerpts.length, 'more message')}</div> : null}
              </div>
            </ActionsContext>
          ))}
        </div>
      )}
    </div>
  );
}

const plural = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
