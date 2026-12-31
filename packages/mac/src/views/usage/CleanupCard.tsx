import { useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Button, IconButton } from '../../components/ui.js';
import { useFamilyNotice } from '../../dialogs/native/FamilyNotice.js';
import { toast, useApi, useBeluga } from '../../lib/beluga.js';
import { batchCalls } from '../../lib/thread-family.js';
import { undoMark } from '../../lib/undo.js';
import { archivedWords, offerRestore } from '../../lib/undo-away.js';
import { type Cleaned, cleanedText, type Cleanup, REASON } from './usage-model.js';
import s from './usage.module.css';

/** How many suggestions the card lists before "and N more". */
const SHOWN = 4;

const nameOf = (c: Cleanup): string => (c.ws ? c.ws.name : `${c.agents?.clean ?? 0} sub-agent worktree${c.agents?.clean === 1 ? '' : 's'}`);
const sizeOf = (c: Cleanup): string => (c.disk ? formatBytes(c.disk) : '–');

/**
 * Put the chosen folders away, one after the other: worktrees are archived, sub-agent leftovers
 * removed. `done`: what the last one did (also when an error cut it short).
 */
function useCleanUp(onDone: () => void): { busy: boolean; done: Cleaned | undefined; dismiss: () => void; run: (items: readonly Cleanup[]) => Promise<void> } {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Cleaned | undefined>(undefined);
  const run = async (items: readonly Cleanup[]): Promise<void> => {
    setBusy(true);
    setDone(undefined);
    const archived = new Set<string>();
    const since = undoMark();
    let agents = { removed: 0, kept: 0, bytes: 0 };
    try {
      const calls = batchCalls(client.store.getState(), items.flatMap((c) => c.ws?.id ?? []));
      for (const c of items) {
        if (c.ws && !calls.includes(c.ws.id)) continue;
        if (c.ws) {
          if (await api.workspaces.archive(c.ws.id, false, { quiet: true })) archived.add(c.ws.id);
          continue;
        }
        const res = await api.workspaces.cleanAgentWorktrees(c.project.id);
        if (res) agents = { removed: agents.removed + res.removed, kept: agents.kept + res.kept, bytes: agents.bytes + res.bytes };
      }
    } catch (err) {
      toast(client, `Couldn’t finish cleaning up: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      // Quiet above: one Undo for the whole batch.
      const [first] = items.flatMap((c) => (c.ws && archived.has(c.ws.id) ? [c.ws.name] : []));
      if (first !== undefined) offerRestore(client, [...archived], archivedWords(archived.size === 1 ? first : archived.size), since);
      const now = new Map(client.store.getState().projects.flatMap((p) => p.workspaces.map((w) => [w.id, w] as const)));
      // A thread under a picked chat went with it, without a call of its own.
      const went = items.filter((c) => c.ws && (archived.has(c.ws.id) || now.get(c.ws.id)?.archived));
      // What an archive keeps (your work, compressed) still takes its room.
      const bytes = went.reduce((n, c) => n + Math.max(0, c.disk - (now.get(c.ws!.id)?.archive?.keptBytes ?? 0)), agents.bytes);
      setDone({ archived: went.length, removed: agents.removed, kept: agents.kept, bytes });
      setBusy(false);
      onDone();
    }
  };
  return { busy, done, dismiss: () => setDone(undefined), run };
}

/** What the cleanup did and the space it freed; stays until you close it or leave the page. */
function CleanedNote({ done, onClose }: { done: Cleaned; onClose: () => void }) {
  const said = cleanedText(done);
  if (!said) return null;
  return (
    <div className={s.cleanup} role="status" aria-label="Cleanup result">
      <div className={s.cleanupHead}>
        <span className={s.cleanupIcon} aria-hidden="true">
          <Icon name={done.archived || done.removed ? 'check' : 'info'} size={18} />
        </span>
        <div className={s.cleanupText}>
          <h2 className={s.cleanupTitle}>{said.title}</h2>
          <p className={s.cleanupDetail}>
            {said.detail.map((line) => (
              <span key={line}>{line} </span>
            ))}
          </p>
        </div>
        <IconButton icon="x" label="Close" onClick={onClose} />
      </div>
    </div>
  );
}

/** Asks first, listing every folder, why it's safe and what it frees. Ones with env changes wait. */
function CleanupAlert({ items, state, onConfirm, onCancel }: { items: readonly Cleanup[]; state: AppState; onConfirm: (go: readonly Cleanup[]) => void; onCancel: () => void }) {
  const envOf = (c: Cleanup): boolean => Boolean(c.ws && state.envChanges[c.ws.id]?.length);
  const go = items.filter((c) => !envOf(c));
  const frees = go.reduce((n, c) => n + c.disk, 0);
  const one = items.length === 1 ? items[0] : undefined;
  const family = useFamilyNotice(go.flatMap((c) => c.ws?.id ?? []), 'archive');
  return (
    <Alert
      icon="archive"
      tone="info"
      title={one ? (one.ws ? `Archive “${one.ws.name}”?` : `Remove ${nameOf(one)}?`) : `Clean up ${items.length} folders?`}
      message={
        <>
          <p>
            {frees ? <>This frees about <strong>{formatBytes(frees)}</strong>. </> : null}
            {items.some((c) => c.ws) ? 'Their work and conversations are kept, so a worktree can be restored from Overview any time.' : 'Their branches are kept, so nothing committed is lost.'}
          </p>
          <p>Nothing with uncommitted changes is touched.</p>
        </>
      }
      table={{
        columns: ['Folder', 'Why', 'Size'],
        rows: items.map((c) => [
          <span key="n" className={s.alertName}>
            {c.project.root ? <ProjectIcon id={c.project.id} name={c.project.name} size={14} /> : null}
            {nameOf(c)}
          </span>,
          envOf(c) ? <span key="w" className={s.alertWarn}>Changed env files: archive it on its own</span> : REASON[c.reason],
          <span key="z" className={s.num}>{sizeOf(c)}</span>,
        ]),
      }}
      confirm={{ label: one ? (one.ws ? 'Archive' : 'Remove') : 'Clean Up', disabled: !go.length, onClick: () => family.ask(onCancel, (answer) => (answer(), onConfirm(go))) }}
      onCancel={onCancel}
    >
      {family.box}
    </Alert>
  );
}

/**
 * "Free up space": worktrees that are merged, have nothing new, or sat idle, and folders
 * sub-agents left behind, with what each frees; one click cleans them all up, and a note says what it freed.
 */
export function CleanupCard({ items, state, onDone }: { items: readonly Cleanup[]; state: AppState; onDone: () => void }) {
  const api = useApi();
  const [asking, setAsking] = useState<readonly Cleanup[] | undefined>(undefined);
  const { busy, done, dismiss, run } = useCleanUp(onDone);
  const note = done ? <CleanedNote done={done} onClose={dismiss} /> : null;
  if (!items.length) return note;
  const total = items.reduce((n, c) => n + c.disk, 0);
  const folders = items.reduce((n, c) => n + (c.ws ? 1 : (c.agents?.clean ?? 0)), 0);
  const ask = (list: readonly Cleanup[]): void => {
    // Env files changed in a worktree would be lost: look first, so the alert can hold those back.
    for (const c of list) if (c.ws) void api.workspaces.prepareRemoval(c.ws.id);
    setAsking(list);
  };
  return (
    <>
      {note}
      <section className={s.cleanup} aria-label="Free up space">
        <div className={s.cleanupHead}>
          <span className={s.cleanupIcon} aria-hidden="true">
            <Icon name="archive" size={18} />
          </span>
          <div className={s.cleanupText}>
            <h2 className={s.cleanupTitle}>{total ? `Free up ${formatBytes(total)}` : 'Tidy up'}</h2>
            <p className={s.cleanupDetail}>
              {folders === 1 ? 'One folder' : `${folders} folders`} you can safely put away. Branches, conversations and uncommitted work are kept.
            </p>
          </div>
          <Button size="small" variant="primary" icon="archive" disabled={busy} onClick={() => ask(items)}>
            {busy ? 'Cleaning Up…' : 'Clean Up…'}
          </Button>
        </div>
        <ul className={s.cleanupList}>
          {items.slice(0, SHOWN).map((c) => (
            <li key={c.key} className={s.cleanupItem}>
              {c.project.root ? <ProjectIcon id={c.project.id} name={c.project.name} size={16} /> : <Icon name="chat" size={14} />}
              <span className={s.cleanupName}>
                {nameOf(c)}
                <span className={s.cleanupProject}>{c.project.root ? c.project.name : 'Chats'}</span>
              </span>
              <span className={s.reason}>{REASON[c.reason]}</span>
              <span className={s.cleanupSize}>{sizeOf(c)}</span>
              <Button size="small" variant="quiet" disabled={busy} onClick={() => ask([c])} aria-label={`${c.ws ? 'Archive' : 'Remove'} ${nameOf(c)}`}>
                {c.ws ? 'Archive' : 'Remove'}
              </Button>
            </li>
          ))}
          {items.length > SHOWN ? <li className={s.cleanupMore}>and {items.length - SHOWN} more</li> : null}
        </ul>
        {asking ? (
          <CleanupAlert
            items={asking}
            state={state}
            onCancel={() => setAsking(undefined)}
            onConfirm={(go) => {
              setAsking(undefined);
              void run(go);
            }}
          />
        ) : null}
      </section>
    </>
  );
}
