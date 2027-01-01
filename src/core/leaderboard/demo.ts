import { BOARD_DAYS, type BoardDay, type BoardDays, type BoardDictation, type BoardPerson, type BoardTokens } from '../../shared/leaderboard.js';
import { statDay } from '../../shared/stats.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { meshBoardLinks } from './links.js';
import { Leaderboard } from './service.js';

/**
 * Demo friends' numbers for the leaderboard (screenshots, e2e): each friend sends made-up days
 * over the demo network, through the same swap a real Mac uses. Repeatable for the same day.
 */

const noise = (seed: number): number => {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

export interface DemoPace {
  /** About how many characters a busy day has. */
  readonly chars: number;
  /** Merged pull requests a busy day has (on average). */
  readonly prs: number;
  /** Agent hours a busy day has. */
  readonly hours: number;
  readonly seed: number;
}

export function demoBoardDays(pace: DemoPace, now: number): BoardDays {
  const t = new Date(now);
  const out: Record<string, BoardDay> = {};
  for (let ago = BOARD_DAYS - 1; ago >= 0; ago--) {
    const at = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ago, 12);
    const weekend = at.getDay() === 0 || at.getDay() === 6;
    const n = noise(ago * 7 + pace.seed);
    if (n < 0.1) continue;
    const f = (weekend ? 0.3 : 1) * (0.4 + n);
    const prs = noise(ago * 13 + pace.seed) < Math.min(0.95, pace.prs * f) ? 1 + (noise(ago * 17 + pace.seed) < 0.25 ? 1 : 0) : 0;
    out[statDay(at.getTime())] = [Math.round(pace.chars * f), prs, Math.round(pace.hours * f * 3_600_000)];
  }
  return out;
}

/** About 1.4 million tokens an agent hour (cache reads included), with some days thriftier than others. */
const TOKENS_AN_HOUR = 1_400_000;

/** Made-up tokens for made-up days: from their agent time, so busy days spend more. */
export function demoBoardTokens(days: BoardDays, seed: number): BoardTokens {
  const out: Record<string, number> = {};
  for (const [key, [, , ms]] of Object.entries(days)) {
    if (ms > 0) out[key] = Math.round((ms / 3_600_000) * TOKENS_AN_HOUR * (0.5 + noise(ms + seed)));
  }
  return out;
}

/** Made-up dictation for made-up days: up to about 25 minutes, on two days of three. */
export function demoBoardDictation(days: BoardDays, seed: number): BoardDictation {
  const out: Record<string, number> = {};
  for (const [key, [chars]] of Object.entries(days)) {
    const n = noise(chars + seed);
    if (n > 0.33) out[key] = Math.round((n - 0.33) * 37 * 60_000);
  }
  return out;
}

/** A demo friend's Mac sending its numbers to its friends; returns how to stop. */
export function startDemoBoard(mesh: Mesh, pace: DemoPace): () => void {
  const board = new Leaderboard({ links: meshBoardLinks(mesh), mine: () => {
      const days = demoBoardDays(pace, Date.now());
      return { days, tokens: demoBoardTokens(days, pace.seed), dictation: demoBoardDictation(days, pace.seed) };
    },
    file: null, });
  board.start();
  return () => board.stop();
}

const CROWD = ['ata', 'noor', 'leo', 'sam', 'ivy', 'kenji', 'lucia', 'omar', 'priya', 'tom', 'zoe', 'felix', 'hana', 'ravi', 'elif', 'max', 'nina', 'yusuf'];

/** A crowd of made-up friends with numbers (BELUGA_DEMO_SCENE=crowd): how the board looks with many. */
export function demoCrowd(now: number): BoardPerson[] {
  return CROWD.map((name, i) => {
    const days = demoBoardDays({ chars: 1_500 + noise(i + 1) * 9_000, prs: 0.1 + noise(i + 5) * 0.7, hours: 0.5 + noise(i + 9) * 7, seed: 20 + i }, now);
    return { peerId: `crowd${String(i).padStart(2, '0')}`.padEnd(32, 'x'), name, online: i % 3 !== 0, days, tokens: demoBoardTokens(days, 20 + i), ...(i % 6 === 5 ? {} : { dictation: demoBoardDictation(days, 20 + i) }) };
  });
}
