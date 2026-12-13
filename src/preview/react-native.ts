import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';
import { SERVER_MOCK_JS } from './server-mock.js';
import type { OnResolveArgs, Plugin, PluginBuild } from 'esbuild';

/**
 * A preview frame is a web page, so a component written for somewhere else is built the way that
 * place's own web build would build it:
 * - React Native (Expo and the like): `react-native` is the project's react-native-web, a package's
 *   `.web.js` file wins over its `.ios.js` and `.android.js` ones, and React Native's own internals
 *   (Flow source the browser never runs) stand in as empty modules.
 * - Node's built-in modules a package reaches for (`events`, `crypto`) are an installed polyfill when
 *   there is one, otherwise a small stand-in, as browser bundlers do.
 * - A file a build step makes (`dist/…`) that hasn't been made yet is an empty module, so the
 *   component draws and only the code that uses it would fail.
 */

/** Where the project's react-native-web is, seen from the component: its React Native setup for the web. */
export function reactNativeWebOf(file: string): string | undefined {
  try {
    return path.dirname(createRequire(file).resolve('react-native-web/package.json'));
  } catch {
    return undefined;
  }
}

/** The order files are looked for in, web variants first (Metro's and Expo's web order). */
export const WEB_FIRST_EXTENSIONS = ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.web.mjs', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.css', '.json'];

/** Globals React Native libraries read, as a production web build sets them. */
export const REACT_NATIVE_DEFINE: Readonly<Record<string, string>> = { __DEV__: 'false', 'process.env.EXPO_OS': '"web"' };

const STUB = 'beluga-stub';
/** Set on the resolve a plugin does itself, so it doesn't answer its own question. */
const AGAIN = 'belugaResolveAgain';

const EMPTY = 'module.exports = {};';

/** Node's EventEmitter, enough for the packages that extend it at load. */
const EVENTS = `function EventEmitter() { this._events = this._events || {}; }
const proto = EventEmitter.prototype;
proto.on = proto.addListener = function (name, fn) { (this._events[name] ||= []).push(fn); return this; };
proto.prependListener = function (name, fn) { (this._events[name] ||= []).unshift(fn); return this; };
proto.once = function (name, fn) { const self = this; function once(...a) { self.off(name, once); fn.apply(self, a); } once.listener = fn; return this.on(name, once); };
proto.off = proto.removeListener = function (name, fn) { const l = this._events[name]; if (l) this._events[name] = l.filter((f) => f !== fn && f.listener !== fn); return this; };
proto.removeAllListeners = function (name) { if (name === undefined) this._events = {}; else delete this._events[name]; return this; };
proto.emit = function (name, ...a) { const l = this._events[name]; if (!l || !l.length) return false; for (const f of l.slice()) f.apply(this, a); return true; };
proto.listeners = function (name) { return (this._events[name] || []).map((f) => f.listener || f); };
proto.listenerCount = function (name) { return (this._events[name] || []).length; };
proto.eventNames = function () { return Object.keys(this._events); };
proto.setMaxListeners = function () { return this; };
proto.getMaxListeners = function () { return 10; };
EventEmitter.EventEmitter = EventEmitter;
EventEmitter.defaultMaxListeners = 10;
EventEmitter.once = (em, name) => new Promise((resolve) => em.once(name, (...a) => resolve(a)));
module.exports = EventEmitter;`;

/** Node's util, the parts packages call at load (deprecate, inherits, promisify, format). */
const UTIL = `const inherits = (c, p) => { c.super_ = p; if (p && p.prototype && typeof p.prototype === 'object') Object.setPrototypeOf(c.prototype, p.prototype); };
const format = (f, ...a) => String(f).replace(/%[sdifjoO%]/g, (m) => (m === '%%' ? '%' : a.length ? (m === '%j' ? JSON.stringify(a.shift()) : String(a.shift())) : m)) + (a.length ? ' ' + a.join(' ') : '');
const promisify = (fn) => (...a) => new Promise((ok, no) => fn(...a, (e, v) => (e ? no(e) : ok(v))));
module.exports = { inherits, format, promisify, deprecate: (fn) => fn, inspect: (v) => { try { return JSON.stringify(v); } catch { return String(v); } }, debuglog: () => () => undefined, isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b), types: { isDate: (v) => v instanceof Date, isRegExp: (v) => v instanceof RegExp, isPromise: (v) => v instanceof Promise }, TextEncoder, TextDecoder };`;

/** Node's path, POSIX, for packages that join or name paths in a browser. */
const PATH = `const norm = (p) => { const abs = p.startsWith('/'); const out = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.'); };
const p = { sep: '/', delimiter: ':', normalize: norm, join: (...a) => norm(a.filter(Boolean).join('/')), resolve: (...a) => norm(a.reduce((acc, s) => (s.startsWith('/') ? s : acc + '/' + s), '/')), dirname: (s) => s.replace(/\\/[^/]*$/, '') || '/', basename: (s, ext) => { const b = s.split('/').pop() || ''; return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; }, extname: (s) => { const m = /\\.[^./]*$/.exec(s.split('/').pop() || ''); return m ? m[0] : ''; }, isAbsolute: (s) => s.startsWith('/'), relative: (a, b) => b };
p.posix = p;
module.exports = p;`;

/** Node's fs, as a browser has it: nothing is there (a component that looks finds nothing, never a crash). */
const FS = `const none = () => { const e = new Error('Not in a browser'); e.code = 'ENOENT'; throw e; };
const fs = { existsSync: () => false, readdirSync: () => [], readFileSync: none, statSync: none, lstatSync: none, writeFileSync: () => undefined, mkdirSync: () => undefined, createReadStream: none };
fs.promises = { readFile: async () => none(), readdir: async () => [], stat: async () => none(), access: async () => none(), writeFile: async () => undefined, mkdir: async () => undefined };
module.exports = fs;`;
/** fs/promises on its own (the same answers as fs.promises). */
const FS_PROMISES = FS.replace('module.exports = fs;', 'module.exports = fs.promises;');

/** Node's async_hooks: one context, as a browser has (AsyncLocalStorage runs what it's given). */
const ASYNC_HOOKS = `class AsyncLocalStorage { constructor() { this.store = undefined; } run(store, fn, ...a) { const was = this.store; this.store = store; try { return fn(...a); } finally { this.store = was; } } getStore() { return this.store; } enterWith(s) { this.store = s; } disable() {} exit(fn, ...a) { return fn(...a); } static bind(fn) { return fn; } static snapshot() { return (fn, ...a) => fn(...a); } }
class AsyncResource { constructor() {} runInAsyncScope(fn, self, ...a) { return fn.apply(self, a); } bind(fn) { return fn; } static bind(fn) { return fn; } }
module.exports = { AsyncLocalStorage, AsyncResource, createHook: () => ({ enable() {}, disable() {} }), executionAsyncId: () => 0, triggerAsyncId: () => 0 };`;

/** Node's buffer module (imported, never the global): a small Buffer, for what UI code does with one. */
const BUFFER = `const enc = (s) => new TextEncoder().encode(s);
class Buffer extends Uint8Array {
  static from(v, e) {
    if (typeof v === 'string') {
      if (e === 'base64') return new Buffer(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)));
      if (e === 'hex') return new Buffer((v.match(/../g) || []).map((h) => parseInt(h, 16)));
      return new Buffer(enc(v));
    }
    return new Buffer(v instanceof ArrayBuffer ? new Uint8Array(v) : v || []);
  }
  static alloc(n, fill = 0) { return new Buffer(n).fill(fill); }
  static allocUnsafe(n) { return new Buffer(n); }
  static isBuffer(v) { return v instanceof Buffer; }
  static byteLength(v) { return typeof v === 'string' ? enc(v).length : v.byteLength; }
  static concat(list) { const out = new Buffer(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length; } return out; }
  toString(e) {
    if (e === 'base64') { let s = ''; for (let i = 0; i < this.length; i += 8192) s += String.fromCharCode.apply(null, this.subarray(i, i + 8192)); return btoa(s); }
    if (e === 'hex') return Array.from(this, (b) => b.toString(16).padStart(2, '0')).join('');
    return new TextDecoder().decode(this);
  }
}
module.exports = { Buffer, constants: { MAX_LENGTH: 2 ** 31 - 1 }, kMaxLength: 2 ** 31 - 1 };`;

/** Node's stream: classes to extend and pipe between (nothing flows), on the events stand-in. */
const STREAM = `const EE = require('events');
const EventEmitter = EE.EventEmitter || EE;
function Stream(o) { EventEmitter.call(this); this.readable = true; this.writable = true; }
Stream.prototype = Object.create(EventEmitter.prototype);
Stream.prototype.constructor = Stream;
Stream.prototype.pipe = function (dest) { return dest; };
Stream.prototype.write = function () { return true; };
Stream.prototype.end = function () { this.emit && this.emit('finish'); return this; };
Stream.prototype.destroy = function () { return this; };
Stream.prototype.push = function () { return true; };
Stream.prototype.resume = Stream.prototype.pause = function () { return this; };
const sub = () => { function S(o) { Stream.call(this, o); } S.prototype = Object.create(Stream.prototype); S.prototype.constructor = S; return S; };
const Readable = sub(), Writable = sub(), Duplex = sub(), Transform = sub(), PassThrough = sub();
Readable.from = () => new Readable();
Stream.Stream = Stream; Stream.Readable = Readable; Stream.Writable = Writable; Stream.Duplex = Duplex; Stream.Transform = Transform; Stream.PassThrough = PassThrough;
Stream.pipeline = (...a) => { const cb = a[a.length - 1]; if (typeof cb === 'function') queueMicrotask(() => cb()); return a[a.length - 2]; };
Stream.finished = (s, cb) => { if (typeof cb === 'function') queueMicrotask(() => cb()); };
module.exports = Stream;`;

/** Node's url, os and crypto, as far as a browser has them. */
const URL_MOD = `const fileURLToPath = (u) => decodeURIComponent(String(u && u.href ? u.href : u).replace(/^file:\\/\\//, ''));
const pathToFileURL = (p) => new URL('file://' + encodeURI(String(p)));
module.exports = { URL, URLSearchParams, fileURLToPath, pathToFileURL, parse: (s) => new URL(s, 'http://localhost'), format: (u) => String(u) };`;
const OS = `module.exports = { tmpdir: () => '/tmp', homedir: () => '/home/preview', platform: () => 'browser', type: () => 'Browser', arch: () => 'web', cpus: () => [], totalmem: () => 0, freemem: () => 0, hostname: () => 'preview', EOL: '\\n', release: () => '', userInfo: () => ({ username: 'preview' }) };`;
const CRYPTO = `const c = globalThis.crypto;
const randomBytes = (n) => { const b = new Uint8Array(n); c.getRandomValues(b); b.toString = function (e) { return e === 'hex' ? Array.from(this, (x) => x.toString(16).padStart(2, '0')).join('') : String.fromCharCode.apply(null, this); }; return b; };
const createHash = () => { let text = ''; const h = { update(d) { text += String(d); return h; }, digest() { let x = 0; for (let i = 0; i < text.length; i++) x = (x * 31 + text.charCodeAt(i)) >>> 0; return x.toString(16).padStart(8, '0').repeat(8); } }; return h; };
module.exports = { randomUUID: () => c.randomUUID(), getRandomValues: (a) => c.getRandomValues(a), randomBytes, createHash, createHmac: createHash, webcrypto: c, subtle: c.subtle };`;

const STUBS: Readonly<Record<string, string>> = { events: EVENTS, util: UTIL, path: PATH, fs: FS, 'fs/promises': FS_PROMISES, async_hooks: ASYNC_HOOKS, url: URL_MOD, os: OS, crypto: CRYPTO, process: 'module.exports = globalThis.process || { env: {} };', buffer: BUFFER, stream: STREAM };

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const BUILTINS = builtinModules.filter((m) => !m.startsWith('_'));
/** `events`, `node:events`, `fs/promises`: a Node built-in, as imported. */
const BUILTIN = new RegExp(`^(node:)?(${BUILTINS.map(escape).join('|')})$`);
/** A path into what a build step makes. */
const GENERATED = /^\.{1,2}\/(.*\/)?(dist|build|out|generated|\.generated)\//;

const stub = (name: string): { path: string; namespace: string } => ({ path: name, namespace: STUB });

/** What resolving it the usual way finds, or undefined when nothing is there. */
async function resolveAsUsual(build: PluginBuild, args: OnResolveArgs, spec = args.path): Promise<{ path: string; namespace: string; sideEffects?: boolean } | undefined> {
  const found = await build.resolve(spec, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, namespace: args.namespace === STUB ? 'file' : args.namespace, pluginData: { [AGAIN]: true } });
  // A file's path must be absolute; a bare name back (a built-in the platform leaves alone) is no answer.
  if (found.errors.length || ((!found.namespace || found.namespace === 'file') && !path.isAbsolute(found.path))) return undefined;
  return { path: found.path, namespace: found.namespace, ...(found.sideEffects === false ? { sideEffects: false } : {}) };
}

const again = (args: OnResolveArgs): boolean => Boolean((args.pluginData as Record<string, unknown> | undefined)?.[AGAIN]);

/** Node's built-ins and not-yet-built files, for every preview. */
export function browserPlugin(): Plugin {
  return {
    name: 'beluga-browser',
    setup(build) {
      build.onResolve({ filter: BUILTIN }, async (args) => {
        if (again(args)) return undefined;
        const name = args.path.replace(/^node:/, '');
        return (await resolveAsUsual(build, args, name)) ?? stub(name);
      });
      build.onResolve({ filter: GENERATED }, async (args) => {
        if (again(args) || args.namespace !== 'file') return undefined;
        // Named so its extension (.mjs) doesn't make the empty module strict ESM, with no default.
        return (await resolveAsUsual(build, args)) ?? stub(`${path.resolve(args.resolveDir, args.path)} (not built yet)`);
      });
      // A built-in with no stand-in of its own (net, http, zlib…): the catch-all (server-mock.ts), so
      // a server library that reaches one at load is accepted, never a crash. A file not built yet: empty.
      build.onLoad({ filter: /.*/, namespace: STUB }, (args) => ({ contents: STUBS[args.path] ?? (args.path.endsWith('(not built yet)') ? EMPTY : SERVER_MOCK_JS), loader: 'js' }));
    },
  };
}

/**
 * `react-native` on the web: react-native-web, plus what native-only libraries reach for at load
 * (TurboModuleRegistry, codegenNativeComponent) as do-nothing stand-ins. CommonJS on purpose: a
 * name neither has is undefined, never a failed build.
 */
const REACT_NATIVE = `const web = require('react-native-web');
const React = require('react');
const none = () => null;
const nativeComponent = (name) => React.forwardRef(function NativeComponent(props, ref) { return React.createElement(web.View, { ref, style: props.style }, props.children); });
module.exports = {
  TurboModuleRegistry: { get: none, getEnforcing: () => ({}) },
  codegenNativeComponent: nativeComponent,
  codegenNativeCommands: () => ({}),
  requireNativeComponent: nativeComponent,
  NativeEventEmitter: web.NativeEventEmitter || function NativeEventEmitter() { return { addListener: () => ({ remove() {} }), removeAllListeners() {}, emit() {} }; },
  DeviceEventEmitter: { addListener: () => ({ remove() {} }), emit() {}, removeAllListeners() {} },
  NativeModules: {},
  ...web,
};`;

/** React Native for the web: `react-native` is react-native-web, its internals empty modules. */
export function reactNativePlugin(): Plugin {
  return {
    name: 'beluga-react-native',
    setup(build) {
      build.onResolve({ filter: /^react-native$/ }, (args) => (again(args) || args.namespace === 'beluga-react-native' ? undefined : { path: 'react-native', namespace: 'beluga-react-native', pluginData: { resolveDir: args.resolveDir } }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-react-native' }, (args) => ({ contents: REACT_NATIVE, loader: 'js', resolveDir: (args.pluginData as { resolveDir: string }).resolveDir }));
      build.onResolve({ filter: /^react-native-web$/ }, async (args) => (again(args) || args.namespace !== 'beluga-react-native' ? undefined : resolveAsUsual(build, { ...args, namespace: 'file' })));
      // Deep imports into React Native are its native internals, in Flow: nothing a web page runs.
      build.onResolve({ filter: /^react-native\/./ }, (args) => (again(args) ? undefined : stub(args.path)));
      // React Native's own packages: as installed, or react-native-web's asset registry for the
      // one web libraries ask for (React Native leaves it to the app to install), otherwise empty.
      build.onResolve({ filter: /^@react-native\// }, async (args) => {
        if (again(args)) return undefined;
        const found = await resolveAsUsual(build, args);
        if (found) return found;
        if (args.path.startsWith('@react-native/assets-registry')) return (await resolveAsUsual(build, args, 'react-native-web/dist/modules/AssetRegistry')) ?? stub(args.path);
        return stub(args.path);
      });
    },
  };
}
