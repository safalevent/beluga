import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTACHMENT_SCHEME, MAX_PREVIEW_BYTES, isAttachmentName, roomAttachmentsDir } from './attachments.js';

/**
 * Pictures in an agent's answer that others see too. An agent shows a picture by its path on its
 * own computer (`![Login page](/Users/…/.beluga/scratch/01-login.png)`), so the people it answers on
 * other computers saw only its name. When the answer is done, a copy of each picture goes where they
 * (and only they) can fetch it, as images sent to the room do, and its link names that copy:
 * `![Login page](beluga-attachment:<owner>/<file>)`. Each computer then draws it.
 */

/** `![alt](<src> "title")` or `![alt](src "title")`. */
const MD_IMAGE = /!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))((?:\s+"[^"\n]*")?\s*)\)/g;
/** Fenced code, then inline code: they say how to write an image, they don't show one. */
const CODE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g;

/** A picture's file on this computer, from an image's target (absolute path or file URL). */
function localPath(target: string): string | undefined {
  let raw = target.trim();
  if (/^file:\/\//i.test(raw)) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      return undefined;
    }
  } else {
    try {
      raw = decodeURI(raw);
    } catch {
      // keep it as written
    }
  }
  return path.isAbsolute(raw) ? raw : undefined;
}

/** A name for the copy: its content's checksum (the same picture is one copy) and its own name, link-safe. */
function copyName(file: string, bytes: Buffer): string {
  const sha = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const base = path.basename(file).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'image.png';
  return `answer-${sha}-${base}`;
}

export interface ShareImagesOptions {
  /** This computer's peer id (the owner in each link). */
  readonly selfId: string;
  /** May this picture (its real path, links followed) be sent along? */
  readonly mayShare: (realPath: string) => boolean;
  /** Where the copies go (default: the room's copies, the folder friends fetch from). */
  readonly dir?: string;
}

/**
 * The answer with each picture it shows from this computer pointed at a copy others can fetch.
 * A picture that is gone, too big to show, not an image file, or not one `mayShare` allows stays
 * as written. `shared`: how many links now name a copy (0: nothing to serve).
 */
export function shareAnswerImages(text: string, opts: ShareImagesOptions): { text: string; shared: number } {
  if (!text.includes('![')) return { text, shared: 0 };
  const dir = opts.dir ?? roomAttachmentsDir();
  const named = new Map<string, string | undefined>();
  let shared = 0;
  const share = (target: string): string | undefined => {
    const file = localPath(target);
    if (!file) return undefined;
    if (named.has(file)) return named.get(file);
    let out: string | undefined;
    try {
      const real = realpathSync.native(file);
      const info = statSync(real);
      if (info.isFile() && info.size <= MAX_PREVIEW_BYTES && isAttachmentName(path.basename(real)) && opts.mayShare(real)) {
        const bytes = readFileSync(real);
        const name = copyName(real, bytes);
        mkdirSync(dir, { recursive: true });
        copyFileSync(real, path.join(dir, name));
        out = name;
      }
    } catch {
      out = undefined;
    }
    named.set(file, out);
    return out;
  };
  const out = eachImage(text, (alt, target, title) => {
    const name = share(target);
    if (!name) return undefined;
    shared++;
    return `![${alt}](${ATTACHMENT_SCHEME}${opts.selfId}/${name}${title})`;
  });
  return { text: out, shared };
}

/** `text` with each picture outside code given to `swap` (its alt, target and title part): undefined keeps it as written. */
function eachImage(text: string, swap: (alt: string, target: string, title: string) => string | undefined): string {
  const rewrite = (part: string): string =>
    part.replace(MD_IMAGE, (whole, alt: string, angled: string | undefined, bare: string | undefined, title: string) => swap(alt, angled ?? bare ?? '', title) ?? whole);
  let out = '';
  let at = 0;
  for (const m of text.matchAll(CODE)) {
    out += rewrite(text.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + rewrite(text.slice(at));
}

/** How many of a wrong path's last parts are tried under the run's folder (`.beluga/scratch/pr-12/shot.png` is 4). */
const MAX_TAIL = 8;

/** An image file at `file` (links followed)? */
function imageFileAt(file: string): boolean {
  try {
    return isAttachmentName(path.basename(file)) && statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Where a picture an answer names by a wrong path really is (BLG-1299): an agent sometimes writes
 * its folder a little wrong (`…/worktrees/…` for `…/workspaces/…`), so the picture never showed.
 * The path's last parts are tried under each of `roots` (the run's own folders), the longest first,
 * then the bare name in their scratch folder. Only image files inside `roots` are found; a stat
 * each, no folder is listed.
 */
export function findImage(file: string, roots: readonly string[]): string | undefined {
  // Both separators: an agent on Windows often writes its paths with `/`.
  const parts = file.split(/[\\/]+/).filter(Boolean);
  for (const root of roots) {
    for (let n = Math.min(MAX_TAIL, parts.length - 1); n >= 1; n--) {
      const tail = parts.slice(-n);
      if (tail.includes('..')) continue;
      const there = path.join(root, ...tail);
      if (there !== file && imageFileAt(there) && insideAny(realpathSync.native(there), [root])) return there;
    }
  }
  return undefined;
}

/** A path as a Markdown image target: in <…> when it has spaces or brackets. */
const asTarget = (file: string): string => (/[\s()<>]/.test(file) ? `<${file}>` : file);

/**
 * The answer with each picture whose path is wrong pointed at the file it means, found under `roots`
 * (see findImage). A path that's right, a web picture, or one not found stays as written.
 */
export function fixImagePaths(text: string, roots: readonly string[]): { text: string; fixed: number } {
  if (!text.includes('![') || !roots.length) return { text, fixed: 0 };
  let fixed = 0;
  const out = eachImage(text, (alt, target, title) => {
    const file = localPath(target);
    if (!file || existsSync(file)) return undefined;
    const found = findImage(file, roots);
    if (!found) return undefined;
    fixed++;
    return `![${alt}](${asTarget(found)}${title})`;
  });
  return { text: out, fixed };
}

/** Is `file` inside one of `roots` (each resolved, links followed when it can be)? */
export function insideAny(file: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    let real: string;
    try {
      real = realpathSync.native(root);
    } catch {
      real = path.resolve(root);
    }
    const rel = path.relative(real, file);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

export interface AnswerImagesDeps {
  readonly selfId: () => string;
  /** Who else reads a turn in `channel` (none: the answer stays as written). */
  readonly readers: (channel: string) => readonly string[];
  /** Folders a friend's ask may show pictures from (projects, worktrees, shared folders). */
  readonly roots: () => readonly string[];
  /** Let `readers` fetch the copies. */
  readonly serve: (readers: readonly string[]) => void;
  readonly dir?: string;
}

/**
 * For AgentHost's `shareImages`: a turn others read gets its pictures shared with them. Your own ask
 * may show any picture on this computer (you see the answer as they do); a friend's ask only the
 * ones in your projects, worktrees and shared folders, so naming a path never sends anything else.
 */
export function answerImages(deps: AnswerImagesDeps): (text: string, channel: string, requester: string) => string {
  return (text, channel, requester) => {
    const readers = deps.readers(channel);
    if (!readers.length || !text.includes('![')) return text;
    const self = deps.selfId();
    const out = shareAnswerImages(text, { selfId: self, mayShare: (real) => requester === self || insideAny(real, deps.roots()), ...(deps.dir ? { dir: deps.dir } : {}) });
    if (out.shared) deps.serve(readers);
    return out.text;
  };
}
