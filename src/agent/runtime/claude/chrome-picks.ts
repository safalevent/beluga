import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../../../core/home.js';

/**
 * The browser the user picked in a conversation (Claude in Chrome's select_browser or
 * switch_browser), by Claude Code session. Kept in a file: each turn is a new Claude Code, and the
 * pick holds for the whole conversation (BLG-1785). `by` says why it may be used: it was on this
 * computer, or the user allowed one elsewhere on a card. A pick kept before BLG-1789 has neither, as
 * an agent may have made it by itself: it is left out.
 */

const KEEP = 200;
const Pick = z.object({ session: z.string().min(1).max(200), deviceId: z.string().min(1).max(64), by: z.enum(['here', 'user']) });
type Kept = readonly z.infer<typeof Pick>[];

export type Picked = Omit<z.infer<typeof Pick>, 'session'>;

export interface ChromePick {
  get(): Picked | undefined;
  set(picked: Picked): void;
}

export class ChromePicks {
  private picks: Kept;

  constructor(private readonly file: string = path.join(belugaHome(), 'chrome-picks.json')) {
    this.picks = load(file);
  }

  of(session: string): ChromePick {
    return {
      get: () => this.picks.find((p) => p.session === session),
      set: ({ deviceId, by }) => {
        this.picks = [...this.picks.filter((p) => p.session !== session), { session, deviceId, by }].slice(-KEEP);
        this.save();
      },
    };
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.picks)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Not saved: it still holds until Beluga quits.
    }
  }
}

function load(file: string): Kept {
  try {
    const kept = z.array(z.unknown()).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return (kept.data ?? []).flatMap((p) => Pick.safeParse(p).data ?? []);
  } catch {
    return [];
  }
}

let shared: ChromePicks | undefined;
/** The daemon's one book of picks. */
export const chromePicks = (): ChromePicks => (shared ??= new ChromePicks());
