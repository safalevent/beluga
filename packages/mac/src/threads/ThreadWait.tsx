import { Shimmer } from '../chat/steps/StepRow.js';
import { useNow } from '../chat/Items.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Dot, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { onMachine } from '../machines/pane-model.js';
import { FamilyEnd, FamilyMark } from './FamilyRow.js';
import { THREAD_WORDS, type ThreadFamilyRow, startedHere, startedWords } from './threads-model.js';
import s from './thread-wait.module.css';

/** How many threads show by name; the rest are in the "+N more" menu. */
const SHOWN = 3;

type Actions = ReturnType<typeof useActions>;

/** Opens a thread's chat: here, or on the place it runs on (BLG-1683). */
export function openThread(actions: Actions, row: ThreadFamilyRow): void {
  if (row.away) actions.run({ type: 'view', view: onMachine(row.away.place, { kind: 'workspace', id: row.away.worktree, tab: 'chat' }) });
  else actions.run({ type: 'open_ws', id: row.id });
}

/**
 * Above a chat's box, for as long as it has threads: the way to each of them, whether the chat's own
 * agent works, waits or is done. One line says how they are, with a chip for each that opens it.
 * Live while one works (each reports back here and the agent picks it up); quiet once all are settled.
 */
export function ThreadWait({ channel }: { channel: string }) {
  const here = useApp((st) => startedHere(st, channel), sameDeep);
  const { rows } = here;
  if (!rows.length) return null;
  const { lead, needs, working } = startedWords(here);
  return (
    <div className={s.wrap}>
      <div className={cx(s.strip, !working && s.settled)} role="status" aria-label={lead} data-testid="thread-wait" title={working ? 'Each one reports back to this chat, and your agent picks it up from there.' : undefined}>
        <Dot tone={working ? 'claude' : 'muted'} live={working} />
        <span className={s.lead}>
          {working && !here.busy ? <Shimmer>{lead}</Shimmer> : lead}
          {needs ? <span className={s.needs}> · {needs === 1 ? '1 needs you' : `${needs} need you`}</span> : null}
        </span>
        <span className={s.chips}>
          {rows.slice(0, SHOWN).map((row) => (
            <Chip key={row.id} row={row} />
          ))}
          <More rows={rows.slice(SHOWN)} className={s.more} />
          <More rows={rows.slice(1)} className={s.moreNarrow} />
        </span>
      </div>
    </div>
  );
}

/** "+N more": a menu of what has no chip. The wide strip has SHOWN chips, a narrow one only the first. */
function More({ rows, className }: { rows: readonly ThreadFamilyRow[]; className: string | undefined }) {
  const actions = useActions();
  if (!rows.length) return null;
  return (
    <ActionsDropdown items={rows.map((row) => ({ label: `${row.title} · ${THREAD_WORDS[row.state]}`, onSelect: () => openThread(actions, row) }))}>
      <button type="button" className={className} aria-label={`Show ${rows.length} more`}>
        +{rows.length} more
      </button>
    </ActionsDropdown>
  );
}

/** One thread: its mark with how it's doing, its name and its timer or last word. A click opens it. */
function Chip({ row }: { row: ThreadFamilyRow }) {
  const actions = useActions();
  const now = useNow(row.state === 'running');
  return (
    <button type="button" className={s.chip} data-state={row.state} aria-label={`Open ${row.kind === 'worktree' ? 'worktree' : 'thread'} ${row.title}`} title={`Open ${row.title}`} onClick={() => openThread(actions, row)}>
      <FamilyMark row={row} />
      <span className={s.name}>{row.title}</span>
      <FamilyEnd row={row} now={now} />
    </button>
  );
}
