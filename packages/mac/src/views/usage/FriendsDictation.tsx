import { Fragment, useMemo, useState } from 'react';
import type { BoardRange } from '@beluga/shared/leaderboard.js';
import { Button, Segmented, cx } from '../../components/ui.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { type Dictated, dictationBoard } from './dictation-model.js';
import { STANDINGS_SHOWN, hasFriends, shortList, someNames } from './leaderboard-model.js';
import { Card, Chapter } from './parts.js';
import { duration } from './stats-model.js';
import { BOARD_RANGES, type GotBoard, useGrown } from './use-leaderboard.js';
import { usePicked } from './use-stats.js';
import s from './leaderboard.module.css';

interface DictatedRowProps {
  readonly row: Dictated;
  readonly top: number;
  readonly delay: number;
  readonly grown: boolean;
}

/** One person: who, a bar against the longest, and how long they dictated. */
function DictatedRow({ row: { person, ms }, top, delay, grown }: DictatedRowProps) {
  const name = person.me ? 'You' : person.name;
  const said = ms > 0 ? duration(ms) : 'None yet';
  return (
    <li className={cx(s.row, s.rowDictated, person.me && s.rowMe)} aria-label={`${name}: ${said}`}>
      <span className={s.who}>
        <PersonAvatar name={person.name} id={person.peerId} size={28} />
        <span className={s.name}>{name}</span>
      </span>
      <span className={s.bar} aria-hidden>
        <span className={s.barFill} style={{ width: `${top > 0 ? (ms / top) * 100 : 0}%`, background: 'var(--b-dictation)', transform: grown ? 'scaleX(1)' : 'scaleX(0)', transitionDelay: `${delay}ms` }} />
      </span>
      <span className={cx(s.dictated, !ms && s.dictatedNone)}>{said}</span>
    </li>
  );
}

function DictatedList({ rows, unknown }: { rows: readonly Dictated[]; unknown: readonly string[] }) {
  const grown = useGrown();
  const [all, setAll] = useState(false);
  const top = rows[0]?.ms ?? 0;
  const short = shortList(rows, STANDINGS_SHOWN);
  const shown = all ? rows : short.shown;
  return (
    <div className={s.standingsWrap}>
      <ul className={s.standings} aria-label="Time dictated">
        {shown.map((row, i) => (
          <Fragment key={row.person.peerId}>
            {!all && short.gap && i === shown.length - 1 ? <li className={s.gapRow} aria-hidden /> : null}
            <DictatedRow row={row} top={top} delay={Math.min(i, 8) * 60} grown={grown} />
          </Fragment>
        ))}
      </ul>
      {short.hidden || unknown.length ? (
        <div className={s.standingsFoot}>
          {unknown.length ? <span className={s.note}>Minutes from {someNames(unknown)} come once their Beluga is up to date and you’re both online.</span> : null}
          {short.hidden ? (
            <Button size="small" className={s.more} onClick={() => setAll(!all)}>
              {all ? 'Show Fewer' : `Show All ${rows.length}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * How long you and your friends dictated, in a section of its own: it gives no points and isn't part of
 * the leaderboard. The minutes come the same way as the leaderboard's numbers (core/leaderboard). With
 * no friends it isn't here: the leaderboard already says to add some, and your own minutes are in your stats.
 */
export function FriendsDictation({ got: { view, at } }: { got: GotBoard }) {
  const [range, setRange] = usePicked<BoardRange>('beluga.dictated.range', 'week', ['week', 'month', 'year']);
  const board = useMemo(() => (view && hasFriends(view) ? dictationBoard(view, range, at) : undefined), [view, range, at]);
  if (!board) return null;
  return (
    <Chapter
      title="Dictation"
      label="Dictation"
      sub="How long you and your friends dictated. Friends share only the time, never the words, and it gives no points."
      aside={<Segmented size="small" label="Dictation range" value={range} options={BOARD_RANGES} onChange={setRange} />}
    >
      <Card className={cx(s.board, s.dictation)} key={range}>
        <DictatedList rows={board.rows} unknown={board.unknown} />
      </Card>
    </Chapter>
  );
}
