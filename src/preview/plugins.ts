import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { OnLoadResult, Plugin } from 'esbuild';
import { type CompileAnswer, compileIn } from './compilers.js';
import { isTailwindEntry, packageMajor } from './project.js';

/**
 * What a preview's build does beyond plain esbuild: Tailwind (its classes styled as the app styles
 * them) and Vue and Svelte single-file components (Next.js's stand-ins are next.ts, Vite's vite.ts). Tailwind, Vue and Svelte are the project's own compilers and
 * run in a locked-down process of their own (compilers.ts), never the daemon. A project without
 * them never starts any of it.
 */

/** A compiler's answer, as esbuild takes it. */
function asLoad(answer: CompileAnswer, resolveDir: string): OnLoadResult | undefined {
  if (answer.skip) return undefined;
  if (answer.errors?.length) return { errors: answer.errors.map((e) => ({ text: e.text, ...(e.location ? { location: { file: e.location.file, line: e.location.line ?? 1, column: e.location.column ?? 0 } } : {}) })) };
  return { contents: answer.contents ?? '', loader: answer.loader ?? 'js', resolveDir };
}

/**
 * Stylesheets where Tailwind is set up, built with the project's Tailwind (others are left to
 * esbuild). `app`: the component's app folder (a monorepo's web/), where Tailwind is installed
 * and scans from, as the app's own build does.
 */
export function tailwindPlugin(root: string, app = root): Plugin {
  const major = packageMajor(app, 'tailwindcss');
  return {
    name: 'beluga-tailwind',
    setup(build) {
      if (!major) return;
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        if (!isTailwindEntry(readFileSync(args.path, 'utf8'))) return undefined;
        return asLoad(await compileIn(root, { kind: 'tailwind', file: args.path, major, app }), path.dirname(args.path));
      });
    },
  };
}

/** Vue single-file components, compiled with the project's own vue/compiler-sfc. */
export function vuePlugin(root: string): Plugin {
  return {
    name: 'beluga-vue',
    setup(build) {
      build.onLoad({ filter: /\.vue$/ }, async (args) => asLoad(await compileIn(root, { kind: 'vue', file: args.path }), path.dirname(args.path)));
    },
  };
}

/**
 * Svelte components (and .svelte.js modules), compiled with the project's own svelte/compiler; and
 * for Svelte 5, the small host a preview draws a component in, so new props change it in place.
 */
export function sveltePlugin(root: string, major: number): Plugin {
  return {
    name: 'beluga-svelte',
    setup(build) {
      build.onResolve({ filter: /^beluga-svelte-host\/(Host\.svelte|state\.svelte\.js)$/ }, (args) => ({ path: path.join(root, '.beluga-preview', args.path.split('/')[1]!), namespace: 'beluga-svelte-host' }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-svelte-host' }, async (args) => asLoad(await compileIn(root, { kind: 'svelte-host', file: args.path, major }), root));
      build.onLoad({ filter: /\.svelte(\.js)?$/ }, async (args) => asLoad(await compileIn(root, { kind: 'svelte', file: args.path, major }), path.dirname(args.path)));
    },
  };
}
