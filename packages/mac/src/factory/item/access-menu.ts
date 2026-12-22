import type { Access, FactoryItem, FactoryView } from '@beluga/shared/factory.js';

/**
 * The Open / Claimed / Private control above a factory item (BLG-1529, docs/factory.md): one button
 * showing its access now. Its owner and the factory's admins open it as a menu of the three, each
 * with its one-line meaning. Everyone else sees it read-only, and its tooltip says why. The daemon
 * asks the same thing (factory/access.ts `set`): the owner or an admin.
 */

export const ACCESS_ORDER: readonly Access[] = ['open', 'claimed', 'private'];

export const ACCESS_LABEL: Readonly<Record<Access, string>> = { open: 'Open', claimed: 'Claimed', private: 'Private' };

export const ACCESS_HINT: Readonly<Record<Access, string>> = {
  open: 'Everyone in the factory sees it and can write in it.',
  claimed: 'Everyone sees it; only its owner works in it. Others knock.',
  private: 'Only its owner, and whom they let in, see it.',
};

export interface AccessSide {
  readonly factory: Pick<FactoryView, 'you' | 'members'>;
  readonly item: Pick<FactoryItem, 'owned'>;
  /** Your peer id on the factory (`meOn`: the factory's own `you.peerId`, never this app's network id). */
  readonly you: string | undefined;
}

export interface AccessControl {
  readonly access: Access;
  readonly label: string;
  /** You may change it: the menu shows. */
  readonly mayChange: boolean;
  /** Its tooltip: what it means now, and for a read-only one why you can't change it. */
  readonly tip: string;
}

/** `shown`: the access to show (a choice made here that the factory's view hasn't caught up with). */
export function accessControl(side: AccessSide, shown: Access = side.item.owned.access): AccessControl {
  const owned = { ...side.item.owned, access: shown };
  const mine = side.you !== undefined && owned.owner === side.you;
  const mayChange = mine || side.factory.you.role === 'admin';
  const owner = side.factory.members.find((m) => m.peerId === owned.owner)?.name ?? 'its owner';
  const tip = mayChange ? `${ACCESS_HINT[owned.access]} Click to change who may work on it.` : `${ACCESS_HINT[owned.access]} Only ${owner} or an admin can change this.`;
  return { access: owned.access, label: ACCESS_LABEL[owned.access], mayChange, tip };
}

/** One of the menu's rows: a SpecMenu ActionItem, kept here so the root's typecheck doesn't read the menu's UI. */
export interface AccessMenuItem {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly onSelect: () => void;
}

/** The menu's three rows: a checkmark on the one it is now; picking another calls `set`. */
export function accessMenu(now: Access, set: (access: Access) => void): AccessMenuItem[] {
  return ACCESS_ORDER.map((a) => ({ label: ACCESS_LABEL[a], hint: ACCESS_HINT[a], checked: a === now, onSelect: () => (a === now ? undefined : set(a)) }));
}
