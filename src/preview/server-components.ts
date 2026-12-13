import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * Server components, drawn (BLG-1269): a Next page or layout, and any async component inside it at
 * any depth, draws in a preview. React can't draw an async component in a browser; each one is
 * drawn instead by a small component that waits for it with React's `use()` (inside the preview's
 * Suspense, preview/runtime.ts), its answer kept per props so it's asked once. The project's own
 * files get a JSX runtime that does this as they make elements; packages keep React's own.
 */

/** The JSX runtime for project files: React's, with async components drawn through the preview's `server`. */
const JSX_SHIM = `import * as R from 'react/jsx-runtime';
const server = (t) => (typeof t === 'function' && window.__belugaPreview && window.__belugaPreview.server ? window.__belugaPreview.server(t) : t);
export const Fragment = R.Fragment;
export function jsx(t, p, k) { return R.jsx(server(t), p, k); }
export function jsxs(t, p, k) { return R.jsxs(server(t), p, k); }
export function jsxDEV(t, p, k) { return R.jsx(server(t), p, k); }
`;

const PACKAGE = new RegExp(`[\\\\/]node_modules[\\\\/]`);

export function serverComponentsPlugin(): Plugin {
  return {
    name: 'beluga-server-components',
    setup(build) {
      build.onResolve({ filter: /^react\/jsx(-dev)?-runtime$/ }, (args) => {
        // Packages, and the shim itself (which imports React's), keep React's own.
        if (args.namespace === 'beluga-jsx' || PACKAGE.test(args.importer) || !args.importer) return undefined;
        return { path: path.join(args.resolveDir, '__beluga_jsx__.js'), namespace: 'beluga-jsx' };
      });
      build.onLoad({ filter: /.*/, namespace: 'beluga-jsx' }, (args) => ({ contents: JSX_SHIM, loader: 'js', resolveDir: path.dirname(args.path) }));
    },
  };
}

/**
 * What the frame does with an async component (preview/runtime.ts `server`): a component that
 * waits for it. Plain JavaScript, inside the runtime's closure (`state.api.React`).
 */
export const SERVER_RUNTIME_JS = String.raw`
  var asyncTypes = new WeakMap();
  var answers = new WeakMap();
  function propsKey(props) {
    try { return JSON.stringify(props, function (k, v) { return k === 'children' ? undefined : typeof v === 'function' ? 'fn' : v; }); } catch (e) { return ''; }
  }
  function isAsync(t) { return typeof t === 'function' && t.constructor && (t.constructor.name === 'AsyncFunction' || t.constructor.name === 'AsyncGeneratorFunction'); }
  function server(t) {
    if (!isAsync(t)) return t;
    var made = asyncTypes.get(t);
    if (made) return made;
    made = function ServerComponent(props) {
      var React = state.api && state.api.React;
      var kept = answers.get(t);
      if (!kept) { kept = new Map(); answers.set(t, kept); }
      var key = propsKey(props);
      var promise = kept.get(key);
      if (!promise) { promise = Promise.resolve(t(props)); kept.set(key, promise); }
      return React.use(promise);
    };
    made.displayName = t.name || 'ServerComponent';
    asyncTypes.set(t, made);
    return made;
  }
`;
