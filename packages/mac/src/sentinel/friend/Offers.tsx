import { useEffect, useState } from 'react';
import { ACCESS_THERE, type WhaleOffer, type WhaleOfferFile, cloneWords, comingWords, filesComing, givesWords, lacksAny, lacksWords, offerWords } from '@beluga/core/friend-share/whale-model.js';
import { STEP_INFO, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { limitsWords, stepText, whaleNeeds } from '@beluga/core/sentinel/whale-def.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Creature, coatStyle } from '../bot/Creature.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Cta, Ctas } from '../bot/Ctas.js';
import { Arrival, Sea } from '../bot/Fall.js';
import { Water } from '../bot/Water.js';
import { TRIGGER_ICON } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { useApp } from '../../lib/beluga.js';
import { useDark } from '../../lib/use-dark.js';
import { PersonAvatar } from '../../network/Avatars.js';
import s from './friend.module.css';

/** How long an accepted one falls and lands before its page opens. */
const LANDS_MS = 2_100;

/** Whales friends want to share with you, on top of the pod: all of what each does, before you say yes. An accepted one falls into your water. */
export function Offers() {
  const offers = useApp((st) => st.whales.offers);
  const a = useSentinelActions();
  const [landing, setLanding] = useState<{ readonly offer: WhaleOffer; readonly id: string }>();
  useEffect(() => {
    if (!landing) return undefined;
    const t = setTimeout(() => (setLanding(undefined), a.open(landing.id)), LANDS_MS);
    return () => clearTimeout(t);
  }, [landing, a]);
  if (!offers.length && !landing) return null;
  const answer = async (offer: WhaleOffer, yes: boolean): Promise<void> => {
    const got = await a.act(() => a.api.shareAnswer(offer.id, yes, offer.version), yes ? undefined : `You said no to ${offer.def.look.name}`);
    if (got?.sentinelId) setLanding({ offer, id: got.sentinelId });
  };
  return (
    <section className={s.offers} aria-label="Shared with you">
      {landing ? <Lands offer={landing.offer} /> : null}
      {offers.map((o) => (
        <Offer key={o.id} offer={o} onAnswer={(yes) => answer(o, yes)} />
      ))}
    </section>
  );
}

function Lands({ offer }: { offer: WhaleOffer }) {
  const dark = useDark();
  return (
    <div className={s.lands} style={coatStyle(offer.def.look.tint, dark)} role="status" aria-label={`${offer.def.look.name} is yours too now`}>
      <Sea>
        <Arrival again={false} leaving={false}>
          <Creature bot={offer.def.look} mood="happy" size={132} />
        </Arrival>
      </Sea>
    </div>
  );
}

function Offer({ offer, onAnswer }: { offer: WhaleOffer; onAnswer: (yes: boolean) => Promise<void> }) {
  const dark = useDark();
  const [sent, setSent] = useState(false);
  const { def } = offer;
  const coming = filesComing(offer.files);
  const works = offer.only && !offer.clone ? [] : whaleNeeds(def).projects.map((p) => (p.origin ? `${p.name} (${p.origin})` : p.name));
  const tap = (yes: boolean) => () => {
    setSent(true);
    void onAnswer(yes).finally(() => setSent(false));
  };
  return (
    <article className={s.offer} style={coatStyle(def.look.tint, dark)} data-whale-offer={offer.id} aria-label={offerWords(offer)}>
      <div className={s.meets}>
        <Water />
        <span className={s.stage}>
          <Creature bot={def.look} mood="idle" size={128} />
        </span>
        <div className={s.says}>
          <span className={s.from}>
            <PersonAvatar name={offer.name} id={offer.peerId} size={18} />
            {offer.clone ? `${offer.name} has a whale for you` : `${offer.name} shares a whale with you`}
          </span>
          <strong>{def.look.name}</strong>
          <span className={s.job}>{def.name}</span>
        </div>
      </div>
      <div className={s.about}>
        <Fact icon={TRIGGER_ICON[def.trigger.kind]} text={scheduleSentence(def.trigger)} />
        <Fact icon={def.access === 'look' ? 'eye' : 'branch'} text={ACCESS_THERE[def.access]} />
        <Fact icon="laptop" text={offer.clone ? cloneWords(offer) : offer.only ? `It runs on ${offer.name}’s computer only: it ${offer.only}. You get what it finds.` : `It runs on ${offer.name}’s computer. When that one is off, it runs on yours instead, with its own variables and none of yours.`} />
        {offer.blanks?.length ? <Fact icon="pencil" text={`It asks you for ${offer.blanks.join(', ')} in its chat before it starts.`} /> : null}
        {givesWords(offer) ? <Fact icon="key" text={givesWords(offer)!} /> : null}
        {works.length ? <Fact icon="folder" text={`It works in ${works.join(' and ')} on your computer, with your sign-ins there.`} /> : null}
        <Fact icon="gauge" text={limitsWords(def.limits)} />
        {(offer.clone || !offer.only) && lacksAny(offer.lacks) ? <Fact icon="alert" text={`Missing on your computer: ${lacksWords(offer.lacks)}. You can accept now and see to that later.`} /> : null}
        <ol className={s.steps} aria-label="What it does, step by step">
          {def.steps.map((st) => (
            <StepLine key={st.id} name={st.name} kind={STEP_INFO[st.kind].label} text={stepText(st)} />
          ))}
        </ol>
        {offer.files?.length ? <Files of={offer.id} files={offer.files} label={offer.files.length === 1 ? 'The file it brings' : `The ${offer.files.length} files it brings`} /> : null}
        {coming ? <Fact icon="clock" text={comingWords(offer.name, offer.files!)} /> : null}
      </div>
      <div className={s.answers}>
        <Ctas label={offerWords(offer)}>
          <Cta main disabled={sent || coming > 0} onTap={tap(true)}>
            Accept
          </Cta>
          <Cta disabled={sent} onTap={tap(false)}>
            Decline
          </Cta>
        </Ctas>
      </div>
    </article>
  );
}

const Fact = ({ icon, text }: { icon: IconName; text: string }) => (
  <p className={s.fact}>
    <Icon name={icon} size={14} />
    <span>{text}</span>
  </p>
);

/** The scripts and other files a whale brings: what is in each a click away, as with its steps. */
export function Files({ of, files, label }: { of: string; files: readonly WhaleOfferFile[]; label: string }) {
  return (
    <>
      <span className={s.filesHead}>{label}</span>
      <ul className={s.steps} aria-label={label} data-whale-files={of}>
        {files.map((x) => (
          <FileLine key={x.name} of={of} file={x} />
        ))}
      </ul>
    </>
  );
}

function FileLine({ of, file }: { of: string; file: WhaleOfferFile }) {
  const a = useSentinelActions();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string>();
  const look = (): void => {
    setOpen(!open);
    if (!open && text === undefined) void a.act(() => a.api.shareFileText(of, file.name)).then((got) => (got ? setText(got.text ?? 'This file isn’t text, so it can’t be shown here.') : setOpen(false)));
  };
  return (
    <li>
      <button type="button" className={s.step} aria-expanded={open} disabled={file.coming} onClick={look}>
        <span>{file.name.replace(/^work\//, '')}</span>
        <span className={s.kind}>{file.coming ? 'On its way' : formatBytes(Math.max(1024, file.size))}</span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
      </button>
      {open ? <pre className={s.code}>{text ?? 'Opening…'}</pre> : null}
    </li>
  );
}

/** One step: what it is, and all of what it would run a click away. */
export function StepLine({ name, kind, text, start = false }: { name: string; kind: string; text: string; /** Open from the start. */ start?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <li>
      <button type="button" className={s.step} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{name}</span>
        <span className={s.kind}>{kind}</span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
      </button>
      {open ? <pre className={s.code}>{text}</pre> : null}
    </li>
  );
}
