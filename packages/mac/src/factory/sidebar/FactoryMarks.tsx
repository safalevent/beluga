import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { PersonAvatar } from '../../network/Avatars.js';
import c from '../../machines/machines.module.css';
import { type FactoryMark, ME, accessTip } from './sidebar-model.js';

/**
 * A factory row's small marks (BLG-1587), never words: the factory's mark where a computer's sits,
 * someone else's avatar at the row's start, and one icon for only to see (an eye) or Private (a lock),
 * the word in its tooltip.
 */

/** Where the computer's mark sits: the factory's. */
export function FactoryChip({ mark, offline }: { readonly mark: Pick<FactoryMark, 'factoryName'>; readonly offline?: boolean }) {
  return (
    <span className={cx(c.rowTag, offline && c.rowTagOff)} title={`On ${mark.factoryName}, your team’s factory`} data-factory-chip={mark.factoryName}>
      <Icon name="factory" size={13} />
    </span>
  );
}

/** People can only see it, or Private: one icon; they can edit it: nothing (it takes no room). */
export function AccessMark({ mark }: { readonly mark: Pick<FactoryMark, 'access' | 'owner'> }) {
  const tip = accessTip(mark);
  if (!tip) return null;
  return (
    <span className={c.rowTag} title={tip} aria-label={mark.access === 'claimed' ? 'People can see it' : 'Private'} data-access={mark.access}>
      <Icon name={mark.access === 'claimed' ? 'eye' : 'lock'} size={12} />
    </span>
  );
}

/** Kept on the factory (BLG-1669): one icon, the words and where to Remove it in its tooltip; not kept: nothing. */
export function KeptMark({ mark }: { readonly mark: Pick<FactoryMark, 'kept' | 'keptAsked' | 'factoryName'> }) {
  if (!mark.kept) return null;
  return (
    <span className={c.rowTag} title={mark.keptAsked ? `${mark.kept}: its cleanup leaves it alone. Right-click it to stop keeping it.` : `${mark.kept}. Remove it on ${mark.factoryName}’s page.`} aria-label={mark.kept} data-kept>
      <Icon name="pin" size={12} />
    </span>
  );
}

/** The row's start for someone else's item: their avatar. Yours keeps the row's own icon. */
export function OwnerLead({ mark }: { readonly mark: FactoryMark }) {
  if (mark.person === ME) return null;
  return (
    <span title={`${mark.owner}’s`} data-owner={mark.owner}>
      <PersonAvatar name={mark.owner} id={mark.ownerId ?? mark.person} size={14} />
    </span>
  );
}
