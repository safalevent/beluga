import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Location } from '@beluga/core/store.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { activeAssistantChannel, assistantChannel } from '@beluga/shared/assistant.js';
import { SENT_DIR, SHOWN_SCRATCH_DIRS, isSentPath } from '@beluga/shared/scratch-dir.js';
import { formatBytes } from '@beluga/shared/format.js';
import { joinPath } from '@beluga/shared/os-path.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Empty, IconButton, Segmented, cx } from '../../components/ui.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openWithDefaultApp, revealInFinder } from '../../lib/files.js';
import { openFocus } from '../../lib/panel.js';
import { setPrefs, usePrefs } from '../../lib/prefs.js';
import { chordLabel } from '../../lib/shortcuts-model.js';
import { ChangedFileView } from '../../views/ChangedFile.js';
import { WrapToggle, usePanelWrap } from '../../views/reader/WrapToggle.js';
import { signalOf } from '../attention-model.js';
import { ResizeHandle } from './ResizeHandle.js';
import { useSplit } from './use-split.js';
import { FriendFile, waitsForClick } from './FriendFile.js';
import { NextFileRow, ScratchEmpty, ScratchSkeleton } from './ScratchSkeleton.js';
import { type ScratchEntry, type ScratchKind, type ScratchSort, type ScratchView, TEMP_LABEL, atEnd, fileKind, followed, foldersWithFiles, isFresh, isTempFile, isViewable, scratchBytes, scratchCount, scratchPlace, scratchState, sortScratch, splitSent, timeAgo, viewTotal } from './scratch-model.js';
import { ThreadChips, useScratchChannel, useScratchThreads } from './ScratchThreads.js';
import { ALL, mergeScratch, pickedThread, sortMerged } from './scratch-threads.js';
import { type Listing, type ScratchOf, isMac, useNotYours, useScratch, useScratchMany, useScratchNewest, useScratchWhy } from './use-scratch.js';
import s from './panel.module.css';
import k from './scratch.module.css';
import { everyWhileShown } from '../../lib/window-active.js';
import { revealLabel } from '../../lib/os-words.js';
import { useRevealFileLabel, useRevealLabel } from '../../lib/remote-open.js';

/**
 * The right panel's Scratch: what Claude saves to the workspace's `.beluga/scratch/` (or `.context/`,
 * when another tool runs it there) while it works: screenshots, JSON, logs, notes, newest first and
 * live (or, from the sort menu, what can be looked at first: pictures, videos, PDFs, web pages).
 * The preview shows the newest file until you pick one, then stays on it. Scrolled to its end
 * (or with the to-the-end button), it follows the file: what's written to it stays in sight. While
 * the first look is on its way it's drawn in outline; an empty folder says so, calmly.
 *
 * Whose folder: a worktree's (yours, or a friend's over the link, BLG-259), or Your Mac's (BLG-704),
 * which all its chats share and which tidies itself (core/assistant).
 *
 * What the agent saved in the system's temp folder instead is listed with the rest, marked "tmp"
 * (core/claude-code/temp-outputs.ts); a friend never sees those.
 *
 * What you sent Claude with your messages is copied into `sent/` (core/sent-files.ts): listed apart,
 * behind "Sent by You", never mixed in with what the agent saves (and never the new-file dot's).
 */
const ICONS: Record<ScratchKind, IconName> = { image: 'image', pdf: 'file', video: 'play', html: 'globe', json: 'file', markdown: 'file', text: 'file' };

/** What the "tmp" mark means. */
const TEMP_ONLY_YOURS = 'In the temp folder: only you see it, not friends you share this with';

/** "now", "12s", "3m": kept current without a new listing. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  // Resting only while the page can't be seen; on time again the moment it can.
  useEffect(() => everyWhileShown(() => setNow(Date.now()), 5000), []);
  return now;
}

/**
 * Following a file's end: on once you scroll to the bottom (or ask), off when you scroll up. While
 * on, whatever is written to the file stays in sight: the content is updated in place and the view
 * just kept at its end. Each file opens at its top, not following.
 */
function useFollowEnd(body: RefObject<HTMLDivElement | null>, content: RefObject<HTMLDivElement | null>, path: string) {
  const [follow, setFollow] = useState(false);
  const on = useRef(false);
  const set = (v: boolean): void => {
    on.current = v;
    setFollow(v);
  };
  const toEnd = (): void => {
    const el = body.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  // Another file: back to its top.
  useLayoutEffect(() => {
    set(false);
    if (body.current) body.current.scrollTop = 0;
  }, [path]);
  // It grew (or shrank): kept at the end while following.
  useEffect(() => {
    const el = content.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (on.current) toEnd();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onScroll = (): void => {
    const el = body.current;
    if (!el) return;
    const end = atEnd(el);
    if (end !== on.current) set(end);
  };
  const followEnd = (): void => {
    set(true);
    toEnd();
  };
  return { follow, onScroll, followEnd };
}

/** Where a file in the temp folder is read from: a private share of its folder, only yours (undefined: not asked yet). */
function useTempLocation(path: string | undefined): Location | undefined {
  const api = useApi();
  const [found, setFound] = useState<{ readonly path: string; readonly at: Location }>();
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api.session.localLocation(path, false).then(
      (at) => alive && setFound({ path, at }),
      () => undefined, // gone since: the next listing leaves it out
    );
    return () => {
      alive = false;
    };
  }, [api, path]);
  return found && found.path === path ? found.at : undefined;
}

function Preview({ of, file, list, onClose }: { of: ScratchOf; file: ScratchEntry; list: Listing; onClose: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  // On a computer's page: Download for a file, Copy Path for a folder (BLG-852).
  const revealFile = useRevealFileLabel();
  const selfId = useApp((st) => st.selfId);
  const now = useNow();
  const owner = isMac(of) ? undefined : of.owner;
  const temp = isTempFile(file.path);
  const tempAt = useTempLocation(temp ? file.path : undefined);
  const at: Location | undefined = temp ? tempAt : isMac(of) ? { owner: list.at?.owner ?? selfId, share: list.at?.share ?? '', path: joinPath(list.at?.path ?? '', file.path) } : { owner: owner ?? selfId, share: shareNameOf(of.wsId), path: file.path };
  const root = list.root;
  // Full size: over the worktree's conversation; Your Mac's chat has no such place, so the Files page.
  const openFull = (): void => {
    if (!at) return;
    if (isMac(of)) {
      client.store.dispatch({ type: 'view', view: { kind: 'files' } });
      void api.files.open(at);
    } else void api.files.open(at).then(() => openFocus('file', of.wsId));
  };
  const { name } = scratchPlace(file.path, SHOWN_SCRATCH_DIRS);
  const local = temp ? file.path : joinPath(root, file.path);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { follow, onScroll, followEnd } = useFollowEnd(body, content, file.path);
  const wrap = usePanelWrap();
  // Only text drawn as lines wraps: not pictures, PDFs, web pages or formatted Markdown.
  const kind = fileKind(file.path);
  const asLines = kind === 'text' || kind === 'json';
  return (
    <section className={s.preview} aria-label={name}>
      <div className={s.previewHead}>
        <Icon name={ICONS[fileKind(file.path)]} size={13} className={s.fileIcon} />
        <span className={s.previewName} title={file.path}>
          {name}
        </span>
        <span className={s.previewDir}>{timeAgo(file.mtime, Math.max(now, Date.now()))}</span>
        <span className={s.flex} />
        {asLines ? <WrapToggle wrap={wrap} /> : null}
        {isViewable(file.path) ? null : <IconButton size="small" icon="toEnd" label="Follow the End" active={follow} onClick={followEnd} />}
        {owner ? null : <IconButton size="small" icon="external" label="Open With Its App" onClick={() => void openWithDefaultApp(client, local)} />}
        {owner ? null : <IconButton size="small" icon="folder" label={revealFile} onClick={() => void revealInFinder(client, local)} />}
        <IconButton size="small" icon="expand" label="Open in full" keys={chordLabel('Cmd+Enter')} onClick={openFull} />
        <IconButton size="small" icon="x" label="Close" keys="Esc" onClick={onClose} />
      </div>
      <div ref={body} className={cx(s.previewBody, s.previewFile, 'selectable')} tabIndex={0} onScroll={onScroll}>
        {/* Kept as it is while the file changes (its text updated in place), so following doesn't flicker. */}
        <div ref={content} className={s.previewContent}>
          {!at ? null : owner && waitsForClick(file.path) ? <FriendFile key={file.path} at={at} file={file} onFull={openFull} /> : <ChangedFileView key={file.path} at={at} variant="panel" version={file.mtime} wrap={wrap} />}
        </div>
      </div>
    </section>
  );
}

/** Scrolls `list` just enough to show `row` (scrollIntoView would move the panels around it too). */
function keepInSight(list: HTMLElement, row: HTMLElement): void {
  const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  const bottom = top + row.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

/** The conversation whose Claude saves here: the worktree's, or Your Mac's chat on screen. */
function useWorking(of: ScratchOf): boolean {
  return useApp((st) => {
    if (!isMac(of)) return signalOf(st, `ws:${of.wsId}`, of.wsId).working;
    const chat = st.view.kind === 'assistant' ? st.view.chat : undefined;
    return signalOf(st, chat ? assistantChannel(chat) : activeAssistantChannel(st.assistant)).working;
  });
}

/**
 * The tab: one folder, and (when the chat has threads, BLG-1688) a row above it to show a thread's
 * folder instead, or All of them in one list. All stays picked for the next chat with threads; another
 * chat opened starts again on its own folder otherwise (the tab is keyed by it).
 */
export function ScratchTab({ of }: { of: ScratchOf }) {
  const threads = useScratchThreads(useScratchChannel(of));
  const all = usePrefs().scratchAll;
  const [picked, setPicked] = useState<string | undefined>(all ? ALL : undefined);
  const thread = pickedThread(threads, picked);
  if (!threads.length) return <ScratchFolder of={of} />;
  const dot = (id: string | undefined) => <FreshDot of={id ? { wsId: id } : of} />;
  const pick = (id: string | undefined): void => {
    setPicked(id);
    if ((id === ALL) !== all) setPrefs({ scratchAll: id === ALL });
  };
  const folders = [{ of, label: 'This chat' }, ...threads.map((t) => ({ of: { wsId: t.id }, label: t.title }))];
  return (
    <div className={k.withThreads}>
      <ThreadChips threads={threads} current={thread} onPick={pick} dot={dot} />
      {thread === ALL ? <AllScratch folders={folders} /> : <ScratchFolder key={thread ?? ''} of={thread ? { wsId: thread } : of} />}
    </div>
  );
}

/** A folder All lists, and the name its rows carry. */
interface Folder {
  readonly of: ScratchOf;
  readonly label: string;
}

/**
 * All: what the chat's agent and each thread's saved, in one list, sorted as a folder's is. Each row says whose
 * folder it is in; the preview follows the newest file until you pick one, as a folder's does.
 */
function AllScratch({ folders }: { folders: readonly Folder[] }) {
  const lists = useScratchMany(folders);
  const now = useNow();
  const working = useApp((st) => folders.some((f) => !isMac(f.of) && signalOf(st, `ws:${f.of.wsId}`, f.of.wsId).working));
  const [picked, setPicked] = useState<string>();
  const [closed, setClosed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const sort = useSort();
  const newest = useMemo(() => mergeScratch(lists, (path) => !isSentPath(path)), [lists]);
  const rows = useMemo(() => sortMerged(newest, sort), [newest, sort]);
  const shownKey = closed ? undefined : picked && rows.some((r) => r.key === picked) ? picked : newest[0]?.key;
  const shown = rows.find((r) => r.key === shownKey);
  const stack = useSplit(Boolean(shown));
  useEffect(() => {
    if (!picked) listRef.current?.scrollTo({ top: 0 });
  }, [picked, newest[0]?.key, newest[0]?.file.mtime]);
  useEffect(() => {
    const el = listRef.current;
    const row = picked ? el?.querySelector<HTMLElement>('[aria-selected="true"]') : null;
    if (el && row) keepInSight(el, row);
  }, [shownKey]);
  const pick = (key: string): void => {
    setClosed(false);
    setPicked(key);
  };
  const onKey = (e: KeyboardEvent): void => {
    const i = rows.findIndex((r) => r.key === shownKey);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) pick(next.key);
    } else if (e.key === 'Escape' && shownKey) {
      e.preventDefault();
      e.stopPropagation();
      setClosed(true);
    }
  };
  // Each folder's files show as they come; the outline only while there is nothing to show yet.
  if (!rows.length && lists.includes(undefined)) return <ScratchSkeleton />;
  const bytes = rows.reduce((n, r) => n + r.file.size, 0);
  const from = new Set(rows.map((r) => r.from)).size;
  const shownList = shown ? lists[shown.from] : undefined;
  return (
    <div ref={stack.ref} className={cx(s.stack, stack.side && s.stackSide)}>
      <div className={s.top} style={stack.listStyle}>
        <div className={s.summary}>
          <div className={s.summaryRow}>
            <span className={s.summaryTitle}>{scratchCount(rows.length)}</span>
            <span className={s.dim}>{formatBytes(bytes)}</span>
            <span className={s.dim}>{`from ${from} of ${folders.length} folders`}</span>
            <span className={s.flex} />
            <SortMenu sort={sort} />
          </div>
        </div>
        {working ? <NextFileRow /> : null}
        {!rows.length && !working ? <p className={k.viewEmpty}>Nothing saved yet, here or in its threads. Screenshots, logs and notes the agents save show up here.</p> : null}
        <div ref={listRef} className={s.list} role="listbox" aria-label="Scratch files from this chat and its threads" tabIndex={0} onKeyDown={onKey}>
          {rows.map((r) => {
            const { root: folder, dir, name } = scratchPlace(r.file.path, SHOWN_SCRATCH_DIRS);
            const fresh = isFresh(r.file.mtime, Math.max(now, Date.now()));
            return (
              <div key={r.key} role="option" aria-selected={r.key === shownKey} className={cx(s.row, r.key === shownKey && s.rowOn, fresh && k.arrived)} title={`${folders[r.from]!.label}: ${r.file.path}`} onClick={() => pick(r.key)}>
                <Icon name={ICONS[fileKind(r.file.path)]} size={13} className={s.fileIcon} />
                <span className={s.rowName}>
                  {name}
                  {dir ? <span className={s.rowDir}>{dir}</span> : null}
                </span>
                {folder === TEMP_LABEL ? <span className={k.folder} title={TEMP_ONLY_YOURS}>{folder}</span> : null}
                <span className={k.folder}>{folders[r.from]!.label}</span>
                {fresh ? <span className={s.freshDot} aria-label="new" /> : null}
                <span className={s.size}>{r.file.size < 1024 ? `${r.file.size} B` : formatBytes(r.file.size)}</span>
                <span className={s.ago}>{timeAgo(r.file.mtime, Math.max(now, Date.now()))}</span>
              </div>
            );
          })}
        </div>
      </div>
      {shown && shownList ? (
        <>
          <ResizeHandle label="Resize the list" {...stack.handle} />
          <Preview of={folders[shown.from]!.of} file={shown.file} list={shownList} onClose={() => setClosed(true)} />
        </>
      ) : null}
    </div>
  );
}

/** The list's order, for a folder and for All alike: newest first, or what can be looked at first. */
function SortMenu({ sort }: { sort: ScratchSort }) {
  return (
    <ActionsDropdown
      items={[
        { label: 'Newest First', icon: 'clock', checked: sort === 'newest', onSelect: () => setPrefs({ scratchSort: 'newest' }) },
        { label: 'Viewable First', hint: 'Pictures, videos, PDFs and web pages on top', icon: 'eye', checked: sort === 'viewable', onSelect: () => setPrefs({ scratchSort: 'viewable' }) },
      ]}
    >
      <IconButton size="small" icon={sort === 'viewable' ? 'eye' : 'clock'} label={sort === 'viewable' ? 'Sorted: viewable first' : 'Sorted: newest first'} />
    </ActionsDropdown>
  );
}

const useSort = (): ScratchSort => (usePrefs().scratchSort === 'viewable' ? 'viewable' : 'newest');

/** A folder's dot while something just landed in it. */
function FreshDot({ of }: { of: ScratchOf }) {
  const newest = useScratchNewest(of);
  const now = useNow();
  return newest && isFresh(newest, Math.max(now, Date.now())) ? <span className={k.chipDot} aria-label="new" /> : null;
}

function ScratchFolder({ of }: { of: ScratchOf }) {
  const { client } = useBeluga();
  const revealFolder = useRevealLabel('Folder');
  const on = useApp((st) => st.prefs.scratchFolder);
  const owner = isMac(of) ? undefined : of.owner;
  const working = useWorking(of);
  const list = useScratch(of);
  const why = useScratchWhy(of);
  const notYours = useNotYours(of);
  const now = useNow();
  const [picked, setPicked] = useState<string>();
  const [closed, setClosed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // Not picked yet: the tab picks (what you sent, while your agent has saved nothing).
  const [wanted, setWanted] = useState<ScratchView>();
  const split = useMemo(() => splitSent(list?.files ?? [], wanted, isSentPath), [list, wanted]);
  const files = split.shown;
  const sort = useSort();
  // The list in the order picked (the preview still follows the newest file until you pick one).
  const rows = useMemo(() => sortScratch(files, sort), [files, sort]);
  // Nothing picked: the newest file, as each lands. Picked: that one, while it's there.
  const shown = closed ? undefined : followed(files, !picked, picked);
  const file = files.find((f) => f.path === shown);
  // Under the list while the tab is narrow, beside it once there's room for both.
  const stack = useSplit(Boolean(file));

  // Nothing picked: the newest file stays in sight as new ones arrive.
  useEffect(() => {
    if (!picked) listRef.current?.scrollTo({ top: 0 });
  }, [picked, files[0]?.path, files[0]?.mtime]);

  // The arrows move the highlight; the list scrolls to keep it in sight. Only once you pick: the tab
  // opens at the list's top, even when the newest file sits further down (Viewable First). Only the
  // list moves, never the panel around it.
  useEffect(() => {
    const el = listRef.current;
    const row = picked ? el?.querySelector<HTMLElement>('[aria-selected="true"]') : null;
    if (el && row) keepInSight(el, row);
  }, [shown]);

  const pick = (path: string): void => {
    setClosed(false);
    setPicked(path);
  };
  const onKey = (e: KeyboardEvent): void => {
    const i = rows.findIndex((f) => f.path === shown);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) pick(next.path);
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      setClosed(true);
    }
  };

  if (notYours) return <Empty icon="eye" title="You’re watching this chat" detail={notYours} />;
  const state = scratchState(list);
  if (state === 'loading') return <ScratchSkeleton />;
  if (owner && !list) return <Empty icon="alert" title="Can’t open their Scratch right now" detail={`${why ? `${why}. ` : ''}Beluga tries again every few seconds.`} />;
  if (state === 'missing' || !list) return <Empty icon="alert" title="No folder to look in" detail="This workspace’s folder is missing." />;
  if (state === 'empty') return <ScratchEmpty working={working} theirs={Boolean(owner)} off={!owner && !on} dir={list.dir} {...(owner ? {} : { onReveal: () => void revealInFinder(client, list.dir) })} />;
  const total = viewTotal(split, list.total);
  const bytes = scratchBytes(files, total);
  const sentView = split.view === 'sent';
  const pickView = (view: ScratchView): void => {
    setWanted(view);
    setPicked(undefined);
  };
  return (
    <div ref={stack.ref} className={cx(s.stack, stack.side && s.stackSide)}>
      <div className={s.top} style={stack.listStyle}>
        {split.sent.length ? (
          <div className={k.views}>
            <Segmented size="small"
              label="Show"
              value={split.view}
              onChange={pickView}
              options={[
                { value: 'claude', label: 'From Your Agent', icon: 'bot', hint: 'What your agent saved while it worked', ...(split.mine.length ? { count: split.mine.length } : {}) },
                { value: 'sent', label: 'Sent by You', icon: 'send', hint: 'Copies of the images and files you sent your agent', count: split.sent.length },
              ]}
            />
          </div>
        ) : null}
        <div className={s.summary}>
          <div className={s.summaryRow}>
            <span className={s.summaryTitle}>{scratchCount(files.length, total)}</span>
            {bytes !== undefined ? <span className={s.dim}>{formatBytes(bytes)}</span> : null}
            <span className={s.dim}>{sentView ? SENT_DIR : foldersWithFiles(files, SHOWN_SCRATCH_DIRS).join(' · ')}</span>
            <span className={s.flex} />
            <SortMenu sort={sort} />
            {owner ? null : <IconButton size="small" icon="folder" label={revealFolder} onClick={() => void revealInFinder(client, sentView ? joinPath(list.root, SENT_DIR) : list.dir)} />}
          </div>
        </div>
        {working && !sentView ? <NextFileRow theirs={Boolean(owner)} /> : null}
        {!rows.length && !sentView && !working ? <p className={k.viewEmpty}>Nothing saved by your agent yet. Screenshots, logs and notes it saves while it works show up here.</p> : null}
        <div ref={listRef} className={s.list} role="listbox" aria-label={sentView ? 'Files you sent' : 'Scratch files'} tabIndex={0} onKeyDown={onKey}>
          {rows.map((f) => {
            const { root: folder, dir, name } = scratchPlace(f.path, sentView ? [SENT_DIR] : SHOWN_SCRATCH_DIRS);
            const sel = f.path === shown;
            const fresh = isFresh(f.mtime, Math.max(now, Date.now()));
            return (
              <div
                // By path: written again, the row moves up as it is (not drawn anew, sliding in again).
                key={f.path}
                role="option"
                aria-selected={sel}
                className={cx(s.row, sel && s.rowOn, fresh && k.arrived)}
                title={f.path}
                onClick={() => pick(f.path)}
              >
                <Icon name={ICONS[fileKind(f.path)]} size={13} className={s.fileIcon} />
                <span className={s.rowName}>
                  {name}
                  {dir ? <span className={s.rowDir}>{dir}</span> : null}
                </span>
                {!sentView && folder !== SHOWN_SCRATCH_DIRS[0] ? <span className={k.folder} title={isTempFile(f.path) ? TEMP_ONLY_YOURS : undefined}>{folder}</span> : null}
                {fresh ? <span className={s.freshDot} aria-label="new" /> : null}
                <span className={s.size}>{f.size < 1024 ? `${f.size} B` : formatBytes(f.size)}</span>
                <span className={s.ago}>{timeAgo(f.mtime, Math.max(now, Date.now()))}</span>
              </div>
            );
          })}
        </div>
      </div>
      {file ? (
        <>
          <ResizeHandle label="Resize the list" {...stack.handle} />
          <Preview of={of} file={file} list={list} onClose={() => setClosed(true)} />
        </>
      ) : null}
    </div>
  );
}
