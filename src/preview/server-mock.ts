import { readFileSync, statSync } from 'node:fs';
import type { Plugin } from 'esbuild';

/**
 * Server data, mocked (BLG-1269): a page or a component that loads its data through a database or
 * a backend's client (Postgres, Drizzle, Prisma, Supabase, Redis, Stripe…) draws in a preview with
 * sample data instead of failing. Each such package is one stand-in module: every name, call and
 * chain of calls is accepted, and awaiting one gives an answer shaped like that client's (a
 * Supabase `{ data, error }`, Prisma's records, Drizzle's and pg's rows, a signed-in user) made of
 * sample records whose fields are filled by their names (an `email` an address, `created_at` a
 * date, `items` a list). Nothing is reached: the preview connects nowhere. Plain JavaScript, as text.
 */

/** Packages that talk to a server, mocked whole (their sub-paths too). */
export const MOCKED_SERVER = /^(pg|pg-pool|postgres|mysql2?|@prisma\/client|prisma|\.prisma\/client|drizzle-orm|@neondatabase\/serverless|@vercel\/postgres|@libsql\/client|better-sqlite3|sqlite3|kysely|ioredis|redis|@upstash\/redis|mongodb|mongoose|@clickhouse\/client|@supabase\/supabase-js|@supabase\/ssr|@supabase\/auth-helpers-nextjs|firebase-admin|stripe|nodemailer|resend|@sendgrid\/mail|bcrypt|bcryptjs|argon2|jsonwebtoken|@aws-sdk\/[\w-]+|@google-cloud\/[\w-]+|openai|@anthropic-ai\/sdk)(\/.*)?$/;

export const SERVER_MOCK_JS = String.raw`
var PEOPLE = ['Mia Chen', 'Leo Park', 'Ava Stone', 'Noah Reyes', 'Zoe Kim'];
var WORDS = ['Overview', 'Billing', 'Team', 'Reports', 'Settings'];
var DAY = Date.UTC(2026, 10, 8, 9, 30);
function words(name) { return String(name).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase(); }
function title(name) { var w = words(name); return w ? w[0].toUpperCase() + w.slice(1) : String(name); }
var PLURAL_SKIP = /(status|address|class|alias|news|series|canvas|bonus|campus|analysis|progress|access|business|process|settings|metadata|details|options|params|props|stats|analytics)$/;

/** A field's sample, by its name (the i-th record's). */
function field(name, i, depth) {
  var w = words(name);
  var person = PEOPLE[i % PEOPLE.length];
  if (/^(id|uuid|key|slug)$|( |^)id$/.test(w)) return /uuid/.test(w) ? '00000000-0000-4000-8000-00000000000' + (i + 1) : 'item-' + (i + 1);
  if (/e ?mail/.test(w)) return person.split(' ')[0].toLowerCase() + '@example.com';
  if (/^(is|has|can|should|was) |(^| )(enabled|active|verified|published|paid|done|completed|archived|deleted|visible|public|read)$/.test(w)) return i % 2 === 0;
  if (/(^| )(at|date|time|day|created|updated|deadline|due|expires?|since|until)$|_at$/.test(w) || /At$/.test(name)) return new Date(DAY - i * 86400000).toISOString();
  if (/(count|total|amount|price|cost|balance|quantity|qty|size|score|rating|number|num|percent|progress|duration|age|year|index|order|position|version|credits|pages|width|height)$/.test(w)) return [12, 7, 31, 4, 18][i % 5];
  if (/(url|href|link|website|avatar|image|photo|picture|logo|icon)$/.test(w)) return /avatar|image|photo|picture|logo|icon/.test(w) ? 'picture/' + i + '-' + person.split(' ').map(function (p) { return p[0]; }).join('') + '.svg' : 'https://example.com';
  // A related record (owner.email, user.name): an object, before the words that make a name.
  if (depth < 3 && /^(user|owner|profile|account|project|organization|org|team|workspace|customer|member|session|parent|creator|assignee|metadata|settings|details)$/.test(w)) return record(name, 0, depth + 1);
  if (/(first name)$/.test(w)) return person.split(' ')[0];
  if (/(last name|surname)$/.test(w)) return person.split(' ')[1];
  if (/(name|author|user name|display name|full name)$/.test(w)) return person;
  if (/(status|state)$/.test(w)) return ['active', 'pending', 'done'][i % 3];
  if (/(role)$/.test(w)) return ['admin', 'member', 'viewer'][i % 3];
  if (/(type|kind|category|tag|label|plan|tier|language|lang|locale)$/.test(w)) return WORDS[i % WORDS.length].toLowerCase();
  if (/(title|heading|subject)$/.test(w)) return ['Quarterly report', 'Welcome back', 'Your plan'][i % 3];
  if (/(description|body|content|text|message|summary|bio|notes?|comment)$/.test(w)) return ['A short line that reads like the real thing.', 'Updated a moment ago by the team.', 'Everything you need, in one place.'][i % 3];
  if (/(phone|tel)$/.test(w)) return '+1 415 555 0134';
  if (/(colou?r)$/.test(w)) return ['#b8d4f0', '#f5c6d6', '#c8e6c9'][i % 3];
  if (/(currency)$/.test(w)) return 'USD';
  if (/(country)$/.test(w)) return 'TR';
  if (/(city|location)$/.test(w)) return ['Lisbon', 'Istanbul', 'Seoul'][i % 3];
  if (depth < 3 && /s$/.test(w) && !PLURAL_SKIP.test(w)) return list(name.replace(/ies$/, 'y').replace(/s$/, ''), depth + 1);
  if (depth < 3 && /(data|info)$/.test(w)) return record(name, 0, depth + 1);
  return title(name) + (i ? ' ' + (i + 1) : '');
}

/** A sample record: any field it's asked for is there (by its name), and it lists the common ones. */
function record(kind, i, depth) {
  var known = {};
  var base = ['id', 'name', 'created_at'];
  var target = {};
  return new Proxy(target, {
    get: function (_t, p) {
      if (typeof p === 'symbol') return p === Symbol.toPrimitive ? function () { return 'item-' + (i + 1); } : undefined;
      if (p === 'then' || p === '$$typeof' || p === 'constructor') return undefined;
      if (p === 'toJSON') return function () { var o = {}; base.concat(Object.keys(known)).forEach(function (k) { o[k] = known[k] !== undefined ? known[k] : field(k, i, depth); }); return o; };
      if (p === 'toString') return function () { return 'item-' + (i + 1); };
      if (!(p in known)) known[p] = field(p, i, depth);
      return known[p];
    },
    has: function () { return true; },
    ownKeys: function () { var keys = base.concat(Object.keys(known)); return keys.filter(function (k, n) { return keys.indexOf(k) === n; }); },
    getOwnPropertyDescriptor: function (_t, p) { return { enumerable: true, configurable: true, writable: true, value: this.get(_t, p) }; },
    set: function (_t, p, v) { known[p] = v; return true; },
  });
}
function list(kind, depth) { return [0, 1, 2].map(function (i) { return record(kind, i, depth || 0); }); }

/** What awaiting a chain gives, by what the chain was. */
function answer(path) {
  var p = path.join('.');
  // Supabase auth.
  if (/auth\.(getUser|getClaims)\(\)/.test(p)) return { data: { user: record('user', 0, 1), claims: record('claims', 0, 1) }, error: null };
  if (/auth\.getSession\(\)/.test(p)) return { data: { session: { user: record('user', 0, 1), access_token: 'preview' } }, error: null };
  if (/auth\./.test(p)) return { data: { user: record('user', 0, 1), session: null }, error: null };
  // Supabase queries: one row (.single()), or rows.
  // (Supabase names the table first, from('t').select(); Drizzle selects first, select().from(t).)
  if (/\bfrom\(\)\.(select|insert|update|upsert|delete)\(\)/.test(p) || /\bfrom\(\)$/.test(p) || /\brpc\(\)/.test(p) || /storage\./.test(p)) {
    var one = /\.(single|maybeSingle)\(\)/.test(p);
    return { data: one ? record('row', 0, 1) : list('row', 1), error: null, count: 3, status: 200 };
  }
  // Prisma, Drizzle's query API, Mongo: one record, a count, or records.
  if (/\.(findUnique|findFirst|findOne|findById|findUniqueOrThrow|findFirstOrThrow|get|create|update|upsert|delete|insertOne|updateOne)\(\)$/.test(p)) return record('row', 0, 1);
  if (/\.(count|countDocuments|aggregate)\(\)$/.test(p)) return 3;
  // pg and friends: { rows }.
  if (/\.query\(\)$/.test(p) && !/\.query\./.test(p)) { var rows = list('row', 1); return { rows: rows, rowCount: rows.length, fields: [] }; }
  // Anything else (a Drizzle select, a builder): rows, which also read as { data, rows }.
  var out = list('row', 1);
  out.data = out; out.rows = out; out.error = null; out.count = out.length;
  return out;
}

/** Calls that make or connect a client: what they give is the client, never an answer. */
var CLIENT = /^(create\w*Client|createClient|createPool|createConnection|createTransport|drizzle|neon|postgres|connect|getClient|init\w*|configure|new)\(\)$/;

/** The stand-in: every name, call, construction and chain accepted; awaiting it gives its answer. */
function mock(path) {
  var fn = function () {};
  var handler = {
    get: function (_t, p) {
      if (p === Symbol.toPrimitive) return function () { return ''; };
      if (p === Symbol.iterator) return function () { return [][Symbol.iterator](); };
      if (p === Symbol.asyncIterator) return function () { return list('row', 1)[Symbol.iterator](); };
      if (typeof p === 'symbol') return undefined;
      // A query or a call answers when awaited; a client (made, connected) is itself, as a real one is.
      if (p === 'then') return path.length && !CLIENT.test(path[path.length - 1]) && path[path.length - 1] !== 'new()' ? function (ok) { ok(answer(path)); } : undefined;
      if (p === '$$typeof' || p === 'toJSON') return undefined;
      if (p === '__esModule') return true;
      if (p === 'toString' || p === 'valueOf') return function () { return ''; };
      if (p === 'default') return mock(path);
      if (p === 'prototype') return {};
      return mock(path.concat([p]));
    },
    apply: function () { var last = path.length ? path[path.length - 1] : 'call'; return mock(path.slice(0, -1).concat([last + '()'])); },
    construct: function () { return mock(path.concat(['new()'])); },
    // A bundler copies a module's own names into its import (none here): what it copies into
    // inherits from this, so every name imported still finds the stand-in.
    getPrototypeOf: function () { return new Proxy(Object.create(null), { get: function (t, p) { return handler.get(t, p); } }); },
  };
  return new Proxy(fn, handler);
}
module.exports = mock([]);
`;

/** Files that may be a native addon's loader, and what one says. */
const NATIVE_LOADER = /[\\/](index|binding|bindings|native[\\/]index|napi)\.c?js$/;
const NATIVE_MARK = /Cannot find native binding|Failed to load native binding|loadNativeBinding|\.node['"]\s*\)/;

/** A package's name from what was imported ("@scope/name/sub" → "@scope/name"). */
const packageName = (spec: string): string => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!);

/**
 * Server packages as the stand-in: one module per package, its names read at run time (CommonJS).
 * `more`: packages a build found to be native (a .node addon), mocked from the next build on.
 */
export function serverMockPlugin(more: () => ReadonlySet<string> = () => new Set()): Plugin {
  return {
    name: 'beluga-server-mock',
    setup(build) {
      build.onResolve({ filter: MOCKED_SERVER }, (args) => ({ path: args.path, namespace: 'beluga-server-mock' }));
      build.onResolve({ filter: /^@?[\w.-]/ }, (args) => (more().size && more().has(packageName(args.path)) ? { path: args.path, namespace: 'beluga-server-mock' } : undefined));
      build.onLoad({ filter: /.*/, namespace: 'beluga-server-mock' }, () => ({ contents: SERVER_MOCK_JS, loader: 'js' }));
      // A native addon's loader (napi-rs's, picking its binary by platform): the stand-in in its place.
      build.onLoad({ filter: NATIVE_LOADER }, (args) => {
        if (args.namespace !== 'file' || !args.path.includes('node_modules')) return undefined;
        try {
          if (statSync(args.path).size > 256 * 1024 || !NATIVE_MARK.test(readFileSync(args.path, 'utf8'))) return undefined;
        } catch {
          return undefined;
        }
        return { contents: SERVER_MOCK_JS, loader: 'js' };
      });
    },
  };
}
