import type { SentinelSummary } from '../protocol';

/** Who each one is (the computer picks them: src/core/sentinel/bot.ts). */
const FACES: ReadonlyArray<readonly [name: string, species: string, tint: string, wears?: string]> = [
  ['Juno', 'narwhal', 'lilac', 'glasses'],
  ['Pebble', 'sperm', 'sand', 'hardhat'],
  ['Baffin', 'beluga', 'sage'],
  ['Dune', 'orca', 'coal', 'headphones'],
  ['Bay', 'blue', 'navy'],
  ['Barnaby', 'bottlenose', 'lagoon', 'propeller'],
  ['Wren', 'grey', 'moss'],
  ['Isla', 'river', 'rose', 'captain'],
];
type Faced = { readonly summary: { readonly paused: boolean; readonly pausedWhy?: string | undefined }; readonly runs: readonly { readonly state: string }[] };
export const faceOf = <S extends Faced>(s: S, all: readonly S[]): NonNullable<SentinelSummary['bot']> => {
  const [name, species, tint, wears] = FACES[all.indexOf(s) % FACES.length]!;
  const state = s.runs[0]?.state;
  return { name, species, tint, ...(wears ? { wears } : {}), mood: state === 'needs-you' ? 'asking' : state === 'running' ? 'working' : s.summary.pausedWhy ? 'sorry' : s.summary.paused ? 'asleep' : 'idle' };
};
