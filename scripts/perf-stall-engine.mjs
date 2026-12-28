// A real engine for scripts/perf-stall.mjs, which starts it in a home of its own and asks it, between
// two marks, for the longest block of its main thread and what was started on that thread meanwhile.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const built = process.env.PERF_STALL_BUILT;
const load = (file) => import(pathToFileURL(built ? path.join(built, `${file}.js`) : path.join(root, 'src', `${file}.ts`)).href);

// Only the local test network and this computer: nothing here may reach a server outside.
const { BOOTSTRAP_NODES } = createRequire(import.meta.url)('hyperdht/lib/constants.js');
BOOTSTRAP_NODES.splice(0, BOOTSTRAP_NODES.length, { host: '127.0.0.1', port: Number(process.env.PERF_STALL_DHT) });
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? realFetch(input, init) : Promise.reject(new TypeError(`fetch failed (perf-stall keeps ${hostname} out)`));
};

const { onBlockingCall, watchStalls } = await load('daemon/stall');
const LIMIT = Number(process.env.PERF_STALL_LIMIT);
let mark = { longest: 0, starts: {}, calls: {}, stalls: [] };
onBlockingCall(({ name, ms, start }) => {
  const sums = start ? mark.starts : mark.calls;
  const sum = (sums[name] ??= { n: 0, ms: 0, longest: 0 });
  sum.n++;
  sum.ms += ms;
  sum.longest = Math.max(sum.longest, ms);
});
const stalls = watchStalls((stall) => mark.stalls.push({ ...stall, at: Date.now() }), LIMIT);
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  mark.longest = Math.max(mark.longest, now - last);
  stalls.beat(now - last);
  last = now;
}, 5).unref();
process.on('message', (m) => {
  if (m === 'begin') mark = { longest: 0, starts: {}, calls: {}, stalls: [] };
  if (m === 'end') process.send(mark);
  if (m === 'stop') process.emit('SIGTERM');
  if (m.stall) for (const end = Date.now() + m.stall; Date.now() < end; );
});
// The test died: nothing may stay behind.
process.on('disconnect', () => process.exit(1));

const { daemon } = await load('cli/daemon');
await daemon(process.argv.slice(2));
