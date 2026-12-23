import type { Access, FactoryItem, FactoryView } from '@beluga/shared/factory.js';

/**
 * Who can see and edit a factory item, above it (BLG-1529, BLG-1767, docs/factory.md): one button
 * that says who it is shared with, and a menu of two permissions, People can see it and People can
 * edit it. Its owner and the factory's admins open it. Everyone else sees it read-only, and its
 * tooltip says why. The daemon asks the same thing (factory/access.ts `set`): the owner or an admin.
 * Kept and sent as the three words older Belugas know: private (neither), claimed (see), open (both).
 */

export interface Permissions {
  readonly see: boolean;
  readonly edit: boolean;
}

export const permissionsOf = (access: Access): Permissions => ({ see: access !== 'private', edit: access === 'open' });

/** Nobody edits what they can't see: edit on turns see on, see off turns edit off. */
export function withPermission(now: Access, which: keyof Permissions, on: boolean): Access {
  if (which === 'edit') return on ? 'open' : now === 'private' ? 'private' : 'claimed';
  return on ? (now === 'private' ? 'claimed' : now) : 'private';
}

export const ACCESS_LABEL: Readonly<Record<Access, string>> = { open: 'People can edit', claimed: 'People can see', private: 'Private' };

const ACCESS_HINT: Readonly<Record<Access, string>> = {
  open: 'Everyone in the factory sees it and can write in it, each on their own account.',
  claimed: 'Everyone in the factory sees it. Only its owner, and whom they let in, writes in it.',
  private: 'Only its owner, whom they let in, and the factory’s admins see it.',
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
  /** Whose it is, when you change it as an admin and not as its owner. */
  readonly asAdmin?: string;
  /** Its tooltip: what it means now, and for a read-only one why you can't change it. */
  readonly tip: string;
}

export function accessControl(side: AccessSide): AccessControl {
  const { owned } = side.item;
  const mine = side.you !== undefined && owned.owner === side.you;
  const mayChange = mine || side.factory.you.role === 'admin';
  const owner = side.factory.members.find((m) => m.peerId === owned.owner)?.name ?? 'its owner';
  const why = !mayChange ? ` Only ${owner} or an admin can change this.` : mine ? '' : ` It’s ${owner}’s: you can change it for them, as an admin.`;
  return { access: owned.access, label: ACCESS_LABEL[owned.access], mayChange, ...(mayChange && !mine ? { asAdmin: owner } : {}), tip: `${ACCESS_HINT[owned.access]}${why}` };
}

/** One of the menu's rows: a SpecMenu ActionItem, kept here so the root's typecheck doesn't read the menu's UI. */
export interface AccessMenuItem {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly onSelect: () => void;
}

/** The menu's two rows, each a checkmark that a click turns on or off. As an admin on someone else's, each says whose it is. */
export function accessMenu(control: Pick<AccessControl, 'access' | 'asAdmin'>, set: (access: Access) => void): AccessMenuItem[] {
  const now = permissionsOf(control.access);
  const whose = control.asAdmin ? `${control.asAdmin}’s chat` : 'it';
  return [
    { label: `People can see ${whose}`, hint: 'Everyone in the factory finds and reads it', checked: now.see, onSelect: () => set(withPermission(control.access, 'see', !now.see)) },
    { label: `People can edit ${whose}`, hint: 'They write in it too, each on their own account and model', checked: now.edit, onSelect: () => set(withPermission(control.access, 'edit', !now.edit)) },
  ];
}
