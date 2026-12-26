import { getPrefs, setPrefs } from './prefs.js';
import { getBindings } from './shortcuts.js';
import { chordOfAccel, clashesWith, shortcutDef, type ShortcutOverrides, TALK_ID, unassign } from './shortcuts-model.js';

/**
 * Who has a key already, for a shortcut that works in the whole computer (talking, and your own talk
 * shortcuts): each of Beluga's shortcuts, and each of those. Two can't have the same one.
 */

export interface KeyOwner {
  readonly id: string;
  readonly label: string;
}
/** One of your own talk shortcuts, among the others. */
export const actionKeyId = (id: string): string => `voice-action:${id}`;

/** Who else has this chord. `id`: who asks. */
export function ownersOf(id: string, chord: string): readonly KeyOwner[] {
  const bindings = getBindings();
  // The talk shortcut works everywhere, so what clashes with it clashes with one of yours too.
  const beluga = [...clashesWith(bindings, TALK_ID, chord), ...(id !== TALK_ID && bindings[TALK_ID]?.includes(chord) ? [TALK_ID] : [])];
  const mine = getPrefs().voiceActions.filter((a) => actionKeyId(a.id) !== id && a.shortcut && chordOfAccel(a.shortcut) === chord);
  return [...beluga.map((o) => ({ id: o, label: shortcutDef(o)?.label ?? o })), ...mine.map((a) => ({ id: actionKeyId(a.id), label: a.name }))];
}

/** Take the chord from whoever has it. */
export function takeFrom(owners: readonly KeyOwner[], chord: string): void {
  const p = getPrefs();
  const ids = new Set(owners.map((o) => o.id));
  const bindings = getBindings();
  const shortcuts = owners
    .filter((o) => shortcutDef(o.id) && o.id !== TALK_ID)
    .reduce<ShortcutOverrides>((sofar, o) => unassign(sofar, bindings, o.id, (bindings[o.id] ?? []).indexOf(chord)), p.shortcuts);
  setPrefs({
    shortcuts,
    ...(ids.has(TALK_ID) ? { voiceShortcut: '' } : {}),
    voiceActions: p.voiceActions.map((a) => (ids.has(actionKeyId(a.id)) ? { ...a, shortcut: '' } : a)),
  });
}
