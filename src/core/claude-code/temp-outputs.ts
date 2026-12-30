import { type Dirent, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeProjectDir, pathVariants } from '../../agent/runtime/claude/claude-sessions.js';
import { isUnder, underPart } from '../../shared/path-inside.js';
import { claudeHome } from './launch.js';
import { neverShown } from './output-files.js';
import { type OutputRef, isArtifact, outputKind } from './outputs.js';
import { Tail } from './tail.js';
import { factsOf, parseLine } from './transcript.js';

/**
 * What a chat's agent saved in the system's temp folders (/tmp, $TMPDIR) instead of its scratch folder,
 * for the Scratch tab: the files its own tool calls name (outputs.ts finds them in its transcript, and in
 * its sub-agents'), and the pictures beside one it named, so a folder of screenshots shows as it fills.
 *
 * The temp folder is everybody's, so it is never searched: only folders this agent named, one level, and
 * there only pictures and the like written since it began using them. Read where they are, never copied,
 * moved or deleted. Never a secret, a link out of the temp folder, or the files of an app or a project
 * that sits there (a demo's home, a checkout), except its logs and the pictures the agent named.
 */

export interface TempFile {
  /** A full path, links resolved (/tmp is /private/tmp on a Mac). */
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
}

const MAX_FILES = 150;
/** Files, and folders of pictures, remembered per chat (the oldest mention goes first). */
const MAX_NAMED = 300;
const MAX_FOLDERS = 20;
/** Pictures looked at in one folder. */
const MAX_IN_FOLDER = 500;
const MAX_AGENTS = 40;
/** How deep under the temp folder a file may be. */
const MAX_DEPTH = 8;
/** A transcript is read this far back: an old mention of a temp folder still counts. */
const READ_BACK = 64 * 1024 * 1024;
/** A picture made this long before the agent first named its folder is still its own (a script made it, then it looked). */
const BEFORE_MS = 10 * 60_000;
/** Screens ask every moment, several at once: they share an answer this long. */
const KEEP_MS = 1000;
/** Nobody asked about a chat for this long: what was read of its transcript is let go. */
const IDLE_MS = 10 * 60_000;

/** A folder holding one of these is a project, or an app's home: what is in it is not this agent's output. */
const NOT_OUTPUT = ['.git', 'package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod', '.claude.json', 'identity.json', 'daemon.json'];
/** Copies of what people attached, which Claude Code and Beluga keep in the temp folder: not the agent's. */
const ATTACHED = /[\\/](claude-\d+[\\/].*[\\/]images|beluga-chat-pictures)[\\/]/;
const isLog = (p: string): boolean => /\.log$/i.test(p);
const isMedia = (p: string): boolean => ['image', 'video', 'pdf'].includes(outputKind(p));

const realOf = (p: string): Promise<string | undefined> => fs.realpath(p).catch(() => undefined);
/** Git Bash on Windows calls the temp folder /tmp. */
const native = (p: string): string => (process.platform === 'win32' ? p.replace(/^[\\/]tmp(?=[\\/])/i, () => os.tmpdir()) : p);

async function tempRoots(): Promise<string[]> {
  const all = await Promise.all([os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])].map(realOf));
  return [...new Set(all.filter((r): r is string => r !== undefined && r !== path.parse(r).root))];
}

/** Whether `dir`, or a folder between it and the temp folder, is a project's or an app's home. */
async function inApp(root: string, dir: string, known: Map<string, Promise<boolean>>): Promise<boolean> {
  for (let at = dir; at !== root && isUnder(root, at); at = path.dirname(at)) {
    const here = at;
    let is = known.get(here);
    if (!is) {
      is = Promise.all(NOT_OUTPUT.map((n) => fs.lstat(path.join(here, n)).then(() => true, () => false))).then((r) => r.includes(true));
      known.set(here, is);
    }
    if (await is) return true;
  }
  return false;
}

/** The files still there of those an agent named (`refs`), and the pictures beside them: newest first. */
export async function tempFiles(refs: readonly OutputRef[], opts: { readonly cwd: string; readonly roots?: readonly string[] }): Promise<TempFile[]> {
  const roots = opts.roots ?? (await tempRoots());
  const cwd = (await realOf(opts.cwd)) ?? opts.cwd;
  const apps = new Map<string, Promise<boolean>>();
  const found = new Map<string, TempFile>();
  /** Folders of pictures it used → since when. */
  const folders = new Map<string, number>();

  const add = async (p: string): Promise<{ real: string; root: string; app: boolean } | undefined> => {
    const real = await realOf(p);
    const root = real && roots.find((r) => isUnder(r, real));
    // A chat whose own folder is in the temp folder: its files are its work, or in Scratch already.
    if (!real || !root || isUnder(cwd, real)) return undefined;
    if ((underPart(root, real) ?? '').split(path.sep).length > MAX_DEPTH) return undefined;
    if (!isArtifact(real) || ATTACHED.test(real) || neverShown(p, real)) return undefined;
    const app = await inApp(root, path.dirname(real), apps);
    if (app && !isMedia(real) && !isLog(real)) return undefined;
    const st = await fs.stat(real).catch(() => undefined);
    if (!st?.isFile()) return undefined;
    found.set(real, { path: real, size: st.size, mtime: Math.round(st.mtimeMs) });
    return { real, root, app };
  };

  await Promise.all(
    refs.map(async (r) => {
      const at = await add(native(r.path));
      if (!at || at.app || !isMedia(at.real)) return;
      const dir = path.dirname(at.real);
      if (dir !== at.root) folders.set(dir, Math.min(folders.get(dir) ?? Infinity, r.ts));
    }),
  );
  await Promise.all(
    [...folders].slice(0, MAX_FOLDERS).map(async ([dir, since]) => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
      const beside = entries.filter((e) => e.isFile() && isMedia(e.name) && !found.has(path.join(dir, e.name))).slice(0, MAX_IN_FOLDER);
      await Promise.all(
        beside.map(async (e) => {
          const p = path.join(dir, e.name);
          const st = await fs.lstat(p).catch(() => undefined);
          if (st && st.mtimeMs >= since - BEFORE_MS) await add(p);
        }),
      );
    }),
  );
  return [...found.values()].sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path)).slice(0, MAX_FILES);
}

/** The files one transcript's tool calls name in a temp folder, each since its first mention. */
class NamedFiles {
  private readonly tail: Tail;
  private readonly named = new Map<string, OutputRef>();

  constructor(file: string) {
    this.tail = new Tail(file, { firstBytes: READ_BACK, maxBytes: READ_BACK });
  }

  async read(): Promise<readonly OutputRef[]> {
    await this.tail.fetch();
    for (const line of this.tail.read()) {
      // What it did, not what a result lists (a look through /tmp names other chats' files).
      if (!line.includes('"assistant"') || !/te?mp|\/var\/folders/i.test(line)) continue;
      const entry = parseLine(line);
      if (entry?.type !== 'assistant') continue;
      for (const ref of factsOf(entry).outputs ?? []) {
        const old = this.named.get(ref.path);
        this.named.delete(ref.path);
        this.named.set(ref.path, old ?? ref);
      }
    }
    for (const p of [...this.named.keys()].slice(0, Math.max(0, this.named.size - MAX_NAMED))) this.named.delete(p);
    return [...this.named.values()].reverse();
  }
}

interface Chat {
  readonly transcripts: Map<string, NamedFiles>;
  askedAt: number;
  at: number;
  files?: Promise<readonly TempFile[]>;
}

const chats = new Map<string, Chat>();

/** A chat's own transcript (the newest, when its folder is spelled two ways) and its sub-agents'. */
async function transcriptsOf(home: string, cwd: string, sessionId: string): Promise<string[]> {
  const dirs = [...new Set(pathVariants(cwd).map((v) => path.join(home, 'projects', encodeProjectDir(v))))];
  const out: string[] = [];
  for (const dir of dirs) {
    const file = path.join(dir, `${sessionId}.jsonl`);
    if (await fs.stat(file).catch(() => undefined)) out.push(file);
    const agents = path.join(dir, sessionId, 'subagents');
    const names = (await fs.readdir(agents).catch((): string[] => [])).filter((n) => n.endsWith('.jsonl'));
    const dated = await Promise.all(names.map(async (n) => ({ file: path.join(agents, n), at: (await fs.stat(path.join(agents, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
    out.push(...dated.sort((a, b) => b.at - a.at).slice(0, MAX_AGENTS).map((d) => d.file));
  }
  return out;
}

async function look(chat: Chat, home: string, cwd: string, sessionId: string): Promise<TempFile[]> {
  const refs: OutputRef[] = [];
  for (const file of await transcriptsOf(home, cwd, sessionId)) {
    const named = chat.transcripts.get(file) ?? new NamedFiles(file);
    chat.transcripts.set(file, named);
    refs.push(...(await named.read()));
  }
  return refs.length ? tempFiles(refs, { cwd }) : [];
}

/**
 * The temp files of the chat that runs `sessionId` in `cwd`, newest first. None for a chat with no session yet, or
 * one another agent than Claude runs (its transcript isn't one we read here).
 */
export function tempOutputs(cwd: string, sessionId: string | undefined, home: string = claudeHome()): Promise<readonly TempFile[]> {
  if (!sessionId || !/^[\w-]+$/.test(sessionId)) return Promise.resolve([]);
  const now = Date.now();
  for (const [key, c] of chats) if (now - c.askedAt > IDLE_MS) chats.delete(key);
  const key = `${home}\0${cwd}\0${sessionId}`;
  const chat: Chat = chats.get(key) ?? { transcripts: new Map(), askedAt: now, at: 0 };
  chats.set(key, chat);
  chat.askedAt = now;
  if (chat.files && now - chat.at < KEEP_MS) return chat.files;
  // One look at a time: a slow one is shared, and a new one starts only after it.
  chat.at = Infinity;
  const files = look(chat, home, cwd, sessionId).catch((err: unknown): TempFile[] => {
    console.warn('[scratch] could not look for files in the temp folder:', err instanceof Error ? err.message : String(err));
    return [];
  });
  chat.files = files;
  void files.then(() => {
    chat.at = Date.now();
  });
  return files;
}
