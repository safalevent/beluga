import { useEffect, useState } from 'react';
import type { LeavePreview } from '@beluga/workspaces/leftovers.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { useApi } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { count } from './pick.js';
import s from './what-closes.module.css';

/** Rows shown before "Show N more": enough to see what kind of things run, never a wall. */
export const FIRST_ROWS = 4;

/** One thing that closes, as a row: what it is, a line about it, and the ports it serves. */
export interface CloseRow {
  readonly key: string;
  readonly icon: IconName;
  /** What kind of thing it is, for the icon's label. */
  readonly kind: string;
  readonly name: string;
  readonly detail?: string;
  readonly ports: readonly number[];
}

/** How long the dialog waits for what's running before it reads as not known (Beluga stops at 8 s itself). */
export const LEAVE_LOOK_MS = 10_000;

/** Not known in time: the dialog says so, and Delete or Archive still stops it all. */
const UNKNOWN: LeavePreview = { servers: [], processes: [], containers: [], terminals: [], unknown: true };

/**
 * What deleting or archiving a worktree closes (asked once the dialog opens; undefined until then).
 * No answer within LEAVE_LOOK_MS reads as unknown (an answer after that still replaces it).
 */
export function useLeavePreview(id: string, worktree: boolean): LeavePreview | null | undefined {
  const api = useApi();
  const [open, setOpen] = useState<LeavePreview | null | undefined>(worktree ? undefined : null);
  useEffect(() => {
    if (!worktree) return;
    let live = true;
    const timer = setTimeout(() => live && setOpen((p) => (p === undefined ? UNKNOWN : p)), LEAVE_LOOK_MS);
    api.workspaces.leavePreview(id).then(
      (p) => live && setOpen(p ?? null),
      () => live && setOpen(null),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, worktree]);
  return open;
}

/** Servers first (what you'd open), then containers, other processes and terminals. */
export function closeRows(open: LeavePreview): CloseRow[] {
  return [
    ...open.servers.map((p) => ({ key: `s${p.pid}`, icon: 'globe' as const, kind: 'Server', name: p.name, detail: p.command, ports: p.ports })),
    ...open.containers.map((c) => ({
      key: `c${c.id}`,
      icon: 'container' as const,
      kind: 'Docker container',
      name: c.service ?? c.name,
      detail: [c.image, c.running ? undefined : 'stopped'].filter(Boolean).join(' · '),
      ports: c.ports,
    })),
    ...open.processes.map((p) => ({ key: `p${p.pid}`, icon: 'pulse' as const, kind: 'Process', name: p.name, detail: p.under ? `${p.command} · ${p.under} more under it` : p.command, ports: [] })),
    ...open.terminals.map((t) => ({ key: `t${t.id}`, icon: 'terminal' as const, kind: 'Terminal', name: t.title, ports: [] })),
  ];
}

/** "2 servers, 1 Docker container and 1 terminal". */
export function closeSummary(open: LeavePreview): string {
  const parts = [
    open.servers.length ? count(open.servers.length, 'server') : '',
    open.containers.length ? count(open.containers.length, 'Docker container') : '',
    open.processes.length ? count(open.processes.length, 'process', 'processes') : '',
    open.terminals.length ? count(open.terminals.length, 'terminal') : '',
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}

/** The same list for a worktree that goes with the chat the dialog is about. */
export function FamilyCloses({ id, name, action }: { id: string; name: string; action: 'delete' | 'archive' }) {
  return <WhatCloses open={useLeavePreview(id, true)} action={action} name={name} />;
}

/**
 * The list in the Delete and Archive dialogs (BLG-1173): what is running for this worktree, and that it
 * all stops. A few rows, then "Show N more". A port opens in the browser, so you can see what it was.
 */
export function WhatCloses({ open, action, name }: { open: LeavePreview | null | undefined; action: 'delete' | 'archive'; /** Whose they are, when it isn't the one the dialog is about. */ name?: string }) {
  const [all, setAll] = useState(false);
  // Only what is found is shown: still looking, nothing running or not known in time says nothing,
  // because Delete and Archive stop everything it started either way.
  if (!open) return null;
  const rows = closeRows(open);
  if (!rows.length) return null;
  const verb = action === 'delete' ? 'Deleting' : 'Archiving';
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  const volumes = open.containers.some((c) => c.project);
  const ports = rows.some((r) => r.ports.length);
  return (
    <section className={s.closes} aria-label={name ? `What closes in ${name}` : 'What closes'}>
      <div className={s.head}>
        <Icon name="power" size={13} className={s.headIcon} />
        <span className={s.headText}>
          {verb} {name ?? 'it'} stops <strong>{closeSummary(open)}</strong>.
        </span>
      </div>
      <ul className={s.list}>
        {shown.map((r) => (
          <li key={r.key} className={s.row}>
            <span className={s.icon} title={r.kind} aria-label={r.kind}>
              <Icon name={r.icon} size={13} />
            </span>
            <span className={s.text}>
              <span className={s.name}>{r.name}</span>
              {r.detail ? <span className={s.detail} title={r.detail}>{r.detail}</span> : null}
            </span>
            {r.ports.map((port) => (
              <button key={port} type="button" className={s.port} title={`Open http://localhost:${port} in your browser`} onClick={() => void openExternal(`http://localhost:${port}`)}>
                :{port}
                <Icon name="external" size={10} />
              </button>
            ))}
          </li>
        ))}
      </ul>
      {rows.length > FIRST_ROWS || ports ? (
        <div className={s.foot}>
          {rows.length > FIRST_ROWS ? (
            <button type="button" className={s.more} onClick={() => setAll((v) => !v)}>
              <Icon name={all ? 'chevronUp' : 'chevronDown'} size={11} />
              {all ? 'Show fewer' : `Show ${rows.length - FIRST_ROWS} more`}
            </button>
          ) : null}
          {ports ? <span className={s.hint}>Click a port to open it in your browser</span> : null}
        </div>
      ) : null}
      {open.containers.length ? (
        <p className={s.note}>
          {action === 'delete'
            ? `Its containers are removed${volumes ? ', with the volumes and images its Compose project made' : ''}.`
            : `Its containers are removed${volumes ? '. Their volumes stay, so the data is there when you restore it' : ''}.`}
        </p>
      ) : null}
    </section>
  );
}
