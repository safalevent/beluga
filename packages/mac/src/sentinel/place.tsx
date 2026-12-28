import { useMemo, useState } from 'react';
import type { Sentinel, SentinelAccess } from '@beluga/core/sentinel/model.js';
import { type FactoryView, isMineOn } from '@beluga/shared/factory.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem } from '../components/SpecMenu.js';
import { Select } from '../components/Select.js';
import { Button, Tip } from '../components/ui.js';
import { linkedWith } from '@beluga/core/sentinel/links.js';
import { openSheet } from '../lib/sheets.js';
import { withoutOwn } from './step-models.js';
import { useFactories } from '../factory/join/factories.js';
import { nameIn, useFactoryCall } from '../factory/page/use-factory-call.js';
import { useApp } from '../lib/beluga.js';
import { PersonAvatar } from '../network/Avatars.js';
import { FriendTag } from './friend/FriendTag.js';
import { useFriendItems } from './friend/use-whales.js';
import { useHideItem } from './HiddenHere.js';
import h from './home.module.css';
import s from './sentinel.module.css';

/** Where a sentinel runs and who sees it, when that's a factory (docs/factory.md, Sentinels). */

/** The factory a sentinel is on, while you're in it. */
export const useItsFactory = (item: Pick<Sentinel, 'from'> | undefined): FactoryView | undefined => useFactories().find((f) => f.id === item?.from?.factory);

/** Its place on a row and in its page's header: the factory's mark and name. Nothing for one that runs here. */
export function PlaceTag({ item, lock = true }: { item: Pick<Sentinel, 'from'> & { readonly id?: string }; lock?: boolean }) {
  const factory = useItsFactory(item);
  if (!item.from) return item.id ? <FriendTag id={item.id} /> : null;
  const { name, mine, owner } = item.from;
  const off = !factory?.online;
  return (
    <span className={h.place} data-off={off || undefined} data-place={name} title={`${mine ? 'Yours' : `${owner}’s`}, runs on ${name}${item.from.access === 'open' ? '. Unlocked: everyone there can change it' : ''}${off ? `. It can’t be reached now: this is what it last said` : ''}`}>
      <Icon name="factory" size={11} />
      <span>
        {name}
        {mine ? null : ` · ${owner}`}
      </span>
      {off ? <Icon name="alert" size={10} /> : null}
      {lock && item.from.access === 'open' ? <Icon name="lockOpen" size={10} /> : null}
    </span>
  );
}

const SEES = {
  private: { label: 'Only me', description: 'Nobody else is told it exists, except this factory’s admins: they see its name and can pause it' },
  claimed: { label: 'My team', description: 'Members can follow it. They see its reports and numbers, never its prompts, commands, outputs or chats' },
} as const;

/**
 * Lock and unlock (docs/factory.md): locked, only its owner changes it; unlocked, everyone on its
 * factory does. Unlocking says first what comes with it; locking is done at once.
 */
export function useLock(): (item: Sentinel) => (() => void) | undefined {
  const call = useFactoryCall();
  const factories = useFactories();
  const items = useApp((st) => st.sentinel.items);
  return (item) => {
    const { from } = item;
    if (!from?.mine) return undefined;
    // What it works together with goes with it.
    const others = linkedWith(items.filter((s) => s.from?.mine && s.from.factory === from.factory), item.id).map((s) => `“${s.name}”`);
    const all = [`“${item.name}”`, ...others];
    const names = all.length === 1 ? all[0]! : `${all.slice(0, -1).join(', ')} and ${all.at(-1)!}`;
    const set = (access: SentinelAccess, said: string): void => void call('factory.access.set', [from.factory, { kind: 'sentinel', id: item.id }, access], said);
    if (from.access === 'open') return () => set('claimed', `${names} ${others.length ? 'are' : 'is'} locked: only you change ${others.length ? 'them' : 'it'} now${item.trigger.kind === 'webhook' ? '. Its address is a new one: copy it again to whoever posts to it' : ''}`);
    const without = withoutOwn(item, factories.find((f) => f.id === from.factory));
    return () =>
      openSheet({
        kind: 'confirm',
        title: `Unlock “${item.name}”?`,
        message: `Everyone on ${from.name} can then change it, run it and read what it does. It stops using your sign-ins: “Your Claude” becomes ${from.name}’s own, and so does GitHub.${without.length ? ` ${from.name} has no ${without.join(' or ')} of its own yet, so pick another model for those steps.` : ''} Its runs until now stay yours.${others.length ? ` It works together with ${others.join(', ')}, which ${others.length === 1 ? 'is' : 'are'} unlocked too.` : ''}`,
        confirm: 'Unlock',
        run: () => set('open', `Everyone on ${from.name} can change ${names} now`),
      });
  };
}

/** The lock in its page's header: how it is now, and a click changes it. On a teammate's it only says. */
export function LockButton({ item }: { item: Sentinel }) {
  const toggle = useLock()(item);
  const { from } = item;
  if (!from) return null;
  const open = from.access === 'open';
  const label = open ? `Everyone on ${from.name} can change it${toggle ? '. Click to lock it' : `: ${from.owner} unlocked it`}` : toggle ? `Only you can change it. Click to let everyone on ${from.name} change it` : `Only ${from.owner} can change it`;
  return (
    <Tip label={label}>
      <Button size="small" variant="quiet" icon={open ? 'lockOpen' : 'lock'} disabled={!toggle} aria-pressed={!open} onClick={toggle}>
        {open ? 'Unlocked' : 'Locked'}
      </Button>
    </Tip>
  );
}

/** Only me, or the team: its owner's choice. */
export function WhoSees({ item }: { item: Sentinel }) {
  const call = useFactoryCall();
  const { from } = item;
  if (!from?.mine) return null;
  return (
    <Select<'private' | 'claimed'>
      label="Who sees it"
      size="small"
      // Unlocked, the team sees it too; Only me locks it as well.
      value={from.access === 'private' ? 'private' : 'claimed'}
      options={(['private', 'claimed'] as const).map((v) => ({ value: v, ...SEES[v] }))}
      onChange={(v) => void call('factory.access.set', [from.factory, { kind: 'sentinel', id: item.id }, v], v === 'claimed' ? `Members of ${from.name} can follow “${item.name}” now` : `Only you see “${item.name}” now`)}
    />
  );
}

/** A sentinel's menu row for sharing it, or for no longer following a teammate's. */
export function useShareItem(): (item: Sentinel) => ActionItem[] {
  const call = useFactoryCall();
  const lockOf = useLock();
  const friend = useFriendItems();
  const hide = useHideItem();
  return (item) => {
    const { from } = item;
    if (!from) return [...friend(item), ...hide(item)];
    if (!from.mine) return [{ label: 'Stop Following', icon: 'eyeOff', hint: 'It and its numbers leave your page', separate: true, onSelect: () => void call('factory.unfollow', [from.factory, item.id], `You no longer follow “${item.name}”`) }];
    const next = from.access === 'private' ? 'claimed' : 'private';
    const toggle = lockOf(item);
    return [
      ...(toggle ? [{ label: from.access === 'open' ? 'Lock' : 'Unlock…', icon: from.access === 'open' ? ('lock' as const) : ('lockOpen' as const), hint: from.access === 'open' ? 'Only you change it' : `Everyone on ${from.name} can change it and run it`, separate: true, onSelect: toggle }] : []),
      {
        label: from.access === 'private' ? 'Share with My Team' : 'Make It Only Mine',
        icon: from.access === 'private' ? 'people' : 'eyeOff',
        hint: SEES[next].description,
        onSelect: () => void call('factory.access.set', [from.factory, { kind: 'sentinel', id: item.id }, next], next === 'claimed' ? `Members of ${from.name} can follow “${item.name}” now` : `Only you see “${item.name}” now`),
      },
    ];
  };
}

/**
 * What teammates shared and you don't follow: one quiet line under your own list, folded. Following
 * one puts it with yours, and its numbers in reach of your boards; nothing of theirs shows before.
 */
export function SharedByTeam() {
  const factories = useFactories();
  const items = useApp((st) => st.sentinel.items);
  const call = useFactoryCall();
  const [open, setOpen] = useState(false);
  const shared = useMemo(
    () => factories.flatMap((f) => f.items.filter((it) => it.item.kind === 'sentinel' && it.owned.access !== 'private' && !isMineOn(f, it.owned.owner) && !items.some((s) => s.id === it.item.id)).map((it) => ({ factory: f, item: it }))),
    [factories, items],
  );
  if (!shared.length) return null;
  return (
    <section aria-label="Shared by your team" className={h.shared}>
      <button type="button" className={h.sharedHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
        Shared by your team
        <span className={h.count}>{shared.length}</span>
      </button>
      {open ? (
        <ul className={h.sharedList}>
          {shared.map(({ factory, item }) => {
            const owner = nameIn(factory, item.owned.owner);
            return (
              <li key={item.item.id} className={h.sharedRow}>
                <PersonAvatar name={owner} id={item.owned.owner} size={18} />
                <span className={h.sharedName}>{item.title}</span>
                <span className={h.sharedOf}>{[owner, item.project, `on ${factory.name}`, item.owned.access === 'open' ? 'you can change it' : undefined].filter(Boolean).join(' · ')}</span>
                <Button size="small" onClick={() => void call('factory.follow', [factory.id, item.item.id], `“${item.title}” is on your page now`)}>
                  Follow
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** On a teammate's page: whose it is, and what you get. */
export function FollowedBanner({ item }: { item: Sentinel }) {
  const call = useFactoryCall();
  const { from } = item;
  if (!from || from.edit) return null;
  return (
    <div className={s.banner} data-tone="info" role="status" data-testid="sentinel-followed">
      <PersonAvatar name={from.owner || 'A teammate'} id={from.owner} size={16} />
      <span className={s.bannerText}>
        {from.owner || 'A teammate'} shared this from {from.name}. You see its reports and numbers, and can put them on your boards. Only {from.owner || 'its owner'} changes or runs it.
      </span>
      <Button size="small" onClick={() => void call('factory.unfollow', [from.factory, item.id], `You no longer follow “${item.name}”`)}>
        Stop Following
      </Button>
    </div>
  );
}

/**
 * Locked again after others could change it: it stays on the factory's accounts until its owner has
 * looked it over, as anyone there may have written what it does.
 */
export function AccountsBanner({ item, save }: { item: Sentinel; save: (patch: { accounts: 'owner' }) => void }) {
  const { from } = item;
  const items = useApp((st) => st.sentinel.items);
  if (!from?.mine || from.access === 'open' || !item.team) return null;
  // What it works together with comes too: paused, as this page showed only this one.
  const others = linkedWith(items.filter((x) => x.from?.mine && x.from.factory === from.factory), item.id).filter((x) => x.team);
  const take = (): void => {
    if (!others.length) return save({ accounts: 'owner' });
    openSheet({
      kind: 'confirm',
      title: `Use your accounts for “${item.name}”?`,
      message: `It works together with ${others.map((x) => `“${x.name}”`).join(', ')}, which others could change too. ${others.length === 1 ? 'That one uses your accounts too, but is' : 'Those use your accounts too, but are'} paused until you have looked and turn ${others.length === 1 ? 'it' : 'them'} on.`,
      confirm: 'Use My Accounts',
      run: () => save({ accounts: 'owner' }),
    });
  };
  return (
    <div className={s.banner} data-tone="info" role="status" data-testid="sentinel-team-accounts">
      <Icon name="lock" size={14} />
      <span className={s.bannerText}>
        Others could change this before, so it runs on {from.name}’s own accounts, not yours. Look over its steps; then it can use yours.
      </span>
      <Button size="small" onClick={take}>
        Use My Accounts
      </Button>
    </div>
  );
}
