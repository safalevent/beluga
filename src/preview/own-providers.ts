import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { componentsOf } from '../shared/preview/components.js';
import { sampleProps } from '../shared/preview/samples.js';
import { aliasesOf, sourceLoader } from './project.js';
import type { AutoProvider } from './providers.js';

/**
 * The app's own providers, given with sample values, so a component that needs its app's context
 * draws without a wrapper. What the component needs is read from the code the build put together:
 * a hook that throws without its provider (`useProject outside ProjectProvider`, `useBuilder must
 * be used within a BuilderProvider`) names it. The provider is found where it's defined, its props
 * are filled from its types (as a component's are), and it wraps the component; one that uses
 * another's hook sits inside it. Never one the project's own files already render, and the
 * project's preview-wrapper sits inside them all, so its own values win.
 */

/** A hook's throw that names the provider it needs. */
const NEEDS = /throw\s+new\s+Error\(\s*(['"`])([^'"`\n]*?\b([A-Z]\w*Provider)\b[^'"`\n]*)\1/g;
/** The hook a throw is in: the nearest one defined before it. */
const HOOK = /(?:function\s+(use[A-Z]\w*)|(?:const|let)\s+(use[A-Z]\w*)\s*=)/g;
/** How many of the app's files are looked through for a provider's definition (a big app stays quick). */
const MAX_SCAN = 4000;
const MAX_FILE = 512 * 1024;

const read = (file: string): string => {
  try {
    return statSync(file).size > MAX_FILE ? '' : readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

interface Need {
  readonly provider: string;
  readonly hook: string;
}

/** The providers a file's hooks need, with the hook that needs each. */
export function needsOf(src: string): Need[] {
  const out: Need[] = [];
  for (const m of src.matchAll(NEEDS)) {
    if (!/outside|within|inside|wrapped|requires|without|missing/i.test(m[2]!)) continue;
    let hook = '';
    for (const h of src.slice(0, m.index).matchAll(HOOK)) hook = h[1] ?? h[2] ?? hook;
    if (!out.some((n) => n.provider === m[3])) out.push({ provider: m[3]!, hook });
  }
  return out;
}

const DEFINES = (name: string): RegExp => new RegExp(`export\\s+(?:default\\s+)?(?:function|const|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`);

/** Where a provider is defined: among the files built first, else in the app's own source. */
function definitionOf(name: string, built: readonly string[], appDir: string): string | undefined {
  const re = DEFINES(name);
  for (const f of built) if (re.test(read(f))) return f;
  let seen = 0;
  let found: string | undefined;
  const walk = (dir: string): void => {
    if (found || seen > MAX_SCAN) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (found || n === 'node_modules' || n.startsWith('.') || n === 'dist' || n === 'build') continue;
      const p = path.join(dir, n);
      let isDir = false;
      try {
        isDir = statSync(p).isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(p);
      else if (/\.(tsx|jsx|ts|js)$/.test(n) && !/\.(test|spec|stories)\./.test(n) && ++seen && read(p).includes(name) && re.test(read(p))) found = p;
    }
  };
  walk(appDir);
  return found;
}

/**
 * The app's own providers the build needs. `inputs`: the metafile's (relative to `root`);
 * `appDir`: the component's app (its source is searched for a provider's definition).
 */
export function ownProvidersFor(inputs: readonly string[], root: string, appDir: string): AutoProvider[] {
  const files = inputs.filter((p) => !p.includes('node_modules') && !/^[\w-]+:/.test(p) && /\.[jt]sx?$/.test(p)).slice(0, 400).map((p) => path.resolve(root, p));
  const texts = files.map(read);
  const all = texts.join('\n');
  const needs: Need[] = [];
  for (const t of texts) for (const n of needsOf(t)) if (!needs.some((x) => x.provider === n.provider)) needs.push(n);
  const found: Array<{ need: Need; file: string; props: Record<string, unknown>; src: string }> = [];
  for (const need of needs) {
    // Rendered already (the component is the app's shell, or the wrapper gives it): never twice.
    if (new RegExp(`<${need.provider}\\b`).test(all)) continue;
    const file = definitionOf(need.provider, files, appDir);
    if (!file) continue;
    const src = read(file);
    const comp = componentsOf(file, src, sourceLoader(root, file, aliasesOf(appDir))).find((c) => c.name === need.provider);
    // Only a provider whose props can be read: the rest are filled from its types.
    if (!comp) continue;
    const { children: _children, ...props } = sampleProps(comp.props.filter((f) => f.name !== 'children'));
    found.push({ need, file, props, src });
  }
  // A provider that uses another's hook sits inside it (the other one is outer).
  const outerFirst = [...found].sort((a, b) => {
    const aUsesB = b.need.hook && new RegExp(`\\b${b.need.hook}\\(`).test(a.src);
    const bUsesA = a.need.hook && new RegExp(`\\b${a.need.hook}\\(`).test(b.src);
    return aUsesB ? 1 : bUsesA ? -1 : 0;
  });
  return outerFirst.map(({ need, file, props, src }, i) => ({
    pkg: `own:${need.provider}`,
    label: `the app’s ${need.provider} (sample values)`,
    // A default export is imported as one.
    imports: [new RegExp(`export\\s+default\\s+(?:function|class)\\s+${need.provider}\\b|export\\s+default\\s+${need.provider}\\s*;`).test(src) ? `import __Own${i} from ${JSON.stringify(file)};` : `import { ${need.provider} as __Own${i} } from ${JSON.stringify(file)};`],
    wrap: (inner: string) => `h(__Own${i}, window.__belugaPreview.revive(${JSON.stringify(props)}), ${inner})`,
  }));
}
