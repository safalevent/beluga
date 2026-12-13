import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * Next.js's framework modules, as plain React: what a component uses them for, without Next's
 * server. Links and router pushes show as events; fonts are real where the project has their
 * files (next/font/local, geist), and otherwise set their CSS variable to the family by name, so
 * `font-sans` reads it (and draws it when this Mac has the font). Server-only modules
 * (next/headers, next/cache, server-only) are quiet stand-ins, so a shared file that imports them
 * still draws.
 */

/** Virtual modules' text by path (the app shell's font setup): read instead of the disk. */
export type VirtualSources = ReadonlyMap<string, string>;

/** The names a file imports from a module (`import { Inter, Roboto } from 'next/font/google'`). */
export function namedImports(importer: string, spec: string, virtual?: VirtualSources): string[] {
  let src: string;
  try {
    src = virtual?.get(importer) ?? readFileSync(importer, 'utf8');
  } catch {
    return [];
  }
  const re = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${spec.replace(/[/$]/g, '\\$&')}['"]`, 'g');
  return [...src.matchAll(re)].flatMap((m) => m[1]!.split(',').map((p) => p.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim()).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n)));
}

const NOTE = `const note = (what, to) => window.__belugaPreview && window.__belugaPreview.note(what, String(to ?? ''));`;

const NEXT: Readonly<Record<string, string>> = {
  'next/image': `import { createElement, forwardRef } from 'react';
const Image = forwardRef(function Image({ src, alt = '', width, height, fill, priority, placeholder, blurDataURL, quality, loader, unoptimized, sizes, style, overrideSrc, onLoadingComplete, ...rest }, ref) {
  const url = typeof src === 'object' && src ? src.src : src;
  const fit = fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' } : {};
  return createElement('img', { ref, src: url, alt, width, height, sizes, style: { ...fit, ...style }, ...rest });
});
export const getImageProps = (p) => ({ props: { ...p, src: typeof p.src === 'object' && p.src ? p.src.src : p.src } });
export default Image;`,
  'next/link': `import { createElement, forwardRef } from 'react';
${NOTE}
const Link = forwardRef(function Link({ href, as, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, onNavigate, onClick, children, ...rest }, ref) {
  const to = typeof href === 'string' ? href : (href && href.pathname) || '#';
  return createElement('a', { ref, href: to, ...rest, onClick: (e) => { e.preventDefault(); onClick && onClick(e); note('navigate', to); } }, children);
});
export const useLinkStatus = () => ({ pending: false });
export default Link;`,
  'next/navigation': `${NOTE}
const router = { push: (to) => note('navigate', to), replace: (to) => note('navigate', to), back: () => note('back'), forward: () => note('forward'), refresh: () => note('refresh'), prefetch: () => undefined };
export const useRouter = () => router;
export const usePathname = () => '/';
export const useSearchParams = () => new URLSearchParams();
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export const useServerInsertedHTML = () => undefined;
export const redirect = (to) => note('navigate', to);
export const permanentRedirect = redirect;
export const notFound = () => note('not found');
export const forbidden = () => note('forbidden');
export const unauthorized = () => note('unauthorized');
export const unstable_rethrow = () => undefined;
export const RedirectType = { push: 'push', replace: 'replace' };
export class ReadonlyURLSearchParams extends URLSearchParams {}`,
  'next/router': `${NOTE}
const router = { pathname: '/', route: '/', asPath: '/', query: {}, isReady: true, isFallback: false, isPreview: false, basePath: '', locale: undefined, push: async (to) => (note('navigate', to), true), replace: async (to) => (note('navigate', to), true), back: () => note('back'), reload: () => note('refresh'), prefetch: async () => undefined, beforePopState: () => undefined, events: { on() {}, off() {}, emit() {} } };
export const useRouter = () => router;
export const withRouter = (C) => C;
export default router;`,
  'next/head': `export default function Head() { return null; }`,
  'next/script': `export default function Script() { return null; }`,
  'next/form': `import { createElement, forwardRef } from 'react';
${NOTE}
export default forwardRef(function Form({ action, replace, scroll, prefetch, onSubmit, ...rest }, ref) {
  return createElement('form', { ref, ...rest, onSubmit: (e) => { e.preventDefault(); onSubmit && onSubmit(e); note('submit', typeof action === 'string' ? action : ''); } });
});`,
  'next/dynamic': `import { createElement, lazy, Suspense } from 'react';
export default function dynamic(loader, options = {}) {
  const L = lazy(() => (typeof loader === 'function' ? loader() : loader).then((m) => ({ default: m && m.default ? m.default : m })));
  const Loading = options.loading;
  return function Dynamic(props) { return createElement(Suspense, { fallback: Loading ? createElement(Loading) : null }, createElement(L, props)); };
}`,
  'next/config': `export default function getConfig() { return { publicRuntimeConfig: {}, serverRuntimeConfig: {} }; }`,
  'next/error': `import { createElement } from 'react';
export default function Error({ statusCode, title }) { return createElement('p', null, (statusCode ? statusCode + ' · ' : '') + (title || 'Something went wrong')); }`,
  // Server-only modules a shared file may import: quiet stand-ins (a client preview never calls them for real).
  'next/headers': `const store = () => ({ get: () => undefined, getAll: () => [], has: () => false, set() {}, delete() {}, forEach() {}, entries: () => [][Symbol.iterator](), keys: () => [][Symbol.iterator](), [Symbol.iterator]: () => [][Symbol.iterator]() });
export const cookies = async () => store();
export const headers = async () => new Headers();
export const draftMode = async () => ({ isEnabled: false, enable() {}, disable() {} });`,
  'next/cache': `export const unstable_cache = (fn) => fn;
export const unstable_noStore = () => undefined;
export const revalidatePath = () => undefined;
export const revalidateTag = () => undefined;
export const updateTag = () => undefined;
export const refresh = () => undefined;
export const cacheLife = () => undefined;
export const cacheTag = () => undefined;`,
  'next/server': `export const connection = async () => undefined;
export const after = () => undefined;
export class NextResponse extends Response { static json(body, init) { return new Response(JSON.stringify(body), init); } static redirect() { return new Response(null); } static next() { return new Response(null); } }
export class NextRequest extends Request {}
export const userAgent = () => ({ isBot: false, ua: navigator.userAgent, browser: {}, device: {}, engine: {}, os: {}, cpu: {} });`,
};
/** Marker packages that only say where code may run. */
const EMPTY = /^(server-only|client-only)$/;

/** What every font module shares: a style per font, and the font's CSS variable on the page. */
const FONT_RUNTIME = `const F = (window.__belugaFonts ??= { n: 0 });
const put = (css) => { const s = document.createElement('style'); s.setAttribute('data-beluga-font', ''); s.textContent = css; document.head.appendChild(s); };
const fallbackOf = (o, mono) => (o.fallback && o.fallback.length ? o.fallback.join(', ') : mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'system-ui, -apple-system, sans-serif');
function made(family, o, faces, mono) {
  const n = ++F.n;
  const stack = "'" + family + "', " + fallbackOf(o, mono);
  let css = faces.join('\\n') + '\\n.__bf' + n + ' { font-family: ' + stack + '; }';
  if (o.variable) css += '\\n:root, .__bfv' + n + ' { ' + o.variable + ': ' + stack + '; }';
  put(css);
  const style = { fontFamily: stack };
  if (typeof o.weight === 'string' && !o.weight.includes(' ')) style.fontWeight = Number(o.weight) || o.weight;
  if (typeof o.style === 'string') style.fontStyle = o.style;
  return { className: '__bf' + n, variable: o.variable ? '__bfv' + n : '', style };
}`;

/** next/font/google: each font by its family's name (Geist_Mono is 'Geist Mono'). */
function googleModule(names: readonly string[]): string {
  const font = (n: string): string => `(o = {}) => made(${JSON.stringify(n.replace(/_/g, ' '))}, o, [], ${/mono|code/i.test(n)})`;
  return [FONT_RUNTIME, `export default ${font('Local')};`, ...names.map((n) => `export const ${n} = ${font(n)};`)].join('\n');
}

const FONT_FILE = /^[^'"`\n]+\.(woff2?|ttf|otf|eot)$/i;
const FORMAT: Readonly<Record<string, string>> = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype', eot: 'embedded-opentype' };

/**
 * next/font/local for one file that calls it: the font files it names come along (each a data URL,
 * so the frame needs nothing else), and localFont() draws @font-face rules for them.
 */
function localModule(importer: string, virtual?: VirtualSources): string {
  let src = '';
  try {
    src = virtual?.get(importer) ?? readFileSync(importer, 'utf8');
  } catch {
    /* nothing named: system fonts */
  }
  const files = [...new Set([...src.matchAll(/(["'])([^"'\n]+)\1/g)].map((m) => m[2]!).filter((s) => FONT_FILE.test(s)))];
  const imports = files.map((f, i) => `import f${i} from ${JSON.stringify(f.startsWith('.') || f.startsWith('/') ? f : `./${f}`)};`);
  const table = `const FILES = { ${files.map((f, i) => `${JSON.stringify(f)}: f${i}`).join(', ')} };`;
  return [
    FONT_RUNTIME,
    ...imports,
    table,
    `const FORMAT = ${JSON.stringify(FORMAT)};`,
    `export default function localFont(o = {}) {
  const family = o.variable ? o.variable.replace(/^--(font-)?/, '').replace(/-/g, ' ') : 'Local ' + (F.n + 1);
  const list = Array.isArray(o.src) ? o.src : [{ path: o.src, weight: o.weight, style: o.style }];
  const faces = list.flatMap((s) => {
    const url = s && FILES[s.path];
    if (!url) return [];
    const ext = String(s.path).split('.').pop().toLowerCase();
    return ['@font-face { font-family: ' + JSON.stringify(family) + '; src: url(' + url + ') format(' + JSON.stringify(FORMAT[ext] || 'woff2') + ');' + (s.weight || o.weight ? ' font-weight: ' + (s.weight || o.weight) + ';' : '') + ' font-style: ' + (s.style || o.style || 'normal') + '; font-display: ' + (o.display || 'swap') + '; }'];
  });
  return made(family, o, faces, /mono/i.test(family));
}`,
  ].join('\n');
}

/** `virtual`: modules that aren't on disk (the app shell), read for the names they import. */
export function nextPlugin(virtual?: VirtualSources): Plugin {
  return {
    name: 'beluga-next',
    setup(build) {
      build.onResolve({ filter: EMPTY }, (args) => ({ path: args.path, namespace: 'beluga-next' }));
      // A font module is one per file that imports it (each file names its own fonts and files).
      build.onResolve({ filter: /^(next|@next)\/(image|legacy\/image|link|navigation|router|head|script|form|dynamic|config|error|headers|cache|server|font\/.+)$/ }, (args) => {
        const spec = args.path.replace(/^@next\//, 'next/');
        return { path: spec.startsWith('next/font/') ? `${spec}?from=${args.importer}` : spec, namespace: 'beluga-next', pluginData: { importer: args.importer } };
      });
      build.onLoad({ filter: /.*/, namespace: 'beluga-next' }, (args) => {
        const importer = (args.pluginData as { importer?: string } | undefined)?.importer ?? '';
        const dir = path.dirname(importer) || process.cwd();
        if (EMPTY.test(args.path)) return { contents: 'export {};', loader: 'js' };
        if (args.path.startsWith('next/font/local')) return { contents: localModule(importer, virtual), loader: 'js', resolveDir: dir };
        if (args.path.startsWith('next/font/')) return { contents: googleModule(namedImports(importer, args.path.split('?')[0]!, virtual)), loader: 'js' };
        const shim = NEXT[args.path === 'next/legacy/image' ? 'next/image' : args.path];
        return { contents: shim ?? 'export default {};', loader: 'jsx', resolveDir: dir };
      });
    },
  };
}
