import { HOME_PATH } from '@beluga/core/sentinel/cover.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { Button } from '../components/ui.js';
import { thisComputer } from '../lib/os-words.js';
import { useSentinelActions } from './use-sentinel.js';

/** What its agent is asked to do: its own folder goes to every computer of yours, and to a factory (docs/sentinel.md, Its own folder). */
const ASK = [
  'Make yourself able to run on every computer of mine, not only on this one.',
  'Copy the scripts and the data your steps use from outside your own folder into work/ in your folder, and change your steps to use them there with $WHALE_FILES.',
  'Leave the old files where they are. Check that a script finds its other files in the new place.',
  'Never copy a key, a token or a sign-in file: tell me which variable to add for each, and read it from there.',
  'If your job is about this computer alone, change nothing and say so. At the end tell me in one or two sentences what changed.',
].join('\n');

/** Whether its steps use files of this computer, outside its own folder. */
export const usesFilesHere = (item: Pick<Sentinel, 'steps'>): boolean => HOME_PATH.test(JSON.stringify(item.steps));

/** For one that can run on one computer only because its scripts lie there: its agent brings them into its own folder. */
export function Portable({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  if (!usesFilesHere(item) || item.from || item.friend) return null;
  return (
    <Button size="small" title={`Its scripts are on ${thisComputer()} only. Its agent moves a copy into its own folder, which goes to all your computers`} onClick={() => void a.act(() => a.api.ask(item.id, ASK), 'It is on it. Look in its chat')}>
      Bring Its Files Along
    </Button>
  );
}
