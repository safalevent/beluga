import { Awake } from '../companion/awake.js';
import { busyChannels, type Store } from './store.js';

/**
 * The computer doesn't fall asleep while an agent works (B2-105), unless Settings turns it off
 * (`prefs.awakeWhileWorking`, on by default). The hold is the phone's (companion/awake.ts):
 * caffeinate -i, systemd-inhibit or SetThreadExecutionState, each ending with this process, so a
 * quit or a crash lets sleep back. The display still sleeps, and so does a closed laptop lid.
 */
export function keepAwakeWhileWorking(store: Store, awake: Awake = new Awake({ why: 'An agent is working' })): () => void {
  let seen: unknown;
  let on: boolean | undefined;
  const follow = (): void => {
    const { log, prefs } = store.getState();
    if (log === seen && prefs.awakeWhileWorking === on) return;
    seen = log;
    on = prefs.awakeWhileWorking;
    awake.set('always', on !== false && busyChannels(log).size > 0);
  };
  const off = store.subscribe(follow);
  follow();
  return () => {
    off();
    awake.release();
  };
}
