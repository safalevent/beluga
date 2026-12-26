import { useState } from 'react';
import { LEARNED_AT_MOST, LEARNED_MAX, type Sentinel, type SentinelPatch } from '@beluga/core/sentinel/model.js';
import { IconButton } from '../../components/ui.js';
import s from './inside.module.css';

/** What it learned about you, yours to add to and take back. */
export function Knows({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const [draft, setDraft] = useState('');
  const learned = item.learned ?? [];
  const add = (): void => {
    const line = draft.trim();
    if (!line) return;
    save({ learned: [...learned, line] });
    setDraft('');
  };
  return (
    <section className={s.block} aria-label="What I know about you">
      <h3 className={s.title}>What I know about you</h3>
      {learned.length ? (
        <ul className={s.knows}>
          {learned.map((line) => (
            <li key={line}>
              <span>{line}</span>
              <IconButton size="small" icon="x" label={`Forget “${line}”`} onClick={() => save({ learned: learned.filter((l) => l !== line) })} />
            </li>
          ))}
        </ul>
      ) : null}
      {learned.length < LEARNED_AT_MOST ? (
        <form
          className={s.teach}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input value={draft} maxLength={LEARNED_MAX} aria-label="Something to remember about you" placeholder={learned.length ? 'Something else to remember…' : 'Keep it short on Fridays…'} onChange={(e) => setDraft(e.target.value)} />
          {draft.trim() ? (
            <button type="submit" className={s.pill} data-on="">
              Remember
            </button>
          ) : null}
        </form>
      ) : null}
      <p className={s.quiet}>{learned.length ? 'I pick these up in our chat, too.' : 'Tell me how you like things, here or in our chat, and I’ll keep to it.'}</p>
    </section>
  );
}
