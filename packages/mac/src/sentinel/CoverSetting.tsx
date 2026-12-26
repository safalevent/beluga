import { useState } from 'react';
import { cantCover } from '@beluga/core/sentinel/cover.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Select } from '../components/Select.js';
import { Row, Switch } from '../dialogs/settings-controls.js';
import { useFactories } from '../factory/join/factories.js';
import { useApp } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './cover-setting.module.css';

/** Why a factory can't be picked now, in words; undefined: it can. */
const whyNot = (f: FactoryView): string | undefined => cantCover(f) ?? (f.online ? undefined : `${f.name} can’t be reached now`);

/**
 * Keep them going when this computer is off (docs/factory.md, While your computer is off): a factory
 * you're in runs your sentinels meanwhile, on your own sign-in there, and gives back what they did.
 * Someone in no factory never sees it, nor hears that there are factories; one who left theirs neither.
 */
export function CoverSetting() {
  const factories = useFactories();
  const kept = useApp((st) => st.prefs.coverFactory ?? '');
  // One you left is no pick any more.
  const picked = factories.some((f) => f.id === kept) ? kept : '';
  const cover = useApp((st) => st.sentinel.cover);
  const items = useApp((st) => st.sentinel.items);
  const { api, act } = useSentinelActions();
  // What you just chose, until the factory has answered.
  const [asked, setAsked] = useState<string>();
  const [open, setOpen] = useState(false);
  if (!factories.length) return null;
  const now = asked ?? picked;
  const can = factories.find((f) => !whyNot(f));
  const set = (id: string): void => {
    setAsked(id);
    void act(() => api.setCover(id || undefined)).finally(() => setAsked(undefined));
  };
  const place = factories.find((f) => f.id === (now || can?.id))?.name ?? cover?.factory;
  const waits = now ? (cover?.waits ?? []).flatMap((w) => items.filter((x) => x.id === w.id).map((x) => ({ ...w, name: x.name }))) : [];
  const line =
    asked !== undefined && asked !== picked
      ? asked ? `Asking ${place}…` : 'Turning it off…'
      : !now
        ? can ? `${place} runs your whales while ${thisComputer()} sleeps or is off, on your own sign-in there. What they did is here when you are back.` : factories.map(whyNot).find(Boolean)
        : cover?.state === 'cant' ? cover.why : cover?.state === 'covering' ? `${place} is finishing what it started. It comes back here by itself.` : `${place} takes over when ${thisComputer()} sleeps or is off, and gives everything back.`;
  return (
    <>
      <Row label={`Keep them going when ${thisComputer()} is off`} detail={<><span data-cover={now ? (cover?.state ?? 'ready') : 'off'}>{line}</span>{cover?.ending ? <span className={s.ending}>{cover.ending}.</span> : null}</>}>
        <span className={s.controls}>
          {now && factories.length > 1 ? <Select label="Factory" size="small" value={now} onChange={set} options={factories.map((f) => ({ value: f.id, label: f.name, ...(whyNot(f) ? { description: whyNot(f)! } : {}) }))} /> : null}
          <Switch label={`Keep them going when ${thisComputer()} is off`} on={Boolean(now)} onChange={(v) => (v ? set((can ?? factories[0]!).id) : set(''))} />
        </span>
      </Row>
      {waits.length ? (
        <div className={s.waits}>
          <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen(!open)}>
            {waits.length === 1 ? `1 waits for ${thisComputer()}` : `${waits.length} wait for ${thisComputer()}`}
          </button>
          {open ? (
            <ul className={s.list}>
              {waits.map((w) => (
                <li key={w.id}>
                  <span className={s.name} translate="no">{w.name}</span>
                  <span className={s.why}>{w.why}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
