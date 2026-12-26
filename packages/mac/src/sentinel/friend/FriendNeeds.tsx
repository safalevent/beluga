import { useState } from 'react';
import { type WhaleShare, type WhaleVarAsk, varAskSees, varAskWords, waitsWords } from '@beluga/core/friend-share/whale-model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { changeWords } from '@beluga/core/sentinel/mend.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { useApp } from '../../lib/beluga.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { Cta, Ctas } from '../bot/Ctas.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './friend.module.css';

/** What the friend waits for on this whale: a change of theirs to use, a variable to send. `inChat`: over its message box, also a change you put off. */
export function FriendNeeds({ item, inChat }: { item: Sentinel; inChat?: boolean }) {
  const share = useApp((st) => st.whales.shares.find((x) => x.sentinelId === item.id));
  const every = useApp((st) => st.whales.asks);
  const asks = every.filter((x) => x.sentinelId === item.id);
  const change = share?.waits && (inChat || !share.waits.later) ? share : undefined;
  if (!change && !asks.length) return null;
  return (
    <div className={s.needs} data-in-chat={inChat || undefined}>
      {change ? <Change item={item} share={change} /> : null}
      {asks.map((x) => (
        <AskedFor key={x.id} ask={x} />
      ))}
    </div>
  );
}

/** On the pod: the same, of every whale. */
export function PodNeeds({ items }: { items: readonly Sentinel[] }) {
  const whales = useApp((st) => st.whales);
  const of = items.filter((x) => whales.asks.some((a) => a.sentinelId === x.id) || whales.shares.some((y) => y.sentinelId === x.id && y.waits && !y.waits.later));
  return of.length ? (
    <section className={s.offers} aria-label="From your friends">
      {of.map((x) => (
        <FriendNeeds key={x.id} item={x} />
      ))}
    </section>
  ) : null;
}

/** Before and after, side by side, and Use It. Until then this computer goes on as it was. */
function Change({ item, share }: { item: Sentinel; share: WhaleShare }) {
  const a = useSentinelActions();
  const [sent, setSent] = useState(false);
  const waits = share.waits!;
  const tap = (yes: boolean) => () => {
    setSent(true);
    void a.act(() => a.api.shareUse(item.id, yes, waits.version), yes ? 'It goes by the change now' : undefined).finally(() => setSent(false));
  };
  return (
    <section className={s.need} data-whale-change={item.id} aria-label={waitsWords(share, botOf(item).name)}>
      <header>
        <PersonAvatar name={share.name} id={share.peerId} size={20} />
        <strong>{waitsWords(share, botOf(item).name)}</strong>
      </header>
      <p>{`It would change ${changeWords(waits.changes)}. Your computer goes on as before until you say yes.`}</p>
      {waits.parts.map((part) => (
        <div key={part.what} className={s.part}>
          <span className={s.partName}>{part.what}</span>
          <div className={s.sides}>
            <Side label="Now" text={part.was} />
            <Side label="After" text={part.now} after />
          </div>
        </div>
      ))}
      <Ctas>
        <Cta main disabled={sent} onTap={tap(true)}>
          Use It
        </Cta>
        {waits.later ? null : (
          <Cta disabled={sent} onTap={tap(false)}>
            Not Now
          </Cta>
        )}
      </Ctas>
    </section>
  );
}

const Side = ({ label, text, after }: { label: string; text: string | undefined; after?: boolean }) => (
  <div className={s.side} data-after={after || undefined}>
    <span>{label}</span>
    <pre className={s.code}>{text ?? 'Nothing'}</pre>
  </div>
);

/** A variable they lack, by name: send its value straight to them, or not. */
function AskedFor({ ask }: { ask: WhaleVarAsk }) {
  const a = useSentinelActions();
  const [sent, setSent] = useState(false);
  const tap = (yes: boolean) => () => {
    setSent(true);
    void a.act(() => a.api.shareSend(ask.id, yes), yes ? `Sent ${ask.variable} to ${ask.name}` : `Didn’t send ${ask.variable}`).finally(() => setSent(false));
  };
  return (
    <section className={s.need} data-whale-var={ask.variable} aria-label={varAskWords(ask)}>
      <header>
        <PersonAvatar name={ask.name} id={ask.peerId} size={20} />
        <strong>
          {ask.name} asks for <code>{ask.variable}</code>
        </strong>
      </header>
      <p>{varAskSees(ask)}</p>
      <Ctas>
        <Cta main disabled={sent} onTap={tap(true)}>
          Send It
        </Cta>
        <Cta disabled={sent} onTap={tap(false)}>
          Don’t Send
        </Cta>
      </Ctas>
    </section>
  );
}
