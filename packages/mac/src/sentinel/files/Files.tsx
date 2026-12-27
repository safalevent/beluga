import { useEffect, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { sizeWords } from '@beluga/core/sentinel/columns.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { WORK_DIR, type WhaleFile } from '@beluga/core/sentinel/whale-file-model.js';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { isRunning } from '@beluga/core/store.js';
import { useApp } from '../../lib/beluga.js';
import { revealLabel } from '../../lib/os-words.js';
import { ago } from '../../tasks/tasks-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { FileCard, openWhaleFile } from './FileCard.js';
import i from '../inside/inside.module.css';
import s from './files.module.css';

const FIRST = 4;

/** A whale's own folder on its page: what it made for you, as it looks; its scripts and notes folded under it. */
export function Files({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  const [files, setFiles] = useState<readonly WhaleFile[]>();
  const [all, setAll] = useState(false);
  const [own, setOwn] = useState(false);
  // Read again when a run ends, or it said something (a turn in its chat may have made one).
  const last = useApp((st) => st.sentinel.runs.filter((r) => r.sentinelId === item.id).reduce((n, r) => Math.max(n, r.endedAt ?? 0), 0));
  const said = useApp((st) => st.sentinel.chats?.chats.find((c) => c.sentinelId === item.id)?.channel);
  const turns = useApp((st) => (said ? st.log.reduce((n, l) => (l.channel === said && (l.type !== 'agent' || !isRunning(l.status)) ? n + 1 : n), 0) : 0));
  useEffect(() => {
    let alive = true;
    a.api.dataList(item.id).then(
      (got) => alive && setFiles(got.files),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [a, item.id, last, turns]);
  // From a Beluga without them, or on a factory that can't be reached now.
  if (!files) return null;
  const mine = files.filter((f) => f.work);
  const yours = files.filter((f) => !f.work);
  const shown = all ? yours : yours.slice(0, FIRST);
  return (
    <section className={i.block} aria-label="My files" data-testid="whale-files">
      <header className={s.head}>
        <h3 className={i.title}>My files</h3>
        {item.from ? null : <IconButton size="small" icon="folder" label={revealLabel(`${botOf(item).name}’s folder`)} onClick={() => void a.act(() => a.api.filesReveal(item.id))} />}
      </header>
      {yours.length ? (
        <div className={s.grid}>
          {shown.map((f) => (
            <FileCard key={f.name} item={item} file={f} stamp={f.at} />
          ))}
        </div>
      ) : (
        <p className={i.quiet}>Nothing yet. Ask me for a report, a chart or a table, and it stays here.</p>
      )}
      {yours.length > FIRST ? (
        <button type="button" className={i.link} onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${yours.length}`}
        </button>
      ) : null}
      {mine.length ? (
        <>
          <button type="button" className={s.fold} aria-expanded={own} onClick={() => setOwn(!own)}>
            <Icon name={own ? 'chevronDown' : 'chevronRight'} size={10} />
            My scripts and notes
            <span>{mine.length}</span>
          </button>
          {own ? (
            <div className={s.list}>
              {mine.map((f) => (
                <button key={f.name} type="button" className={s.row} onClick={() => openWhaleFile(item.id, f.name)}>
                  <Icon name="file" size={13} />
                  <span className={s.name} translate="no">{f.name.slice(WORK_DIR.length + 1)}</span>
                  <span className={s.kind}>
                    {sizeWords(f.size)} · {ago(f.at)}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
