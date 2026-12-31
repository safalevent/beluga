import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { isSecretPath } from '../core/shares.js';
import { isInside } from './manifest.js';

/** Reading a plugin's own files: only inside its folder (links followed and checked), never a hidden or secret one. */

/** The most one file of a plugin may be to go to a page or the window. */
const MAX_FILE = 50 * 1024 * 1024;
/** The most a picture may be to be put into a style sheet or shown as an icon. */
const MAX_INLINE = 2 * 1024 * 1024;

export const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
};

/** The file's real path, or undefined when it isn't one of the plugin's to give. */
export function pluginFile(dir: string, rel: string): string | undefined {
  if (!isInside(rel) || rel.split('/').some((p) => p.startsWith('.') || p === '')) return undefined;
  try {
    const root = realpathSync(dir);
    const real = realpathSync(path.join(root, ...rel.split('/')));
    if (!real.startsWith(root + path.sep) || isSecretPath(path.relative(root, real))) return undefined;
    const st = statSync(real);
    return st.isFile() && st.size <= MAX_FILE ? real : undefined;
  } catch {
    return undefined;
  }
}

export function readPluginFile(dir: string, rel: string): { readonly body: Buffer; readonly type: string } | undefined {
  const real = pluginFile(dir, rel);
  const type = MIME[path.extname(rel).toLowerCase()];
  return real && type ? { body: readFileSync(real), type } : undefined;
}

/** The most a file dropped on a page may be. */
const MAX_DROP = 12 * 1024 * 1024;

/** A file you dropped on a plugin's page, as the page gets it in a browser: its name and what is in it, never where it is. */
export function droppedFile(file: string): { readonly name: string; readonly type: string; readonly base64: string } {
  const real = realpathSync(file);
  if (isSecretPath(file, real) || isSecretPath(real, real)) throw new Error('That file is private, so no plugin gets it');
  const st = statSync(real);
  if (!st.isFile()) throw new Error('Only files can be dropped here');
  if (st.size > MAX_DROP) throw new Error(`This file is too big: at most ${MAX_DROP / 1024 / 1024} MB`);
  return { name: path.basename(file), type: MIME[path.extname(file).toLowerCase()]?.split(';')[0] ?? 'application/octet-stream', base64: readFileSync(real).toString('base64') };
}

/** A picture as a `data:` URL. */
export function pictureOf(dir: string, rel: string): string | undefined {
  const f = readPluginFile(dir, rel);
  return f && f.type.startsWith('image/') && f.body.length <= MAX_INLINE ? `data:${f.type.split(';')[0]};base64,${f.body.toString('base64')}` : undefined;
}

/**
 * A style sheet for the window: its own pictures and fonts put in, everything from elsewhere left
 * out (`@import`, and a `url()` that isn't its own file), so a style can't tell anyone what's on screen.
 */
export function windowCss(dir: string, rel: string): { readonly css: string; readonly left: readonly string[] } {
  const f = readPluginFile(dir, rel);
  if (!f) throw new Error(`${rel} can't be read`);
  const left: string[] = [];
  const here = path.posix.dirname(rel);
  const text = f.body.toString('utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // An escape can spell url( or @import in a hundred ways, so there are none: only a string that is nothing but
  // characters by number ("\2022"), which can't spell a name wherever it stands.
  if (text.replace(/(["'])(\\[0-9a-f]{1,6}[ \t]?)+\1/gi, '').includes('\\')) throw new Error(`${rel} has a backslash (\\). Only a string of character numbers may have one, such as content: "\\2022".`);
  const css = text
    .replace(/@import\b[^;]*(;|$)/gi, (m) => (left.push(m.slice(0, 80)), ''))
    .replace(/(-webkit-)?image-set\s*\(/gi, (m) => (left.push(m), 'none('))
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi, (whole, a?: string, b?: string, c?: string) => {
      const to = (a ?? b ?? c ?? '').trim();
      if (/^data:(image|font)\//i.test(to) || to.startsWith('#')) return whole;
      const target = path.posix.normalize(path.posix.join(here, to.split(/[?#]/)[0]!));
      const own = /^[a-z][a-z0-9+.-]*:|^\/\//i.test(to) ? undefined : readPluginFile(dir, target);
      if (own && /^(image|font)\//.test(own.type) && own.body.length <= MAX_INLINE) return `url("data:${own.type.split(';')[0]};base64,${own.body.toString('base64')}")`;
      left.push(to.slice(0, 80));
      return 'none';
    });
  // One the pattern above didn't take apart (a quote left open, say): the browser might read it still.
  if (/url\(\s*(?!"data:|'data:|data:|["']?#)/i.test(css)) throw new Error(`${rel} has a url() Beluga can't read`);
  return { css, left };
}

/** Whether a folder is really there (and is one). */
export function isFolder(dir: string): boolean {
  try {
    return lstatSync(realpathSync(dir)).isDirectory();
  } catch {
    return false;
  }
}
