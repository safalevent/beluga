import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTACHMENT_SCHEME, MAX_PREVIEW_BYTES, isAttachmentName, roomAttachmentsDir } from './attachments.js';

/**
 * Pictures in an agent's answer that others see too. An agent shows a picture by its path on its
 * own computer (`![Login page](/Users/…/.beluga/scratch/01-login.png)`), so the people it answers on
 * other computers saw only its name. When the answer is done, a copy of each picture goes where they
 * (and only they) can fetch it, as images sent to the room do, and its link names that copy:
 * `![Login page](klaud-attachment:<owner>/<file>)`. Each computer then draws it.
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
  const rewrite = (part: string): string =>
    part.replace(MD_IMAGE, (whole, alt: string, angled: string | undefined, bare: string | undefined, title: string) => {
      const name = share(angled ?? bare ?? '');
      if (!name) return whole;
      shared++;
      return `![${alt}](${ATTACHMENT_SCHEME}${opts.selfId}/${name}${title})`;
    });
  let out = '';
  let at = 0;
  for (const m of text.matchAll(CODE)) {
    out += rewrite(text.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  out += rewrite(text.slice(at));
  return { text: out, shared };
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
