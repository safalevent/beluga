import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useState } from 'react';
import { CREATURE_TINTS, SPECIES, SPECIES_LABEL, SPECIES_TINT, WEARS, WEARS_LABEL } from '@beluga/shared/creature.js';
import { BOT_NAME_MAX, newBot } from '@beluga/core/sentinel/bot.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { MANNERS } from '@beluga/core/sentinel/personality.js';
import { Button, IconButton, Segmented } from '../../components/ui.js';
import { useDark } from '../../lib/use-dark.js';
import { useNameDraft } from '../use-draft.js';
import { Creature, coatStyle, swatchOf } from './Creature.js';
import { HowITalk } from './HowITalk.js';
import s from './bot.module.css';

type Part = 'animal' | 'wears' | 'personality';
const PARTS: ReadonlyArray<{ readonly value: Part; readonly label: string }> = [
  { value: 'animal', label: 'Animal' },
  { value: 'wears', label: 'Wears' },
  { value: 'personality', label: 'Personality' },
];
const other = <T,>(all: readonly T[], now: T): T => {
  const rest = all.filter((x) => x !== now);
  return rest[Math.floor(Math.random() * rest.length)]!;
};
/** Another look altogether, and another way to be; something on every third time, so most stay as they are. */
export const surprise = (now: Pick<Bot, 'species' | 'tint'>): Pick<Bot, 'species' | 'tint' | 'wears' | 'manner'> => ({ manner: other(MANNERS, 'friendly'), species: other(SPECIES, now.species), tint: other(CREATURE_TINTS, now.tint), wears: Math.random() < 0.34 ? other(WEARS, 'nothing') : 'nothing' });
const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
/** Someone at random, whom nobody here is called like. */
export const roll = (others: readonly Bot[]): Bot => newBot(`new-${Math.random().toString(36).slice(2, 12)}`, others);

export interface LookPickerProps {
  readonly bot: Bot;
  /** The others here: a new name is none of theirs. */
  readonly others: readonly Bot[];
  readonly onChange: (patch: Partial<Bot>) => void;
  readonly disabled?: boolean;
  readonly align?: 'start' | 'center';
  readonly children: ReactNode;
}

/** Who a sentinel is to you: its name, which animal, its colour, what it has on, and how it is with you. An animal comes in its own colour, and takes any other. Each choice shows at once. */
export function LookPicker({ bot: me, others, onChange, disabled, align = 'start', children }: LookPickerProps) {
  const dark = useDark();
  const [part, setPart] = useState<Part>('animal');
  const name = useNameDraft(me.name, (said) => onChange({ name: said }));
  if (disabled) return <>{children}</>;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.look} side="bottom" align={align} sideOffset={8} collisionPadding={12} style={coatStyle(me.tint, dark)} aria-label={`Who ${me.name} is`} onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className={s.lookName}>
            <input
              value={name.text}
              maxLength={BOT_NAME_MAX}
              aria-label="What you call it"
              spellCheck={false}
              onChange={(e) => name.change(e.target.value)}
              onBlur={name.flush}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
            <IconButton size="small" icon="refresh" label="Another Name" onClick={() => onChange({ name: roll([...others, me]).name })} />
          </div>
          <div className={s.lookHead}>
            <Segmented<Part> label="What to change" value={part} options={PARTS} onChange={setPart} />
            <Button size="small" variant="quiet" icon="sparkles" onClick={() => onChange(surprise(me))}>
              Surprise Me
            </Button>
          </div>
          {part === 'personality' ? <HowITalk bot={me} compact onPick={(manner) => onChange({ manner })} /> : null}
          <div className={s.lookSpecies} hidden={part === 'personality'} role="radiogroup" aria-label={part === 'animal' ? 'Animal' : 'What it wears'}>
            {part === 'animal'
              ? SPECIES.map((species) => (
                  <button key={species} type="button" role="radio" aria-checked={me.species === species} aria-label={SPECIES_LABEL[species]} title={SPECIES_LABEL[species]} className={s.lookOne} onClick={() => onChange({ species, tint: SPECIES_TINT[species] })}>
                    {/* Each in its own colour, the chosen one in yours. */}
                    <Creature bot={{ species, tint: me.species === species ? me.tint : SPECIES_TINT[species] }} size={70} still />
                  </button>
                ))
              : WEARS.map((wears) => (
                  <button key={wears} type="button" role="radio" aria-checked={(me.wears ?? 'nothing') === wears} aria-label={WEARS_LABEL[wears]} title={WEARS_LABEL[wears]} className={s.lookOne} onClick={() => onChange({ wears })}>
                    <Creature bot={{ species: me.species, tint: me.tint, wears }} size={70} still />
                  </button>
                ))}
          </div>
          <div className={s.lookTints} hidden={part === 'personality'} role="radiogroup" aria-label="Colour">
            {CREATURE_TINTS.map((tint) => (
              <button key={tint} type="button" role="radio" aria-checked={me.tint === tint} aria-label={tint} title={title(tint)} className={s.lookTint} style={swatchOf(tint, dark)} onClick={() => onChange({ tint })} />
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
