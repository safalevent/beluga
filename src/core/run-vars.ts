// The variables of a run that is still open, when you change them meanwhile (BLG-1737): a run's
// environment is fixed as its process starts, so a key you add, rename or give a new value reaches
// it as a change. Plain data; the notes hold names, never a value.

type Vars = Readonly<Record<string, string>>;

/** What a run's commands need set and unset, over the environment the run started with. */
export interface VarsChange {
  readonly set: Vars;
  readonly unset: readonly string[];
}

/**
 * From the variables a run started with (`was`) to those now. `fixed`: names left alone (PATH, the
 * run's own). A name that went gets the daemon's own value back, if it has one; one that was
 * renamed keeps working under its old name, as the conversation still says it.
 */
export function varsChange(was: Vars, now: Vars, fixed: ReadonlySet<string>, daemon: Readonly<Record<string, string | undefined>> = process.env): VarsChange {
  const set = Object.fromEntries(Object.entries(now).filter(([name, value]) => !fixed.has(name) && was[name] !== value));
  const values = new Set(Object.values(set));
  const gone = Object.keys(was).filter((name) => !fixed.has(name) && now[name] === undefined && !values.has(was[name]!));
  const back = Object.fromEntries(gone.flatMap((name) => (daemon[name] === undefined ? [] : [[name, daemon[name]!]])));
  return { set: { ...back, ...set }, unset: gone.filter((name) => back[name] === undefined) };
}

export const sameVars = (a: Vars, b: Vars): boolean => {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
};

/** What an agent is told, by name, when this chat's own keys changed since its last message. */
export function keysChangedNote(was: Vars, now: Vars): string | undefined {
  const added = Object.keys(now).filter((name) => was[name] === undefined);
  const gone = Object.keys(was).filter((name) => now[name] === undefined);
  const renamed = gone.flatMap((from) => {
    const to = added.find((name) => now[name] === was[from]);
    return to ? [{ from, to }] : [];
  });
  const lines = [
    ...renamed.map(({ from, to }) => `$${from} is now named $${to}`),
    ...added.filter((name) => !renamed.some((r) => r.to === name)).map((name) => `$${name} was added`),
    ...Object.keys(now).filter((name) => was[name] !== undefined && was[name] !== now[name]).map((name) => `$${name} has a new value`),
    ...gone.filter((name) => !renamed.some((r) => r.from === name)).map((name) => `$${name} was removed`),
  ];
  if (!lines.length) return undefined;
  return `[Beluga: an automatic notice. The variables kept for this chat changed: ${lines.join('; ')}. They are in the environment of every command you run from now on, under these names.]`;
}
