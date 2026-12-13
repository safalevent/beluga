import { constants } from 'node:fs';
import { lstat, mkdir, open as openFile } from 'node:fs/promises';
import path from 'node:path';
import { type PreviewResult, renderProblem } from '../shared/preview/opened.js';
import { DESKTOP, type PreviewRef, pageLike, parsePreviewRef, previewTitle, stillName } from '../shared/preview/ref.js';

/**
 * Your agent checks a preview before it shows one (its `check_preview` tool, BLG-1269): the block
 * it means to write is built here, then drawn off screen in the Mac window (its `drawPreview`
 * capability), and the agent hears whether it drew, why not, and where its picture is, so it can
 * look. One that can't draw is fixed, or shown as a screenshot instead: what you see in the chat
 * is something that works.
 */

/** What the window says it drew (packages/mac/src/components/preview/draw-check.ts). */
export interface DrawnFrame {
  readonly drawn: boolean;
  /** How tall the drawing is (CSS pixels). */
  readonly height?: number;
  /** Its picture, a PNG data URL. */
  readonly png?: string;
  /** Why it stopped while drawing (the frame's error). */
  readonly error?: { readonly message: string; readonly stack?: string };
  /** Callbacks and notes that fired while it drew (a failed fetch, say). */
  readonly events?: readonly string[];
  /** It never said it drew, in time. */
  readonly timedOut?: boolean;
  /** How many things in it you can use (buttons, fields, tabs…). */
  readonly controls?: number;
  /** The picture's density (2: taken at twice its size, on a Retina screen). */
  readonly scale?: number;
}

/** What a frame to draw needs: where the preview is, and the props it starts with. */
export interface DrawRequest {
  readonly url: string;
  readonly props: Readonly<Record<string, unknown>>;
  /** How wide to draw it (a page: a desktop's; else a chat column's). */
  readonly width?: number;
}

export interface CheckDeps {
  /** Build a preview (preview/manager.ts open), in the worktree `within` names (else this conversation's). */
  readonly open: (spec: { target: PreviewRef['target']; props?: Readonly<Record<string, unknown>>; css?: string; wrap?: string; scene?: string }, within?: string) => Promise<PreviewResult>;
  /** Draw it in a Beluga window off screen; absent (or rejecting) when no window can. */
  readonly draw?: (frame: DrawRequest) => Promise<unknown>;
  /** Where its picture is kept (the worktree's .beluga/scratch/previews), absolute. */
  readonly pictures?: string;
  /** Where a named worktree keeps its pictures (`in: …`), when the block names one. */
  readonly picturesIn?: (within: string) => Promise<string | undefined>;
}

const PNG = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Drawn this short, it shows nothing (the stage alone is 40: its padding, preview/runtime.ts). */
const EMPTY_HEIGHT = 44;

/** A picture written into `dir` as `file` (never through a link): its path, or nothing. */
async function savePicture(dir: string, file: string, png: string): Promise<string | undefined> {
  if (!png.startsWith(PNG)) return undefined;
  const bytes = Buffer.from(png.slice(PNG.length), 'base64');
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) return undefined;
  const there = await lstat(dir).catch(() => undefined);
  if (there && !there.isDirectory()) return undefined;
  if (!there) await mkdir(dir, { recursive: true });
  const out = path.join(dir, file);
  const was = await lstat(out).catch(() => undefined);
  if (was && !was.isFile()) return undefined;
  const handle = await openFile(out, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  return out;
}

const asFrame = (v: unknown): DrawnFrame | undefined => (v && typeof v === 'object' && typeof (v as DrawnFrame).drawn === 'boolean' ? (v as DrawnFrame) : undefined);

/** Check a ```beluga-preview block's text: whether it draws, in words for the agent. */
export async function checkPreview(block: string, deps: CheckDeps): Promise<{ readonly ok: boolean; readonly text: string }> {
  const ref = parsePreviewRef(block.replace(/^```[\w-]*\n?|\n?```\s*$/g, ''));
  if (!ref) return { ok: false, text: 'That block doesn’t read: its first line must be a component file, an .html file of the worktree, or a page on this computer (http://localhost:…).' };
  const title = previewTitle(ref);
  const opened = await deps.open({ target: ref.target, ...(ref.props ? { props: ref.props } : {}), ...(ref.css ? { css: ref.css } : {}), ...(ref.wrap ? { wrap: ref.wrap } : {}), ...(ref.scene ? { scene: ref.scene } : {}) }, ref.in);
  if (!opened.ok) return { ok: false, text: `It can’t draw: ${opened.title}. ${opened.detail}${opened.forClaude ? `\n\n${opened.forClaude}` : ''}\n\nFix it, or show a screenshot instead and say why.` };
  // A page (an .html file, a dev server) answers when it loads: built and served is as far as a check goes.
  if (opened.kind !== 'component') return { ok: true, text: `${title} is served and will load in the chat. Show the block.` };
  const name = opened.component?.name ?? title;
  if (!deps.draw) return { ok: true, text: `${name} builds. No Beluga window is open to draw it, so whether it draws isn’t known: show the block, or a screenshot if you need to be sure.` };
  const page = pageLike(ref.target.kind === 'component' ? ref.target.file : undefined, name);
  const frame = asFrame(await deps.draw({ url: opened.url, props: opened.props ?? {}, ...(page ? { width: DESKTOP } : {}) }).catch(() => undefined));
  if (!frame) return { ok: true, text: `${name} builds, but no Beluga window could draw it just now, so whether it draws isn’t known.` };
  if (frame.error) {
    const p = renderProblem(name, frame.error.message, frame.error.stack ?? '');
    return { ok: false, text: `It builds but doesn’t draw: ${p.title}. ${p.detail}\n\n${p.forClaude ?? frame.error.message}\n\nFix it (a scene with sample data, or a preview-wrapper), or show a screenshot instead and say why.` };
  }
  if (!frame.drawn) return { ok: false, text: `${name} builds but never drew${frame.timedOut ? ' in time' : ''}: it may wait for data that never comes. Give it data in a scene, or show a screenshot instead.` };
  // Kept where the live block's first picture is looked for (it shows at once, then turns live behind it).
  const still = stillName(ref.target, ref.scene);
  // A named worktree's picture goes in its own scratch folder, where its block's picture is looked for.
  const pictures = ref.in && deps.picturesIn ? await deps.picturesIn(ref.in).catch(() => undefined) : deps.pictures;
  const picture = frame.png && pictures ? await savePicture(pictures, still, frame.png).catch(() => undefined) : undefined;
  // And a copy for the answer itself, named by its density (the chat shows an @2x picture at half
  // its pixels, as macOS names Retina pictures), so it's sharp at its own size.
  const scale = frame.scale && frame.scale >= 2 ? 2 : 1;
  const forChat = picture && scale === 2 && pictures ? await savePicture(pictures, still.replace(/\.png$/, '@2x.png'), frame.png!).catch(() => undefined) : picture;
  const empty = frame.height !== undefined && frame.height < EMPTY_HEIGHT;
  const controls = frame.controls ?? 0;
  // The cheapest way that shows what matters: its picture when there's nothing in it to use, live when there is.
  const how =
    controls === 0 && forChat
      ? `Nothing in it is to click or type in: show its picture instead of the block, as a Markdown image on its own line: ![${name}](${forChat}). It costs nothing to show.`
      : controls === 0
        ? 'Nothing in it is to click or type in, but its picture couldn’t be kept: show the block.'
        : `It has ${controls} thing${controls === 1 ? '' : 's'} to use (buttons, fields, tabs…): show the block, so it’s live.${forChat ? ` If only its look matters here, its picture will do: ![${name}](${forChat}).` : ''}`;
  const notes = [
    empty ? `It drew nothing visible (height ${frame.height}): with these props it may show nothing. Give it props or a scene that show something.` : `It draws (${frame.height ?? '?'} px tall).`,
    ...(picture ? [`Its picture is ${forChat ?? picture}; Read it only if you need to see that it looks right.`] : []),
    ...(frame.events?.length ? [`While drawing: ${frame.events.slice(0, 5).join('; ')}.`] : []),
    ...(empty ? [] : [how]),
  ];
  return { ok: !(frame.height !== undefined && frame.height < EMPTY_HEIGHT), text: notes.join('\n') };
}
