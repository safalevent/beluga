import { useState } from 'react';
import { onlyAtHome, defOf } from '@beluga/core/sentinel/whale-def.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { presenceOf } from '@beluga/core/friend-share-people.js';
import { cannotTake } from '@beluga/net/mesh/features.js';
import { Avatar, Button } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import { Sheet, Tag } from './parts.js';
import f from '../../sentinel/friend/friend.module.css';
import s from './sharing.module.css';

/** Share with a Friend…: pick one, and they are asked. It stays one whale: it runs here, and both of you get what it finds. */
export function ShareWhaleSheet({ sentinelId, close }: { readonly sentinelId: string; readonly close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const item = useApp((st) => st.sentinel.items.find((x) => x.id === sentinelId));
  const network = useApp((st) => st.network);
  const peers = useApp((st) => st.peers);
  const [sent, setSent] = useState<string>();
  if (!item) return null;
  const me = botOf(item);
  const only = item.steps.length ? onlyAtHome(defOf(item)) : undefined;
  const offer = (peerId: string, name: string) => async () => {
    setSent(peerId);
    try {
      await api.sentinel.shareWith(item.id, peerId);
      toast(client, `Asked ${name}. ${me.name} is theirs too once they accept`, 'success');
      close();
    } catch (err) {
      setSent(undefined);
      toast(client, err instanceof Error ? err.message : String(err), 'warn');
    }
  };
  return (
    <Sheet
      title={`Share ${me.name}`}
      subtitle={only ? `Both of you get what it finds. Only your computer can do this one: it ${only}.` : 'One whale for both of you. It runs on your computer, and on theirs while yours is off.'}
      badge={<Creature bot={me} mood="happy" size={44} still />}
      close={close}
      footer={
        <>
          <span className={f.stays}>Your chat with it, what it knows about you and your variables stay with you.</span>
          <Button onClick={close}>Cancel</Button>
        </>
      }
    >
      <div className={s.stack}>
        {!network.enabled ? <p>Turn on the Beluga network in Settings to share with friends.</p> : network.friends.length ? null : <p>No friends yet. Add one first, then share it.</p>}
        <div className={s.list} role="list" aria-label="Friends">
          {network.friends.map((x) => {
            const presence = presenceOf({ network, peers }, x.peerId);
            const why = x.beluga ? cannotTake(x.name, x.beluga, 'share.whale', x.online) : `Beluga hasn’t met ${x.name}’s computer yet`;
            return (
              <div key={x.peerId} role="listitem" className={s.item}>
                <Avatar name={x.name} id={x.peerId} size={26} />
                <span className={s.itemText}>
                  <span className={s.itemTitle}>
                    {x.name} {presence.state === 'online' ? null : <Tag tone="muted">{presence.label}</Tag>}
                  </span>
                  {why ? <span className={f.stays}>{why}</span> : null}
                </span>
                <Button variant="primary" size="small" disabled={why !== undefined || sent !== undefined} aria-label={`Share with ${x.name}`} onClick={() => void offer(x.peerId, x.name)()}>
                  Share
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
