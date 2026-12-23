import { useState } from 'react';
import type { Access, FactoryItem, FactoryView } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import type { IconName } from '../../components/Icon.js';
import { Avatar, Button, IconButton, Tip } from '../../components/ui.js';
import { usePendingFactory } from '../join/factories.js';
import { GitHubCode, useGitHubSignIn } from '../page/git-accounts.js';
import { nameIn, useFactoryCall } from '../page/use-factory-call.js';
import { type AccessSide, accessControl, accessMenu } from './access-menu.js';
import { pickWords } from './my-pick.js';
import { useApp } from '../../lib/beluga.js';
import { NightLine, nightMenu } from './night.js';
import { takeOverMenu } from './take-over.js';
import { PickUpStrip, usePickUp } from './PickUpStrip.js';
import { type FactoryItemHere, useFactoryItem } from './use-factory-item.js';
import i from './item.module.css';

/**
 * Above a chat on a factory (BLG-1529): whose it is and, for someone else's, what they run it with
 * (BLG-1766), who can see and edit it (a menu for its owner and admins, read-only for others) and the knocks waiting on it (Allow or Not Now). Nothing
 * on your own computers' work.
 */

const ACCESS_ICON: Readonly<Record<Access, IconName>> = { open: 'people', claimed: 'eye', private: 'lock' };

export function FactoryItemStrip() {
  const here = useFactoryItem();
  return here ? <Either here={here} /> : null;
}

/** Your work it ran while you were away shows Ready to pick up in its place (BLG-1617). */
function Either({ here }: { readonly here: FactoryItemHere }) {
  const pickUp = usePickUp(here.factory, here.item.item.id);
  return (
    <>
      {pickUp && here.mine ? <PickUpStrip factory={here.factory} pickUp={pickUp} /> : <Strip here={here} />}
      {here.mine && here.factory.you.git?.needed && !here.factory.you.git.github ? <GitHubStrip factory={here.factory} /> : null}
    </>
  );
}

/** Your work here could not push: GitHub asked for a sign-in you don't have on this factory. */
function GitHubStrip({ factory }: { readonly factory: FactoryView }) {
  const signIn = useGitHubSignIn(factory);
  return (
    <div className={i.strip} data-factory-github>
      {signIn.code === undefined ? (
        <>
          <Icon name="branch" size={14} />
          <span className={i.words}>You aren’t signed in to GitHub on {factory.name}, so your work there can’t push.</span>
          <span className={i.grow} />
          <Button size="small" variant="primary" disabled={signIn.busy} onClick={signIn.start}>
            {signIn.busy ? 'Getting a Code…' : 'Sign In to GitHub…'}
          </Button>
        </>
      ) : (
        <GitHubCode code={signIn.code} open={signIn.open} />
      )}
    </div>
  );
}

function Strip({ here }: { readonly here: FactoryItemHere }) {
  const { factory, item, mine } = here;
  const call = useFactoryCall();
  const owner = nameIn(factory, item.owned.owner);
  // Its owner answers knocks; so may an admin (the factory sends admins every knock: BLG-1572).
  const knocks = mine || factory.you.role === 'admin' ? factory.knocks.filter((k) => k.item.kind === item.item.kind && k.item.id === item.item.id) : [];
  // Unattended (its owner) and Take Over (its owner, or whom they let in): one ••• (BLG-1541).
  const more = [...(mine ? nightMenu(factory, item, call) : []), ...(mine || (here.you !== undefined && item.owned.letIn.includes(here.you)) ? takeOverMenu(factory, item, call) : [])];
  return (
    <div className={i.strip} data-factory-owner={item.owned.owner}>
      <Avatar name={owner} id={item.owned.owner} size={20} />
      <span className={i.words}>
        {mine ? 'Yours' : `${owner}’s`} on {factory.name}
      </span>
      {mine ? null : <OwnerRuns here={here} owner={owner} />}
      <span className={i.grow} />
      <AccessControl side={{ factory, item, you: here.you }} />
      <NightLine ended={item.ended} />
      {more.length ? (
        <ActionsDropdown items={more}>
          <IconButton icon="more" label="Unattended and Take Over" />
        </ActionsDropdown>
      ) : null}
      {knocks.map((k) => (
        <KnockAsk key={k.from} name={nameIn(factory, k.from)} onAnswer={(allow) => void call('factory.knock.answer', [factory.id, item.item, k.from, allow], allow ? `${nameIn(factory, k.from)} can work on it now.` : undefined)} />
      ))}
    </div>
  );
}

/** What its owner's messages run with: "uses Opus 5.6 on their own Claude account". Nothing from an older factory. */
function OwnerRuns({ here, owner }: { readonly here: FactoryItemHere; readonly owner: string }) {
  const { factory, item, you } = here;
  // The model that answered last says what "the default" is, when that turn was the owner's.
  const last = useApp((st) => (item.by === item.owned.owner ? st.context[`ws:${item.item.id}`]?.model : undefined));
  if (!item.owners) return null;
  const words = pickWords(item.owners, factory, last);
  return (
    <span className={i.quiet} title={`${owner}’s messages here run with this.${you ? ' Yours run with what you pick in the box below, on your own account.' : ''}`} data-owner-runs>
      {words}
    </span>
  );
}

/**
 * Who can see and edit it: a menu of the two permissions for its owner and admins; for anyone else a label
 * whose tooltip says why. A pick shows at once through the one helper (BLG-1676: the factories you
 * see already have it), pending until the factory answers; a refusal puts it back and says why.
 */
function AccessControl({ side }: { readonly side: AccessSide & { readonly factory: FactoryView; readonly item: FactoryItem } }) {
  const call = useFactoryCall();
  const pending = usePendingFactory(side.factory.id, side.item.item.id);
  const control = accessControl(side);
  const icon = ACCESS_ICON[control.access];
  const set = (access: Access): void => void call('factory.access.set', [side.factory.id, side.item.item, access], access === 'private' ? (control.asAdmin ? `Private now: only ${control.asAdmin} and the admins see it.` : 'Private now: only you and the factory’s admins see it.') : undefined);
  if (!control.mayChange) {
    return (
      <Tip label={control.tip}>
        <span className={i.badge} data-access={control.access} aria-label={`${control.label}. ${control.tip}`}>
          {control.label}
        </span>
      </Tip>
    );
  }
  return (
    // A plain title, not a Tip: a Tip stays over the menu's first row.
    <ActionsDropdown items={accessMenu(control, set)}>
      <Button size="small" icon={icon} title={pending ? `Making it ${control.label} on the factory…` : control.tip} data-access={control.access} data-pending={pending || undefined} aria-busy={pending} aria-label={`Who can see and edit it: ${control.label}${pending ? ', saving' : ''}`}>
        {control.label}
        <Icon name="chevronDown" size={10} />
      </Button>
    </ActionsDropdown>
  );
}

function KnockAsk({ name, onAnswer }: { readonly name: string; readonly onAnswer: (allow: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean): void => {
    setBusy(true);
    onAnswer(allow);
  };
  return (
    <span className={i.knock} role="group" aria-label={`${name} knocked`}>
      <Icon name="hand" size={12} />
      {name} knocked
      <Button size="small" disabled={busy} onClick={() => answer(false)}>
        Not Now
      </Button>
      <Button size="small" variant="primary" disabled={busy} onClick={() => answer(true)}>
        Allow
      </Button>
    </span>
  );
}
