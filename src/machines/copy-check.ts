import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type CopyView, copyWords } from './copy-words.js';
import { hardwareId, hardwareMark, type HardwareReaders, realHardwareReaders } from './hardware.js';

/**
 * A copied Beluga, caught at start (BLG-1328). Migration Assistant, a Time Machine restore or a
 * manual copy bring ~/.beluga to another computer whole: the same identity.json and device-key.json,
 * so both copies would be you on the network and claim the same device at the same companion
 * address. Beside the device key this install keeps a hash of the hardware it was made on
 * (device-hardware.json); at start, before the friends network or the companion goes online, it is
 * compared with the hardware Beluga runs on now. A mismatch is a copy: it stays offline as you until
 * you choose what it becomes (BLG-1339 asks; keepHere is the choice that this computer is you).
 *
 * No file yet (a new install, or one from before this check): this hardware is written down and
 * nothing is held. No hardware id (a container, an unreadable system): nothing is checked.
 */

export const HARDWARE_FILE = 'device-hardware.json';

const HardwareFile = z.object({ v: z.literal(1), mark: z.string().regex(/^[0-9a-f]{32}$/), since: z.number().int().min(0) });

export { type CopyView, copyWords } from './copy-words.js';

export type CopyCheck = { readonly copied: false } | { readonly copied: true; readonly since: number };

/** Compare this hardware with what ~/.beluga says; write it down when nothing is said yet. */
export function checkCopy(dir: string, mark: string | undefined, now = Date.now()): CopyCheck {
  if (!mark) return { copied: false };
  const file = path.join(dir, HARDWARE_FILE);
  const parsed = HardwareFile.safeParse(readJson(file));
  if (!parsed.success) {
    writeJson(file, { v: 1, mark, since: now });
    return { copied: false };
  }
  return parsed.data.mark === mark ? { copied: false } : { copied: true, since: parsed.data.since };
}

/** This computer is where these files belong now (the copy was made one of your devices, or is you). */
export function acceptHardware(dir: string, mark: string, now = Date.now()): void {
  writeJson(path.join(dir, HARDWARE_FILE), { v: 1, mark, since: now });
}

let cached: { readonly mark: string | undefined } | undefined;
/** This computer's hardware mark, read once per run. */
export function hardwareMarkHere(r: HardwareReaders = realHardwareReaders): string | undefined {
  if (r !== realHardwareReaders) {
    const id = hardwareId(r);
    return id ? hardwareMark(id) : undefined;
  }
  cached ??= { mark: ((id) => (id ? hardwareMark(id) : undefined))(hardwareId(r)) };
  return cached.mark;
}

/** A copy held offline in a running daemon, and what brings it online once you chose. */
export interface Held {
  readonly view: CopyView;
  readonly online: () => void;
  /** Read your identity again from disk (a choice changed identity.json, BLG-1339). */
  readonly reload?: () => void;
}
const held = new WeakMap<object, Held>();

/** Hold this session offline as a copy; `online` starts what was held back. */
export const holdCopy = (session: object, view: CopyView, online: () => void, reload?: () => void): void => void held.set(session, { view, online, ...(reload ? { reload } : {}) });

/** The held copy, taken: the one who chose brings it online (copy-choice.ts). */
export function takeHeld(session: object): Held | undefined {
  const h = held.get(session);
  held.delete(session);
  return h;
}

export interface CopyStart {
  readonly session: object;
  /** ~/.beluga. */
  readonly dir: string;
  /** This hardware's mark (hardwareMarkHere). */
  readonly mark: string | undefined;
  /** The computer it came from, as the copied settings name it. */
  readonly from?: string;
  /** Close (a reason) or open (undefined) the friends network's gate (core/network.ts gateNetwork). */
  readonly gate: (why: string | undefined) => void;
  /** Start the friends network and the companion. */
  readonly online: () => void;
  /** Say it in the app. */
  readonly say: (words: string) => void;
  /** Read your identity again from disk, after a choice changed it (BLG-1339). */
  readonly reload?: () => void;
}

/**
 * At start, before anything goes online: a copy is held (the gate closed, nothing started, said
 * in the app) until keepHere or BLG-1339's choice; anything else goes online at once.
 */
export function startUnlessCopied(o: CopyStart): CopyCheck {
  const copy = checkCopy(o.dir, o.mark);
  if (!copy.copied) {
    o.online();
    return copy;
  }
  const words = copyWords(o.from);
  o.gate(words);
  holdCopy(
    o.session,
    { copied: true, since: copy.since, ...(o.from ? { from: o.from } : {}) },
    () => {
      o.gate(undefined);
      o.online();
    },
    o.reload,
  );
  o.say(words);
  return copy;
}

/** What this session says about being a copy. */
export const copyViewOf = (session: object): CopyView => held.get(session)?.view ?? { copied: false };

/**
 * This computer is you (Move My Account Here, or a Mac whose logic board was replaced): its
 * hardware is written down, and the friends network and the companion start now.
 */
export function keepHere(session: object, dir: string, mark: string | undefined = hardwareMarkHere()): CopyView {
  const h = held.get(session);
  if (!h) return { copied: false };
  if (mark) acceptHardware(dir, mark);
  held.delete(session);
  h.online();
  return { copied: false };
}
