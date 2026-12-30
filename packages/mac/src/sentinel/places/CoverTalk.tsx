import { useState } from 'react';
import type { TalkView } from '@beluga/core/sentinel/cover.js';
import { OUTSIDE_NAMES } from '@beluga/shared/outside.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';

/**
 * The one switch for the factory that covers (docs/factory.md, They answer from there too): it posts and
 * answers where your whales are let while your computers are off. Beside that factory in the list, and as
 * a quiet line on a whale's page. Nothing where no whale is anywhere outside Beluga.
 */
export function CoverTalk({ className, its }: { readonly className: string; /** On a whale's page. */ readonly its?: true }) {
  const cover = useApp((st) => st.sentinel.cover);
  const a = useSentinelActions();
  /** As you just set it, until the factory answered. */
  const [mine, setMine] = useState<boolean>();
  const talk = cover?.talk;
  if (!cover || !talk) return null;
  const on = mine ?? talk.on;
  const set = (v: boolean): void => {
    setMine(v);
    void a.act(() => a.api.setCoverTalk(v)).finally(() => setMine(undefined));
  };
  const label = its ? 'Answer when your computers are off' : 'Answer when my computers are off';
  return (
    <label className={className} data-cover-talk={on ? 'on' : 'off'}>
      <span>
        {label}
        <small>
          {says(cover.factory, talk, on, its === true)}
        </small>
      </span>
      <Switch on={on} onChange={set} label={label} />
    </label>
  );
}

const list = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? 'your apps') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

function says(factory: string, talk: TalkView, on: boolean, its: boolean): string {
  if (on && talk.why) return `${talk.why}.`;
  if (!on && talk.ending) return `${factory} hasn’t said yet that the keys are gone from there. It does when it is on.`;
  const names = (apps: TalkView['apps']): string => list(apps.map((x) => OUTSIDE_NAMES[x]));
  const does = `${its ? 'All your whales' : 'They'} then reply in ${names(talk.apps)} from ${factory}.`;
  // For GitHub nothing is given: it answers with your own sign-in there.
  const given = talk.apps.filter((x) => x !== 'github');
  const keys = given.length ? `It keeps your ${names(given)} ${given.length === 1 ? 'key' : 'keys'} for that, and its admins could read ${given.length === 1 ? 'it' : 'them'}.` : 'It uses your own GitHub sign-in there, and its admins could read it.';
  return on && talk.github ? `${does} GitHub waits until you sign in to it there yourself.${given.length ? ` ${keys}` : ''}` : `${does} ${keys}`;
}
