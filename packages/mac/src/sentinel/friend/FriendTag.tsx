import { Icon } from '../../components/Icon.js';
import type { RunSummary } from '@beluga/core/sentinel/model.js';
import { livesWords } from '@beluga/core/friend-share/whale-model.js';
import { PersonAvatar } from '../../network/Avatars.js';
import s from './friend.module.css';
import { useShareOf } from './use-whales.js';

/** On a whale's card and page: the friend who has it too, with where it runs when you point at it. */
export function FriendTag({ id }: { id: string }) {
  const share = useShareOf(id);
  if (!share) return null;
  return (
    <span className={s.tag} data-shared={share.name} title={livesWords(share)}>
      <PersonAvatar name={share.name} id={share.peerId} size={15} />
      <span>{share.offered ? `${share.name}?` : share.name}</span>
    </span>
  );
}

/** Beside a report: the friend's computer ran it. */
export const RanBy = ({ run }: { run: Pick<RunSummary, 'ranBy'> | undefined }) =>
  run?.ranBy ? (
    <span className={s.ranBy} data-ran-by={run.ranBy.name}>
      <Icon name="laptop" size={11} />
      {run.ranBy.name}’s computer ran this
    </span>
  ) : null;
