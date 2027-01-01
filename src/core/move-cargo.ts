import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { codexRolloutOf } from '../agent/imports/codex.js';
import { claudeConfigDir, encodeProjectDir, pathVariants } from '../agent/runtime/claude/claude-sessions.js';
import { codexDataDir } from '../agent/runtime/codex/codex-sessions.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import { parseDotenv, scanEnvFiles } from '../workspaces/env.js';
import { tryGit } from '../workspaces/git.js';
import { ATTACHMENT_SCHEME, ATTACHMENT_SCHEME_PATTERN, mentionsAttachment } from './attachment-share.js';
import { attachmentsDir, isAttachmentName, isPasteFile, ownAttachment } from './attachments.js';
import { isSecretPath } from './shares.js';
import { safeScratchPath } from './worktree-carry.js';

/**
 * What goes along with a conversation that continues on another computer, besides its words and its
 * branch (BLG-1694): its agent's own session (so the next message resumes it), the files of a chat's
 * own folder, and the pictures and long pastes its messages link to. Each is checked again where it
 * lands: a name never leaves the folder it belongs in.
 */

/** All files of one conversation together, in bytes. Base64 adds a third, and the package is at most MAX_MOVE. */
export const MAX_CARGO = 220 * 1024 * 1024;
export const MAX_CARGO_FILES = 20_000;

/** What is left to spend, shared by everything one conversation brings. */
export interface CargoBudget {
  bytes: number;
  files: number;
}
export const cargoBudget = (): CargoBudget => ({ bytes: MAX_CARGO, files: MAX_CARGO_FILES });

const FileOf = z.object({ path: z.string().min(1).max(1000), data: z.string(), x: z.literal(true).optional() }).strict();
export const CargoFiles = z.array(FileOf).max(MAX_CARGO_FILES);
export type CargoFile = z.infer<typeof FileOf>;

const SESSION_ID = /^[\w-]{1,100}$/;
/** The agents whose session is files that work on another computer. The others get the conversation replayed. */
export const MovedSession = z.object({ id: z.string().regex(SESSION_ID), runtime: z.enum(['claude', 'codex']), files: CargoFiles }).strict();
export type MovedSession = z.infer<typeof MovedSession>;

export const MovedAttachments = z.array(z.object({ kind: z.enum(['image', 'paste']), name: z.string().min(1).max(255), data: z.string() }).strict()).max(MAX_CARGO_FILES);
export type MovedAttachment = z.infer<typeof MovedAttachments>[number];

const EXECUTABLE = 0o111;

/** A file for the package, or undefined when it does not fit any more. */
function take(file: string, rel: string, budget: CargoBudget): CargoFile | undefined {
  const st = statSync(file);
  if (st.size > budget.bytes || budget.files <= 0) return undefined;
  budget.bytes -= st.size;
  budget.files--;
  return { path: rel, data: readFileSync(file).toString('base64'), ...(process.platform !== 'win32' && st.mode & EXECUTABLE ? { x: true as const } : {}) };
}

/** Files under `root` (no links followed), as paths with `/`; `skip` leaves one out with all under it. */
function walk(root: string, skip: (rel: string) => boolean = () => false): { readonly files: string[]; readonly links: number } {
  const files: string[] = [];
  let links = 0;
  const visit = (rel: string): void => {
    for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip(r)) continue;
      if (e.isDirectory()) visit(r);
      else if (e.isFile()) files.push(r);
      else if (e.isSymbolicLink()) links++;
    }
  };
  if (existsSync(root)) visit('');
  return { files, links };
}

/** Write `files` under `root`; one there already stays unless `over`. A path that would leave the folder is refused. */
export function landFiles(root: string, files: readonly CargoFile[], over = true): void {
  for (const f of files) {
    const rel = safeScratchPath(f.path);
    if (!rel) throw new Error('A file came over with a path outside its folder: nothing was moved');
    const to = path.join(root, rel);
    if (!over && existsSync(to)) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, Buffer.from(f.data, 'base64'));
    if (f.x && process.platform !== 'win32') chmodSync(to, statSync(to).mode | EXECUTABLE);
  }
}

// ---- a chat's own folder

/**
 * The files of a chat's own folder, without its scratch folder (that goes on its own) and
 * node_modules (made again). `left`: what stays: secrets (never sent unasked), links, and what does not fit.
 */
export function packFolder(dir: string, budget: CargoBudget): { readonly files: CargoFile[]; readonly left: number } {
  const found = walk(dir, (rel) => rel === SCRATCH_DIR || rel.split('/').at(-1) === 'node_modules');
  let left = found.links;
  const files: CargoFile[] = [];
  for (const rel of found.files) {
    const file = isSecretPath(rel) ? undefined : take(path.join(dir, rel), rel, budget);
    if (file) files.push(file);
    else left++;
  }
  return { files, left };
}

// ---- Beluga's own folders in a worktree

const OWN_DIRS = ['.beluga', '.klaud', '.context'] as const;
const isOwn = (rel: string): boolean => OWN_DIRS.some((d) => rel.startsWith(`${d}/`));

/**
 * Beluga's own files in a worktree that git ignores (its reports, a fork's note), besides the
 * scratch folder. What git doesn't ignore goes with the changes; other ignored files are made again there.
 */
export async function packOwn(dir: string, budget: CargoBudget): Promise<{ readonly files: CargoFile[]; readonly left: number }> {
  const listed = (await tryGit(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...OWN_DIRS])) ?? '';
  const files: CargoFile[] = [];
  let left = 0;
  for (const rel of listed.split('\0')) {
    if (!isOwn(rel) || rel.startsWith(`${SCRATCH_DIR}/`) || rel.split('/').includes('node_modules')) continue;
    const at = path.join(dir, rel);
    const file = !isSecretPath(rel) && lstatSync(at, { throwIfNoEntry: false })?.isFile() ? take(at, rel, budget) : undefined;
    if (file) files.push(file);
    else left++;
  }
  return { files, left };
}

export function landOwn(dir: string, files: readonly CargoFile[]): void {
  if (files.some((f) => !isOwn(f.path))) throw new Error('A file came over with a path outside Beluga’s own folders: nothing was moved');
  landFiles(dir, files);
}

// ---- its agent's session

const TEXT_FILE = /\.(jsonl?|txt|md)$/i;

/** Takes the values of the .env files under `dirs` out of a text (the .env itself is asked about on its own). */
export async function withoutEnvValues(dirs: readonly string[]): Promise<(text: string) => string> {
  const values = new Set<string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const rel of await scanEnvFiles(dir)) {
      try {
        for (const v of parseDotenv(readFileSync(path.join(dir, rel), 'utf8')).values()) {
          const bare = v.trim().replace(/^(['"])(.*)\1$/, '$2');
          if (bare.length >= 6) values.add(bare);
        }
      } catch {
        // Not readable: nothing of it to take out.
      }
    }
  }
  // Longest first, so a value inside another goes with it; as written and as JSON writes it.
  const forms = [...values].sort((a, b) => b.length - a.length).flatMap((v) => [...new Set([v, JSON.stringify(v).slice(1, -1)])]);
  return (text) => forms.reduce((t, form) => t.split(form).join('[secret]'), text);
}

export interface AgentDirs {
  /** Claude Code's folder (~/.claude) and Codex's (~/.codex): tests point them elsewhere. */
  readonly claude?: string;
  readonly codex?: string;
}

/**
 * The session `id` that ran in `dir`: Claude Code's transcript with its sub-agents' and long tool
 * results, or Codex's rollout. Undefined: it cannot go (another agent's, not found, too big), so the
 * conversation is replayed there instead.
 */
export async function packSession(at: { readonly id: string; readonly runtime?: string; readonly dir: string }, clean: (text: string) => string, budget: CargoBudget, dirs: AgentDirs = {}): Promise<MovedSession | undefined> {
  if (!SESSION_ID.test(at.id)) return undefined;
  const runtime = at.runtime ?? 'claude';
  const found: { readonly file: string; readonly rel: string }[] = [];
  if (runtime === 'claude') {
    const projects = path.join(dirs.claude ?? claudeConfigDir(), 'projects');
    const folder = pathVariants(at.dir).map((d) => path.join(projects, encodeProjectDir(d))).find((d) => existsSync(path.join(d, `${at.id}.jsonl`)));
    if (!folder) return undefined;
    found.push({ file: path.join(folder, `${at.id}.jsonl`), rel: `${at.id}.jsonl` });
    for (const rel of walk(path.join(folder, at.id)).files) found.push({ file: path.join(folder, at.id, rel), rel: `${at.id}/${rel}` });
  } else if (runtime === 'codex') {
    const home = dirs.codex ?? codexDataDir();
    const file = await codexRolloutOf(at.id, home);
    // A packed (.zst) rollout can't have secrets taken out: replayed instead.
    if (!file?.endsWith('.jsonl')) return undefined;
    found.push({ file, rel: path.relative(path.join(home, 'sessions'), file).split(path.sep).join('/') });
  } else return undefined;
  const files: CargoFile[] = [];
  // All of it or none: a session that misses a part does not open. What was taken is given back.
  const before = { ...budget };
  for (const { file, rel } of found) {
    const f = take(file, rel, budget);
    if (!f) {
      Object.assign(budget, before);
      return undefined;
    }
    files.push(TEXT_FILE.test(rel) ? { ...f, data: Buffer.from(clean(Buffer.from(f.data, 'base64').toString('utf8'))).toString('base64') } : f);
  }
  return { id: at.id, runtime, files };
}

/** The session put where its agent looks for it, for work in `dir`. False: these aren't that session's files. */
export function landSession(s: MovedSession, dir: string, dirs: AgentDirs = {}): boolean {
  const main = `${s.id}.jsonl`;
  if (s.runtime === 'claude') {
    if (!s.files.some((f) => f.path === main) || s.files.some((f) => f.path !== main && !f.path.startsWith(`${s.id}/`))) return false;
    landFiles(path.join(dirs.claude ?? claudeConfigDir(), 'projects', encodeProjectDir(path.resolve(dir))), s.files);
    return true;
  }
  const [file, ...more] = s.files;
  if (!file || more.length || !/^(\d{4}\/\d{2}\/\d{2}\/)?rollout-[\w.-]+\.jsonl$/.test(file.path) || !file.path.endsWith(`-${main}`)) return false;
  landFiles(path.join(dirs.codex ?? codexDataDir(), 'sessions'), s.files);
  return true;
}

// ---- pictures and pastes its messages link to

const IMAGE_LINK = new RegExp(`${ATTACHMENT_SCHEME_PATTERN}([^/\\s)"]+)/([^/\\s)"]+)`, 'g');
const PASTE_NAME = /^pasted-[\w.-]+\.txt$/;

/** Every string in a value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** The images and long pastes on this computer that `history` names; `left`: those that did not fit. */
export function packAttachments(history: unknown, budget: CargoBudget, dir = attachmentsDir()): { readonly files: MovedAttachment[]; readonly left: number } {
  const images = new Map<string, string>();
  const pastes = new Map<string, string>();
  const pastesAt = path.join(dir, 'pastes');
  for (const text of strings(history)) {
    if (mentionsAttachment(text))
      for (const m of text.matchAll(IMAGE_LINK)) {
        const own = ownAttachment(m[2]!, dir);
        if (own) images.set(m[2]!, own);
      }
    for (const part of text.split(pastesAt + path.sep).slice(1)) {
      const name = /^pasted-[\w.-]+\.txt/.exec(part)?.[0];
      if (name && isPasteFile(path.join(pastesAt, name), pastesAt)) pastes.set(name, path.join(pastesAt, name));
    }
  }
  const files: MovedAttachment[] = [];
  let left = 0;
  for (const [kind, found] of [['image', images], ['paste', pastes]] as const)
    for (const [name, file] of found) {
      const f = take(file, name, budget);
      if (f) files.push({ kind, name, data: f.data });
      else left++;
    }
  return { files, left };
}

/** The attachments kept here → the name each has here, by the name it came with. */
export function landAttachments(files: readonly MovedAttachment[], dir = attachmentsDir()): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const f of files) {
    if (f.kind === 'image' ? !isAttachmentName(f.name) : !PASTE_NAME.test(f.name)) throw new Error('An attachment came over with a name Beluga can’t use: nothing was moved');
    const folder = f.kind === 'image' ? dir : path.join(dir, 'pastes');
    mkdirSync(folder, { recursive: true });
    names.set(f.name, writeNew(folder, f.name, Buffer.from(f.data, 'base64')));
  }
  return names;
}

/** `bytes` as `name` in `folder`, or as name-2, name-3… when another file has it. The same file there already: its name. */
function writeNew(folder: string, name: string, bytes: Buffer): string {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let i = 1; ; i++) {
    const as = i === 1 ? name : `${stem}-${i}${ext}`;
    const file = path.join(folder, as);
    if (!existsSync(file)) {
      writeFileSync(file, bytes, { mode: 0o600 });
      return as;
    }
    if (readFileSync(file).equals(bytes)) return as;
  }
}

// ---- its words, pointed at where things are now

export interface Relocation {
  /** Folders as they were there → where they are here, the deepest first. */
  readonly folders: ReadonlyArray<readonly [string, string]>;
  /** Chats' ids there → here. */
  readonly ids: ReadonlyArray<readonly [string, string]>;
  readonly attachments: ReadonlyMap<string, string>;
  /** Whose image links they are here. */
  readonly self: string;
  /** The other computer's own attachments folder, for the pastes named by path. */
  readonly pastes?: readonly [string, string];
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A text's links and paths, pointed at where they are on this computer. */
export function relocate(to: Relocation): (text: string) => string {
  const folders = [...to.folders].filter(([from]) => from.length > 1).sort((a, b) => b[0].length - a[0].length);
  // One pass over the text, so a folder just written is never taken for one to change.
  const where = new Map(folders);
  const inFolder = folders.length ? new RegExp(`(?<![\\w./\\\\-])(${folders.map(([f]) => escaped(f)).join('|')})(?![\\w-]|\\.\\w)`, 'g') : undefined;
  const id = new Map(to.ids);
  const ids = to.ids.length ? new RegExp(`(?<![\\w-])(${to.ids.map(([f]) => escaped(f)).join('|')})(?![\\w-])`, 'g') : undefined;
  return (text) => {
    let out = text;
    if (to.pastes && out.includes(to.pastes[0])) {
      const [from, here] = to.pastes;
      out = out.replace(new RegExp(`${escaped(from)}[/\\\\](pasted-[\\w.-]+\\.txt)`, 'g'), (whole, name: string) => (to.attachments.has(name) ? path.join(here, to.attachments.get(name)!) : whole));
    }
    // The ids are in the folders' own names too: the folders first.
    if (inFolder) out = out.replace(inFolder, (f) => where.get(f)!);
    if (ids) out = out.replace(ids, (f) => id.get(f)!);
    if (mentionsAttachment(out)) out = out.replace(IMAGE_LINK, (whole, _owner: string, name: string) => (to.attachments.has(name) ? `${ATTACHMENT_SCHEME}${to.self}/${to.attachments.get(name)}` : whole));
    return out;
  };
}

/** The same value with every string in it changed. */
export function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, change)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, change)])) as T;
  return value;
}
