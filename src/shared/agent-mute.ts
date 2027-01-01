import { remindTime } from './remind.js';

// Mute on one external agent or plugin, as data: what its chats say stays quiet until then, and a
// plugin's own notifications too. The core keeps the time with the agent's grant or with the plugin
// (external/service.ts); the bar above its chats offers it and shows it.

/** Until when each muted one is quiet (ms), by its grant's id, or `plugin:<id>`. */
export type AgentMutes = Readonly<Record<string, number>>;

export const MUTE_MAX_DAYS = 7;

const MINUTE = 60_000;

/** The latest a mute made at `now` may end: seven days on, at the same clock time, up to the next minute (as a custom time rounds). */
export const latestMute = (now = Date.now()): number => Math.ceil(new Date(now).setDate(new Date(now).getDate() + MUTE_MAX_DAYS) / MINUTE) * MINUTE;

/** The times the menu offers, for a menu made at `now`. */
export const mutePresets = (now = Date.now()): ReadonlyArray<{ readonly label: string; readonly at: number }> => [
  { label: 'For 15 Minutes', at: remindTime('minutes15', now) },
  { label: 'For 1 Hour', at: remindTime('hour', now) },
  { label: 'For 3 Hours', at: remindTime('hours', now) },
  { label: 'Until Tomorrow Morning', at: remindTime('tomorrow', now) },
  { label: `For ${MUTE_MAX_DAYS} Days`, at: latestMute(now) },
];
