import { useState } from 'react';
import { cantCover, ownFactory } from '@beluga/core/sentinel/cover.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { awayLine } from '@beluga/shared/factory-away.js';
import { Select } from '../components/Select.js';
import { Row, Switch } from '../dialogs/settings-controls.js';
import { useFactories } from '../factory/join/factories.js';
import { Icon } from '../components/Icon.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Portable } from './Portable.js';
import { Cta, Ctas } from './bot/Ctas.js';
import n from './friend/friend.module.css';
import { thisComputer } from '../lib/os-words.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './cover-setting.module.css';

/** Why a factory can't be picked now, in words; undefined: it can. */
const whyNot = (f: FactoryView): string | undefined => cantCover(f) ?? (f.online ? undefined : awayLine(f, thisComputer()));

/**
 * While your computers are off (docs/factory.md): a factory runs your whales meanwhile and gives back
 * what they did. Your own factory does so by itself (cover-launch.ts byItself); this row says how it
 * stands, which whales wait and why, and turns it off. Someone in no factory never sees it.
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
  const waits = now ? (cover?.waits ?? []).flatMap((w) => items.filter((x) => x.id === w.id).map((x) => ({ ...w, name: x.name, item: x }))) : [];
  const line =
    asked !== undefined && asked !== picked
      ? asked ? `Asking ${place}…` : 'Turning it off…'
      : !now
        ? can ? `${place} can run your whales then. What they did is here when you are back.` : factories.map(whyNot).find(Boolean)
        : cover?.state === 'cant' ? cover.why : cover?.state === 'covering' ? `${place} is finishing what it started. It comes back here by itself.` : `${place} runs your whales then. What they did is here when you are back.`;
  return (
    <>
      <Row label="When your computers are off" detail={<><span data-cover={now ? (cover?.state ?? 'ready') : 'off'}>{line}</span>{cover?.ending ? <span className={s.ending}>{cover.ending}.</span> : null}</>}>
        <span className={s.controls}>
          {now && factories.length > 1 ? <Select label="Factory" size="small" value={now} onChange={set} options={factories.map((f) => ({ value: f.id, label: f.name, ...(whyNot(f) ? { description: whyNot(f)! } : {}) }))} /> : null}
          <Switch label="Run my whales on the factory when my computers are off" on={Boolean(now)} onChange={(v) => (v ? set((can ?? factories[0]!).id) : set(''))} />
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
                  <Portable item={w.item} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * A factory you share with others isn't used by itself: its admins could read what your whales do. So it
 * is asked once, where you see it, and either answer ends it.
 */
export function CoverAsk() {
  const factories = useFactories();
  const { coverFactory, coverAuto } = useApp((st) => st.prefs);
  const any = useApp((st) => st.sentinel.items.some((x) => !x.paused && !x.from));
  const { api: whales, act } = useSentinelActions();
  const api = useApi();
  const [sent, setSent] = useState(false);
  const f = factories.find((x) => !whyNot(x));
  if (!f || !any || coverFactory || !coverAuto || ownFactory(factories)) return null;
  const answer = (run: () => Promise<unknown>) => (): void => {
    setSent(true);
    void act(run).finally(() => setSent(false));
  };
  return (
    <section className={n.offers} aria-label="When your computers are off">
      <div className={n.need} data-cover-ask={f.name}>
        <header>
          <Icon name="factory" size={18} />
          <strong>{`Let ${f.name} run your whales when your computers are off?`}</strong>
        </header>
        <p>{`What they do there comes back here by itself. Keys never go along. ${f.name} is a shared computer: its admins could read what your whales do there.`}</p>
        <Ctas>
          <Cta main disabled={sent} onTap={answer(() => whales.setCover(f.id))}>
            Let It
          </Cta>
          <Cta disabled={sent} onTap={answer(() => api.session.setPrefs({ coverAuto: false }))}>
            No
          </Cta>
        </Ctas>
      </div>
    </section>
  );
}
