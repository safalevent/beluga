import type { WhaleShare } from '@beluga/core/friend-share/whale-model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import { useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { useSentinelActions } from '../use-sentinel.js';

/** The friend a whale is shared with, or whose it is; none: yours alone. */
export const useShareOf = (id: string | undefined): WhaleShare | undefined => useApp((st) => (id ? st.whales.shares.find((x) => x.sentinelId === id) : undefined));

/** Stop sharing, after saying what stays. */
export function useStopSharing(): (item: Sentinel, share: WhaleShare) => void {
  const a = useSentinelActions();
  return (item, share) => {
    const me = botOf(item).name;
    openSheet({
      kind: 'confirm',
      title: `Stop sharing ${me}?`,
      message: share.offered ? `${share.name} can’t accept it any more.` : share.home ? `It stops on ${share.name}’s computer at once, and ${share.name} is told. The reports and numbers they have stay with them. ${me} goes on here.` : `It never runs here again, and ${share.name} is told. The reports and numbers you have stay with you.`,
      confirm: 'Stop Sharing',
      destructive: true,
      run: () => void a.act(() => a.api.shareStop(item.id), `${me} isn’t shared any more`),
    });
  };
}

/** A whale's menu rows for a friend: share it, or stop. */
export function useFriendItems(): (item: Sentinel) => ActionItem[] {
  const shares = useApp((st) => st.whales.shares);
  const stop = useStopSharing();
  return (item) => {
    const share = shares.find((x) => x.sentinelId === item.id);
    const give: ActionItem = { label: 'Share with a Friend…', icon: 'people', hint: 'Clone it for them, or mirror it', separate: true, onSelect: () => openSheet({ kind: 'share_whale', sentinelId: item.id }) };
    if (share) return [...(share.home && item.steps.length ? [give] : []), { label: share.offered ? `Take Back the Offer to ${share.name}…` : 'Stop Sharing…', icon: 'people', hint: share.home ? `With ${share.name}` : `${share.name}’s`, separate: !share.home, onSelect: () => stop(item, share) }];
    if (item.from || item.friend || item.askedBy || !item.steps.length) return [];
    return [give];
  };
}
