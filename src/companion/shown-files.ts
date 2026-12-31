import path from 'node:path';
import { parseAttachmentHref } from '../shared/attachment-links.js';
import { STILLS_DIR, STILL_SCHEME } from '../shared/preview/ref.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import type { OutputView, ProseView } from './protocol.js';
import type { ConvOutput, ViewContext } from './views.js';

/**
 * Files Claude's words show or name, as refs the phone fetches: it can't open a path on the
 * computer. A picture (`![Home](/…/home.png)`) stays a picture, now `![Home](out:…)`. A video goes
 * as a link alone (`[Clip](out:…)`): an older phone reads that as its words, and never downloads a
 * whole video as if it were a picture. A path in inline code that names one of the conversation's
 * outputs keeps its words. `files` says what each is, by its ref or by the code as written (1.95).
 *
 * The refs are handed out by the same rules as any output (never secrets), checked again when
 * they're fetched. What may not go says so in words, without its path.
 */

/** Inline code (left as it is, unless it names an output), or `![alt](src "title")`, src maybe in `<…>`. */
const CODE_OR_PICTURE = /`([^`\n]+)`|!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/g;
const MAX_FILES = 200;
const CANT_SHOW = 'can’t be shown on the phone';

/** Whose words, and where they were written. */
export interface ShownFrom {
  readonly refs: ViewContext['refs'];
  /** Your own peer id: only your copies are on this computer. */
  readonly selfId?: string;
  /** The folder the conversation works in. */
  readonly cwd?: string;
  readonly outputs: readonly ConvOutput[];
}

const slashes = (p: string): string => p.replace(/\\/g, '/');
const isAbsolute = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:[\\/]|^\\\\/.test(p);
/** `~` is your home, on Windows too (USERPROFILE: it has no $HOME). */
const fromHome = (p: string): string => p.replace(/^~(?=[\\/])/, () => process.env.HOME || process.env.USERPROFILE || '~');

/** A picture's target as a path: file:///C:/x is C:/x on Windows. */
function targetPath(src: string): string {
  const p = fromHome(src.replace(/^file:\/\//, '').replace(/^\/(?=[A-Za-z]:[\\/])/, ''));
  try {
    return decodeURI(p);
  } catch {
    return p;
  }
}

/** The conversation's outputs by full path, and by the path from the folder each is in (the newest wins). */
function outputsByPath(outputs: readonly ConvOutput[]): ReadonlyMap<string, ConvOutput> {
  const out = new Map<string, ConvOutput>();
  for (const o of outputs) {
    const rel = o.cwd ? slashes(path.relative(o.cwd, o.path)) : '';
    // A bare name is a word more often than a file: only a path with a folder in it counts.
    for (const key of [slashes(o.path), ...(rel.includes('/') && !rel.startsWith('../') ? [rel] : [])]) if (!out.has(key)) out.set(key, o);
  }
  return out;
}

/** Shows files for one conversation; its outputs are looked through once, and only when words may name one. */
export function fileShower(from: ShownFrom): (prose: ProseView) => ProseView {
  let known: ReadonlyMap<string, ConvOutput> | undefined;
  const outputNamed = (p: string): ConvOutput | undefined => (known ??= outputsByPath(from.outputs)).get(slashes(p).replace(/^\.\//, ''));
  const viewOf = (o: ConvOutput): OutputView | undefined => {
    const cwd = o.cwd ?? from.cwd;
    return from.refs.output(o.path, { ...(o.size !== undefined ? { size: o.size } : {}), ...(o.ts !== undefined ? { ts: o.ts } : {}), ...(cwd ? { cwd } : {}) });
  };

  /** The file a picture's target names, or undefined when it may not go to the phone. */
  const shownAt = (src: string): OutputView | undefined => {
    const sent = parseAttachmentHref(src);
    if (sent) return sent.owner === from.selfId ? from.refs.copy?.(sent.file) : undefined;
    const p = targetPath(src);
    const known = outputNamed(p);
    return known ? viewOf(known) : isAbsolute(p) ? from.refs.output(p, from.cwd ? { cwd: from.cwd } : {}) : undefined;
  };

  return (prose) => {
    if (!/`|!\[/.test(prose.text)) return prose;
    const files: Record<string, OutputView> = {};
    const keep = (key: string, file: OutputView): void => {
      if (Object.keys(files).length < MAX_FILES) files[key] = file;
    };
    const text = prose.text.replace(CODE_OR_PICTURE, (all, code: string | undefined, alt: string, angled: string | undefined, bare: string | undefined) => {
      if (code !== undefined) {
        const named = /[\\/]/.test(code) ? outputNamed(fromHome(code.trim())) : undefined;
        const file = named && viewOf(named);
        if (file) keep(code, file);
        return all;
      }
      const src = angled ?? bare ?? '';
      // A live preview (strip.ts): its newest picture, from the worktree's scratch folder, else in words.
      if (src.startsWith(STILL_SCHEME)) {
        const name = src.slice(STILL_SCHEME.length);
        const still = from.cwd && /^[\w.-]+\.png$/.test(name) ? from.refs.output(path.join(from.cwd, SCRATCH_DIR, STILLS_DIR, name), { cwd: from.cwd }) : undefined;
        return still?.kind === 'image' ? `![${alt}](${still.ref})` : `_${alt}._`;
      }
      const file = shownAt(src);
      if (file?.kind === 'image' || file?.kind === 'video') {
        keep(file.ref, file);
        return file.kind === 'image' ? `![${alt}](${file.ref})` : `[${alt || file.name}](${file.ref})`;
      }
      // A web picture, or a path nobody here knows: as written.
      return parseAttachmentHref(src) || isAbsolute(targetPath(src)) ? `${alt || 'A picture'} (${CANT_SHOW})` : all;
    });
    if (text === prose.text && !Object.keys(files).length) return prose;
    return { ...prose, text, ...(Object.keys(files).length ? { files } : {}) };
  };
}
