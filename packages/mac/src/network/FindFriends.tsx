import { useEffect, useState } from 'react';
import type { FoundPerson } from '@beluga/net/mesh/friend-asks.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Button, cx } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { foundLine, offerSent } from './net-model.js';
import { errorText, quietly } from './use-net.js';
import s from './network.module.css';

/** How long typing settles before your friends are asked. */
const SETTLE_MS = 350;

/**
 * Add a Friend › Find friends of friends (BLG-1042): type a name, and your friends' Macs say which
 * of their friends match (only ones who may be found, a few at most). Add sends them a friend
 * request, passed on by the friend you share; they see who it came through.
 */
export function FindFriends() {
  const { client } = useBeluga();
  const friends = useApp((st) => st.network.friends.length);
  const offers = useApp((st) => st.network.offers);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<readonly FoundPerson[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<string>();
  const query = q.trim();
  useEffect(() => {
    setError(undefined);
    if (query.length < 2) {
      setFound(undefined);
      setBusy(false);
      return;
    }
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      quietly(client, client.api.network['friends.search'](query)).then(
        (people) => live && setFound(people as readonly FoundPerson[]),
        (err: unknown) => live && setError(errorText(err)),
      ).finally(() => live && setBusy(false));
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [client, query]);
  if (!friends) return null;
  const add = (p: FoundPerson): void => {
    const via = p.via[0];
    if (!via) return;
    setAsking(p.peerId);
    quietly(client, client.api.network['friends.askThrough'](p.peerId, via.peerId, p.name)).then(
      () => client.store.dispatch({ type: 'toast', text: `Sent ${p.name} a friend request through ${via.name}. You’re friends once they accept`, level: 'success' }),
      (err: unknown) => client.store.dispatch({ type: 'toast', text: errorText(err), level: 'error' }),
    ).finally(() => setAsking(undefined));
  };
  return (
    <section className={s.find} aria-label="Find friends of friends">
      <h3 className={s.halfTitle}>
        <Icon name="search" size={13} />
        Find friends of friends
      </h3>
      <p className={s.halfText}>Type a name. Your friends’ computers say which of their friends match, if those friends let themselves be found.</p>
      <input
        className={cx(s.acceptInput, s.findInput)}
        value={q}
        placeholder="Name"
        aria-label="Name of a friend of a friend"
        spellCheck={false}
        autoComplete="off"
        maxLength={40}
        onChange={(e) => setQ(e.target.value)}
      />
      {busy ? (
        <span className={cx(s.busy, s.findStatus)}>
          <span className={s.spinner} />
          Asking your friends…
        </span>
      ) : error ? (
        <div className={cx(s.acceptError, s.findStatus)} role="alert">
          <Icon name="alert" size={12} />
          {error}
        </div>
      ) : found && !found.length ? (
        <p className={s.foundNone}>Nobody by that name among your friends’ friends. They may not let themselves be found, or the friend who knows them is offline.</p>
      ) : found ? (
        <ul className={s.foundList}>
          {found.map((p) => {
            const sent = offerSent(offers, p.peerId);
            return (
              <li key={p.peerId} className={s.foundRow} data-found={p.peerId}>
                <Avatar name={p.name} id={p.peerId} size={22} />
                <span className={s.foundWho}>
                  <span className={s.foundName}>{p.name}</span>
                  <span className={s.foundSub}>{sent ? 'Asked to be friends' : foundLine(p.via)}</span>
                </span>
                <Button size="small" variant="quiet" icon="plus" aria-label={`Add ${p.name} as a friend`} disabled={sent || asking === p.peerId} onClick={() => add(p)}>
                  {sent ? 'Asked' : 'Add'}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
