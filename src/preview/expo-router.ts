import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * expo-router, as one screen drawn alone needs it. The real one wants the app's whole route tree
 * (a navigation object, a linking config) and throws without it. Here, the router's moves show as
 * events, as Next's do (next.ts); the screen's own [segments] get a sample value, read from its
 * file's path; useFocusEffect runs once, as when the screen first shows; Stack.Screen and Tabs
 * draw nothing. CommonJS on purpose: a name it doesn't have is undefined, never a failed build.
 */

/** The dynamic segments in a route file's path (`app/chat/[id].tsx` → id; `[...rest]` → rest, a list). */
export function routeParamsOf(file: string): Record<string, string | string[]> {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('app');
  const route = (at >= 0 ? parts.slice(at + 1) : parts.slice(-1)).map((p) => p.replace(/\.[jt]sx?$/, ''));
  const params: Record<string, string | string[]> = {};
  for (const seg of route) {
    const m = /^\[(\.\.\.)?([^\]]+)\]$/.exec(seg);
    if (m) params[m[2]!] = m[1] ? ['sample'] : 'sample';
  }
  return params;
}

/** The address a route file shows at (`app/(tabs)/chat/[id].tsx` → /chat/sample). */
export function routePathOf(file: string): string {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('app');
  const route = (at >= 0 ? parts.slice(at + 1) : []).map((p) => p.replace(/\.[jt]sx?$/, ''));
  const shown = route.filter((s) => !/^\(.*\)$/.test(s) && s !== 'index' && !s.startsWith('_')).map((s) => (/^\[/.test(s) ? 'sample' : s));
  return `/${shown.join('/')}`;
}

export function expoRouterModule(file: string): string {
  const params = routeParamsOf(file);
  const pathname = routePathOf(file);
  return `const React = require('react');
const RN = require('react-native');
const note = (what, to) => window.__belugaPreview && window.__belugaPreview.note(what, String(to ?? ''));
const hrefOf = (h) => (typeof h === 'string' ? h : h && h.pathname ? h.pathname + (h.params ? ' ' + JSON.stringify(h.params) : '') : '');
const none = () => undefined;
const router = {
  push: (h) => note('router.push', hrefOf(h)), navigate: (h) => note('router.navigate', hrefOf(h)), replace: (h) => note('router.replace', hrefOf(h)),
  back: () => note('router.back'), dismiss: () => note('router.dismiss'), dismissAll: () => note('router.dismissAll'), dismissTo: (h) => note('router.dismissTo', hrefOf(h)),
  canGoBack: () => false, canDismiss: () => false, setParams: none, prefetch: none, reload: none,
};
const params = Object.freeze(${JSON.stringify(params)});
const segments = ${JSON.stringify(pathname.split('/').filter(Boolean))};
const navigation = { setOptions: none, addListener: () => none, removeListener: none, navigate: router.navigate, goBack: router.back, canGoBack: () => false,
  isFocused: () => true, getState: () => ({ routes: [], index: 0 }), getParent: () => undefined, getId: () => undefined, dispatch: none, reset: none, setParams: none };
const Nothing = () => null;
const navigator = () => Object.assign(function Navigator() { return null; }, { Screen: Nothing, Protected: ({ children }) => children ?? null });
function Link({ href, asChild, children, onPress, replace, push, ...rest }) {
  const go = (e) => { if (onPress) onPress(e); note(replace ? 'router.replace' : 'router.push', hrefOf(href)); };
  if (asChild && React.isValidElement(children)) return React.cloneElement(children, { onPress: go });
  return React.createElement(RN.Text, { ...rest, onPress: go, accessibilityRole: 'link' }, children);
}
Link.resolveHref = hrefOf;
function Redirect({ href }) { React.useEffect(() => { note('redirect', hrefOf(href)); }, [href]); return null; }
module.exports = {
  router, useRouter: () => router, useNavigation: () => navigation,
  useLocalSearchParams: () => params, useGlobalSearchParams: () => params, useSearchParams: () => params,
  usePathname: () => ${JSON.stringify(pathname)}, useSegments: () => segments, useRootNavigation: () => navigation,
  useRootNavigationState: () => ({ key: 'root', routes: [] }), useNavigationContainerRef: () => ({ current: null, isReady: () => true }),
  useFocusEffect: (effect) => React.useEffect(() => effect(), [effect]), useIsFocused: () => true,
  Link, Redirect, Stack: navigator(), Tabs: navigator(), Drawer: navigator(), NativeTabs: navigator(), Slot: Nothing, Navigator: navigator(), withLayoutContext: () => navigator(),
  ErrorBoundary: ({ children }) => children ?? null, Sitemap: Nothing, Unmatched: Nothing,
  SplashScreen: { preventAutoHideAsync: () => Promise.resolve(true), hideAsync: () => Promise.resolve(true), hide: none, setOptions: none },
  Head: Nothing, default: Nothing,
};`;
}

/** `expo-router` and its subpaths (stack, tabs, head…) as the stand-in, read for the component `file`. */
export function expoRouterPlugin(file: string): Plugin {
  return {
    name: 'beluga-expo-router',
    setup(build) {
      build.onResolve({ filter: /^expo-router(\/(stack|tabs|drawer|head|ui|build\/.*))?$/ }, (args) => ({ path: 'expo-router', namespace: 'beluga-expo-router', pluginData: { resolveDir: args.resolveDir } }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-expo-router' }, (args) => ({ contents: expoRouterModule(file), loader: 'js', resolveDir: (args.pluginData as { resolveDir?: string } | undefined)?.resolveDir ?? path.dirname(file) }));
    },
  };
}
