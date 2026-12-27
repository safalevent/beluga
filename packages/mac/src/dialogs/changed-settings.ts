import type { Settings } from '../../../../src/shared/settings-schema.js';
import type { UiPrefs } from '../lib/prefs.js';
import { DONE_BUTTON_CHOICES, SHIP_BUTTON_CHOICES } from '../lib/ship-button.js';

/**
 * Settings Beluga decides by itself now, so no pane asks about them. What you chose before still
 * counts: a value that isn't Beluga's own shows in Settings › Advanced › Changed by you, with one
 * button that goes back to it. The saved fields and the API stay as they were.
 */

type Daemon = Pick<Settings, 'contextMeter' | 'scratchFolder' | 'notify' | 'branchPins'>;
type Local = Pick<UiPrefs, 'scratchTab' | 'splitHeader'>;

export interface ChangedSetting {
  readonly label: string;
  /** What you chose, in a few words. */
  readonly now: string;
  /** What Beluga does by itself: saved to the daemon's settings, or this window's. */
  readonly daemon?: Partial<Daemon>;
  readonly local?: Partial<Local>;
}

/** The settings of yours that differ from what Beluga does by itself. */
export function changedSettings(d: Daemon, l: Local): ChangedSetting[] {
  const pins = d.branchPins ?? {};
  const ship = SHIP_BUTTON_CHOICES.find((c) => c.value === pins.unshipped && c.value !== 'pr');
  const done = DONE_BUTTON_CHOICES.find((c) => c.value === pins.merged && c.value !== 'archive');
  const all: ReadonlyArray<ChangedSetting | false | undefined> = [
    !d.contextMeter && { label: 'Context meter', now: 'Hidden', daemon: { contextMeter: true } },
    !d.scratchFolder && { label: 'Scratch folder for your agent', now: 'Off', daemon: { scratchFolder: true } },
    !l.scratchTab && { label: 'Scratch tab', now: 'Hidden', local: { scratchTab: true } },
    d.notify.muteLater === false && { label: 'Mute chats in Later', now: 'Off', daemon: { notify: { ...d.notify, muteLater: true } } },
    ship && { label: 'Main button', now: ship.label, daemon: { branchPins: without(pins, ['unshipped', 'uncommitted']) } },
    done && { label: 'Button after merging', now: done.label, daemon: { branchPins: without(pins, ['merged', 'closed']) } },
    l.splitHeader === 'roomy' && { label: 'Headers of chats side by side', now: 'Roomy', local: { splitHeader: 'compact' } },
  ];
  return all.filter((c): c is ChangedSetting => Boolean(c));
}

const without = (pins: Readonly<Record<string, string>>, keys: readonly string[]): Record<string, string> => Object.fromEntries(Object.entries(pins).filter(([k]) => !keys.includes(k)));
