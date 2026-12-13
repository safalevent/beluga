import { GRANT_INFO } from '@beluga/core/trust.js';
import type { TrustLevel } from '@beluga/shared/settings-schema.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Tip } from '../components/ui.js';
import c from './TrustChip.module.css';

type Look = { readonly icon: IconName; readonly word: string; readonly tone: 'ok' | 'accent' | 'muted' | 'warn' };

/** A friend's trust in you as a chip: an icon and a word. What it lets your Claude do is in its tooltip. */
const LOOKS: Readonly<Record<TrustLevel, Look>> = {
  full: { icon: 'key', word: 'Full trust', tone: 'ok' },
  trusted: { icon: 'check', word: 'Trusted', tone: 'accent' },
  ask: { icon: 'hand', word: 'Asks first', tone: 'muted' },
  blocked: { icon: 'stopSign', word: 'Blocked', tone: 'warn' },
};
const UNKNOWN: Look = { icon: 'clock', word: 'Not known yet', tone: 'muted' };

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** How much `name` trusts you. Undefined `level`: their Beluga hasn't said yet. */
export function TrustChip({ level, name }: { level: TrustLevel | undefined; name: string }) {
  const look = (level && LOOKS[level]) || UNKNOWN;
  const tip = level ? `${name} → you: ${sentence(GRANT_INFO[level].detail)}` : `${name}’s Beluga says it the next time you’re both online`;
  return (
    <Tip label={tip}>
      <span className={`${c.chip} ${c[look.tone]}`} aria-label={`${name}’s trust in you: ${look.word}`}>
        <Icon name={look.icon} size={11} />
        {look.word}
      </span>
    </Tip>
  );
}
