import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BuildContext, Message, Plugin } from 'esbuild';
import type { PreviewProblem } from '../shared/preview/opened.js';
import { OUTSIDE, buildProblem } from './problems.js';
import { sveltePlugin, tailwindPlugin, vuePlugin } from './plugins.js';
import { nextPlugin } from './next.js';
import { VITE_DEFINE, vitePlugin } from './vite.js';
import { type AutoProvider, packageOfInput, providersFor, providersPlugin } from './providers.js';
import { previewMayRead } from './project.js';
import { serverMockPlugin } from './server-mock.js';
import { serverComponentsPlugin } from './server-components.js';
import { ownProvidersFor } from './own-providers.js';
import { appDirOf } from './app.js';
import { svelteKitPlugin } from './sveltekit.js';
import { inkPlugin } from './ink.js';
import { expoRouterPlugin } from './expo-router.js';
import { REACT_NATIVE_DEFINE, WEB_FIRST_EXTENSIONS, browserPlugin, reactNativePlugin, reactNativeWebOf } from './react-native.js';
import type { Framework } from '../shared/preview/components.js';

/**
 * A component file built for its preview frame with esbuild, against the project's own React:
 * one script (the component, what it imports, React) and its CSS, kept in memory. The context
 * stays, so a change rebuilds only what changed (tens of milliseconds for most components).
 * esbuild is loaded the first time a preview is built, never at the daemon's start.
 */

export interface Bundle {
  readonly js: string;
  readonly css: string;
  /** The project's files it read (not node_modules), absolute: watched for changes. */
  readonly inputs: readonly string[];
  /** Server-only packages it reached (a database driver): why it may not draw in a browser. */
  readonly server: readonly string[];
}

/** Packages that only run on a server (databases, mail, native modules): a component reaching one is server code. */
const SERVER_PACKAGES = new Set(['pg', 'postgres', 'mysql', 'mysql2', '@prisma/client', 'better-sqlite3', 'sqlite3', 'ioredis', 'redis', '@clickhouse/client', 'mongodb', 'mongoose', 'nodemailer', 'bcrypt', 'sharp', 'argon2', '@aws-sdk/client-s3', 'firebase-admin', 'stripe']);

export type BuildResult = { readonly ok: true; readonly bundle: Bundle } | { readonly ok: false; readonly problem: PreviewProblem };

export interface Bundler {
  build(): Promise<BuildResult>;
  dispose(): Promise<void>;
}

/** Files a component may import that aren't code: drawn inline, so the frame needs nothing else. */
const ASSETS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp4', '.webm', '.mp3', '.wav'] as const;

/** What a preview's entry brings together (bundle.ts entryOf). */
export interface EntryOptions {
  readonly framework: Framework;
  /** The export to draw (React: a name, or 'default'). */
  readonly pick?: string;
  /** Stylesheets to bundle with it: one named in the block, the project's Tailwind one. */
  readonly css?: readonly string[];
  /** The project's preview wrapper (its providers), default-exported: React only. */
  readonly wrapper?: string;
  /** Storybook's preview file, whose decorators wrap every story: React only. */
  readonly storybook?: string;
  /** Svelte's major version (4 mounts with `new`, 5 with mount()). */
  readonly svelte?: number;
  /**
   * What the app loads around every screen (app.ts shellModule): its global stylesheets, fonts
   * and <body> classes, run before the component. `dir`: where its imports resolve from.
   */
  readonly shell?: { readonly contents: string; readonly dir: string };
  /** The app's folder (app.ts): where Tailwind is found and scans from. */
  readonly app?: string;
  /** A scene (shared/preview/ref.ts): `path` is a module of its own beside the file it's about, never on disk. */
  readonly scene?: { readonly path: string; readonly contents: string };
}

/** The app shell's module name in an entry (bundle.ts shellPlugin serves it). */
const SHELL = 'beluga-app-shell';
const shellImport = (o: EntryOptions): string[] => (o.shell ? [`import ${JSON.stringify(SHELL)};`] : []);

/**
 * The script that mounts the component (preview/runtime.ts's __belugaPreview): React's with the
 * project's wrapper and decorators, or a Vue or Svelte one through a small adapter that draws,
 * updates and takes the component away.
 */
export function entryOf(file: string, o: EntryOptions): string {
  const css = (o.css ?? []).map((c) => `import ${JSON.stringify(c)};`);
  if (o.framework === 'vue') {
    return [
      ...shellImport(o),
      `import Comp from ${JSON.stringify(file)};`,
      ...css,
      `import { createApp, h, reactive } from 'vue';`,
      `window.__belugaPreview.mount({ kind: 'custom', Mod: { default: Comp }, pick: null, render(el, C, props, fail) {`,
      `  const state = reactive({ props });`,
      `  const app = createApp({ render: () => h(C, state.props) });`,
      `  app.config.errorHandler = (e) => fail(e);`,
      `  app.mount(el);`,
      `  return { update(p) { state.props = p; }, unmount() { app.unmount(); } };`,
      `} });`,
    ].join('\n');
  }
  if (o.framework === 'svelte') {
    const v5 = (o.svelte ?? 5) >= 5;
    return [
      ...shellImport(o),
      `import Comp from ${JSON.stringify(file)};`,
      ...css,
      // Svelte 5: drawn inside a small host whose props are state, so new props change it in place.
      ...(v5 ? [`import { mount, unmount } from 'svelte';`, `import Host from 'beluga-svelte-host/Host.svelte';`, `import { makeHost } from 'beluga-svelte-host/state.svelte.js';`] : []),
      `window.__belugaPreview.mount({ kind: 'custom', Mod: { default: Comp }, pick: null, render(el, C, props) {`,
      ...(v5
        ? [`  const host = makeHost(props);`, `  const inst = mount(Host, { target: el, props: { C, host } });`, `  return { update(p) { host.props = p; }, unmount() { unmount(inst); } };`]
        : [`  const inst = new C({ target: el, props });`, `  return { update(p) { inst.$set(p); }, unmount() { inst.$destroy(); } };`]),
      `} });`,
    ].join('\n');
  }
  return [
    ...shellImport(o),
    `import * as Mod from ${JSON.stringify(file)};`,
    ...css,
    `import * as React from 'react';`,
    `import * as ReactDOM from 'react-dom/client';`,
    ...(o.wrapper ? [`import OwnWrapper from ${JSON.stringify(o.wrapper)};`] : []),
    ...(o.storybook ? [`import * as Story from ${JSON.stringify(o.storybook)};`] : []),
    // Library providers it needs (providers.ts), around the project's own wrapper.
    `import AutoProviders from 'beluga-auto-providers';`,
    `const Wrapper = ${o.wrapper ? `AutoProviders ? (p) => React.createElement(AutoProviders, null, React.createElement(OwnWrapper, null, p.children)) : OwnWrapper` : 'AutoProviders || undefined'};`,
    `window.__belugaPreview.mount({ kind: 'react', Mod, React, ReactDOM, pick: ${JSON.stringify(o.pick ?? null)}, Wrapper${o.storybook ? ', decorators: (Story.default && Story.default.decorators) || Story.decorators || []' : ''} });`,
  ].join('\n');
}

/** Whether `pkg` is installed where `dir` imports it from (a node_modules folder from it up). */
export function reachable(dir: string, pkg: string): boolean {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, 'node_modules', pkg, 'package.json'))) return true;
    if (path.dirname(at) === at) return false;
  }
}

/**
 * Whether the package.json nearest `from` (up to `root`) lists `pkg` among its dependencies:
 * the component's own package asks for it, so a build that can't find it isn't installed yet.
 */
export function declaredBy(root: string, from: string): (pkg: string) => boolean {
  let names: Set<string> | undefined;
  const read = (): Set<string> => {
    for (let dir = from; ; dir = path.dirname(dir)) {
      const file = path.join(dir, 'package.json');
      if (existsSync(file)) {
        try {
          const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
          const lists = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].map((k) => json[k]);
          return new Set(lists.flatMap((l) => (l && typeof l === 'object' ? Object.keys(l) : [])));
        } catch {
          return new Set();
        }
      }
      if (dir === root || path.dirname(dir) === dir) return new Set();
    }
  };
  return (pkg) => (names ??= read()).has(pkg);
}

/** Whether a worktree has its packages: node_modules there or in a folder above (a monorepo). */
export function hasPackages(root: string, from: string): boolean {
  let dir = from;
  for (;;) {
    if (existsSync(path.join(dir, 'node_modules'))) return true;
    if (dir === root || path.dirname(dir) === dir) return false;
    dir = path.dirname(dir);
  }
}

const isFailure = (err: unknown): err is { errors: Message[] } => Boolean(err && typeof err === 'object' && Array.isArray((err as { errors?: unknown }).errors));

type Esbuild = typeof import('esbuild');
let loaded: Esbuild | undefined;

/** esbuild, loaded on the first build (its helper process starts with it). */
async function loadEsbuild(): Promise<Esbuild> {
  loaded ??= await import('esbuild');
  return loaded;
}

/** esbuild's helper process stopped (when no preview is left); it starts again with the next build. */
export async function stopEsbuild(): Promise<void> {
  const e = loaded;
  if (!e) return;
  await Promise.resolve(e.stop()).catch(() => undefined);
}

/**
 * What a preview's build may read: files of the worktree and installed packages (a node_modules
 * folder anywhere, for monorepos and linked installs), never a secret. A component's own imports
 * can't reach the rest of the disk (a key file in your home folder, say) and carry it into a page
 * that could send it on.
 */
export function fencePlugin(root: string): Plugin {
  const base = realpathSync(root);
  return {
    name: 'beluga-preview-fence',
    setup(build) {
      build.onLoad({ filter: /.*/ }, (args) => {
        if (args.namespace !== 'file' || previewMayRead(base, args.path)) return undefined;
        return { errors: [{ text: `${OUTSIDE}: ${args.path}` }] };
      });
    },
  };
}

/**
 * A picture or font a stylesheet names that isn't there (not built yet, or moved): left out, so
 * the preview draws without it instead of not at all.
 */
export function softAssetsPlugin(): Plugin {
  return {
    name: 'beluga-soft-assets',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind !== 'url-token' || (args.pluginData as { soft?: boolean } | undefined)?.soft || /^(data|https?):/.test(args.path)) return undefined;
        const found = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { soft: true } });
        return found.errors.length ? { path: args.path, namespace: 'beluga-missing-asset' } : undefined;
      });
      build.onLoad({ filter: /.*/, namespace: 'beluga-missing-asset' }, () => ({ contents: '', loader: 'text' }));
    },
  };
}

/**
 * Node's Buffer as a global, as Next's own browser builds give it when code names it: the buffer
 * package when installed, else preview's small one (react-native.ts). Only builds that name it get it.
 */
export function globalsPlugin(): Plugin {
  return {
    name: 'beluga-globals',
    setup(build) {
      build.onResolve({ filter: /^beluga-node-globals$/ }, (args) => ({ path: 'beluga-node-globals', namespace: 'beluga-globals', pluginData: { resolveDir: args.resolveDir } }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-globals' }, (args) => ({ contents: `export { Buffer } from 'buffer';`, loader: 'js', resolveDir: (args.pluginData as { resolveDir?: string } | undefined)?.resolveDir ?? process.cwd() }));
    },
  };
}

/** A scene's module, from the message: served from memory, its imports resolved from its folder. */
export function scenePlugin(scene: { readonly path: string; readonly contents: string } | undefined): Plugin {
  return {
    name: 'beluga-scene',
    setup(build) {
      if (!scene) return;
      build.onResolve({ filter: /__beluga_scene_[0-9a-f]+__\.tsx$/ }, (args) => (path.resolve(args.resolveDir, args.path) === scene.path ? { path: scene.path, namespace: 'beluga-scene' } : undefined));
      build.onLoad({ filter: /.*/, namespace: 'beluga-scene' }, () => ({ contents: scene.contents, loader: 'tsx', resolveDir: path.dirname(scene.path) }));
    },
  };
}

/** The app shell as a module of its own, its imports resolved from the app (its layout's folder). */
export function shellPlugin(shell: { readonly contents: string; readonly dir: string } | undefined, path_: string): Plugin {
  return {
    name: 'beluga-app-shell',
    setup(build) {
      if (!shell) return;
      build.onResolve({ filter: new RegExp(`^${SHELL}$`) }, () => ({ path: path_, namespace: 'beluga-shell' }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-shell' }, () => ({ contents: shell.contents, loader: 'tsx', resolveDir: shell.dir }));
    },
  };
}

/**
 * `root`: the worktree (paths in messages are relative to it). `file`: the component, absolute.
 * `rel`: its path in the worktree. `entry`: what the entry brings with it (EntryOptions).
 */
export async function makeBundler(root: string, file: string, rel: string, entry: EntryOptions): Promise<Bundler> {
  const esbuild = await loadEsbuild();
  const loader = Object.fromEntries(ASSETS.map((ext) => [ext, 'dataurl' as const]));
  // A React Native component is built as its own web build would (react-native-web).
  const native = entry.framework === 'react' && reactNativeWebOf(file) !== undefined;
  // The shell's font setup is read by the next/font stand-in as if it were a file there.
  const shellPath = path.join(entry.shell?.dir ?? root, '__beluga_app_shell__.tsx');
  const virtual = new Map(entry.shell ? [[shellPath, entry.shell.contents]] : []);
  // The library providers it needs, known once a build shows which packages it uses.
  let auto: readonly AutoProvider[] = [];
  // Packages with a native addon (.node): server code, mocked once a build finds one (server-mock.ts).
  const natives = new Set<string>();
  // The context as it's made: a dispose during its making waits for it, so none is left behind.
  let ctx: Promise<BuildContext<{ write: false; metafile: true }>> | undefined;
  let disposed = false;
  const context = async (): Promise<BuildContext<{ write: false; metafile: true }>> =>
    (ctx ??= esbuild.context({
      stdin: { contents: entryOf(file, entry), resolveDir: path.dirname(file), sourcefile: 'beluga-preview.tsx', loader: 'tsx' },
      absWorkingDir: root,
      bundle: true,
      write: false,
      metafile: true,
      format: 'iife',
      platform: 'browser',
      target: ['safari16', 'chrome110'],
      jsx: 'automatic',
      jsxDev: false,
      // React's production build: a fifth of the size and faster to start; whitespace and syntax
      // minified, names kept so a failure's stack still says where.
      minifyWhitespace: true,
      minifySyntax: true,
      outfile: path.join(os.tmpdir(), 'beluga-preview', 'bundle.js'),
      // A native addon (.node) can't run in a browser: an empty module, and the build says it's server code.
      loader: { ...loader, '.js': 'jsx', '.node': 'empty' },
      define: { ...VITE_DEFINE, 'process.env.NODE_ENV': '"production"', global: 'globalThis', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false', ...(native ? REACT_NATIVE_DEFINE : {}) },
      ...(native ? { resolveExtensions: WEB_FIRST_EXTENSIONS } : {}),
      // Svelte libraries publish their components under the "svelte" condition.
      conditions: entry.framework === 'svelte' ? ['svelte', 'browser', 'module'] : ['browser', 'module'],
      ...(entry.framework === 'svelte' ? { mainFields: ['svelte', 'browser', 'module', 'main'] } : {}),
      logLevel: 'silent',
      legalComments: 'none',
      charset: 'utf8',
      // The fence first: nothing outside the worktree is read by the others either.
      inject: ['beluga-node-globals'],
      plugins: [fencePlugin(root), softAssetsPlugin(), globalsPlugin(), serverMockPlugin(() => natives), serverComponentsPlugin(), scenePlugin(entry.scene), providersPlugin(() => auto, path.dirname(file)), shellPlugin(entry.shell, shellPath), browserPlugin(), ...(entry.framework === 'react' ? [inkPlugin(path.dirname(file))] : []), ...(native ? [reactNativePlugin(), expoRouterPlugin(file)] : []), tailwindPlugin(root, entry.app ?? root), nextPlugin(virtual), ...(entry.framework === 'vue' ? [vuePlugin(root)] : []), ...(entry.framework === 'svelte' ? [svelteKitPlugin(root), sveltePlugin(root, entry.svelte ?? 5)] : []), vitePlugin(root)],
    }));
  return {
    async build(): Promise<BuildResult> {
      // Let go of: never a new context (it would outlive its preview).
      if (disposed) return { ok: false, problem: buildProblem([{ text: 'The preview closed' }], rel, true) };
      try {
        const made = await context();
        let out = await made.rebuild();
        // A package with a native addon can't run in a browser: mocked, and built again (twice at most).
        for (let pass = 0; pass < 2; pass++) {
          const found = Object.keys(out.metafile.inputs).filter((p) => p.endsWith('.node')).map(packageOfInput).filter((p): p is string => Boolean(p) && !natives.has(p!));
          if (!found.length) break;
          for (const p of found) natives.add(p);
          out = await made.rebuild();
        }
        // Providers it needs, known from what the build put together; a provider's own code may
        // need another, so it settles in a few passes.
        for (let pass = 0; entry.framework === 'react' && pass < 3; pass++) {
          const built = Object.keys(out.metafile.inputs);
          // Libraries': only those the component's own folder can import (a package a dependency
          // brought along, hidden by pnpm, can't be), the same copy the component uses.
          const wanted = [
            ...providersFor(built, root).filter((p) => reachable(path.dirname(file), p.pkg)),
            // The app's own, with sample values (a hook that throws without its provider names it).
            ...ownProvidersFor(built, root, appDirOf(root, file)),
          ];
          if (wanted.map((p) => p.pkg).join() === auto.map((p) => p.pkg).join()) break;
          const was = auto;
          auto = wanted;
          try {
            out = await made.rebuild();
          } catch {
            // With them it doesn't build: as it was, which did.
            auto = was;
            break;
          }
        }
        const js = out.outputFiles.find((f) => f.path.endsWith('.js'))?.text ?? '';
        const cssOut = out.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
        const inputs = Object.keys(out.metafile.inputs)
          // Files on disk only (not a plugin's own modules: the shell, a scene, a stand-in).
          .filter((p) => !p.includes('node_modules') && !p.startsWith('<') && !/^[\w-]+:/.test(p) && path.basename(p) !== 'beluga-preview.tsx')
          .map((p) => path.resolve(root, p));
        const server = [...new Set(Object.keys(out.metafile.inputs).flatMap((p) => {
          const pkg = packageOfInput(p);
          return pkg && (SERVER_PACKAGES.has(pkg) || p.endsWith('.node')) ? [pkg] : [];
        }))];
        return { ok: true, bundle: { js, css: cssOut, inputs, server } };
      } catch (err) {
        const messages = isFailure(err) ? err.errors : [{ text: err instanceof Error ? err.message : String(err), location: null }];
        return { ok: false, problem: buildProblem(messages, rel, hasPackages(root, path.dirname(file)), declaredBy(root, path.dirname(file))) };
      }
    },
    async dispose(): Promise<void> {
      disposed = true;
      const c = ctx;
      ctx = undefined;
      await c?.then((made) => made.dispose()).catch(() => undefined);
    },
  };
}
