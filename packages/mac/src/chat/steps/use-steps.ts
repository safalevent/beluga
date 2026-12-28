import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StepRecord, StepSummary } from '@beluga/shared/steps.js';
import type { LogItem } from '@beluga/core/store.js';
import { useApi, useScopedKey } from '../../lib/beluga.js';
import { useOwnerReadWhy } from '../../factory/item/use-factory-item.js';
import { useWindowActive } from '../../lib/window-active.js';
import { beat, usePowerSaving } from '../../lib/power.js';

interface Loaded {
  readonly key: string;
  readonly version?: number | undefined;
  readonly steps?: readonly StepSummary[];
  readonly missing: boolean;
}

/** Cards seen lately, as last read: a card drawn anew (a turn split in two, BLG-22) starts with its steps, not without them. */
const seen = new Map<string, Loaded>();
const SEEN_MAX = 200;
function remember(loaded: Loaded): void {
  seen.delete(loaded.key);
  seen.set(loaded.key, loaded);
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
}

/**
 * A Claude card's steps in detail (`agent.steps`): fetched when the card shows, then every
 * second while Claude works and you're looking at Beluga (only what changed comes back), right
 * away when you look back, and once more when it ends.
 * `undefined` steps: not loaded yet, or this computer has no details (someone else's Claude).
 */
export function useAgentSteps(channel: string, itemId: string, running: boolean, change: string, wanted = true): { steps: readonly StepSummary[] | undefined; missing: boolean } {
  const api = useApi();
  // Another member's chat on a factory: its steps aren't yours to read, so they're never asked for.
  const enabled = !useOwnerReadWhy('agent.steps', channel) && wanted;
  // A card's steps as its computer has them (BLG-784).
  const key = useScopedKey(`${channel}/${itemId}`);
  const [state, setState] = useState<Loaded>(() => seen.get(key) ?? { key: '', missing: false });
  const version = useRef<number | undefined>(seen.get(key)?.version);
  const busy = useRef(false);
  const again = useRef(false);
  const looking = useWindowActive();

  const load = useCallback(async (): Promise<void> => {
    if (!enabled) return;
    // One at a time; a change while one is out asks once more after it.
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const page = await api.agent.steps(channel, itemId, version.current);
      if (page.unchanged) return;
      version.current = page.version;
      const loaded: Loaded = { key, version: page.version, missing: Boolean(page.missing), ...(page.missing ? {} : { steps: page.steps }) };
      remember(loaded);
      setState(loaded);
    } catch {
      // The daemon went away for a moment: the next tick tries again.
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void load();
      }
    }
  }, [api, channel, itemId, key, enabled]);

  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    const known = seen.get(key);
    version.current = known?.version;
    setState(known ?? { key, missing: false });
  }, [key]);

  // When the card changes (a new step line, a status), when Claude stops, and when you look back.
  useEffect(() => {
    if (looking) void load();
  }, [load, change, running, looking]);

  const every = beat(1000, usePowerSaving());
  useEffect(() => {
    if (!running || !enabled || !looking) return;
    const t = setInterval(() => void load(), every);
    return () => clearInterval(t);
  }, [load, running, enabled, looking, every]);

  return state.key === key ? { steps: state.steps, missing: state.missing } : { steps: undefined, missing: false };
}

const NO_RUNS: ReadonlyMap<string, readonly StepSummary[]> = new Map();

/**
 * The steps of a joined turn's runs before its last (shared/joined-turns.ts), by run: they have
 * ended, so each is read once (what the card already showed of a run is there from the start).
 */
export function useEarlierSteps(channel: string, runs: readonly Pick<Extract<LogItem, { type: 'agent' }>, 'id'>[], wanted: boolean): ReadonlyMap<string, readonly StepSummary[]> {
  const api = useApi();
  const enabled = !useOwnerReadWhy('agent.steps', channel) && wanted;
  const scope = useScopedKey(channel);
  const ids = runs.slice(0, -1).map((r) => r.id).join(' ');
  const [read, setRead] = useState<{ readonly key: string; readonly steps: ReadonlyMap<string, readonly StepSummary[]> }>({ key: '', steps: NO_RUNS });
  const key = `${scope} ${ids}`;
  useEffect(() => {
    if (!enabled || !ids) return;
    let alive = true;
    void Promise.all(
      ids.split(' ').map(async (id) => {
        const page = await api.agent.steps(channel, id).catch(() => undefined);
        return [id, page && !page.missing ? page.steps : (seen.get(`${scope}/${id}`)?.steps ?? [])] as const;
      }),
    ).then((pages) => alive && setRead({ key, steps: new Map(pages) }));
    return () => {
      alive = false;
    };
  }, [api, channel, scope, ids, key, enabled]);
  return useMemo(() => {
    if (!ids) return NO_RUNS;
    if (read.key === key) return read.steps;
    return new Map(ids.split(' ').flatMap((id) => { const known = seen.get(`${scope}/${id}`)?.steps; return known ? [[id, known] as const] : []; }));
  }, [ids, key, read, scope]);
}

/**
 * One step's details, fetched when it's opened (and again while it's still running, so its
 * output shows when it arrives). `load` reads it from wherever the step lives.
 */
export function useStepDetail(load: () => Promise<StepRecord | undefined>, open: boolean, change: string): { record?: StepRecord; loading: boolean; gone: boolean } {
  const [state, setState] = useState<{ record?: StepRecord; loading: boolean; gone: boolean }>({ loading: false, gone: false });
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setState((prev) => ({ ...prev, loading: !prev.record }));
    loader
      .current()
      .then((record) => alive && setState(record ? { record, loading: false, gone: false } : { loading: false, gone: true }))
      .catch(() => alive && setState((prev) => ({ ...prev, loading: false, gone: !prev.record })));
    return () => {
      alive = false;
    };
  }, [open, change]);
  return state;
}
