import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { insideFile, packageMajor, resolveImport, aliasesOf, isTailwindEntry, GLOBAL_CSS } from './project.js';

/**
 * The app a component belongs to, and what that app puts around every screen it draws: its
 * global stylesheets, its fonts and the classes on its <html> and <body>. A preview draws the
 * component with all of it, so it looks as it does in the app (not as bare HTML).
 *
 * The app is the nearest folder above the component with a package.json, inside the worktree: a
 * monorepo's `web/` or `apps/site/`, or the worktree itself. What the app loads is read from its
 * entry files (a Next root layout or _app, a Vite index.html and the script it loads, src/main),
 * never guessed from file names first. A shared package (a design system) that has no entry of
 * its own draws with the app in the worktree that depends on it. Only files inside the worktree
 * are read, never a secret.
 */

export interface AppShell {
  /** The app's folder (absolute): where its packages, Tailwind and aliases are found from. */
  readonly dir: string;
  /** Global stylesheets it loads, absolute, in the order it loads them. */
  readonly css: readonly string[];
  /** The root layout's font setup (next/font, geist), as code run from `fontDir`. */
  readonly fonts?: { readonly code: string; readonly dir: string };
  /** Classes the app puts on <html> and <body> that colour and set text (never layout). */
  readonly htmlClass: readonly string[];
  readonly bodyClass: readonly string[];
  /** The files it was read from (watched: a change there redraws the preview). */
  readonly from: readonly string[];
}

const SCRIPT = ['tsx', 'ts', 'jsx', 'js', 'mjs'];
/** Where apps start, by convention, in the order they're looked for. */
const ENTRIES = [
  ...['app/layout', 'src/app/layout', 'pages/_app', 'src/pages/_app'].flatMap((b) => SCRIPT.map((e) => `${b}.${e}`)),
  ...['src/main', 'src/index', 'main', 'index', 'src/client', 'app/root', 'src/root'].flatMap((b) => SCRIPT.map((e) => `${b}.${e}`)),
  'src/routes/+layout.svelte',
  'src/App.vue',
];
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', '.turbo', '.beluga', 'coverage', '.svelte-kit', 'target']);

/** The nearest folder above `file` with a package.json, inside the worktree (the worktree itself at the latest). */
export function appDirOf(worktree: string, file: string): string {
  // Real paths on both sides (a worktree in /var is /private/var).
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const top = real(worktree);
  let dir = path.dirname(real(file));
  while (dir.startsWith(top) && dir !== top) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return top;
}

/** A side-effect import of a stylesheet: `import './globals.css'` (never `import s from './x.module.css'`). */
const CSS_IMPORT = /^\s*import\s+(['"])([^'"\n]+\.css)\1\s*;?/gm;

/** Stylesheets a file imports for their effect, resolved: files of the worktree or of its packages. */
export function cssImportsOf(worktree: string, file: string, src: string, aliases = aliasesOf(worktree)): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(CSS_IMPORT)) {
    const spec = m[2]!;
    if (/\.module\.css$/.test(spec)) continue;
    const local = resolveImport(worktree, file, spec, aliases);
    if (local) {
      out.push(local);
      continue;
    }
    if (spec.startsWith('.') || spec.startsWith('/')) continue;
    try {
      const found = createRequire(file).resolve(spec);
      if (found.split(path.sep).includes('node_modules') && existsSync(found)) out.push(found);
    } catch {
      /* a package that isn't there, or doesn't export it: left out */
    }
  }
  return out;
}

/** Classes worth carrying from the app's <html>/<body>: colours, fonts, smoothing (never layout or size). */
const KEEP_CLASS = /^(?:[\w-]+:)*(?:bg-|text-|font-|tracking-|leading-|accent-|caret-|scheme-|selection:|antialiased$|subpixel-antialiased$|dark$|light$)/;

/** The class names a tag carries in JSX or HTML (static parts only: `${font.variable}` is left out). */
export function tagClasses(src: string, tag: 'html' | 'body'): string[] {
  const open = new RegExp(`<${tag}\\b([^>]*)>`, 'i').exec(src);
  if (!open) return [];
  const attrs = open[1]!;
  const attr = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([\s\S]*?)\}\s*(?=[\w-]+\s*=|\/?$|\{))/i.exec(attrs.trim() + ' ');
  if (!attr) return [];
  const text = attr[1] ?? attr[2] ?? (attr[3] ?? '').replace(/\$\{[^}]*\}/g, ' ').match(/["'`]([^"'`]*)["'`]/g)?.map((s) => s.slice(1, -1)).join(' ') ?? '';
  return [...new Set(text.split(/\s+/).filter((c) => c && KEEP_CLASS.test(c)))];
}

/** Font modules a Next layout sets up its fonts with. */
const FONT_MODULE = /^(next\/font\/(google|local)|geist\/font\/[\w-]+|@next\/font\/.+)$/;

/**
 * The root layout's fonts as code to run before the component: its font imports, and the calls
 * that make each font (`const inter = Inter({ variable: '--font-inter' })`). Run in the preview,
 * the next/font stand-in (plugins.ts) sets each font's CSS variable, so `font-sans` reads it.
 */
export function fontSetupOf(src: string): string | undefined {
  const imports: string[] = [];
  const names: string[] = [];
  for (const m of src.matchAll(/^\s*import\s+([^'";]+?)\s+from\s+(['"])([^'"]+)\2\s*;?/gm)) {
    if (!FONT_MODULE.test(m[3]!)) continue;
    imports.push(`import ${m[1]!.trim()} from ${JSON.stringify(m[3])};`);
    const clause = m[1]!.replace(/\btype\s+\w+\s*,?/g, '');
    const named = /\{([^}]*)\}/.exec(clause)?.[1] ?? '';
    const def = /^\s*([A-Za-z_$][\w$]*)/.exec(clause.replace(/\{[^}]*\}/, ''))?.[1];
    for (const n of named.split(',')) {
      const local = n.trim().split(/\s+as\s+/).pop()?.trim();
      if (local && /^[A-Za-z_$][\w$]*$/.test(local)) names.push(local);
    }
    if (def) names.push(def);
  }
  if (!imports.length) return undefined;
  const calls: string[] = [];
  for (const name of names) {
    const re = new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\s*\\(\\s*\\{`, 'g');
    for (const m of src.matchAll(re)) {
      const end = balancedEnd(src, m.index! + m[0].length - 1);
      if (end > 0 && src[end + 1] === ')') calls.push(`${src.slice(m.index!, end + 2)};`);
    }
  }
  // Fonts made on import (geist's GeistSans) need only be named once to run.
  return [...imports, ...calls, `void [${names.join(', ')}];`].join('\n');
}

/** Where the object literal opening at `start` ends (its closing brace), skipping strings; -1 if it doesn't. */
function balancedEnd(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

const read = (file: string): string | undefined => {
  try {
    return statSync(file).size > 512 * 1024 ? undefined : readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** A Vite app's index.html: the script it starts, its stylesheets, and its <html>/<body> classes. */
function htmlEntry(worktree: string, dir: string): { scripts: string[]; css: string[]; html: string } | undefined {
  const file = insideFile(worktree, path.join(dir, 'index.html'));
  const html = file && read(file);
  if (!html) return undefined;
  const at = (src: string): string | undefined => insideFile(worktree, path.join(dir, src.replace(/^\//, '').split('?')[0]!));
  const scripts = [...html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/gi), ...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/gi)].map((m) => at(m[1]!)).filter((f): f is string => Boolean(f));
  const css = [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"'#?]+\.css)["']/gi)].map((m) => at(m[1]!)).filter((f): f is string => Boolean(f));
  return { scripts: [...new Set(scripts)], css, html };
}

/** What an app loads around every screen, read from its entries (empty when it has none). */
export function readShell(worktree: string, dir: string): AppShell {
  const aliases = aliasesOf(dir);
  const css: string[] = [];
  const from: string[] = [];
  let htmlClass: string[] = [];
  let bodyClass: string[] = [];
  let fonts: AppShell['fonts'];
  const add = (files: readonly string[]): void => {
    for (const f of files) if (!css.includes(f)) css.push(f);
  };
  const page = htmlEntry(worktree, dir);
  const entries: string[] = [];
  if (page) {
    from.push(path.join(dir, 'index.html'));
    add(page.css);
    entries.push(...page.scripts);
    htmlClass = tagClasses(page.html, 'html');
    bodyClass = tagClasses(page.html, 'body');
  }
  for (const rel of ENTRIES) {
    const file = insideFile(worktree, path.join(dir, rel));
    if (file && !entries.includes(file)) entries.push(file);
  }
  // The first entries that load something are the app's (a Next root layout, or Vite's script).
  for (const file of entries) {
    const src = read(file);
    if (!src) continue;
    const sheets = cssImportsOf(worktree, file, src, aliases);
    const setup = /layout\.|_app\.|root\./.test(path.basename(file)) ? fontSetupOf(src) : undefined;
    const htmlC = tagClasses(src, 'html');
    const bodyC = tagClasses(src, 'body');
    if (!sheets.length && !setup && !htmlC.length && !bodyC.length) continue;
    from.push(file);
    add(sheets);
    if (setup && !fonts) fonts = { code: setup, dir: path.dirname(file) };
    if (htmlC.length && !htmlClass.length) htmlClass = htmlC;
    if (bodyC.length && !bodyClass.length) bodyClass = bodyC;
    if (css.length) break;
  }
  // No entry says: the stylesheet Tailwind is set up in, where apps keep it by convention.
  if (!css.length && packageMajor(dir, 'tailwindcss')) {
    for (const rel of GLOBAL_CSS) {
      const file = insideFile(worktree, path.join(dir, rel));
      const src = file && read(file);
      if (file && src && isTailwindEntry(src)) {
        css.push(file);
        break;
      }
    }
  }
  return { dir, css, ...(fonts ? { fonts } : {}), htmlClass, bodyClass, from };
}

const nameOf = (dir: string): string | undefined => {
  try {
    return (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string }).name;
  } catch {
    return undefined;
  }
};

/** The worktree's package folders (a monorepo's apps and packages), a few levels down. */
export function packageDirs(worktree: string, depth = 3): string[] {
  const out: string[] = [];
  const walk = (dir: string, left: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    if (dir !== worktree && names.includes('package.json')) out.push(dir);
    if (!left) return;
    for (const n of names) {
      if (SKIP_DIRS.has(n) || n.startsWith('.')) continue;
      const sub = path.join(dir, n);
      try {
        if (statSync(sub).isDirectory()) walk(sub, left - 1);
      } catch {
        /* gone */
      }
    }
  };
  walk(worktree, depth);
  return out;
}

/** An app in the worktree that uses the package at `dir` (its name in the app's dependencies) and has a shell. */
function consumerShell(worktree: string, dir: string): AppShell | undefined {
  const name = nameOf(dir);
  if (!name) return undefined;
  for (const other of packageDirs(worktree)) {
    if (other === dir) continue;
    let deps: Record<string, unknown> = {};
    try {
      const pkg = JSON.parse(readFileSync(path.join(other, 'package.json'), 'utf8')) as Record<string, Record<string, unknown> | undefined>;
      deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    } catch {
      continue;
    }
    if (!(name in deps)) continue;
    const shell = readShell(worktree, other);
    if (shell.css.length) return shell;
  }
  return undefined;
}

/**
 * The app `file` belongs to and its shell. A shared package with no shell of its own (a design
 * system) borrows the shell of an app in the worktree that uses it, so its parts draw styled.
 */
export function appShellOf(worktree: string, file: string): AppShell {
  const dir = appDirOf(worktree, file);
  const own = readShell(worktree, dir);
  if (own.css.length || own.fonts) return own;
  const top = appDirOf(worktree, path.join(worktree, 'package.json'));
  if (dir !== top) {
    const borrowed = consumerShell(worktree, dir);
    if (borrowed) return borrowed;
    const topShell = readShell(worktree, top);
    if (topShell.css.length) return topShell;
  }
  return own;
}

/**
 * The module a preview runs before the component (bundle.ts entryOf): the app's stylesheets, its
 * fonts, and its <html>/<body> classes. Its imports resolve from `dir`.
 */
export function shellModule(shell: AppShell): { readonly contents: string; readonly dir: string } {
  const dir = shell.fonts?.dir ?? shell.dir;
  const lines = [
    ...shell.css.map((f) => `import ${JSON.stringify(f)};`),
    ...(shell.fonts ? [shell.fonts.code] : []),
    ...(shell.htmlClass.length ? [`document.documentElement.classList.add(...${JSON.stringify(shell.htmlClass)});`] : []),
    ...(shell.bodyClass.length ? [`document.body.classList.add(...${JSON.stringify(shell.bodyClass)});`] : []),
  ];
  return { contents: lines.join('\n') || 'export {};', dir };
}
