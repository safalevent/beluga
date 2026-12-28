import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CarriedFile } from './board/model.js';
import { MAX_CARRIED_FILE, MAX_CARRIED_FILES } from './board/moved.js';
import { PROOF_FOLDER, dropProofFolder, isInside, proofFolder } from './board/proof-files.js';
import { belugaHome } from './home.js';
import { expandHome } from './home-path.js';
import { isOnlyBelugaPrivate, isSecretPath, realOf } from './shares.js';

/**
 * Files one agent hands to another. An agent names what it made as it sees it
 * (`.beluga/scratch/after.png`): in the words another agent gets (a check's notes, a thread's
 * result, a brief, a message), that path points into the wrong folder, and it is gone once the
 * first one's chat or worktree is. So as the words change hands, each scratch file they name is
 * copied beside the tasks' proof (~/.beluga/proof/<holder>/) and its path becomes the copy's,
 * which your own runs may read (attachments.ts isProofFile). Only what is named goes: files in a
 * scratch folder, and pictures in the system's temp folder. Never a secret, nor a link out.
 */

/** What an agent shows its work with: pictures, logs, reports, data. */
const EVIDENCE = /\.(png|jpe?g|gif|webp|svg|pdf|txt|log|md|json|jsonl|csv|tsv|html?|xml|ya?ml|diff|patch)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const MAX_FILE = 25 * 1024 * 1024;
/** Files one text hands over at most. */
const MAX_FILES = 40;
/** Of a folder it names, this many (its newest). */
const MAX_IN_FOLDER = 20;

const SCRATCH = /[\\/]\.(?:beluga|klaud)[\\/]scratch(?=[\\/]|$)/;
const URL = /^[a-z][a-z\d+.-]+:\/\//i;

/** Who keeps the copies: a plan's are dropped with it, a chat's with it (a task's go in its own proof folder). */
export const planHolder = (planId: string): string => `plan-${planId.replace(/[^\w-]/g, '_')}`;
export const chatHolder = (channel: string): string => `chat-${channel.replace(/^ws:/, '').replace(/[^\w-]/g, '_')}`;

export interface HandOver {
  /** Beluga's home. Null (nothing is kept, as in a demo): the words go as they are. */
  readonly home: string | null;
  readonly holder: string;
  /** The folders the writer worked in: where its relative paths start, the first that has the file. */
  readonly from: readonly (string | undefined)[];
  /**
   * Words that tell the other agent what to do (a task, a message): they stay as written, since a
   * file they name may be one to change, and the copies are listed under them.
   */
  readonly asks?: boolean;
}

const real = (p: string): string | undefined => {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
};

const inTemp = (file: string): boolean => [os.tmpdir(), '/tmp'].some((d) => isInside(file, d));

/** Where a path in the words may be, best guess first. */
function placesOf(named: string, from: readonly string[]): string[] {
  const p = expandHome(named);
  if (path.isAbsolute(p)) {
    // `~/.beluga/scratch/x.png` written for the writer's own `.beluga/scratch/x.png`.
    const at = SCRATCH.exec(p);
    return [p, ...(at ? from.map((d) => path.join(d, p.slice(at.index))) : [])];
  }
  if (/[\\/]/.test(p)) return from.flatMap((d) => [path.join(d, p), path.join(d, '.beluga', p), ...(IMAGE.test(p) ? [path.join(d, '.beluga', 'scratch', p)] : [])]);
  return IMAGE.test(p) ? from.map((d) => path.join(d, '.beluga', 'scratch', p)) : [];
}

/** Whether the file really at `file` may be handed over. */
function mayHand(file: string, home: string): boolean {
  if (!EVIDENCE.test(file) || isInside(file, path.join(home, PROOF_FOLDER))) return false;
  // A scratch folder may be in Beluga's own folder; anything secret by its name or place is not evidence.
  const real = realOf(file);
  if (SCRATCH.test(path.dirname(file))) return !isSecretPath(file, real) || isOnlyBelugaPrivate(file, real);
  return IMAGE.test(file) && inTemp(file) && !isSecretPath(file, real);
}

/** `text` for another agent: the scratch files it names are kept, and named by the copies. */
export function handOver(text: string, to: HandOver): string {
  const { home } = to;
  if (!home || !text) return text;
  const from = to.from.filter((d): d is string => Boolean(d));
  const kept = new Map<string, string | undefined>();
  const folders = new Map<string, readonly string[]>();
  /** Each path as written → its copy. */
  const copies = new Map<string, string>();

  const keep = (file: string): string | undefined => {
    if (kept.has(file)) return kept.get(file);
    if (kept.size >= MAX_FILES) return undefined;
    let copy: string | undefined;
    try {
      const st = statSync(file);
      if (st.isFile() && st.size <= MAX_FILE && mayHand(file, home)) {
        const bytes = readFileSync(file);
        // Its content first in the name: the same file handed twice is one copy, a changed one is another.
        const at = path.join(proofFolder(home, to.holder), `${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}-${path.basename(file)}`);
        if (!existsSync(at)) {
          mkdirSync(path.dirname(at), { recursive: true });
          writeFileSync(at, bytes, { mode: 0o600 });
        }
        copy = at;
      }
    } catch {
      // Unreadable, or a full disk: the words keep the path they had.
    }
    kept.set(file, copy);
    return copy;
  };

  /** A folder inside a scratch folder (never all of scratch): its own files, newest first. */
  const keepFolder = (named: string, dir: string): void => {
    if (folders.has(named) || !SCRATCH.test(path.dirname(dir)) || isInside(dir, path.join(home, PROOF_FOLDER))) return;
    try {
      const files = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && EVIDENCE.test(e.name))
        .map((e) => path.join(dir, e.name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
        .slice(0, MAX_IN_FOLDER);
      folders.set(named, files.flatMap((f) => keep(f) ?? []));
    } catch {
      // Gone meanwhile.
    }
  };

  const swap = (named: string): string | undefined => {
    if (URL.test(named) || !(/[\\/]/.test(named) || IMAGE.test(named))) return undefined;
    for (const at of placesOf(named, from)) {
      const file = real(at);
      if (!file) continue;
      if (EVIDENCE.test(file)) {
        const copy = keep(file);
        if (copy) {
          copies.set(named, copy);
          return copy;
        }
      } else if (SCRATCH.test(file)) keepFolder(named, file);
    }
    return undefined;
  };

  const bare = (part: string): string =>
    part.replace(/[^\s`"'<>()[\]{}|,;]+/g, (word) => {
      let end = word.length;
      while (end && '.:!?*'.includes(word[end - 1]!)) end--;
      const named = word.slice(0, end);
      let start = 0;
      while (named[start] === '*') start++;
      const copy = named.length > start ? swap(named.slice(start)) : undefined;
      return copy ? named.slice(0, start) + copy + word.slice(named.length) : word;
    });
  // What is quoted is one path first (its name may have spaces), then words like any other.
  const out = text.replace(/`([^`\n]+)`|<([^<>\n]+)>|"([^"\n]+)"|[^`<"]+|[`<"]/g, (whole, ...m: (string | undefined)[]) => {
    const inner = m[0] ?? m[1] ?? m[2];
    if (inner === undefined) return bare(whole);
    return whole[0] + (swap(inner) ?? bare(inner)) + whole.at(-1);
  });
  // Not listed again when the words are handed on.
  const lists = [...folders].filter(([named, files]) => files.length && !text.includes(`Files in ${named}:\n`)).map(([named, files]) => `Files in ${named}:\n${files.map((f) => `- ${f}`).join('\n')}`);
  if (to.asks) {
    const each = [...copies].map(([named, copy]) => `- ${named}: ${copy}`);
    return [text, ...(each.length ? [`Copies of files named above, to open with Read if you can't open the original:\n${each.join('\n')}`] : []), ...lists].join('\n\n');
  }
  return lists.length ? `${out}\n\n${lists.join('\n\n')}` : out;
}

/** What a holder keeps, to go with a plan to another computer: `from` is its folder here, which the words name. */
export interface HandedCarry {
  /** The task that keeps it (its id); none: the plan. */
  readonly task?: string;
  readonly from: string;
  readonly files: readonly CarriedFile[];
}

/** A copy's name as handOver makes it: never a path, and not a task's proof (moved.ts takes those). */
const isCopyName = (name: string): boolean => /^[0-9a-f]{12}-[^\\/:]+$/.test(name) && EVIDENCE.test(name);

/** A plan's copies and its tasks', newest first, within what a plan's proof files may take (moved.ts), `used` of it taken already. */
export function packHanded(home: string | null, planId: string, tasks: readonly string[], used = 0): HandedCarry[] {
  if (!home) return [];
  let total = used;
  return [undefined, ...tasks].flatMap((task): HandedCarry[] => {
    const from = proofFolder(home, task ?? planHolder(planId));
    const files: CarriedFile[] = [];
    try {
      const found = readdirSync(from, { withFileTypes: true }).filter((e) => e.isFile() && isCopyName(e.name)).map((e) => ({ name: e.name, st: statSync(path.join(from, e.name)) }));
      for (const { name, st } of found.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)) {
        if (st.size > MAX_CARRIED_FILE || total + st.size > MAX_CARRIED_FILES) continue;
        files.push({ name, data: readFileSync(path.join(from, name)).toString('base64') });
        total += st.size;
      }
    } catch {
      // Nothing was handed over in it.
    }
    return files.length ? [{ ...(task ? { task } : {}), from, files }] : [];
  });
}

/** The copies written here (`holderOf`: who keeps each); → anything of the plan's with their paths as they are here. */
export function landHanded(carries: readonly HandedCarry[], home: string | null, holderOf: (task: string | undefined) => string): <T>(value: T) => T {
  if (!home || !carries.length) return (value) => value;
  const moved: Array<readonly [string, string]> = [];
  for (const c of carries) {
    const sep = c.from.includes('\\') ? '\\' : '/';
    for (const f of c.files.filter((x) => isCopyName(x.name))) {
      const at = path.join(proofFolder(home, holderOf(c.task)), f.name);
      try {
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, Buffer.from(f.data, 'base64'), { mode: 0o600 });
        moved.push([`${c.from}${sep}${f.name}`, at]);
      } catch {
        // It couldn't be written: the words keep its old path.
      }
    }
  }
  const map = (v: unknown): unknown => {
    if (typeof v === 'string') return moved.reduce((t, [was, now]) => t.split(was).join(now), v);
    if (Array.isArray(v)) return v.map(map);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)])) : v;
  };
  return <T>(value: T): T => map(value) as T;
}

/** One of your chats' words for another of them. */
export const handBetween = (projects: readonly { readonly workspaces: readonly { readonly id: string; readonly path: string }[] }[], text: string, from: string, to: string, asks = false): string =>
  handOver(text, { home: belugaHome(), holder: chatHolder(to), asks, from: [projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === from)?.path] });

/** The copies a chat was given go with it (it was deleted, not archived). */
export const dropHanded = (home: string, channel: string): void => dropProofFolder(home, chatHolder(channel));
