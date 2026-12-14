import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import { OUTSIDE } from './problems.js';
import { previewMayRead } from './project.js';

/**
 * What Vite gives a component that plain esbuild doesn't: `import.meta.env` (the build's mode, no
 * secrets: VITE_ values from .env files are never read; a public name is a placeholder),
 * `import.meta.glob` (the files it names,
 * found in the worktree), imports with `?url`, `?raw` and `?inline`, and `new URL('./x.png',
 * import.meta.url)`. Each draws as the app's own build would.
 */

/** import.meta.env as a production build has it (values from .env files are left out on purpose). */
export const VITE_DEFINE: Readonly<Record<string, string>> = {
  'import.meta.env': JSON.stringify({ MODE: 'production', DEV: false, PROD: true, SSR: false, BASE_URL: '/' }),
  'import.meta.hot': 'undefined',
};

/** The most an asset brought in with ?url may weigh (it travels inside the bundle). */
const MAX_INLINE = 4 * 1024 * 1024;
const SOURCE = /\.(m?[jt]sx?)$/;

/** One string or an array of them, as written: `'./a/*.ts'` or `['./a/*.ts', '!./a/skip.ts']`. */
function patternsOf(arg: string): string[] | undefined {
  const text = arg.trim();
  const one = /^(['"`])([^'"`]+)\1$/.exec(text);
  if (one) return [one[2]!];
  if (!text.startsWith('[')) return undefined;
  const all = [...text.matchAll(/(['"`])([^'"`]+)\1/g)].map((m) => m[2]!);
  return all.length ? all : undefined;
}

/** The options Vite's glob takes that change what it gives (eager, import, query). */
function optionsOf(arg: string | undefined): { eager: boolean; pick?: string; query: string } {
  const text = arg ?? '';
  const eager = /\beager\s*:\s*true\b/.test(text);
  const pick = /\bimport\s*:\s*(['"])([\w$]+)\1/.exec(text)?.[2];
  const q = /\bquery\s*:\s*(['"])([^'"]*)\1/.exec(text)?.[2];
  const as = /\bas\s*:\s*(['"])(\w+)\1/.exec(text)?.[2];
  const query = q ? (q.startsWith('?') ? q : `?${q}`) : as ? `?${as}` : '';
  return { eager, ...(pick ? { pick } : {}), query };
}

/** The arguments of a call whose "(" is at `open`, split at the top level; and where it ends. */
function callArgs(src: string, open: number): { args: string[]; end: number } | undefined {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        const last = src.slice(start, i).trim();
        if (last) args.push(last);
        return { args, end: i };
      }
    } else if (c === ',' && depth === 1) {
      args.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  return undefined;
}

/** A glob as a regular expression over `/`-separated relative paths: `**`, `*`, `?` and `{a,b}`. */
export function globRegex(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      re += slash ? '(?:[^/]+/)*' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const close = pattern.indexOf('}', i);
      if (close < 0) re += '\\{';
      else {
        re += `(?:${pattern.slice(i + 1, close).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
        i = close;
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** How many files a glob may walk past (a pattern like `/**` in a big app stays bounded). */
const MAX_WALK = 20_000;

/** Files a glob finds from `dir`, inside `root` only, as Vite names them (relative to the file, sorted). */
function find(root: string, dir: string, patterns: readonly string[]): string[] {
  const found = new Set<string>();
  const skip = patterns.filter((p) => p.startsWith('!')).map((p) => globRegex(path.posix.normalize(p.slice(1))));
  for (const pattern of patterns.filter((p) => !p.startsWith('!'))) {
    // An absolute pattern (/src/x/*) is from the app's root, not the file's.
    const base = pattern.startsWith('/') ? root : dir;
    const rel = path.posix.normalize(pattern.replace(/^\//, ''));
    // Walk from the part with no wildcards (./fonts/*.woff2 walks ./fonts only).
    const fixed = rel.split('/').slice(0, -1);
    const stop = fixed.findIndex((p) => /[*?{]/.test(p));
    const from = path.resolve(base, ...(stop < 0 ? fixed : fixed.slice(0, stop)));
    const match = globRegex(rel);
    let walked = 0;
    const walk = (at: string): void => {
      let names: string[];
      try {
        names = readdirSync(at);
      } catch {
        return;
      }
      for (const name of names) {
        if (name === 'node_modules' || name === '.git' || ++walked > MAX_WALK) continue;
        const abs = path.join(at, name);
        let isDir = false;
        try {
          isDir = statSync(abs).isDirectory();
        } catch {
          continue;
        }
        if (isDir) {
          // Deeper only as far as the pattern goes (any depth under a **).
          if (rel.includes('**') || path.relative(base, abs).split(path.sep).length < rel.split('/').length - 1) walk(abs);
          continue;
        }
        // By its real place (a link in the worktree may point anywhere).
        let realAbs: string;
        try {
          realAbs = realpathSync(abs);
        } catch {
          continue;
        }
        const inside = path.relative(root, realAbs);
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
        const mine = path.relative(base, abs).split(path.sep).join('/');
        const ofFile = path.posix.normalize(path.relative(dir, abs).split(path.sep).join('/'));
        if (match.test(mine) && !skip.some((s) => s.test(ofFile) || s.test(mine))) found.add(abs);
      }
    };
    walk(from);
  }
  return [...found].sort().map((abs) => {
    const r = path.relative(dir, abs).split(path.sep).join('/');
    return r.startsWith('.') ? r : `./${r}`;
  });
}

/** `import.meta.glob(…)` in `src` (a file in `dir`) written out as the imports Vite would make. */
export function expandGlobs(src: string, dir: string, root: string): string | undefined {
  if (!src.includes('import.meta.glob')) return undefined;
  const head: string[] = [];
  let out = '';
  let at = 0;
  let n = 0;
  const re = /import\.meta\.glob(?:<[^>()]*>)?\s*\(/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const call = callArgs(src, m.index + m[0].length - 1);
    const patterns = call && patternsOf(call.args[0] ?? '');
    if (!call || !patterns) continue;
    const o = optionsOf(call.args[1]);
    const files = find(root, dir, patterns);
    const entries = files.map((f) => {
      const spec = JSON.stringify(f + o.query);
      const id = `__glob${n++}`;
      if (!o.eager) return `${JSON.stringify(f)}: () => import(${spec})${o.pick ? `.then((m) => m[${JSON.stringify(o.pick)}])` : ''}`;
      head.push(o.pick ? `import { ${o.pick === 'default' ? 'default' : o.pick} as ${id} } from ${spec};` : `import * as ${id} from ${spec};`);
      return `${JSON.stringify(f)}: ${id}`;
    });
    out += `${src.slice(at, m.index)}({ ${entries.join(', ')} })`;
    at = call.end + 1;
    re.lastIndex = at;
  }
  if (!out) return undefined;
  return `${head.join('\n')}\n${out}${src.slice(at)}`;
}

/** `new URL('./x.png', import.meta.url)` as an import of the file (a data URL), as Vite does. */
export function expandAssetUrls(src: string): string | undefined {
  if (!src.includes('import.meta.url')) return undefined;
  const head: string[] = [];
  let n = 0;
  const out = src.replace(/new\s+URL\(\s*(['"])(\.{1,2}\/[^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)/g, (_all, _q, spec: string) => {
    const id = `__asset${n++}`;
    head.push(`import ${id} from ${JSON.stringify(`${spec}?url`)};`);
    return `new URL(${id}, location.href)`;
  });
  return n ? `${head.join('\n')}\n${out}` : undefined;
}

/**
 * Env names the project's own code reads: every process.env name (a server's too: its clients are
 * stand-ins, server-mock.ts), and import.meta.env's public ones. Never NODE_ENV, which the build sets.
 */
const PUBLIC_ENV = /\b(?:process\.env\.(?!NODE_ENV\b)([A-Z_][A-Z0-9_]*)|import\.meta\.env\.((?:VITE|PUBLIC)_\w+))\b/g;

/** A stand-in for a public env value, by its name: an address, a key, or a word. Never read from .env. */
export function envPlaceholder(name: string): string {
  if (/URL|URI|ENDPOINT|HOST|ORIGIN|DOMAIN/.test(name)) return 'http://localhost/preview';
  if (/KEY|TOKEN|SECRET|ANON|DSN|ID$/.test(name)) return 'preview-key';
  if (/ENABLED|DEBUG|FLAG/.test(name)) return 'false';
  return 'preview';
}

/**
 * Env values (`process.env.NEXT_PUBLIC_SUPABASE_URL`, `process.env.DATABASE_URL`,
 * `import.meta.env.VITE_API_URL`) as placeholders by name: a client made from them is made (it
 * reaches nothing: the preview connects nowhere). No value is ever read from .env.
 */
export function expandPublicEnv(src: string): string | undefined {
  if (!/process\.env\.|import\.meta\.env\.(VITE|PUBLIC)_/.test(src)) return undefined;
  const out = src.replace(PUBLIC_ENV, (_all, a: string | undefined, b: string | undefined) => JSON.stringify(envPlaceholder(a ?? b ?? '')));
  return out === src ? undefined : out;
}

const LOADER: Readonly<Record<string, 'tsx' | 'ts' | 'jsx' | 'js'>> = { '.tsx': 'tsx', '.ts': 'ts', '.jsx': 'jsx', '.js': 'jsx', '.mjs': 'js', '.mts': 'ts' };

/** `root`: the worktree (globs find files there only). */
export function vitePlugin(root: string): Plugin {
  // The worktree's real place: the files a glob finds are compared with it (a /tmp worktree is /private/tmp).
  let real = root;
  try {
    real = realpathSync(root);
  } catch {
    /* gone: nothing is found */
  }
  return {
    name: 'beluga-vite',
    setup(build) {
      // ?url: the file as a data URL. ?raw: its text. ?inline (a stylesheet): its CSS as text.
      build.onResolve({ filter: /\?(url|raw|inline)$/ }, async (args) => {
        const [spec, query] = [args.path.replace(/\?(url|raw|inline)$/, ''), /\?(\w+)$/.exec(args.path)![1]!];
        const found = await build.resolve(spec, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer });
        if (found.errors.length) return { errors: found.errors };
        return { path: found.path, namespace: 'beluga-vite', pluginData: { query } };
      });
      build.onLoad({ filter: /.*/, namespace: 'beluga-vite' }, (args) => {
        // The build's fence, as for any file: the worktree's or a package's, never a secret.
        if (!previewMayRead(real, args.path)) return { errors: [{ text: `${OUTSIDE}: ${args.path}` }] };
        const query = (args.pluginData as { query: string }).query;
        const size = statSync(args.path).size;
        if (query === 'url') return size > MAX_INLINE ? { contents: '', loader: 'text' } : { contents: readFileSync(args.path), loader: 'dataurl', watchFiles: [args.path] };
        return { contents: readFileSync(args.path, 'utf8'), loader: 'text', watchFiles: [args.path] };
      });
      // Source files using import.meta.glob or new URL(…, import.meta.url): written out first.
      build.onLoad({ filter: SOURCE }, (args) => {
        if (args.namespace !== 'file' || args.path.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
        const src = readFileSync(args.path, 'utf8');
        if (!src.includes('import.meta.') && !src.includes('process.env.')) return undefined;
        const globbed = expandGlobs(src, path.dirname(args.path), real) ?? src;
        const urls = expandAssetUrls(globbed) ?? globbed;
        const done = expandPublicEnv(urls) ?? urls;
        if (done === src) return undefined;
        return { contents: done, loader: LOADER[path.extname(args.path)] ?? 'tsx', resolveDir: path.dirname(args.path) };
      });
    },
  };
}
