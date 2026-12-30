import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { BOT_NAME_MAX, botOf } from '@beluga/core/sentinel/bot.js';
import { PERSONALITY, mannerOf } from '@beluga/core/sentinel/personality.js';
import { CREATURE_TINTS, SPECIES, SPECIES_LABEL, SPECIES_TINT, WEARS, WEARS_LABEL, wearsFor } from '@beluga/shared/creature.js';
import { type IdeaNeeds, ideasAt, ideasFor } from '@beluga/shared/whale-ideas.js';
import { RunsOnRow } from '../../chat/RunsOn.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Tip } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { useDark } from '../../lib/use-dark.js';
import { Creature, coatStyle, swatchOf } from './Creature.js';
import { Arrival, Bowl, Sea } from './Fall.js';
import { HowITalk } from './HowITalk.js';
import { heard, namedProject } from './heard.js';
import { PodOffers } from '../ends/Offers.js';
import { roll, surprise } from './LookPicker.js';
import { useMakeOne } from './make-one.js';
import s from './new.module.css';

const LOOK = 'sentinel-new-look';
/** When somebody who leaves is out of sight (leap.module.css). */
const UNDER_MS = 440;
/** When the first one is down: it flaps until then. */
const DOWN_MS = 1_060;
/** The one after or before it, round and round. */
const beside = <T,>(all: readonly T[], now: T, by: 1 | -1): T => all[(all.indexOf(now) + by + all.length) % all.length]!;
const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Where a new one starts, the first and every next: it is there, in its water, and says hello as it
 * talks. You answer. That is all it takes: what you say is the first thing in its chat, and it builds
 * itself there. Its name, animal, colour, what it wears and its personality can be changed on the
 * way, each with a click, and none has to be. Under them, what others have theirs do.
 */
export function NewOne({ projectId, first, children }: { projectId?: string | undefined; /** Nobody is here yet: it says what they are. */ first?: boolean; children?: ReactNode }) {
  const make = useMakeOne();
  const items = useApp((st) => st.sentinel.items);
  const all = useApp((st) => st.projects);
  const projects = useMemo(() => all.filter((p) => p.root && !p.error), [all]);
  // What is known of what you have, for the ideas that fit it.
  const stripe = useApp((st) => Object.keys(st.earnings).length > 0);
  const github = projects.some((p) => p.github);
  const ideas = useMemo(() => ideasFor(new Set<IdeaNeeds>([...(github ? (['github'] as const) : []), ...(stripe ? (['stripe'] as const) : [])])), [github, stripe]);
  const [ideasTurn, setIdeasTurn] = useState(0);
  const others = useMemo(() => items.map(botOf), [items]);
  const dark = useDark();
  const [who, setWho] = useState(() => roll(others));
  // Counts who came down: a look you pick changes in place, somebody else drops in when this one is under.
  const [turn, setTurn] = useState(0);
  const [going, setGoing] = useState(false);
  const [words, setWords] = useState('');
  const [shown, setShown] = useState<string>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const got = heard(words);
  // The project is in your words, or the one you came from; nobody is asked for it.
  const project = namedProject(words, projects) ?? projects.find((p) => p.id === projectId);
  const manner = PERSONALITY[mannerOf(who)];
  // It puts on what suits the job you point at or write, until you choose for it.
  const wears = who.wears ?? wearsFor(shown ?? words) ?? 'nothing';
  const me = { ...who, wears };
  useEffect(() => box.current?.focus(), []);
  const [down, setDown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDown(true), DOWN_MS);
    return () => clearTimeout(t);
  }, []);

  const change = (patch: Partial<typeof who>): void => setWho((was) => ({ ...was, ...patch }));
  /** Somebody else altogether: this one goes under, the next falls in. */
  const another = (): void => {
    box.current?.focus();
    if (!going) setGoing(true);
  };
  useEffect(() => {
    if (!going) return;
    const t = setTimeout(() => {
      setWho((was) => ({ ...roll([...others, was]), ...surprise(was) }));
      setTurn((n) => n + 1);
      setGoing(false);
    }, UNDER_MS);
    return () => clearTimeout(t);
  }, [going]);
  const say = (text: string): void => {
    setWords(text);
    setShown(undefined);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(text.length, text.length);
    });
  };
  const send = (): void => {
    if (!words.trim() || busy) return;
    setBusy(true);
    void make({ words, projectId: project?.id, bot: me }).finally(() => setBusy(false));
  };
  return (
    <div className={s.page} style={coatStyle(who.tint, dark)} data-testid={first ? 'sentinel-first' : 'sentinel-new'}>
      <section className={s.sea} aria-label="Who it is" data-perk>
        <Sea>
          <div className={s.scene}>
            <span className={s.beside}>
              <Bowl size={92} />
            </span>
            <div className={s.guest}>
              <Tip label="Another animal" side="left">
                <button type="button" className={s.turn} aria-label="The animal before" onClick={() => change(((species) => ({ species, tint: SPECIES_TINT[species] }))(beside(SPECIES, who.species, -1)))}>
                  <Icon name="back" size={16} />
                </button>
              </Tip>
              <span className={s.swims}>
                <Arrival key={turn} again={turn > 0} leaving={busy || going}>
                  <Creature bot={me} mood={!down ? 'working' : words.trim() || shown ? 'happy' : 'idle'} size={236} label={SPECIES_LABEL[who.species]} />
                </Arrival>
              </span>
              <Tip label="Another animal" side="right">
                <button type="button" className={s.turn} aria-label="The next animal" onClick={() => change(((species) => ({ species, tint: SPECIES_TINT[species] }))(beside(SPECIES, who.species, 1)))}>
                  <Icon name="chevronRight" size={16} />
                </button>
              </Tip>
            </div>
            <div className={s.says}>
              <p className={s.hello}>
                Hi, I’m <Named name={who.name} onChange={(name) => change({ name })} />.
                {first ? <span> I’m a small helper that works while you don’t.</span> : null}
              </p>
              <p className={s.asks}>What can I do for you?</p>
              <p key={who.manner} className={s.manner}>
                {manner.me}
              </p>
            </div>
          </div>
        </Sea>
      </section>
      <div className={s.looks} role="group" aria-label="Its look">
        <span className={s.tints} role="radiogroup" aria-label="Colour">
          {CREATURE_TINTS.map((tint) => (
            <button key={tint} type="button" role="radio" aria-checked={who.tint === tint} aria-label={tint} title={title(tint)} className={s.tint} style={swatchOf(tint, dark)} onClick={() => change({ tint })} />
          ))}
        </span>
        <button type="button" className={s.pill} title="What it wears" onClick={() => change({ wears: beside(WEARS, wears, 1) })}>
          <b>Wears</b>
          {WEARS_LABEL[wears]}
        </button>
        <Popover.Root>
          <Popover.Trigger asChild>
            <button type="button" className={s.pill}>
              <b>Personality</b>
              {manner.label}
              <Icon name="chevronDown" size={9} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={s.manners} data-look={LOOK} side="bottom" sideOffset={8} collisionPadding={12} style={coatStyle(who.tint, dark)} aria-label="Its personality" onOpenAutoFocus={(e) => e.preventDefault()}>
              <HowITalk bot={me} compact onPick={(m) => change({ manner: m })} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <button type="button" className={s.pill} data-lead="" onClick={another}>
          <Icon name="refresh" size={13} />
          Someone Else
        </button>
      </div>
      <div className={s.talk}>
        <div className={s.box}>
          <textarea
            ref={box}
            className={s.words}
            value={words}
            rows={2}
            maxLength={8000}
            placeholder={shown ?? `Tell ${who.name} what to do, in your own words…`}
            data-shown={shown !== undefined || undefined}
            aria-label="What should a new whale do?"
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className={s.foot}>
            <p className={s.heard} role="status">
              {got ? (
                <span>
                  <Icon name={got.by === 'time' ? 'clock' : 'bolt'} size={12} />
                  {got.words}
                </span>
              ) : null}
              {project ? (
                <span>
                  <ProjectIcon id={project.id} name={project.name} size={14} />
                  in {project.name}
                </span>
              ) : null}
              <span data-quiet="">{words.trim() && !got ? `${who.name} asks you when, if your words don’t say` : 'Nothing runs until you turn it on'}</span>
            </p>
            {/* Only with more than one place to live. */}
            <RunsOnRow {...(project ? { project: project.id } : {})} className={s.runsOn!} />
            <button type="button" className={s.send} aria-label="Send" disabled={!words.trim() || busy} onClick={send}>
              <Icon name="send" size={16} />
            </button>
          </div>
        </div>
        <PodOffers />
        <h2 className={s.ideasTitle}>Whales people have</h2>
        <div className={s.ideas} role="group" aria-label="Ideas" onMouseLeave={() => setShown(undefined)}>
          {ideasAt(ideas, ideasTurn).map((x) => (
            <button key={x.id} type="button" className={s.idea} title={x.say} onMouseEnter={() => words || setShown(x.say)} onFocus={() => words || setShown(x.say)} onBlur={() => setShown(undefined)} onClick={() => say(x.say)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className={s.more}>
          <button type="button" className={s.link} onClick={() => (setShown(undefined), setIdeasTurn((t) => t + 1))}>
            <Icon name="refresh" size={11} />
            More ideas
          </button>
          {children}
          <button type="button" className={s.link} onClick={() => openSheet({ kind: 'bring_whale' })}>
            Bring one from another app…
          </button>
        </div>
      </div>
    </div>
  );
}

/** Its name, in the middle of what it says: click it to call it something else. */
function Named({ name, onChange }: { name: string; onChange: (name: string) => void }) {
  const [text, setText] = useState(name);
  useEffect(() => setText(name), [name]);
  const keep = (): void => (text.trim() ? onChange(text.trim()) : setText(name));
  return (
    <input
      className={s.name}
      value={text}
      size={Math.max(3, text.length)}
      maxLength={BOT_NAME_MAX}
      aria-label="What you call it"
      title="Click to call it something else"
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={keep}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
