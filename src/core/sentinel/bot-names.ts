/**
 * What sentinels are called: a made-up way of being, and a name ("Combobulating Bob"). The two
 * together tell them apart at a glance, and either word finds one. Browser-safe: pure functions.
 */

/** How it goes about its day. */
export const WAYS_OF_BEING = [
  'Plumpy', 'Wobbly', 'Noodling', 'Combobulating', 'Moseying', 'Percolating', 'Puttering', 'Pondering', 'Bumbling', 'Snoozy', 'Dapper', 'Jolly',
  'Zippy', 'Giggly', 'Bubbly', 'Doodling', 'Tinkering', 'Whirring', 'Humming', 'Fizzy', 'Wiggly', 'Squishy', 'Flippy', 'Bouncy',
  'Nifty', 'Peppy', 'Perky', 'Meandering', 'Frolicking', 'Whisking', 'Simmering', 'Marinating', 'Snuggly', 'Toasty', 'Breezy', 'Bashful',
  'Chipper', 'Plucky', 'Sprightly', 'Swooshing', 'Floofy', 'Waddling', 'Bobbing', 'Dozy', 'Zigzagging', 'Schmoozing', 'Vibing', 'Twirling',
  'Tumbling', 'Paddling', 'Gurgling', 'Mulling', 'Musing', 'Nibbling', 'Puzzling', 'Skedaddling', 'Shimmying', 'Lollygagging', 'Snorkeling', 'Cartwheeling',
  'Hobnobbing', 'Swizzling', 'Boogying', 'Galumphing', 'Bamboozled', 'Spelunking', 'Jiggly', 'Zesty', 'Burbling', 'Razzled', 'Whimsical', 'Moonwalking',
] as const;

/** Easy to say, from the sea or from next door. */
export const WHALE_NAMES = [
  'Bob', 'Pearl', 'Gus', 'Kona', 'Mabel', 'Moby', 'Walter', 'Luna', 'Waffles', 'Pip', 'Doris', 'Nori', 'Hank', 'Koa', 'Pickle', 'Finn',
  'Gary', 'Juno', 'Biscuit', 'Tula', 'Fergus', 'Marlow', 'Mochi', 'Coral', 'Otto', 'Nilo', 'Olive', 'Wren', 'Dumpling', 'Opal', 'Ziggy', 'Pebble',
  'Agnes', 'Sonny', 'Noodle', 'Kelpie', 'Percy', 'Orla', 'Winnie', 'Mako', 'Rufus', 'Lumi', 'Pudding', 'Marina', 'Stanley', 'Bodhi', 'Tilly', 'Shelly',
  'Wally', 'Nixie', 'Tofu', 'Misty', 'Hugo', 'Atlas', 'Marge', 'Puffin', 'Chip', 'Ripple', 'Beans', 'Sailor', 'Dot', 'Cricket', 'Moe', 'Otis',
  'Crumpet', 'Poppy', 'Gilbert', 'Humphrey', 'Nellie', 'Willa', 'Truffle', 'Barnaby', 'Button', 'Umi', 'Maude', 'Kai', 'Nugget', 'Nalu', 'Bubbles', 'Echo',
] as const;

/** The longest one it gives itself: it fits the sidebar beside what the sentinel does. */
export const GIVEN_NAME_MAX = 18;

/** Every pair that is short enough and doesn't say the same thing twice ("Bubbly Bubbles"). */
const fits = (way: string, name: string): boolean => way.length + name.length < GIVEN_NAME_MAX && way.slice(0, 3) !== name.slice(0, 3);
export const NAMES_THERE_ARE = WAYS_OF_BEING.reduce((n, way) => n + WHALE_NAMES.filter((name) => fits(way, name)).length, 0);

/** The least used first; equals from `start` on, so they don't all land on the same one. */
function leastUsed(all: readonly string[], used: readonly string[], start: number): string[] {
  const times = new Map<string, number>();
  for (const u of used) times.set(u, (times.get(u) ?? 0) + 1);
  return all
    .map((_, i) => all[(start + i) % all.length]!)
    .map((word, i) => ({ word, i, n: times.get(word.toLowerCase()) ?? 0 }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((x) => x.word);
}

/** A name nobody in `taken` has, and as long as there are enough words, neither of its two. The same for the same `seed`. */
export function newName(seed: number, taken: readonly string[]): string {
  const had = new Set(taken.map((t) => t.toLowerCase()));
  const words = taken.flatMap((t) => t.toLowerCase().split(/\s+/));
  const names = leastUsed(WHALE_NAMES, words, seed % WHALE_NAMES.length);
  const ways = leastUsed(WAYS_OF_BEING, words, (seed >>> 9) % WAYS_OF_BEING.length);
  for (const name of names) {
    const way = ways.find((w) => fits(w, name) && !had.has(`${w} ${name}`.toLowerCase()));
    if (way) return `${way} ${name}`;
  }
  // Thousands of them: "Plumpy Bob 2".
  for (let n = 2; ; n++) if (!had.has(`${ways[0]!} ${names[0]!} ${n}`.toLowerCase())) return `${ways[0]!} ${names[0]!} ${n}`;
}

/** Whether `said` calls this name: all of it, or one of its words ("bob"). */
export const callsIt = (name: string, said: string): boolean => {
  const whole = name.toLowerCase();
  const word = said.trim().toLowerCase();
  return word !== '' && (whole === word || whole.split(/\s+/).includes(word));
};
