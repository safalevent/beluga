import { useEffect, useMemo, useState } from 'react';
import { formatBytes } from '@beluga/shared/format.js';
import { Icon } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, Empty, IconButton, Segmented } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { undoMark } from '../../lib/undo.js';
import { archivedWords, offerRestore } from '../../lib/undo-away.js';
import { outsideOf } from '../../layout/outside-model.js';
import { batchCalls } from '../../lib/thread-family.js';
import { type Batch, BatchAlert } from './BatchAlerts.js';
import { ArchivedItem, WorktreeItem } from './WorktreeItem.js';
import { forgetRebuildable, useRebuildable } from './use-rebuildable.js';
import { useMachine } from '../../lib/beluga.js';
import { LostFolders } from './LostFolders.js';
import { usePlaceMenu, useWhose } from './use-place.js';
import { factsIn } from './worktree-facts.js';
import { FILTERS, MADE_FILTERS, type WorktreeFilter, type WorktreeRow, archivedRows, filterRows, putAwayLately, totals, worktreeRows } from './worktrees-model.js';
import s from './worktrees.module.css';

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What the build-files column holds, in words (its header's tooltip). */
const BUILD_FILES = 'node_modules, build output and caches: Remove Build Files deletes them (the project’s setup makes them again). Your work and the worktree stay.';

/**
 * Every worktree in your projects, made by Beluga, by Claude Code's sub-agents or outside Beluga,
 * and every one you archived: who made it, what's in it that isn't in main, what it takes on
 * disk and how much of that is build files. Tick the ones you're done with, then archive them
 * (everything of yours is kept), delete them for good or remove their build files (they stay);
 * under Archived, restore them or delete them for good. Everything you do with worktrees is here,
 * for this computer, your other computers and your factories: the place menu draws this same page
 * with that place's own screen.
 */
export function WorktreesView({ projectId }: { projectId?: string | undefined }) {
  const api = useApi();
  const { client } = useBeluga();
  const actions = useActions();
  const projects = useApp((st) => st.projects);
  const disk = useApp((st) => st.disk);
  const prs = useApp((st) => st.prs);
  const claudeCode = useApp((st) => st.claudeCode);
  const archiving = useApp((st) => st.archiving);
  // What each is doing (its chat's runs and questions): looked at again when any of it changes.
  const doing = useApp((st) => [st.log, st.questions, st.approvals, st.unread, st.conflicts, st.triage] as const, (a, b) => a.every((x, i) => x === b[i]));
  const live = useMemo(() => {
    const now = Date.now();
    return worktreeRows({ projects, disk, prs, claudeCode, archiving }, now, factsIn(client.store.getState(), now));
  }, [projects, disk, prs, claudeCode, archiving, doing, client]);
  const put = useMemo(() => archivedRows({ projects, disk, prs, claudeCode, archiving }), [projects, disk, prs, claudeCode, archiving]);
  const rows = useMemo(() => [...live, ...put], [live, put]);
  const [filter, setFilter] = useState<WorktreeFilter>('all');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [batch, setBatch] = useState<{ kind: Batch; rows: readonly WorktreeRow[] } | undefined>();
  const [running, setRunning] = useState(false);
  const machine = useMachine();
  const place = usePlaceMenu();
  const whose = useWhose();
  const mayAct = (r: WorktreeRow): boolean => whose?.(r.ws).mayAct ?? true;
  // A factory answers only about those you may act on.
  const plans = useRebuildable(
    api,
    live.filter(mayAct).map((r) => ({ id: r.ws.id, size: r.size })),
  );
  const rebuildable = useMemo(() => Object.fromEntries([...plans].map(([id, p]) => [id, p.dropBytes])), [plans]);
  const project = projects.find((p) => p.id === projectId);
  const archivedView = filter === 'archived';
  const shown = filterRows(rows, filter, projectId);
  const sum = totals(filterRows(live, archivedView ? 'all' : filter, projectId), rebuildable);
  const waiting = live.filter((r) => mayAct(r) && rebuildable[r.ws.id] === undefined && filterRows([r], archivedView ? 'all' : filter, projectId).length).length;
  const ready = filterRows(live, 'ready', projectId).length;
  const picked = shown.filter((r) => ticked.has(r.ws.id));
  const pickedSum = totals(picked, rebuildable);

  // Sizes as they are now.
  useEffect(() => void api.workbench.measureDisk().catch(() => undefined), [api]);
  // Gone (archived, restored, removed) or out of view: no longer ticked.
  useEffect(() => setTicked((t) => new Set([...t].filter((id) => shown.some((r) => r.ws.id === id)))), [rows, filter, projectId]);

  const tick = (id: string, on: boolean): void => setTicked((t) => (on ? new Set([...t, id]) : new Set([...t].filter((x) => x !== id))));
  const tickable = shown.filter(mayAct);
  const allShown = tickable.length > 0 && tickable.every((r) => ticked.has(r.ws.id));
  const tickAll = (on: boolean): void => setTicked(on ? new Set([...ticked, ...tickable.filter((r) => !r.archiving).map((r) => r.ws.id)]) : new Set([...ticked].filter((id) => !shown.some((r) => r.ws.id === id))));

  /**
   * Archiving and deleting: all asked at once, so every row leaves its list now (Beluga does the
   * disk work one at a time behind them). Freeing space and restoring: one at a time. What failed
   * says why and the rest go on.
   */
  const run = async (kind: Batch | 'restore', list: readonly WorktreeRow[], told: readonly string[] = []): Promise<void> => {
    setBatch(undefined);
    setRunning(true);
    try {
      if (kind === 'archive' || kind === 'delete') {
        const calls = batchCalls(client.store.getState(), list.map((r) => r.ws.id));
        const one = (id: string) => (kind === 'archive' ? api.workspaces.archive(id, false, { quiet: true }) : api.workspaces.remove(id, { told }));
        const done: string[] = [];
        const since = undoMark();
        await Promise.all(list.filter((r) => calls.includes(r.ws.id)).map((r) => one(r.ws.id).then((ok) => void (ok === true && done.push(r.ws.id)), (err: unknown) => toast(client, `${r.ws.name}: ${errorText(err)}`, 'error'))));
        // Quiet above: one Undo for the whole batch.
        if (kind === 'archive' && done.length) offerRestore(client, done, archivedWords(done.length === 1 ? list.find((r) => r.ws.id === done[0])!.ws.name : done.length), since);
        return;
      }
      for (const r of list) {
        try {
          if (kind === 'free') await api.workspaces.freeSpace(r.ws.id);
          else await api.workspaces.restore(r.ws.id);
        } catch (err) {
          toast(client, `${r.ws.name}: ${errorText(err)}`, 'error');
        }
      }
    } finally {
      forgetRebuildable(list.map((r) => r.ws.id));
      setTicked(new Set());
      setRunning(false);
      void api.workbench.measureDisk().catch(() => undefined);
    }
  };
  const act = {
    archive: (list: readonly WorktreeRow[]) => setBatch({ kind: 'archive', rows: list }),
    free: (list: readonly WorktreeRow[]) => setBatch({ kind: 'free', rows: list }),
    // Restoring loses nothing: no question first.
    restore: (list: readonly WorktreeRow[]) => void run('restore', list.filter((r) => r.archived?.restorable)),
    remove: (list: readonly WorktreeRow[]) => setBatch({ kind: 'delete', rows: list }),
    keep: (r: WorktreeRow, on: boolean) => void api.workspaces.setStay(r.ws.id, on).catch((err: unknown) => toast(client, `${r.ws.name}: ${errorText(err)}`, 'error')),
  };
  const projectItems: ActionItem[] = [
    { label: 'All Projects', checked: !projectId, onSelect: () => actions.run({ type: 'view', view: { kind: 'worktrees' } }) },
    ...projects.filter((p) => p.root && p.workspaces.some((w) => w.kind === 'worktree')).map((p, i) => ({ label: p.name, checked: p.id === projectId, ...(i === 0 ? { separate: true } : {}), onSelect: () => actions.run({ type: 'view', view: { kind: 'worktrees', projectId: p.id } }) })),
  ];
  // Worktrees made outside Beluga that can go without losing anything: the Clean Up sheet, per project.
  const outsideIn = projects.filter((p) => p.root && (!projectId || p.id === projectId) && outsideOf(p).length);
  const lately = putAwayLately(filterRows(put, 'archived', projectId), Date.now()).length;
  const madeOnly = MADE_FILTERS.find((f) => f.id === filter);
  const moreItems: ActionItem[] = [
    ...MADE_FILTERS.map((f) => ({ label: `Show Only ${f.label}`, hint: `${filterRows(rows, f.id, projectId).length} · ${f.hint}`, checked: f.id === filter, onSelect: () => setFilter(f.id === filter ? 'all' : f.id) })),
    ...(outsideIn.length === 1
      ? [{ label: 'Clean Up Worktrees Made Outside Beluga…', separate: true, hint: 'Those already merged or with nothing new; branches kept', onSelect: () => openSheet({ kind: 'clean_up_worktrees', projectId: outsideIn[0]!.id }) }]
      : outsideIn.length
        ? [{ label: 'Clean Up Worktrees Made Outside Beluga', separate: true, onSelect: () => undefined, submenu: outsideIn.map((p) => ({ label: `${p.name}…`, onSelect: () => openSheet({ kind: 'clean_up_worktrees', projectId: p.id }) })) }]
        : []),
  ];

  const placeButton = place ? (
    <ActionsDropdown items={place.items}>
      <Button size="small" variant="plain" icon={machine ? 'server' : 'desktop'} data-worktrees-place={machine ?? 'here'}>
        {place.name} <Icon name="chevronDown" size={10} />
      </Button>
    </ActionsDropdown>
  ) : null;
  if (!rows.length)
    return (
      <>
        <Empty icon="branch" title={machine && place ? `No worktrees on ${place.name}` : 'No worktrees'} detail="Worktrees made by Beluga, by Claude Code’s sub-agents or by other tools show up here, with the space they take." {...(placeButton ? { action: placeButton } : {})} />
        <LostFolders key={machine ?? 'here'} />
      </>
    );
  return (
    <div className={s.page}>
      <header className={s.head}>
        <div className={s.title}>
          <h1>Worktrees</h1>
          <p className={s.summary} aria-live="polite">
            {archivedView ? (
              `${shown.length} archived · restore one as it was, or delete it for good`
            ) : (
              <>
                {sum.count} {sum.count === 1 ? 'worktree' : 'worktrees'} · {formatBytes(sum.bytes)}
                {sum.rebuildable ? ` · ${formatBytes(sum.rebuildable)} is build files` : ''}
                {ready ? ` · ${ready} ready to clean up` : ''}
                {waiting ? <span className={s.pending}> · looking at {waiting} more…</span> : null}
              </>
            )}
          </p>
          {lately && !archivedView ? (
            <p className={s.summary} data-put-away={lately}>
              Beluga archived {lately} here this week{' '}
              <Button size="small" variant="quiet" onClick={() => setFilter('archived')}>
                Show
              </Button>
            </p>
          ) : null}
        </div>
        <div className={s.tools}>
          {placeButton}
          <ActionsDropdown items={projectItems}>
            <Button size="small" variant="plain">
              {project?.name ?? 'All Projects'} <Icon name="chevronDown" size={10} />
            </Button>
          </ActionsDropdown>
          <ActionsDropdown items={moreItems} align="end">
            <IconButton size="small" icon="more" label="More for worktrees" />
          </ActionsDropdown>
        </div>
        <div className={s.filters}>
          <Segmented size="small" label="Show" value={filter} onChange={setFilter} options={FILTERS.map((f) => ({ value: f.id, label: `${f.label} ${filterRows(rows, f.id, projectId).length}`, hint: f.hint }))} />
          {madeOnly ? (
            <Button size="small" variant="quiet" icon="x" onClick={() => setFilter('all')} title="Show all of them">
              {madeOnly.label}
            </Button>
          ) : null}
        </div>
      </header>
      <div role="grid" aria-label={archivedView ? 'Archived worktrees' : 'Worktrees'} aria-multiselectable className={s.grid}>
        <div role="row" className={archivedView ? `${s.headRow} ${s.archivedRow}` : s.headRow}>
          <span role="columnheader" className={s.tick}>
            <input type="checkbox" aria-label="Select all shown" checked={allShown} onChange={(e) => tickAll(e.target.checked)} />
          </span>
          <span role="columnheader">Worktree</span>
          <span role="columnheader">{whose ? 'Whose' : 'Made by'}</span>
          {archivedView ? (
            <>
              <span role="columnheader" className={s.num}>
                Archived
              </span>
              <span role="columnheader" title="Whether Restore can bring it back, and how">
                Comes back
              </span>
              <span role="columnheader" />
            </>
          ) : (
            <>
              <span role="columnheader" title="What's in it that isn't in main: uncommitted files and commits">
                Not in main
              </span>
              <span role="columnheader" className={s.num} title="When its agent last worked or you last wrote">
                Last active
              </span>
              <span role="columnheader" className={s.num}>
                Size
              </span>
              <span role="columnheader" className={s.num} title={BUILD_FILES}>
                Build files
              </span>
              <span role="columnheader" />
            </>
          )}
        </div>
        {shown.length ? (
          shown.map((r) => (r.archived ? <ArchivedItem key={r.ws.id} row={r} ticked={ticked.has(r.ws.id)} onTick={(on) => tick(r.ws.id, on)} act={act} busy={running} whose={whose?.(r.ws)} /> : <WorktreeItem key={r.ws.id} row={r} plan={plans.get(r.ws.id)} ticked={ticked.has(r.ws.id)} onTick={(on) => tick(r.ws.id, on)} act={act} whose={whose?.(r.ws)} />))
        ) : (
          <p className={s.none}>Nothing here: {[...FILTERS, ...MADE_FILTERS].find((f) => f.id === filter)?.hint.toLowerCase()}.</p>
        )}
      </div>
      <LostFolders key={machine ?? 'here'} />
      {picked.length ? (
        <footer className={s.bar} role="toolbar" aria-label="Selected worktrees">
          {archivedView ? (
            <>
              <span className={s.barText}>{picked.length} selected</span>
              <Button size="small" variant="quiet" onClick={() => setTicked(new Set())} disabled={running}>
                Deselect
              </Button>
              <Button size="small" onClick={() => act.remove(picked)} disabled={running}>
                Delete…
              </Button>
              <Button size="small" variant="primary" icon="refresh" onClick={() => act.restore(picked)} disabled={running || !picked.some((r) => r.archived?.restorable)}>
                {running ? 'Working…' : 'Restore'}
              </Button>
            </>
          ) : (
            <>
              <span className={s.barText}>
                {picked.length} selected · {formatBytes(pickedSum.bytes)}
                {pickedSum.rebuildable ? ` · ${formatBytes(pickedSum.rebuildable)} is build files` : ''}
              </span>
              <Button size="small" variant="quiet" onClick={() => setTicked(new Set())} disabled={running}>
                Deselect
              </Button>
              <Button size="small" onClick={() => act.free(picked)} disabled={running || !pickedSum.rebuildable} title={BUILD_FILES}>
                Remove Build Files…
              </Button>
              <Button size="small" onClick={() => act.remove(picked)} disabled={running || picked.some((r) => r.archiving)} title="Delete them for good: the folders, Beluga’s branches and the conversations">
                Delete…
              </Button>
              <Button size="small" variant="primary" icon="archive" onClick={() => act.archive(picked)} disabled={running}>
                {running ? 'Working…' : 'Archive…'}
              </Button>
            </>
          )}
        </footer>
      ) : null}
      {batch ? <BatchAlert batch={batch.kind} rows={batch.rows} rebuildable={totals(batch.rows, rebuildable).rebuildable} onConfirm={(told) => void run(batch.kind, batch.rows, told)} onCancel={() => setBatch(undefined)} /> : null}
    </div>
  );
}
