import { livesWords } from '@beluga/core/friend-share/whale-model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { openSheet } from '../../lib/sheets.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { Creature } from '../bot/Creature.js';
import { Water } from '../bot/Water.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './friend.module.css';
import { useShareOf, useStopSharing } from './use-whales.js';

/** In Where I live: the two computers of a shared whale with it on one of them, what is missing here, and the way out. Or the way to share it. */
export function WithFriend({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  const share = useShareOf(item.id);
  const stop = useStopSharing();
  if (!share) {
    if (item.from || item.askedBy || item.friend || !item.steps.length) return null;
    return (
      <Button size="regular" icon="people" onClick={() => openSheet({ kind: 'share_whale', sentinelId: item.id })}>
        Share with a Friend…
      </Button>
    );
  }
  const here = share.home ? share.runs !== 'friend' : share.runs === 'friend';
  const place = (mine: boolean) => (
    <div className={s.place} data-now={mine === here || undefined}>
      <span className={s.sky}>
        <span className={s.whose}>{mine ? <Icon name="laptop" size={17} /> : <PersonAvatar name={share.name} id={share.peerId} size={20} />}</span>
        {mine === here && share.runs !== 'nobody' ? (
          <span className={s.it}>
            <Creature bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={62} still />
          </span>
        ) : null}
        <Water />
      </span>
      <strong>{mine ? 'Your computer' : `${share.name}’s computer`}</strong>
    </div>
  );
  const variables = share.lacks?.variables ?? [];
  return (
    <div className={s.with} data-with-friend={share.name}>
      <div className={s.places}>
        {place(true)}
        {place(false)}
      </div>
      <p>{livesWords(share)}</p>
      {share.theyWait ? <p>{`${share.name}’s computer still goes by the version ${share.name} said yes to.`}</p> : null}
      {share.tz ? <p>{`My times are ${share.name}’s (${share.tz.split('/').at(-1)!.replace(/_/g, ' ')}).`}</p> : null}
      {!share.home && !share.only && !share.leftToHome
        ? variables.map((v) => (
            <div key={v} className={s.lack}>
              <code>{v}</code>
              <Button size="small" onClick={() => void a.act(() => a.api.shareAsk(item.id, v), `Asked ${share.name} for ${v}`)}>{`Ask ${share.name} for It`}</Button>
            </div>
          ))
        : null}
      <div className={s.ways}>
        {share.home || share.only ? null : (
          <label className={s.stepIn}>
            <Switch on={!share.leftToHome} onChange={(on) => void a.act(() => a.api.shareStepIn(item.id, on))} label="Go on here when theirs is off" />
            Go on here when theirs is off
          </label>
        )}
        <Button size="small" variant="quiet" onClick={() => stop(item, share)}>
          {share.offered ? 'Take Back the Offer…' : 'Stop Sharing…'}
        </Button>
      </div>
    </div>
  );
}
