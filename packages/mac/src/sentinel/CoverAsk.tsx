import { useState } from 'react';
import { cantCover, ownFactory } from '@beluga/core/sentinel/cover.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { awayLine } from '@beluga/shared/factory-away.js';
import { useFactories } from '../factory/join/factories.js';
import { Icon } from '../components/Icon.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Cta, Ctas } from './bot/Ctas.js';
import n from './friend/friend.module.css';
import { thisComputer } from '../lib/os-words.js';
import { useSentinelActions } from './use-sentinel.js';

/** Why a factory can't be picked now, in words; undefined: it can. */
const whyNot = (f: FactoryView): string | undefined => cantCover(f) ?? (f.online ? undefined : awayLine(f, thisComputer()));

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
        <p>{`What they do there comes back here by itself. No keys go along unless you turn that on later. ${f.name} is a shared computer: its admins could read what your whales do there.`}</p>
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
