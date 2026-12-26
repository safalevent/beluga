import { isLive, type Sentinel } from '@beluga/core/sentinel/model.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import { moveSentinel } from '@beluga/machines/move-sentinel.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { type MoveTarget, openMoved, projectHere, useMoveTargets } from '../machines/move-targets.js';
import { factoryOf } from '../machines/move-targets-model.js';
import { useFactories } from '../factory/join/factories.js';
import { thisComputer } from '../lib/os-words.js';
import { placeMark } from '../machines/MachineMark.js';
import type { MachineView } from '@beluga/machines/machines.js';

/**
 * Move To ▸ in a sentinel's ••• (BLG-807): your other computers (This Mac from a computer's page),
 * so an always-on one can watch for you. Its steps, runs, kept numbers and tiles go along; it lands
 * paused, its sources checked there, and is on there only if it was on and nothing it uses is
 * missing there (the toast says what waits for you). Pause and Move To while it runs.
 */
export function useSentinelMoveTo(item: Sentinel): ActionItem | undefined {
  const moves = useSentinelMoves(item);
  if (!moves) return undefined;
  const { running, homes, elsewhere } = moves;
  if (elsewhere) {
    const here = homes.find((h) => !h.now)!;
    return { label: running ? 'Pause and Bring It Here' : 'Bring It Here', icon: 'laptop', hint: `It runs on ${thisComputer()} from then on, only while that’s awake`, separate: true, onSelect: () => here.go?.() };
  }
  const targets = homes.filter((h) => h.go);
  return {
    label: running ? 'Pause and Move To' : 'Move To',
    hint: running ? 'Its run ends first' : 'Its runs, numbers and tiles go with it',
    separate: true,
    disabled: !targets.length,
    submenu: targets.map((h) => ({ label: h.name, mark: placeMark(h.machine), onSelect: () => h.go!() })),
    onSelect: () => undefined,
  };
}

/** A place it can live: this computer, another of yours, or a factory. */
export interface SentinelHome {
  readonly id: string;
  readonly name: string;
  readonly kind: 'here' | 'computer' | 'factory';
  /** The computer (none: this one). */
  readonly machine?: MachineView | undefined;
  /** It lives there. */
  readonly now: boolean;
  /** Why it can't go there now. */
  readonly off?: string;
  /** Goes to live there (none: it does, or it can't). */
  readonly go?: () => void;
}

/** Everywhere it can live, where it does first, and how it goes. None: there is only this computer, or it isn't yours to move. */
export function useSentinelMoves(item: Sentinel): { readonly homes: readonly SentinelHome[]; readonly running: boolean; /** It lives on a factory, seen from here. */ readonly elsewhere: boolean } | undefined {
  const { home } = useBeluga();
  const where = useMoveTargets();
  const running = useApp((st) => st.sentinel.runs.some((r) => r.sentinelId === item.id && isLive(r.state)));
  const factories = useFactories();
  if (where.none) return undefined;
  // On a factory: only its owner's computer takes it back. The move runs from the factory, through your link to it.
  const back = item.from?.mine ? where.targets.find((t) => factoryOf(t, factories)?.id === item.from!.factory) : undefined;
  if (item.from && !back) return undefined;
  // Others could change it: its owner locks it and takes it to their accounts first (its page says so).
  if (item.team) return undefined;

  const go = async (target: MoveTarget, pause: boolean): Promise<void> => {
    toast(home, `Moving “${item.name}” to ${target.place.name}…`, 'info');
    try {
      const there = back && (await where.clientFor(back));
      const to = there ? home : await where.clientFor(target);
      const factory = there ? undefined : factoryOf(target, factories);
      const moved = await moveSentinel({
        from: there ?? where.fromClient,
        to,
        sentinelId: item.id,
        fromPlace: back ? back.place : where.from,
        toPlace: target.place,
        projectThere: (project) => (there ? projectHere(home, project) : where.projectOn(target, to, project, () => undefined)),
        pause,
        ...(factory?.sentinels ? { toFactory: true } : {}),
      });
      const said = moved.notes.length ? moved.notes.join('. ') : `Moved to ${target.place.name}${moved.on ? ': it’s on there' : ', paused as it was'}`;
      toast(home, said, moved.notes.length ? 'warn' : 'success');
      const page = { kind: 'sentinel_page' as const, id: moved.landing.id };
      const own = there ? back && factoryOf(back, factories) : factory;
      if (own?.sentinels) await home.call('sentinel.syncNow', own.id);
      openMoved(home, there || factory?.sentinels ? undefined : target.machine?.id, page);
      // What it lacks there is asked for: your variables follow it (Keep My Secrets in Sync, BLG-805), then its sources are tested again.
      const m = there || factory ? undefined : target.machine;
      if (moved.landing.missing.length && m && !m.secrets) {
        openSheet({
          kind: 'confirm',
          title: `Send your variables to ${m.name}?`,
          message: `“${item.name}” needs ${moved.landing.missing.join(', ')}, which ${m.name} doesn’t have. Keep My Secrets in Sync sends your variables (Settings › Environment) there and keeps them in step; then its sources are tested again. It stays paused until you turn it on.`,
          confirm: 'Keep My Secrets in Sync',
          run: () =>
            void (async () => {
              await home.call('machines.secrets', m.id, true);
              await to.call('sentinel.test', moved.landing.id);
              toast(home, `Your variables are on ${m.name}, and “${item.name}” was tested again there`, 'success');
            })().catch((e: unknown) => toast(home, e instanceof Error ? e.message : String(e), 'error')),
        });
      }
    } catch (err) {
      if (err instanceof MoveAsk) {
        openSheet({ kind: 'confirm', title: `Pause and move it to ${target.place.name}?`, message: 'It’s running now. It pauses, its run ends, then it moves with its runs, numbers and tiles.', confirm: 'Pause and Move', run: () => void go(target, true) });
        return;
      }
      toast(home, `Couldn’t move “${item.name}” to ${target.place.name}: ${err instanceof Error ? err.message : String(err)}. It stays here as it was.`, 'error');
    }
  };

  const kindOf = (t: MoveTarget): SentinelHome['kind'] => (!t.machine ? 'here' : factoryOf(t, factories) ? 'factory' : 'computer');
  const to = (t: MoveTarget): SentinelHome => ({ id: t.machine?.id ?? 'here', name: t.place.name, kind: kindOf(t), machine: t.machine, now: false, go: () => void go(t, running) });
  if (back) {
    const here: MoveTarget = { place: where.from };
    return { running, elsewhere: true, homes: [{ id: back.machine?.id ?? 'there', name: back.place.name, kind: 'factory', machine: back.machine, now: true }, to(here)] };
  }
  const at = where.from.id ? { id: where.from.id, name: where.from.name, kind: factories.some((f) => f.id.startsWith(where.from.id!)) ? ('factory' as const) : ('computer' as const) } : { id: 'here', name: where.from.name, kind: 'here' as const };
  return {
    running,
    elsewhere: false,
    homes: [
      { ...at, now: true },
      ...where.targets.map(to),
      ...where.asleep.map((t) => ({ ...to(t), go: undefined, off: 'Asleep now' })),
      ...where.held.map((h) => ({ id: h.machine.id, name: h.machine.name, kind: 'computer' as const, machine: h.machine, now: false, off: h.why })),
    ],
  };
}
