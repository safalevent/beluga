import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useState } from 'react';
import { TRUST_INFO, theirTrustIn, trustOf } from '@beluga/core/trust.js';
import { TrustChip } from './TrustChip.js';
import type { PersonView } from '@beluga/net/mesh/views.js';
import { ZoomAvatar } from '../components/ZoomAvatar.js';
import { Button, cx } from '../components/ui.js';
import { openPerson } from '../dialogs/native/PersonPopover.js';
import { Action, AskMeFor, PlanUsage } from '../dialogs/native/PersonCards.js';
import { Tag } from '../dialogs/native/parts.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { PresenceDot } from './Avatars.js';
import { belugaLine, presenceLine, shownState } from './net-model.js';
import { type Known, knownPerson, knownTag, requestWith } from './person-model.js';
import { answerOffer, askToBeFriends, openDm, openFriendCard } from './use-net.js';
import p from '../dialogs/native/person.module.css';

/** Someone you know on the network (a friend, someone in one of your channels, a teammate), by their id. */
const useKnown = (peerId: string): Known | undefined => useApp((st) => knownPerson({ friends: st.network.friends, groups: st.network.groups, teams: st.team.teams }, peerId, st.self?.peerId ?? st.selfId), sameDeep);

/**
 * A person's name or avatar that opens their profile: their room card when they're in your room
 * (what you do together there), else their profile from the network (who they are, their status,
 * what they're happy to be asked for, how much you trust them). Nobody known: plain, not a button.
 */
export function PersonButton({ peerId, name, className, children }: { peerId: string; name: string; className?: string; children: ReactNode }) {
  const { ui } = useBeluga();
  const room = useApp((st) => st.peers.findIndex((x) => x.peerId === peerId && x.peerId !== st.selfId));
  const known = useKnown(peerId);
  const [open, setOpen] = useState(false);
  if (room < 0 && !known) return <>{children}</>;
  const button = (
    <button
      type="button"
      className={cx(p.personButton, className)}
      aria-label={`${name}’s profile`}
      onClick={(e) => {
        e.stopPropagation();
        if (room >= 0) openPerson(ui, room, e.currentTarget);
        else setOpen((v) => !v);
      }}
    >
      {children}
    </button>
  );
  if (room >= 0 || !known) return button;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>{button}</Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className={p.card}
          side="right"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          aria-label={name}
          // React passes clicks in a portal on up its tree: keep them from the row it sits in (a friend row opens their chat).
          onClick={(e) => e.stopPropagation()}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
        >
          <Popover.Arrow className={p.arrow} width={14} height={7} />
          {known.kind === 'team' ? <TeammateCard known={known} /> : <ProfileCard person={known.person} known={known} close={() => setOpen(false)} />}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Not your friend yet (BLG-1041): the one thing to do. Add Friend (through the team you share, or
 * straight to them over the network), Asked while they haven't answered, Accept if they asked you.
 */
function BefriendAction({ known }: { known: Known }) {
  const { client } = useBeluga();
  const peerId = known.kind === 'team' ? known.peerId : known.person.peerId;
  const name = known.kind === 'team' ? known.name : known.person.name;
  const request = useApp((st) => requestWith(st.network.offers, peerId));
  const [busy, setBusy] = useState(false);
  if (known.kind === 'friend') return null;
  if (request === 'theyAsked') {
    return (
      <Button size="small" variant="primary" icon="check" onClick={() => void answerOffer(client, peerId, name, true)}>
        Accept
      </Button>
    );
  }
  const add = (): void => {
    setBusy(true);
    const ask = known.kind === 'team' ? () => client.api.team.befriend(known.projectId, peerId) : undefined;
    void askToBeFriends(client, peerId, name, ask).finally(() => setBusy(false));
  };
  return (
    <Button size="small" variant="primary" icon="plus" disabled={busy || request === 'asked'} onClick={add}>
      {request === 'asked' ? 'Asked' : 'Add Friend'}
    </Button>
  );
}

/** Someone on a team you're on, known only through it: who they are, and Add Friend. */
function TeammateCard({ known }: { known: Extract<Known, { kind: 'team' }> }) {
  return (
    <>
      <div className={p.head}>
        <ZoomAvatar name={known.name} id={known.peerId} size={56} />
        <div className={p.who}>
          <div className={p.name}>{known.name}</div>
          <div className={p.tags}>
            <Tag tone="muted">{knownTag(known)}</Tag>
          </div>
          <div className={p.line}>They get a friend request and can accept or decline it.</div>
        </div>
      </div>
      <div className={p.actions}>
        <BefriendAction known={known} />
      </div>
    </>
  );
}

/** Someone on the network as a card: picture (click to see it large), status, their note, trust. */
function ProfileCard({ person, known, close }: { person: PersonView; known: Known; close: () => void }) {
  const friend = known.kind === 'friend';
  const { client } = useBeluga();
  const trust = useApp((st) => trustOf(st, person.peerId));
  const theirs = useApp((st) => theirTrustIn(st, person.peerId));
  // Their plans, as their card told you: only when they share them with you (BLG-597).
  const usages = useApp((st) => st.gateway.cards[person.peerId]?.usages);
  const state = shownState(person);
  return (
    <>
      <div className={p.head}>
        <ZoomAvatar name={person.name} id={person.peerId} size={56} />
        <div className={p.who}>
          <div className={p.name}>{person.name}</div>
          <div className={p.tags}>
            <Tag tone={friend ? 'accent' : 'muted'}>{knownTag(known)}</Tag>
            {friend ? <TrustChip level={theirs} name={person.name} /> : null}
          </div>
          <div className={cx(p.line, p.presence)}>
            <PresenceDot state={state} size={8} />
            {presenceLine(person)}
          </div>
          {person.beluga || person.update ? <div className={p.line}>Beluga {belugaLine(person)}</div> : null}
        </div>
      </div>
      {!friend ? (
        <div className={p.actions}>
          <BefriendAction known={known} />
        </div>
      ) : null}
      {friend ? (
        <div className={p.actions}>
          <Action
            icon="chat"
            label="Message"
            onClick={() => {
              close();
              openDm(client, person.peerId);
            }}
          />
        </div>
      ) : null}
      {usages?.length ? (
        <PlanUsage usages={usages} />
      ) : friend ? (
        <div className={p.block}>
          <div className={p.blockLabel}>Usage</div>
          <div className={p.blockDetail}>{person.name} doesn’t share how much of their plans is left with you. People share it with friends they trust.</div>
        </div>
      ) : null}
      <AskMeFor peerId={person.peerId} name={person.name} />
      <div className={p.block}>
        <div className={p.blockLabel}>Trust</div>
        <div className={p.blockDetail}>
          <strong>{TRUST_INFO[trust].label}.</strong> {TRUST_INFO[trust].detail}
        </div>
        {friend ? (
          <div className={p.blockDetail}>
            <button
              type="button"
              className={p.linkButton}
              onClick={() => {
                close();
                openFriendCard(client, person.peerId);
              }}
            >
              Change in their card…
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
