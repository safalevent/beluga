import { aheadWord, unsavedWord } from '@beluga/shared/copy-choice.js';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { ArchivePreview } from '@beluga/workspaces/archive.js';
import { formatBytes } from '@beluga/shared/format.js';
import { planTitle } from '@beluga/core/plans/model.js';
import { planOwnerOf } from '@beluga/core/plans/owner.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { type ActionItem, ActionsContext, ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, IconButton, Tip, cx } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApp } from '../../lib/beluga.js';
import { outsideLocation } from '../../layout/outside-model.js';
import { agoText } from '../project/home-model.js';
import { useMachine } from '../../lib/beluga.js';
import { KEPT_ASKED } from '@beluga/workspaces/put-away.js';
import { REASON } from '../usage/usage-model.js';
import type { Whose } from './use-place.js';
import { type MadeBy, type WorktreeRow, archivedText } from './worktrees-model.js';
import s from './worktrees.module.css';
import { revealLabel } from '../../lib/os-words.js';

const ARCHIVING = { saving: 'Saving…', compressing: 'Compressing…', removing: 'Removing…' } as const;
const stop = (e: MouseEvent): void => e.stopPropagation();
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface ItemActions {
  readonly archive: (rows: readonly WorktreeRow[]) => void;
  readonly free: (rows: readonly WorktreeRow[]) => void;
  readonly restore: (rows: readonly WorktreeRow[]) => void;
  readonly remove: (rows: readonly WorktreeRow[]) => void;
  readonly keep: (row: WorktreeRow, on: boolean) => void;
}

/** Who made it, as a small tinted tag: Beluga's own, a sub-agent's (Claude's colour), or another tool's. */
const MADE: Record<MadeBy['kind'], { icon: IconName; short: string }> = {
  beluga: { icon: 'terminal', short: 'Beluga' },
  agent: { icon: 'bot', short: 'Sub-agent' },
  outside: { icon: 'external', short: 'Outside Beluga' },
};

function MadeByTag({ by }: { by: MadeBy }) {
  const orphan = by.kind === 'agent' && by.orphan;
  return (
    <span className={cx(s.madeBy, s[`by_${by.kind}`], orphan && s.orphan)} title={by.label}>
      <Icon name={MADE[by.kind].icon} size={11} />
      <span className={s.madeByText}>{orphan ? `${MADE[by.kind].short} · gone` : MADE[by.kind].short}</span>
    </span>
  );
}

/** On a factory: whose it is there. */
const WhoseTag = ({ whose }: { whose: Whose }) => (
  <span className={s.whose} title={whose.mayAct ? undefined : `Only ${whose.name} or an admin can archive or delete it`}>
    {whose.name}
  </span>
);

/** The project it's in, by its icon (its name on hover). */
function ProjectMark({ row }: { row: WorktreeRow }) {
  return (
    <Tip label={row.project.name}>
      <span className={s.project} aria-label={row.project.name}>
        <ProjectIcon id={row.project.id} name={row.project.name} size={16} />
      </span>
    </Tip>
  );
}

/** What's in it that isn't in main, as icons and numbers (the words on hover); done: why it's done. */
function Left({ row }: { row: WorktreeRow }) {
  const left = row.left;
  const pull = row.pr ? (
    <Tip label={`Pull request #${row.pr} is open`}>
      <span className={s.count} aria-label={`Pull request #${row.pr} is open`}>
        <Icon name="pr" size={11} />#{row.pr}
      </span>
    </Tip>
  ) : null;
  if (row.work.done && !left?.files && !pull) {
    return (
      <span className={cx(s.work, s.done)} title={row.work.label}>
        <Icon name="check" size={11} /> {row.work.label}
      </span>
    );
  }
  if (!left) return <span className={cx(s.work, s.pending)}>{row.work.label}</span>;
  return (
    <span className={s.work}>
      {pull}
      {left.files ? (
        <Tip label={plural(left.files, unsavedWord(row.ws.plasticTask))}>
          <span className={s.count} aria-label={plural(left.files, unsavedWord(row.ws.plasticTask))}>
            <Icon name="pencil" size={11} />
            {left.files}
          </span>
        </Tip>
      ) : null}
      {left.commits ? (
        <Tip label={row.work.done ? plural(left.commits, aheadWord(row.ws.plasticTask)) : row.ws.plasticTask ? `${plural(left.commits, 'changeset')} not in ${row.ws.base ?? 'its branch'}` : `${plural(left.commits, 'commit')} not in main`}>
          <span className={s.count} aria-label={row.ws.plasticTask ? `${plural(left.commits, 'changeset')} not in ${row.ws.base ?? 'its branch'}` : `${plural(left.commits, 'commit')} not in main`}>
            <Icon name="commit" size={12} />
            {left.commits}
          </span>
        </Tip>
      ) : null}
    </span>
  );
}

/** Its name (what a sub-agent was asked, else the worktree's), cut short with all of it on hover; its branch below (and its plan, when it does one's task). */
function NameCell({ row }: { row: WorktreeRow }) {
  const home = useApp((st) => st.home);
  const w = row.ws;
  const plan = useApp((st) => {
    const owner = planOwnerOf(st.plans, st.board, w.id);
    return owner ? planTitle(owner.plan) : undefined;
  });
  const where = outsideLocation({ home }, w);
  const task = row.madeBy.kind === 'agent' ? row.madeBy.task : undefined;
  const name = task ?? w.name;
  return (
    <span role="cell" className={s.nameCell}>
      <ProjectMark row={row} />
      <span className={s.nameText}>
        <span className={s.name} title={task ? `${task}\n${w.name}` : name}>
          {name}
        </span>
        <span className={s.sub} title={where?.path ?? w.path}>
          {plan ? (
            <span className={s.planTag} title={`Part of the plan “${plan}”: Beluga merges it into the plan`}>
              <Icon name="flag" size={10} />
              {plan}
            </span>
          ) : null}
          {w.archived && w.putAway ? `Archived by Beluga: ${w.putAway.why} · ` : null}
          {[w.branch, where?.folder, row.facts?.chat ? `in “${row.facts.chat.name}”` : undefined].filter(Boolean).join(' · ') || w.path}
        </span>
        {w.runCopy ? <span className={s.sub}>{`Copy of a worktree on ${w.runCopy.from}, to run its commands${w.kept ? '' : '. Beluga deletes it by itself'}`}</span> : null}
        {row.kept ? <span className={s.sub}>{row.kept === KEPT_ASKED ? 'Kept' : `Kept: ${row.kept}`}</span> : row.ready && !row.work.done ? <span className={s.sub}>{`Ready: ${REASON[row.ready].toLowerCase()}`}</span> : null}
      </span>
    </span>
  );
}

/** One worktree: tick it, open it (click), or right-click for what can be done with it. */
export function WorktreeItem({ row, plan, ticked, onTick, act, whose }: { row: WorktreeRow; plan: ArchivePreview | undefined; ticked: boolean; onTick: (on: boolean) => void; act: ItemActions; whose?: Whose | undefined }) {
  const actions = useActions();
  const machine = useMachine();
  const mayAct = whose?.mayAct ?? true;
  const w = row.ws;
  const kept = row.kept === KEPT_ASKED;
  const open = (): void => actions.run({ type: 'open_ws', id: w.id });
  const parent = row.madeBy.kind === 'agent' ? row.madeBy.parentId : undefined;
  const items: ActionItem[] = [
    { label: 'Open', icon: 'forward', onSelect: open },
    ...(parent ? [{ label: 'Open the Conversation That Started It', icon: 'chat' as const, onSelect: () => actions.run({ type: 'open_ws', id: parent }) }] : []),
    // Its folder is on that computer: nothing here can show it.
    ...(machine ? [] : [{ label: revealLabel(), icon: 'folder' as const, onSelect: () => actions.run({ type: 'ws', id: w.id, action: 'finder' }) }]),
    { label: 'Remove Build Files…', icon: 'archive', separate: true, disabled: !mayAct || !plan?.dropBytes, hint: plan && !plan.dropBytes ? 'None to remove' : 'node_modules, builds and caches; your work stays', onSelect: () => act.free([row]) },
    kept ? { label: 'Stop Keeping', icon: 'pin', separate: true, disabled: !mayAct, hint: 'Cleanup may archive it again', onSelect: () => act.keep(row, false) } : { label: 'Keep', icon: 'pin', separate: true, disabled: !mayAct, hint: 'Cleanup leaves it alone', onSelect: () => act.keep(row, true) },
    { label: 'Archive…', icon: 'archive', disabled: !mayAct, hint: mayAct ? 'Keeps your work; restore it any time' : `Only ${whose?.name ?? 'its owner'} or an admin can`, onSelect: () => act.archive([row]) },
    { label: 'Delete Permanently…', icon: 'x', danger: true, separate: true, disabled: !mayAct || Boolean(row.archiving), hint: row.madeBy.kind === 'beluga' ? 'The folder, its branch and the conversation' : 'The folder and the conversation; its branch stays', onSelect: () => act.remove([row]) },
  ];
  const onKey = (e: KeyboardEvent): void => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') open();
    if (e.key === ' ') {
      e.preventDefault();
      if (mayAct) onTick(!ticked);
    }
  };
  return (
    <ActionsContext items={items}>
      <div role="row" tabIndex={0} aria-label={w.name} aria-selected={ticked} className={cx(s.row, ticked && s.ticked, row.archiving && s.busy)} onClick={open} onKeyDown={onKey} data-worktree={w.id}>
        <span role="cell" className={s.tick} onClick={stop}>
          <input type="checkbox" aria-label={`Select ${w.name}`} checked={ticked} disabled={!mayAct || Boolean(row.archiving)} onChange={(e) => onTick(e.target.checked)} />
        </span>
        <NameCell row={row} />
        <span role="cell" className={s.madeByCell}>
          {whose ? <WhoseTag whose={whose} /> : <MadeByTag by={row.madeBy} />}
        </span>
        <span role="cell">
          <Left row={row} />
        </span>
        <span role="cell" className={s.size} title={row.facts ? new Date(row.facts.lastActive).toLocaleString() : undefined}>
          {row.facts?.mood === 'working' ? <span className={s.phase}>Working</span> : row.facts?.mood === 'needs' ? <span className={s.needs}>Needs you</span> : row.facts?.lastActive ? agoText(row.facts.lastActive) : '–'}
        </span>
        <span role="cell" className={s.size}>
          {row.size !== undefined ? formatBytes(row.size) : '–'}
        </span>
        <span role="cell" className={s.size} title={plan?.drop.map((d) => `${d.path} (${d.what}): ${formatBytes(d.bytes)}`).join('\n') || undefined}>
          {row.archiving ? <span className={s.phase}>{ARCHIVING[row.archiving]}</span> : plan ? (plan.dropBytes ? formatBytes(plan.dropBytes) : 'None') : <span className={s.pending}>{mayAct ? '…' : '–'}</span>}
        </span>
        <span role="cell" className={s.more} onClick={stop}>
          <ActionsDropdown items={items}>
            <IconButton size="small" icon="more" label={`More for ${w.name}`} />
          </ActionsDropdown>
        </span>
      </div>
    </ActionsContext>
  );
}

/** One archived worktree: whether it can come back (Restore, right there) and what deleting it would lose. */
export function ArchivedItem({ row, ticked, onTick, act, busy: working, whose }: { row: WorktreeRow; ticked: boolean; onTick: (on: boolean) => void; act: ItemActions; busy: boolean; whose?: Whose | undefined }) {
  const w = row.ws;
  const mayAct = whose?.mayAct ?? true;
  const busy = working || !mayAct;
  const a = row.archived!;
  const text = archivedText(row, formatBytes);
  const items: ActionItem[] = [
    { label: 'Restore', icon: 'refresh', disabled: !mayAct || !a.restorable, hint: text.restore, onSelect: () => act.restore([row]) },
    { label: 'Delete Permanently…', icon: 'x', danger: true, separate: true, disabled: !mayAct || Boolean(w.driveAway), hint: text.remove, onSelect: () => act.remove([row]) },
  ];
  const onKey = (e: KeyboardEvent): void => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' && a.restorable && mayAct) act.restore([row]);
    if (e.key === ' ') {
      e.preventDefault();
      if (mayAct) onTick(!ticked);
    }
  };
  return (
    <ActionsContext items={items}>
      <div role="row" tabIndex={0} aria-label={w.name} aria-selected={ticked} className={cx(s.row, s.archivedRow, ticked && s.ticked)} onKeyDown={onKey} data-worktree={w.id}>
        <span role="cell" className={s.tick}>
          <input type="checkbox" aria-label={`Select ${w.name}`} checked={ticked} disabled={!mayAct} onChange={(e) => onTick(e.target.checked)} />
        </span>
        <NameCell row={row} />
        <span role="cell" className={s.madeByCell}>
          {whose ? <WhoseTag whose={whose} /> : <MadeByTag by={row.madeBy} />}
        </span>
        <span role="cell" className={s.size} title={a.at ? new Date(a.at).toLocaleString() : undefined}>
          {a.at ? agoText(a.at) : '–'}
        </span>
        <span role="cell" className={cx(s.comesBack, !a.restorable && s.cannot)} title={`${text.restore}. ${text.remove}`}>
          {a.restorable ? (w.archive ? 'As it was' : 'From its branch') : w.driveAway ? `Connect ${w.driveAway}` : 'Can’t come back'}
        </span>
        <span role="cell" className={s.archivedActions}>
          {a.restorable ? (
            <Button size="small" variant="plain" icon="refresh" disabled={busy} onClick={() => act.restore([row])}>
              Restore
            </Button>
          ) : null}
          <Tip label={text.remove}>
            <Button size="small" variant="quiet" disabled={busy || Boolean(w.driveAway)} onClick={() => act.remove([row])}>
              Delete…
            </Button>
          </Tip>
        </span>
      </div>
    </ActionsContext>
  );
}
