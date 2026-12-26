import { useChatFilter } from '../layout/ChatFilter.js';
import { IDLE_SIGNAL, type Signal } from '../layout/attention-model.js';
import { DotMark, LaterMark, SignalMark, nameClass, signalClass } from '../layout/signal-marks.js';
import { type ReactNode, useMemo } from 'react';
import type { MachineView } from '@beluga/machines/machines.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { Row, type SecondLine } from '../layout/sidebar-parts.js';
import { ProjectMarks, worksInWords } from '../layout/ProjectMarks.js';
import side from '../layout/Sidebar.module.css';
import { makeActions, useActions } from '../lib/actions.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { machineClientOf, machineUiOf } from './pane-clients.js';
import { t as translate } from '../i18n/index.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { openFactorySettings } from '../factory/settings/open-settings.js';
import { MachineMark } from './MachineMark.js';
import { onMachine, paneOf } from './pane-model.js';
import { type LocalProject, type RemoteWorkspace, type Tagged, remoteOnlyProjects, remoteChats, remoteWorkIn, shortName, whereLine } from './remote-work.js';
import { type PlacedRow, nestRows, placedRows, rowKey } from './remote-nesting.js';
import { RemoteTree } from './RemoteTree.js';
import { useSidebarWork } from '../factory/sidebar/use-sidebar-work.js';
import { AccessMark, FactoryChip, KeptMark, OwnerLead } from '../factory/sidebar/FactoryMarks.js';
import { factoryCategory } from '../factory/sidebar/factory-inbox.js';
import { askLater, awayFactory } from '../factory/sidebar/change-later.js';
import { factoryTriageItems, keepItem } from '../factory/sidebar/factory-row-actions.js';
import { type FactoryMark, ME, factoryRowName } from '../factory/sidebar/sidebar-model.js';
import c from './machines.module.css';

/**
 * Your computers' work in the sidebar (BLG-785): their worktrees and chats under the project of
 * the same name, and their projects this Mac doesn't have, each with the computer's mark and short
 * name. An offline computer's stay, greyed, saying when it was seen. Opening one opens it in the
 * pane, drawn with that computer's client (BLG-784).
 */

/**
 * The computer a row runs on: its mark alone (the AWS logo, a server, a Mac mini), so a narrow row
 * keeps its own name; the computer's name is on hover, and the row's label says it.
 */
export function MachineChip({ machine, offline }: { machine: MachineView; offline?: boolean }) {
  return (
    <span className={cx(c.rowTag, offline && c.rowTagOff)} title={`Runs on ${machine.name}: you drive it from here`} data-machine-chip={shortName(machine.name)}>
      <MachineMark machine={machine} size={13} />
    </span>
  );
}

/** Whether the window is on this page of that computer. */
function useOnPage(machine: string, id: string): boolean {
  return useApp((st) => {
    const { machine: m, view } = paneOf(st.view);
    return m === machine && view.kind === 'workspace' && view.id === id;
  });
}

/**
 * The right-click menu of a chat or worktree there (BLG-795): Open, and Archive… and Delete… as on
 * this computer's rows, asked and done there with its own screen. Offline: Open only, and on a factory
 * Archive… and Delete… too, which wait for it.
 */
function remoteItems(t: Tagged<{ readonly id: string; readonly name: string; readonly kind: string }>, open: () => void, home: SocketClient, factory?: ActionItem[]): ActionItem[] {
  const items: ActionItem[] = [{ label: 'Open', icon: 'chevronRight', onSelect: open }, ...(factory ?? [])];
  const client = machineClientOf(t.machine.id);
  const ui = machineUiOf(t.machine.id);
  const away = awayFactory(t.machine.id);
  if (!away && (t.offline || !client || !ui)) return items;
  const run = (action: 'archive' | 'delete') => () => {
    if (away) askLater(home, t.machine.id, away.name, t.item, action);
    else makeActions(client!, ui!).run({ type: 'ws', id: t.item.id, action });
  };
  return [
    ...items,
    { label: 'Archive…', icon: 'archive', hint: 'Keeps your work; restore it any time', separate: true, onSelect: run('archive') },
    { label: 'Delete…', icon: 'trash', danger: true, onSelect: run('delete') },
  ];
}

/** What sits under a chat's row there, folded or not. */
export interface RemoteFold {
  readonly open: boolean;
  readonly count: number;
  readonly toggle: () => void;
}

/** What a row waits on there: as last seen, but nothing live (working, news, needs you) once the computer is offline. */
export const remoteSignalOf = (t: Tagged<RemoteWorkspace>): Signal => (t.offline ? IDLE_SIGNAL : (t.item.signal ?? IDLE_SIGNAL));

interface RemoteWorkRowProps {
  readonly t: Tagged<RemoteWorkspace>;
  readonly indent: number;
  readonly mark?: FactoryMark | undefined;
  /** The copy under one of your projects (its name names it, BLG-1680). */
  readonly inProject?: string | undefined;
  /** What it waits on, its worktrees counted in (remote-nesting.ts signalWith). */
  readonly signal: Signal;
  /** The projects a chat works in, as icons after its name. */
  readonly worksIn?: readonly string[];
  readonly fold?: RemoteFold;
  /** The list's own buttons (the Inbox: Remind Me Later, Settle). */
  readonly tools?: ReactNode;
  /** In two lines (the categories): where it lives and what happened last. Also in the name's tooltip, for one line. */
  readonly second?: SecondLine;
}

/**
 * A worktree or chat on another computer, drawn like a row of this Mac's (BLG-1434): a lit edge
 * when it needs you, a count and a bold name for news, Claude's pulse while it works, else its git
 * dot; then the computer's mark.
 */
export function RemoteWorkRow({ t, indent, mark, inProject, signal, worksIn = [], fold, tools, second }: RemoteWorkRowProps) {
  const actions = useActions();
  const here = useOnPage(t.machine.id, t.item.id);
  const git = t.item.git;
  const quiet = signal.remindAt ? <LaterMark /> : git ? <DotMark tone={git.tone} /> : null;
  const said = signal.tip || git?.label;
  const open = (): void => actions.run({ type: 'view', view: onMachine(t.machine.id, { kind: 'workspace', id: t.item.chat ?? t.item.id, tab: 'chat' }) });
  const { ui, home } = useBeluga();
  // Yours there: put it off, settle it or keep it, as on this computer's rows; one you were let in to: only what is for you alone. A worktree a chat works in goes with that chat.
  const own = (m: FactoryMark): ActionItem[] => ((m.person !== ME && !m.letIn) || t.item.chat ? [] : [...factoryTriageItems(home, t, factoryCategory(t.item.place, signal)), ...(m.person === ME ? keepItem(home, t, m) : [])]);
  // The factory's settings (BLG-1588); its work is its group under Factories (BLG-1629).
  const factory = (): ActionItem[] | undefined => mark ? [...own(mark), { label: `${mark.factoryName} Settings…`, icon: 'gear', separate: true, onSelect: () => openFactorySettings(ui, mark.factory) }] : undefined;
  const icon = mark && mark.person !== ME ? <OwnerLead mark={mark} /> : <Icon name={t.item.kind === 'chat' ? 'chat' : 'branch'} size={13} />;
  const detail = `${t.item.name}${said ? `: ${said}` : ''} · ${mark ? `${mark.owner === 'You' ? 'Yours' : `${mark.owner}’s`} on ${mark.factoryName}` : whereLine(t)}${worksInWords(worksIn)}`;
  // The second line is what people wrote: its tooltip sits on the name, where i18n/dom.ts leaves it as written.
  const nameTip = second ? { title: `${translate(detail)}\n${[second.where, second.line].filter(Boolean).join(' · ')}`, translate: 'no' as const } : {};
  return (
    <ActionsContext items={() => remoteItems(t, open, home, factory())}>
      <Row
        indent={indent}
        selected={here}
        className={cx(t.offline && c.offlineRow, signalClass(signal, here))}
        aria-label={mark ? factoryRowName(t.item.name, mark, inProject) : `${t.item.name} on ${t.machine.name}`}
        data-machine-row={t.machine.id}
        data-factory-row={mark?.factory}
        data-signal-row={signal.level}
        data-kind={t.item.kind}
        aria-expanded={fold ? fold.open : undefined}
        icon={fold ? <FoldIcon fold={fold} name={t.item.name}>{icon}</FoldIcon> : icon}
        onKeyDown={(e) => {
          // ← folds its worktrees, → shows them, as on this Mac's rows.
          if (!fold || e.target !== e.currentTarget || e.metaKey || e.ctrlKey) return;
          if ((e.key === 'ArrowLeft' && fold.open) || (e.key === 'ArrowRight' && !fold.open)) {
            e.preventDefault();
            fold.toggle();
          }
        }}
        label={
          worksIn.length ? (
            <span className={side.withChips}>
              <span {...nameTip} className={cx(side.chipName, nameClass(signal))}>{t.item.name}</span>
              <ProjectMarks projects={worksIn.map((name) => ({ name }))} />
            </span>
          ) : (
            <span {...nameTip} className={nameClass(signal)}>{t.item.name}</span>
          )
        }
        detail={detail}
        second={second}
        trailing={
          <>
            {tools}
            {fold && !fold.open ? (
              <span className={side.agentCount} title={worktrees(fold.count)}>
                <Icon name="branch" size={11} />
                {fold.count}
              </span>
            ) : null}
            <SignalMark signal={signal} fallback={quiet} working={t.item.kind === 'worktree' ? 'worktree' : 'claude'} />
            {mark ? <AccessMark mark={mark} /> : null}
            {mark ? <KeptMark mark={mark} /> : null}
            {mark ? <FactoryChip mark={mark} offline={t.offline} /> : <MachineChip machine={t.machine} offline={t.offline} />}
          </>
        }
        onClick={open}
      />
    </ActionsContext>
  );
}

const worktrees = (n: number): string => `${n} worktree${n === 1 ? '' : 's'}`;

/** A row's icon with the arrow that folds what is under it. */
function FoldIcon({ fold, name, children }: { readonly fold: RemoteFold; readonly name: string; readonly children: ReactNode }) {
  return (
    <span className={side.foldIcon}>
      <button type="button" className={side.agentFold} aria-label={`${fold.open ? 'Fold' : 'Show'} the worktrees of ${name}`} title={`${fold.open ? 'Fold away' : 'Show'} ${worktrees(fold.count)}`} onClick={(e) => (e.stopPropagation(), fold.toggle())}>
        <Icon name="chevronRight" size={9} className={cx(side.agentDisclosure, fold.open && side.agentDisclosureOpen)} />
      </button>
      {children}
    </span>
  );
}

/** A project's worktrees and chats on your computers and factories, under this Mac's project with the same origin, else name (`onlyHere`: folded, only the one you're on). */
export function RemoteWorkRows({ project, indent, onlyHere = false, chats = false }: { project: LocalProject; indent: number; onlyHere?: boolean; chats?: boolean }) {
  const { sources, projectSources, marks } = useSidebarWork();
  const here = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    return machine && view.kind === 'workspace' ? `${machine}/${view.id}` : undefined;
  });
  // The chat filter can't read another computer's rows: while it's on, only the one you're in shows.
  const filter = useChatFilter();
  const only = onlyHere || filter.on;
  const { name, origin } = project;
  const nodes = useMemo(() => {
    const inList = new Set((chats ? remoteChats(sources) : remoteWorkIn({ name, ...(origin ? { origin } : {}) }, sources)).map(rowKey));
    const isHere = (r: PlacedRow): boolean => rowKey(r) === here || `${r.machine.id}/${r.item.chat}` === here;
    // A chat that works in this project from outside it shows here too, with its worktrees in this project.
    return nestRows(placedRows(projectSources), (r) => inList.has(rowKey(r)) && (!only || isHere(r)), (r) => !chats && inList.has(rowKey(r)));
  }, [name, origin, chats, sources, projectSources, only, here]);
  return (
    <>
      {nodes.map((n) => (
        <RemoteTree key={rowKey(n.row)} node={n} indent={indent} marks={marks} inProject={chats ? undefined : name} />
      ))}
    </>
  );
}

/** Your computers' and factories' projects this Mac doesn't have: each with its place, and its worktrees and chats. */
export function RemoteProjects({ local }: { local: readonly LocalProject[] }) {
  const { sources, projectSources, marks } = useSidebarWork();
  const projects = useMemo(() => {
    const rows = placedRows(projectSources);
    return remoteOnlyProjects(local, sources).map((t) => {
      const inIt = (r: PlacedRow): boolean => r.machine.id === t.machine.id && r.item.projectId === t.item.id;
      return { t, nodes: nestRows(rows, inIt, inIt) };
    });
  }, [local, sources, projectSources]);
  if (!projects.length) return null;
  return (
    <div role="group" aria-label="On your computers">
      {projects.map(({ t, nodes }) => {
        const first = t.item.workspaces.map((w) => marks.get(`${t.machine.id}/${w.id}`)).find(Boolean);
        return (
          <div key={`${t.machine.id}/${t.item.id}`}>
            <Row
              className={cx(side.projectRow, t.offline && c.offlineRow)}
              aria-label={`${t.item.name} on ${first?.factoryName ?? t.machine.name}`}
              icon={<Icon name="folder" size={13} />}
              label={t.item.name}
              detail={`${t.item.name} · ${first ? first.factoryName : whereLine(t)}`}
              trailing={first ? <FactoryChip mark={first} offline={t.offline} /> : <MachineChip machine={t.machine} offline={t.offline} />}
            />
            {nodes.map((n) => (
              <RemoteTree key={rowKey(n.row)} node={n} indent={2} marks={marks} inProject={t.item.name} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
