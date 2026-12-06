import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ChromeAccessView, ChromeAnswer, ChromeGrant } from '../shared/chrome-answers.js';
import { belugaHome } from './home.js';

/**
 * Your answers about Claude in Chrome (agent/chrome.ts), kept on this Mac: the projects where your
 * own agent's runs that ask (a Sentinel, a thread, a plan's step, a dialogue) use Chrome without
 * asking again ("Always for <project>"), and the last answers you gave, allowed or declined.
 * A friend's or an external agent's run is never covered by a project: it asks each time.
 * Settings › People & access shows both and takes a project back.
 */

/** How many answers are kept, newest last. */
export const CHROME_LOG_KEEP = 100;

const Grant = z.object({ root: z.string().min(1).max(4096), name: z.string().max(200), at: z.number() });
const Answer = z.object({
  at: z.number(),
  who: z.string().max(200),
  step: z.string().max(200),
  project: z.string().max(200).optional(),
  answer: z.enum(['allowed', 'always', 'auto', 'declined']),
});
const File = z.object({ projects: z.array(Grant).default([]), log: z.array(Answer).default([]) });

export type { ChromeAccessView, ChromeAnswer, ChromeGrant };
type Kept = z.infer<typeof File>;

const EMPTY: Kept = { projects: [], log: [] };

export const chromeAccessPath = (): string => path.join(belugaHome(), 'chrome-access.json');

/** The answers with one more, the oldest dropped past CHROME_LOG_KEEP. */
export const withAnswer = (log: readonly ChromeAnswer[], entry: ChromeAnswer): ChromeAnswer[] => [...log, entry].slice(-CHROME_LOG_KEEP);

/** The projects with `root` allowed (once: a second Always only renames it). */
export const withGrant = (projects: readonly ChromeGrant[], grant: ChromeGrant): ChromeGrant[] => [...projects.filter((p) => p.root !== grant.root), grant];

export class ChromeAccessBook {
  private data: Kept;

  constructor(private readonly file: string = chromeAccessPath()) {
    this.data = load(file);
  }

  /** Whether your own agent may use Chrome in the project at `root` without asking. */
  allowed(root: string | undefined): boolean {
    return Boolean(root && this.data.projects.some((p) => p.root === root));
  }

  allow(root: string, name: string): void {
    this.data = { ...this.data, projects: withGrant(this.data.projects, { root, name, at: Date.now() }) };
    this.save();
  }

  /** Ask again in that project. → whether it was allowed. */
  revoke(root: string): boolean {
    const projects = this.data.projects.filter((p) => p.root !== root);
    if (projects.length === this.data.projects.length) return false;
    this.data = { ...this.data, projects };
    this.save();
    return true;
  }

  record(entry: Omit<ChromeAnswer, 'at'>): void {
    this.data = { ...this.data, log: withAnswer(this.data.log, { at: Date.now(), ...entry }) };
    this.save();
  }

  clearLog(): void {
    this.data = { ...this.data, log: [] };
    this.save();
  }

  /** What Settings shows: the projects allowed, and the answers, newest first. */
  view(): ChromeAccessView {
    return { projects: [...this.data.projects], log: [...this.data.log].reverse() };
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Not saved: it still holds until Beluga quits.
    }
  }
}

function load(file: string): Kept {
  try {
    const parsed = File.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? { projects: parsed.data.projects, log: parsed.data.log.slice(-CHROME_LOG_KEEP) } : EMPTY;
  } catch {
    return EMPTY;
  }
}
