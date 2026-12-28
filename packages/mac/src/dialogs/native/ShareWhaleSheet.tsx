import { type KeyboardEvent, type ReactNode, useMemo, useState } from 'react';
import { cloneOf, readsPrivate } from '@beluga/core/sentinel/clone.js';
import { defOf, onlyAtHome, stepText } from '@beluga/core/sentinel/whale-def.js';
import { STEP_INFO } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { type PersonState, presenceOf } from '@beluga/core/friend-share-people.js';
import { cannotTake } from '@beluga/net/mesh/features.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { yourComputer } from '../../lib/os-words.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import { StepLine } from '../../sentinel/friend/Offers.js';
import { useShareOf } from '../../sentinel/friend/use-whales.js';
import { Check, Choice, Sheet } from './parts.js';
import { ShareScene } from './ShareScene.js';
import f from '../../sentinel/friend/friend.module.css';
import n from './share-scene.module.css';
import s from './sharing.module.css';

type How = 'clone' | 'mirror';

/**
 * Share with a Friend…: who, then whose data it is, shown as a picture before anything goes. Clone: they
 * get one of their own, and nothing links the two. Mirror: it stays one whale, and both read what it finds.
 * One button does it, and says what it does and to whom.
 */
export function ShareWhaleSheet({ sentinelId, close }: { readonly sentinelId: string; readonly close: () => void }) {
  const api = useApi();
  const item = useApp((st) => st.sentinel.items.find((x) => x.id === sentinelId));
  const network = useApp((st) => st.network);
  const peers = useApp((st) => st.peers);
  const self = useApp((st) => st.self?.name);
  const share = useShareOf(sentinelId);
  const { friends } = network;
  const [picked, setPicked] = useState<string>();
  const [how, setHow] = useState<How>('clone');
  const [keep, setKeep] = useState<readonly string[]>([]);
  const [state, setState] = useState<'choosing' | 'sending' | 'sent'>('choosing');
  const [problem, setProblem] = useState<string>();
  const def = useMemo(() => (item?.steps.length ? defOf(item) : undefined), [item]);
  const names = useMemo(() => [self, network.self?.name].filter((x): x is string => Boolean(x)), [self, network.self?.name]);
  const clone = useMemo(() => (def ? cloneOf(def, names, keep) : undefined), [def, names, keep]);
  if (!item || !def || !clone) return null;
  const me = botOf(item);
  // The only friend is the one.
  const to = friends.find((x) => x.peerId === picked) ?? (friends.length === 1 ? friends[0] : undefined);
  const friend = to?.name ?? 'Your friend';
  const only = onlyAtHome(def);
  const cloning = how === 'clone';
  const why = !to
    ? undefined
    : !cloning && share
      ? share.name === to.name ? `${me.name} is mirrored with ${to.name} already.` : `${me.name} is mirrored with ${share.name}, and a whale has one mirror. You can still clone it.`
      : cloning && !clone.def.steps.length
        ? 'All of its steps use your chats or your people, so a clone would have nothing to do.'
        : to.beluga ? cannotTake(to.name, to.beluga, cloning ? 'share.whale.clone' : 'share.whale', to.online) : `Beluga hasn’t met ${to.name}’s computer yet. Try again when ${to.name} is online.`;
  const send = async (): Promise<void> => {
    if (!to || why || state !== 'choosing') return;
    setState('sending');
    setProblem(undefined);
    try {
      await (cloning ? api.sentinel.shareWith(item.id, to.peerId, { clone: true, keep: [...keep] }) : api.sentinel.shareWith(item.id, to.peerId));
      setState('sent');
    } catch (err) {
      setState('choosing');
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  if (state === 'sent' && to) {
    return (
      <Sheet title={`Share ${me.name}`} close={close} onReturn={close} footer={<><span /><Button variant="primary" onClick={close}>Done</Button></>}>
        <div className={n.sent} role="status" data-share-sent={how}>
          <Creature bot={cloning ? clone.def.look : me} mood="happy" size={132} />
          <h3>{cloning ? `A clone is on its way to ${to.name}` : `${to.name} is asked`}</h3>
          <p>{cloning ? `${to.name} sees each step, then says yes or no. After a yes it is ${to.name}’s alone, and it sleeps until ${to.name} wakes it.` : `${to.name} sees each step, then says yes or no. Nothing reaches ${to.name} before a yes, and you can stop sharing at any time.`}</p>
        </div>
      </Sheet>
    );
  }
  const out = clone.personal.filter((p) => !keep.includes(p.text)).length;
  const steps = (cloning ? clone.def : def).steps;
  return (
    <Sheet
      wide
      title={`Share ${me.name}`}
      subtitle={item.name}
      badge={<Creature bot={me} mood="idle" size={44} still />}
      close={close}
      footer={
        <>
          <span className={f.stays}>Your keys, and your chat with it, never go.</span>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!to || why !== undefined || state === 'sending'} onClick={() => void send()}>
            {!to ? 'Pick a Friend' : state === 'sending' ? 'Sending…' : cloning ? `Give ${to.name} a Clone` : `Mirror with ${to.name}`}
          </Button>
        </>
      }
    >
      <div className={s.stack}>
        {!network.enabled ? <p className={n.means}>Turn on the Beluga network in Settings to share with friends.</p> : friends.length ? null : <p className={n.means}>No friends yet. Add one first, then share it.</p>}
        {friends.length > 1 ? (
          <Friends
            picked={to?.peerId}
            onPick={(id) => (setPicked(id), setProblem(undefined))}
            all={friends.map((x) => ({ id: x.peerId, name: x.name, face: <PersonAvatar name={x.name} id={x.peerId} {...dotOf(presenceOf({ network, peers }, x.peerId).state)} size={23} /> }))}
          />
        ) : null}
        <Choice<How>
          label="How to share it"
          wide
          value={how}
          onChange={(v) => (setHow(v), setProblem(undefined))}
          options={[
            { value: 'clone', label: 'Clone: one each', icon: 'copy' },
            { value: 'mirror', label: 'Mirror: one for both', icon: 'people' },
          ]}
        />
        <ShareScene how={how} mine={def.look} theirs={cloning ? clone.def.look : def.look} friend={friend} face={to ? <PersonAvatar name={to.name} id={to.peerId} size={18} /> : undefined} />
        <p className={n.means} data-share-how={how}>
          {cloning
            ? `${friend} gets a whale of their own for the same job. You don’t see each other’s reports.`
            : `One run is enough for both of you. ${friend} reads its steps and all it finds from now on.${only ? ` Only ${yourComputer()} can run it, because it ${only}.` : ` When ${yourComputer()} is off, it can run on ${friend === 'Your friend' ? 'your friend' : friend}’s.`}`}
        </p>
        {!cloning && readsPrivate(def) ? (
          <p className={n.warn} role="note">
            <Icon name="alert" size={15} />
            <span>{`This one seems to read private things, such as your mail. ${friend} would read them too. A clone reads ${friend === 'Your friend' ? 'your friend' : friend}’s instead.`}</span>
          </p>
        ) : null}
        {why || problem ? (
          <p className={n.warn} role="alert">
            <Icon name="info" size={15} />
            <span>{problem ?? why}</span>
          </p>
        ) : null}
        <div className={n.folds}>
          {cloning && clone.personal.length ? (
            <Fold icon="lock" label={out === clone.personal.length ? `${out === 1 ? '1 private detail is' : `${out} private details are`} taken out` : `${clone.personal.length - out} of ${clone.personal.length} private details stay in`}>
              {clone.personal.map((p) => (
                <Check key={p.text} checked={!keep.includes(p.text)} onChange={(yes) => setKeep(yes ? keep.filter((k) => k !== p.text) : [...keep, p.text])} label={p.text} detail={keep.includes(p.text) ? `${friend} will see this` : `${friend} sees ${p.becomes}`} />
              ))}
            </Fold>
          ) : null}
          {cloning && clone.files.length + clone.without.length ? (
            <Fold icon="file" label={`${clone.files.length + clone.without.length === 1 ? '1 thing doesn’t' : `${clone.files.length + clone.without.length} things don’t`} go along`}>
              {clone.files.map((x) => (
                <span key={x}>{`${x} stays on ${yourComputer()}. ${friend}’s clone asks for one of its own.`}</span>
              ))}
              {clone.without.map((x) => (
                <span key={x}>{`“${x}” is left out: it uses your chats or your people.`}</span>
              ))}
            </Fold>
          ) : null}
          <Fold icon="rows" label={`See ${steps.length === 1 ? 'the step' : `all ${steps.length} steps`} ${friend === 'Your friend' ? 'your friend' : friend} gets`}>
            <ol className={f.steps}>
              {steps.map((st) => (
                <StepLine key={st.id} name={st.name} kind={STEP_INFO[st.kind].label} text={stepText(st)} />
              ))}
            </ol>
          </Fold>
        </div>
      </div>
    </Sheet>
  );
}

/** The dot on a friend: none when Beluga can't tell. */
const dotOf = (state: PersonState) => (state === 'update' || state === 'unknown' ? {} : { state });

/** Who gets it: one of them, the arrows go between them. */
function Friends({ all, picked, onPick }: { all: ReadonlyArray<{ readonly id: string; readonly name: string; readonly face: ReactNode }>; picked: string | undefined; onPick: (id: string) => void }) {
  const at = Math.max(0, all.findIndex((x) => x.id === picked));
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (at + by + all.length) % all.length;
    onPick(all[next]!.id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div className={n.friends} role="radiogroup" aria-label="Who gets it" onKeyDown={onKey}>
      {all.map((x, i) => (
        <button key={x.id} type="button" role="radio" aria-checked={x.id === picked} aria-label={x.name} tabIndex={i === at ? 0 : -1} className={n.friend} onClick={() => onPick(x.id)}>
          {x.face}
          <span>{x.name}</span>
        </button>
      ))}
    </div>
  );
}

function Fold({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={n.fold}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={icon} size={14} />
        <span>{label}</span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
      </button>
      {open ? <div className={n.inside}>{children}</div> : null}
    </div>
  );
}
