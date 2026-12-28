import { useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import s from './cover-setting.module.css';

/** Your whales are on all your computers. One you'd rather not see on this one is hidden here, and nowhere else: it goes on as before. */
export function useHiddenWhales(): { readonly ids: readonly string[]; readonly hide: (id: string) => void; readonly show: (id: string) => void } {
  const api = useApi();
  const ids = useApp((st) => st.prefs.hiddenWhales);
  const set = (hiddenWhales: string[]): void => void api.session.setPrefs({ hiddenWhales });
  return { ids, hide: (id) => set([...ids.filter((x) => x !== id), id]), show: (id) => set(ids.filter((x) => x !== id)) };
}

export function useHideItem(): (item: Sentinel) => ActionItem[] {
  const { ids, hide, show } = useHiddenWhales();
  return (item) => [ids.includes(item.id) ? { label: `Show on ${thisComputer()}`, icon: 'eye', onSelect: () => show(item.id) } : { label: `Hide on ${thisComputer()}`, icon: 'eyeOff', hint: 'It goes on, and your other computers show it', onSelect: () => hide(item.id) }];
}

/** The hidden ones, one quiet line at the end of the pod. */
export function HiddenHere({ items }: { items: readonly Sentinel[] }) {
  const { ids, show } = useHiddenWhales();
  const [open, setOpen] = useState(false);
  const hidden = items.filter((x) => ids.includes(x.id));
  if (!hidden.length) return null;
  return (
    <div className={s.hidden}>
      <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen(!open)}>
        {`${hidden.length} hidden on ${thisComputer()}`}
      </button>
      {open ? (
        <ul className={s.list}>
          {hidden.map((x) => (
            <li key={x.id}>
              <span className={s.name}>{`${botOf(x).name} · ${x.name}`}</span>
              <Button size="small" variant="quiet" onClick={() => show(x.id)}>
                Show
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
