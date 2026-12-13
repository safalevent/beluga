import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { OnResolveArgs, Plugin } from 'esbuild';

/**
 * Terminal UIs (Ink) in a page. Ink draws to a terminal through its own renderer, Yoga in WebAssembly
 * and Node's streams: none of it runs in a browser. So `ink` is a stand-in made of plain elements
 * that read its props (a flex Box in character cells, a coloured Text) inside a dark terminal frame,
 * and its hooks do nothing (no keys come in, the app never exits). Add-ons (ink-spinner,
 * ink-text-input) import `ink` too and get the same stand-in.
 *
 * A project that draws only to a terminal has no react-dom, which every React preview needs: then
 * Beluga's own copy is used, when its version is the project's React's (same major and minor), and
 * its `react` is the project's, so there is one React.
 */

/** The stand-in for `ink`. CommonJS-free ESM: every name Ink exports, so no import fails. */
export const INK_JS = `import { createElement as h, Fragment, useEffect, useState } from 'react';

const NAMED = { black: '#1e1e1e', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#dcdfe4', gray: '#7f848e', grey: '#7f848e',
  blackBright: '#5c6370', redBright: '#ef8891', greenBright: '#b5e08f', yellowBright: '#f0d197', blueBright: '#8cc7f7', magentaBright: '#d99cec', cyanBright: '#7fd1dc', whiteBright: '#ffffff' };
const ANSI16 = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'blackBright', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright'];
function color(c) {
  if (c == null || c === false) return undefined;
  const s = String(c);
  if (NAMED[s]) return NAMED[s];
  const ansi = /^ansi256\\((\\d+)\\)$/.exec(s);
  if (ansi) {
    const n = Number(ansi[1]);
    if (n < 16) return NAMED[ANSI16[n]];
    if (n >= 232) { const v = 8 + (n - 232) * 10; return 'rgb(' + v + ',' + v + ',' + v + ')'; }
    const i = n - 16, k = [0, 95, 135, 175, 215, 255];
    return 'rgb(' + k[Math.floor(i / 36)] + ',' + k[Math.floor(i / 6) % 6] + ',' + k[i % 6] + ')';
  }
  return s;
}

const FRAME = 'beluga-ink-frame';
if (typeof document !== 'undefined' && !document.getElementById(FRAME)) {
  const style = document.createElement('style');
  style.id = FRAME;
  style.textContent = 'html,body{background:#1e1e1e;color:#dcdfe4;margin:0}body{padding:12px;font:13px/1.25 ui-monospace,SFMono-Regular,Menlo,monospace}';
  document.head.appendChild(style);
}

// Sizes: a number is character cells (columns wide, lines high), a string as written ("50%").
const cols = (v) => (typeof v === 'number' ? v + 'ch' : v);
const rows = (v) => (typeof v === 'number' ? v * 1.25 + 'em' : v);
const BORDERS = { single: 'solid', round: 'solid', bold: 'solid', double: 'double', classic: 'dashed', singleDouble: 'double', doubleSingle: 'double', arrow: 'solid' };

function boxStyle(p) {
  const s = { display: p.display === 'none' ? 'none' : 'flex', flexDirection: p.flexDirection || 'row', flexWrap: p.flexWrap, flexGrow: p.flexGrow ?? 0, flexShrink: p.flexShrink ?? 1,
    flexBasis: cols(p.flexBasis), alignItems: p.alignItems, alignSelf: p.alignSelf, alignContent: p.alignContent, justifyContent: p.justifyContent,
    width: cols(p.width), height: rows(p.height), minWidth: cols(p.minWidth), minHeight: rows(p.minHeight), maxWidth: cols(p.maxWidth), maxHeight: rows(p.maxHeight),
    columnGap: cols(p.columnGap ?? p.gap), rowGap: rows(p.rowGap ?? p.gap), position: p.position === 'absolute' ? 'absolute' : 'relative',
    top: rows(p.top), bottom: rows(p.bottom), left: cols(p.left), right: cols(p.right),
    overflow: p.overflow === 'hidden' || p.overflowX === 'hidden' || p.overflowY === 'hidden' ? 'hidden' : undefined,
    backgroundColor: color(p.backgroundColor), boxSizing: 'border-box' };
  const pad = (side, v) => (v == null ? undefined : side === 'Top' || side === 'Bottom' ? rows(v) : cols(v));
  for (const side of ['Top', 'Bottom', 'Left', 'Right']) {
    const axis = side === 'Top' || side === 'Bottom' ? 'Y' : 'X';
    s['padding' + side] = pad(side, p['padding' + side] ?? p['padding' + axis] ?? p.padding);
    s['margin' + side] = pad(side, p['margin' + side] ?? p['margin' + axis] ?? p.margin);
  }
  if (p.borderStyle) {
    const line = typeof p.borderStyle === 'string' ? BORDERS[p.borderStyle] || 'solid' : 'solid';
    for (const side of ['Top', 'Bottom', 'Left', 'Right']) {
      if (p['border' + side] === false) continue;
      const c = color(p['border' + side + 'Color'] ?? p.borderColor) || 'currentColor';
      s['border' + side] = (line === 'double' ? '3px ' : '1px ') + line + ' ' + c;
    }
    if (p.borderStyle === 'round') s.borderRadius = '6px';
    if (p.borderDimColor) s.borderColor = undefined;
  }
  return s;
}

export function Box({ children, ...p }) {
  return h('div', { style: boxStyle(p) }, children);
}

export function Text({ children, color: c, backgroundColor, dimColor, bold, italic, underline, strikethrough, inverse, wrap }) {
  const fg = color(c), bg = color(backgroundColor);
  const truncate = typeof wrap === 'string' && wrap.startsWith('truncate');
  return h('span', { style: {
    color: inverse ? bg || '#1e1e1e' : fg, backgroundColor: inverse ? fg || '#dcdfe4' : bg, opacity: dimColor ? 0.6 : undefined,
    fontWeight: bold ? 700 : undefined, fontStyle: italic ? 'italic' : undefined,
    textDecoration: [underline && 'underline', strikethrough && 'line-through'].filter(Boolean).join(' ') || undefined,
    whiteSpace: truncate ? 'pre' : 'pre-wrap', overflow: truncate ? 'hidden' : undefined, textOverflow: truncate ? 'ellipsis' : undefined, minWidth: 0,
  } }, children);
}

export const Newline = ({ count = 1 }) => h('span', { style: { whiteSpace: 'pre' } }, '\\n'.repeat(count));
export const Spacer = () => h('div', { style: { flexGrow: 1, flexShrink: 0 } });
export function Static({ items = [], children, style }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', ...(style ? boxStyle(style) : {}) } }, items.map((item, i) => children(item, i)));
}
export function Transform({ children, transform }) {
  return h(Fragment, null, typeof children === 'string' && transform ? transform(children, 0) : children);
}

const none = () => undefined;
const SIZE = { columns: 100, rows: 30 };
const stream = { ...SIZE, isTTY: false, write: () => true, on: none, off: none, once: none, removeListener: none };
export const useInput = none;
export const usePaste = none;
export const useApp = () => ({ exit: none, waitUntilRenderFlush: () => Promise.resolve(), suspendTerminal: () => Promise.resolve() });
export const useStdin = () => ({ stdin: stream, setRawMode: none, isRawModeSupported: false, internal_exitOnCtrlC: true, internal_eventEmitter: { on: none, off: none, removeListener: none } });
export const useStdout = () => ({ stdout: stream, write: none });
export const useStderr = () => ({ stderr: stream, write: none });
export const useFocus = () => ({ isFocused: false, focus: none });
export const useFocusManager = () => ({ enableFocus: none, disableFocus: none, focusNext: none, focusPrevious: none, focus: none, activeId: undefined });
export const useIsScreenReaderEnabled = () => false;
export const useCursor = () => ({ setCursorPosition: none });
export const useWindowSize = () => SIZE;
export const useBoxMetrics = () => ({ width: 0, height: 0, left: 0, top: 0, hasMeasured: false });
export function useAnimation({ interval = 100, isActive = true } = {}) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!isActive) return undefined;
    const t = setInterval(() => setFrame((f) => f + 1), interval);
    return () => clearInterval(t);
  }, [interval, isActive]);
  return { frame, time: frame * interval, delta: interval, reset: () => setFrame(0) };
}
export const measureElement = () => ({ width: 0, height: 0 });
export const render = () => ({ rerender: none, unmount: none, waitUntilExit: () => Promise.resolve(), waitUntilRenderFlush: () => Promise.resolve(), cleanup: none, clear: none });
export const renderToString = () => '';
export const kittyFlags = {};
export const kittyModifiers = {};
export default { Box, Text, Newline, Spacer, Static, Transform, render };
`;

const INK = 'beluga-ink';
const MARK = 'belugaInk';
const marked = (args: OnResolveArgs): boolean => Boolean((args.pluginData as Record<string, unknown> | undefined)?.[MARK]);

/** Major and minor of a package's version ("19.3.1" → "19.3"). */
const minorOf = (version: string | undefined): string | undefined => /^(\d+\.\d+)\./.exec(version ?? '')?.[1];

/** The installed version of `pkg` as `dir` imports it, if it's there. */
export function versionFrom(dir: string, pkg: string): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    const file = path.join(at, 'node_modules', pkg, 'package.json');
    if (existsSync(file)) {
      try {
        return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version;
      } catch {
        return undefined;
      }
    }
    if (path.dirname(at) === at) return undefined;
  }
}

/** Beluga's own react-dom folder, if installed. */
function ownReactDom(): string | undefined {
  try {
    return path.dirname(createRequire(import.meta.url).resolve('react-dom/package.json'));
  } catch {
    return undefined;
  }
}

/** Whether Beluga's react-dom can stand in for a project's missing one (same React major.minor). */
export function reactDomFits(projectReact: string | undefined, ownReactDomVersion: string | undefined): boolean {
  const want = minorOf(projectReact);
  return Boolean(want) && want === minorOf(ownReactDomVersion);
}

/** `ink` as plain elements; react-dom from Beluga when the project has none. `from`: the component's folder. */
export function inkPlugin(from: string): Plugin {
  return {
    name: 'beluga-ink',
    setup(build) {
      build.onResolve({ filter: /^ink(\/.*)?$/ }, (args) => (marked(args) ? undefined : { path: 'ink', namespace: INK, pluginData: { resolveDir: args.resolveDir } }));
      build.onLoad({ filter: /.*/, namespace: INK }, (args) => ({ contents: INK_JS, loader: 'js', resolveDir: (args.pluginData as { resolveDir?: string } | undefined)?.resolveDir ?? from }));

      const own = ownReactDom();
      if (!own) return;
      const ownVersion = versionFrom(path.dirname(own), 'react-dom');
      build.onResolve({ filter: /^react-dom(\/.*)?$/ }, async (args) => {
        if (marked(args)) return undefined;
        const found = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { [MARK]: true } });
        if (!found.errors.length) return undefined;
        if (!reactDomFits(versionFrom(from, 'react'), ownVersion)) return undefined;
        const mine = await build.resolve(args.path, { kind: args.kind, resolveDir: path.dirname(own), pluginData: { [MARK]: true } });
        return mine.errors.length ? undefined : { path: mine.path };
      });
      // Beluga's react-dom uses the project's React: one copy, or hooks break.
      build.onResolve({ filter: /^react(\/.*)?$/ }, async (args) => {
        if (marked(args) || !args.importer.startsWith(own + path.sep)) return undefined;
        const found = await build.resolve(args.path, { kind: args.kind, resolveDir: from, pluginData: { [MARK]: true } });
        return found.errors.length ? undefined : { path: found.path };
      });
    },
  };
}
