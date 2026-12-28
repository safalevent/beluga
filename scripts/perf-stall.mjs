#!/usr/bin/env node
/**
 * Everyday actions against two real engines that are friends on a local network: the longest block of the
 * main thread in each action, how many programs were started on that thread, and what blocked it. Each
 * action runs alone, then while three chats stream.
 *
 *   node scripts/perf-stall.mjs --stall 15   (instead: hold one engine up for 15 s in a call; the link, the call and messages must stay)
 *   node scripts/perf-stall.mjs --soak 30   (instead: 30 minutes of streaming chats, archives, messages and a call; every stall of 500 ms or more is named)
 *   node scripts/perf-stall.mjs [--only git,archive] [--limit 200] [--built <a build's dist folder>] [--json <file>]
 *
 * Exits with 1 when an action blocks for more than --limit ms, or, on Windows, starts a program on the main thread.
 *
 * Real: both engines, git worktrees with node_modules, a 7 MB board, 400 saved chats, Claude Code and OpenCode
 * (when it's installed) as they are. Stood in for: the model's answers (a server in this process), GitHub
 * (packages/mac/e2e/fake-gh.mjs), and a call's sound (no window makes one here, only the ringing and joining).
 * All of it lives in a temporary folder, the home folder included: never your Beluga, your logins or your files.
 */
import { execFileSync, fork, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import createTestnet from 'hyperdht/testnet.js';
import { tsImport } from 'tsx/esm/api';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const LIMIT = Number(arg('limit', 200));
const ONLY = arg('only', '').split(',').filter(Boolean);
const BUILT = arg('built', '');
const JSON_FILE = arg('json', '');
const STALL_S = Number(arg('stall', 0));
const SOAK_MIN = Number(arg('soak', 0));

const repo = path.resolve(import.meta.dirname, '..');
const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-perf-stall-'));
const say = (line) => process.stdout.write(`[perf-stall] ${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) {
    const value = await fn();
    if (value) return value;
  }
  throw new Error(`waited ${ms / 1000} s for ${what}`);
}
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@localhost', ...args], { cwd, windowsHide: true, stdio: 'ignore' });

// ---- the model: Anthropic's streamed messages; a prompt with LONG gets an answer that goes on for a minute
/** Long answers under way (an agent may show nothing of one before its end, as OpenCode does). */
let long = 0;
const model = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8').on('data', (d) => (raw += d)).on('end', async () => {
    if (req.method !== 'POST' || !req.url.includes('/messages') || req.url.includes('count_tokens')) return void res.writeHead(req.method === 'POST' ? 200 : 404, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
    const body = JSON.parse(raw);
    // The newest of the test's two prompts: agents add messages of their own after it.
    const said = JSON.stringify(body.messages);
    const words = said.lastIndexOf('LONG answer') > said.lastIndexOf('Say something short') ? 1200 : 40;
    const message = { id: 'msg_perf', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
    if (!body.stream) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }));
    if (words > 100) {
      long++;
      res.once('close', () => long--);
    }
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send('message_start', { message });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (let i = 0; i < words && !res.destroyed; i++) {
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `word${i} ` } });
      await sleep(words > 100 ? 50 : 5);
    }
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: words } });
    send('message_stop', {});
    res.end();
  });
});

// ---- what's on disk
const GITHUB = 'https://github.com/perf/shop.git';
function makeProject(home) {
  const origin = path.join(home, 'remotes', 'shop.git');
  const root = path.join(home, 'Projects', 'shop');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', origin], { windowsHide: true });
  git(root, 'init', '--quiet', '-b', 'main');
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.env\n');
  writeFileSync(path.join(root, '.env'), 'PORT=3000\n');
  writeFileSync(path.join(root, 'package.json'), '{ "name": "shop", "version": "1.0.0" }\n');
  for (let i = 0; i < 300; i++) writeFileSync(path.join(root, 'src', `part-${i}.ts`), `export const part${i} = ${i};\n`.repeat(20));
  for (let c = 0; c < 20; c++) {
    writeFileSync(path.join(root, 'src', 'part-0.ts'), `export const part0 = ${c};\n`);
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', `Change ${c}`);
  }
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '--quiet', '-u', 'origin', 'main');
  // On GitHub, as Beluga reads it; this home's .gitconfig sends git to the folder beside it instead.
  git(root, 'remote', 'set-url', 'origin', GITHUB);
  for (let p = 0; p < 150; p++) {
    const dir = path.join(root, 'node_modules', `package-${p}`, 'lib');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, '..', 'package.json'), `{ "name": "package-${p}", "version": "1.0.0" }\n`);
    for (let f = 0; f < 20; f++) writeFileSync(path.join(dir, `file-${f}.js`), `module.exports = ${f};\n`.repeat(80));
  }
  return root;
}

async function fillHome(home, root) {
  const { projectId } = await tsImport('../src/workspaces/manager.ts', import.meta.url);
  const { Board } = await tsImport('../src/core/board/board.ts', import.meta.url);
  const { Store, initialState } = await tsImport('../src/core/store.ts', import.meta.url);
  const beluga = path.join(home, '.beluga');
  mkdirSync(path.join(beluga, 'history'), { recursive: true });
  const write = (file, value) => writeFileSync(path.join(beluga, file), JSON.stringify(value));
  write('projects.json', { roots: [path.dirname(root)], projects: [root], hidden: [] });
  write('settings.json', { network: true, policy: 'auto', tunnel: 'none' });
  const id = projectId(root);
  const board = new Board({ store: new Store(initialState('perf', 'ask')), dir: beluga, projectName: () => 'shop' });
  const goal = 'What it is for, in enough words to weigh what a real one does. '.repeat(55);
  for (let i = 0; i < 2000; i++) board.create({ projectId: id, title: `Task ${i}`, status: i % 3 ? 'done' : 'todo', brief: { goal } }, { kind: 'user' });
  board.flush();
  const chats = Array.from({ length: 400 }, (_, i) => ({ id: `ws-old${i}`, projectRoot: root, name: `Old chat ${i}`, path: root, kind: 'chat', createdAt: Date.now() - (i + 1) * 3_600_000, archived: true }));
  write('workspaces.json', { workspaces: chats });
  const line = 'Something that was said in an old chat, as long as people write. '.repeat(3);
  for (const c of chats) write(path.join('history', `${c.id}.json`), Array.from({ length: 60 }, (_, n) => ({ id: `${c.id}-${n}`, type: 'chat', channel: `ws:${c.id}`, from: 'self', name: 'you', text: line, ts: c.createdAt + n, byAgent: false })));
}

// ---- an engine
const engines = [];
async function startEngine(name, { dht, modelPort }) {
  const home = path.join(base, name);
  const at = (...p) => path.join(home, ...p);
  for (const dir of ['Projects', '.claude', '.config/opencode', 'AppData/Local', 'AppData/Roaming', 'tmp']) mkdirSync(at(dir), { recursive: true });
  writeFileSync(at('.gitconfig'), '[user]\n\tname = perf\n\temail = perf@localhost\n[init]\n\tdefaultBranch = main\n[url "' + at('remotes', 'shop.git').replaceAll('\\', '/') + '"]\n\tinsteadOf = ' + GITHUB + '\n');
  writeFileSync(at('.config', 'opencode', 'opencode.json'), JSON.stringify({ autoupdate: false, model: 'anthropic/claude-sonnet-4-5', enabled_providers: ['anthropic'], provider: { anthropic: { options: { apiKey: 'perf', baseURL: `http://127.0.0.1:${modelPort}/v1` } } } }));
  const root = name === 'you' ? makeProject(home) : undefined;
  if (root) await fillHome(home, root);
  else {
    mkdirSync(at('.beluga'), { recursive: true });
    writeFileSync(at('.beluga', 'projects.json'), JSON.stringify({ roots: [at('Projects')], projects: [], hidden: [] }));
    writeFileSync(at('.beluga', 'settings.json'), JSON.stringify({ network: true, policy: 'auto', tunnel: 'none' }));
  }
  // Nothing of this Beluga's own settings, nor of yours: a variable of a name we know stays only if it's set here.
  const kept = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BELUGA|KLAUD|CLAUDE|ANTHROPIC|OPENCODE|CODEX|OPENAI|GEMINI|GH_|GITHUB|XDG)/i.test(k)));
  const env = {
    ...kept,
    HOME: home, USERPROFILE: home, LOCALAPPDATA: at('AppData', 'Local'), APPDATA: at('AppData', 'Roaming'), TEMP: at('tmp'), TMP: at('tmp'), TMPDIR: at('tmp'),
    XDG_CONFIG_HOME: at('.config'), XDG_DATA_HOME: at('.local', 'share'), XDG_CACHE_HOME: at('.cache'), XDG_STATE_HOME: at('.local', 'state'),
    BELUGA_HOME: at('.beluga'), BELUGA_CLAUDE_HOME: at('.claude'), CLAUDE_CONFIG_DIR: at('.claude'), BELUGA_CLAUDE_CODE_UPDATES: 'off', BELUGA_MAILBOX: 'off',
    BELUGA_GH: path.join(repo, 'packages', 'mac', 'e2e', 'fake-gh.mjs'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`, ANTHROPIC_API_KEY: 'perf', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
    PERF_STALL_DHT: String(dht), PERF_STALL_LIMIT: String(LIMIT), PERF_STALL_BUILT: BUILT && path.resolve(BUILT),
  };
  const child = fork(path.join(repo, 'scripts', 'perf-stall-engine.mjs'), ['--keep-alive', '--name', name], { cwd: repo, env, execArgv: BUILT ? [] : ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (log = (log + d).slice(-6000)));
  const engine = { name, home, root, child, log: () => log };
  engines.push(engine);
  const info = at('.beluga', 'daemon.json');
  await until(`${name}'s engine to start`, () => {
    if (child.exitCode !== null) throw new Error(`${name}'s engine stopped:\n${log}`);
    return existsSync(info);
  }, 90_000).catch((err) => Promise.reject(new Error(`${err.message}\n${log}`)));
  const { port, token } = JSON.parse(readFileSync(info, 'utf8'));
  const { SocketClient } = await tsImport('../src/ipc/socket-client.ts', import.meta.url);
  engine.client = await SocketClient.connect({ url: `ws://127.0.0.1:${port}`, token, kind: 'test', version: 'perf-stall', timeoutMs: 60_000 });
  engine.api = engine.client.api;
  engine.state = () => engine.client.store.getState();
  engine.ask = (m) => new Promise((resolve) => (m === 'end' ? child.once('message', resolve) : resolve(), child.send(m)));
  return engine;
}

/** The programs still running that were started from, or in, this test's folder. */
function leftovers() {
  try {
    if (process.platform !== 'win32') return execFileSync('pgrep', ['-fl', base], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const script = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${path.basename(base)}*' } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

let testnet;
async function cleanUp() {
  for (const e of engines) {
    e.client?.close?.();
    if (e.child.exitCode === null && e.child.connected) e.child.send('stop');
  }
  for (let i = 0; i < 200 && engines.some((e) => e.child.exitCode === null && e.child.signalCode === null); i++) await sleep(100);
  for (const e of engines) if (e.child.exitCode === null) e.child.kill('SIGKILL');
  model.closeAllConnections();
  model.close();
  await testnet?.destroy();
  const left = leftovers();
  for (const line of left) {
    try {
      process.kill(Number(line.split(' ')[0]), 'SIGKILL');
    } catch {
      // Gone meanwhile.
    }
  }
  for (let i = 0; i < 20 && existsSync(base); i++) {
    try {
      rmSync(base, { recursive: true, force: true });
    } catch {
      await sleep(500);
    }
  }
  if (existsSync(base)) left.push(`the folder ${base}`);
  return left;
}
process.on('SIGINT', () => void cleanUp().then(() => process.exit(130)));

const wanted = (action) => !ONLY.length || ONLY.some((o) => action.includes(o));
const rows = [];
let load = 'alone';
/** Run one action between two marks, with a moment after it for what it sets off. */
async function measure(action, run, on = engines.filter((e) => e.name === 'you')) {
  if (!wanted(action)) return run();
  // Longer than a block's name takes to come (stall.ts), so one from before isn't counted here.
  await sleep(300);
  for (const e of on) await e.ask('begin');
  const from = performance.now();
  const result = await run();
  const took = performance.now() - from;
  await sleep(600);
  for (const e of on) {
    const m = await e.ask('end');
    const starts = Object.entries(m.starts);
    const [slowest] = [...starts.map(([n, s]) => [`starting ${n}${s.n > 1 ? ` ×${s.n}` : ''}`, s]), ...Object.entries(m.calls)].sort((a, b) => b[1].longest - a[1].longest);
    const [worst] = m.stalls.sort((a, b) => b.ms - a.ms);
    rows.push({
      action: on.length > 1 ? `${action} (${e.name})` : action,
      load,
      longestMs: Math.round(m.longest),
      starts: starts.reduce((n, [, s]) => n + s.n, 0),
      tookMs: Math.round(took),
      cause: worst?.cause ?? (slowest && slowest[1].longest >= m.longest / 2 ? `${slowest[0]} (${Math.round(slowest[1].longest)} ms)` : 'JavaScript'),
    });
  }
  return result;
}

/** Another program that has a file open for 2 s and lets nobody replace it, as a virus scanner or a backup does (Windows). */
async function hold(file) {
  const script = `$ErrorActionPreference = 'Stop'; $f = [IO.File]::Open('${file}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep -Milliseconds 2000; $f.Close()`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error(`could not hold ${file}`)));
  });
  // In an object: a promise returned as it is would be waited for here.
  return { ended };
}

const LIVE = new Set(['started', 'text', 'tool', 'sub', 'awaiting_approval', 'queued']);
const runsIn = (e, id) => e.state().log.filter((it) => it.type === 'agent' && it.channel === `ws:${id}`);
const running = (e, id) => runsIn(e, id).some((r) => LIVE.has(r.status));
async function answered(e, id, before) {
  const run = await until('an answer', () => runsIn(e, id).slice(before).find((r) => !LIVE.has(r.status)), 90_000);
  if (!JSON.stringify(run).includes('word5')) throw new Error(`no answer came: ${JSON.stringify(run).slice(0, 600)}`);
}
const workspace = (e, id) => e.state().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

async function round(you, friend, dm, agents) {
  const project = you.state().projects.find((p) => p.name === 'shop');
  const tag = load === 'alone' ? 'a' : 'b';
  const make = async (name, opts) => {
    const id = await you.api.workspaces.newWorktree(project.id, name, opts);
    if (!id) throw new Error(`no worktree was made for ${name}`);
    await until('the worktree', () => workspace(you, id) && !workspace(you, id).pending);
    return id;
  };
  const id = await measure('new worktree', () => make(`work-${tag}`));
  writeFileSync(path.join(workspace(you, id).path, 'src', 'new.ts'), 'export const fresh = 1;\n');
  // Pull requests are looked up only for a branch with commits.
  git(workspace(you, id).path, 'add', '.');
  git(workspace(you, id).path, 'commit', '--quiet', '-m', 'Add a part');
  await until('the commit', () => workspace(you, id).status?.ahead);
  await measure('git log', () => you.api.git.log(id));
  await measure('checkEnv', () => you.api.workspaces.checkEnv(project.id));
  await measure('ports', () => you.api.workspaces.ports(id));
  await measure('refreshPrs', () => you.api.workbench.refreshPrs());
  await measure('file tree', () => you.api.files.searchNames(id, 'part'));
  await measure('terminal: open and close', async () => {
    // Its key is the worktree's id.
    await you.api.terminals.shell(id);
    await until('the shell', () => id in you.state().terminals);
    await sleep(1500);
    await you.api.terminals.close(id);
    await until('the close', () => !(id in you.state().terminals));
    // node-pty asks which programs are in it after that.
    await sleep(1500);
  });
  await measure('runtime check', () => you.api.workbench.checkAgents());
  for (const [label, agent] of agents.filter(([label]) => wanted(`${label}: message and answer`) || wanted(`${label}: stop`))) {
    const chat = agent ? await make(`${agent.runtime}-${tag}`, { agent }) : id;
    await measure(`${label}: message and answer`, async () => {
      const before = runsIn(you, chat).length;
      await you.api.session.submit('Say something short.', { channel: `ws:${chat}` });
      await answered(you, chat, before);
    });
    const before = long;
    await you.api.session.submit('LONG answer, please.', { channel: `ws:${chat}` });
    await until('a long answer', () => running(you, chat) && long > before);
    await sleep(300);
    await measure(`${label}: stop`, async () => {
      await you.api.host.stopRun(`ws:${chat}`);
      await until('the stop', () => !running(you, chat));
    });
  }
  await measure('archivePlan', () => you.api.workspaces.archivePlan(id));
  await measure('archive', async () => {
    await you.api.workspaces.archive(id, true);
    await until('the archive', () => workspace(you, id)?.archived && !existsSync(path.join(you.root, '..', `work-${tag}`)));
  });
  await measure('restore', async () => {
    await you.api.workspaces.restore(id);
    await until('the restore', () => workspace(you, id) && !workspace(you, id).archived);
  });
  await measure('delete', async () => {
    await you.api.workspaces.remove(id);
    await until('the delete', () => !workspace(you, id));
  });
  if (process.platform === 'win32') {
    const file = path.join(you.home, '.beluga', 'workspaces.json');
    const chat = await you.api.workspaces.newChat(project.id, `held-${tag}`);
    const text = () => readFileSync(file, 'utf8');
    await measure('save a held file', async () => {
      const { ended } = await hold(file);
      for (let i = 1; i <= 5; i++) await you.api.workspaces.rename(chat, `held-${tag}-${i}`);
      if (text().includes(`held-${tag}-1`) || text().includes(`held-${tag}-5`)) throw new Error('the file was not held');
      await ended;
      await until('the newest save', () => text().includes(`held-${tag}-5`), 5_000);
    });
  }
  await measure('room message', () => you.api.session.submit(`hello, room ${tag}`));
  const text = `hello, friend ${tag}`;
  await measure('direct message', async () => {
    await you.api.network['dm.send'](dm.friend, text);
    await until('the message', async () => JSON.stringify(await friend.api.network['dm.history'](dm.you)).includes(text));
  }, [you, friend]);
  await measure('call: start and join', async () => {
    await you.api.calls.start(`dm:${dm.friend}`);
    await until('the ringing', async () => JSON.stringify(await friend.api.calls.list()).includes('ringing'));
    await friend.api.calls.join(`dm:${dm.you}`);
    await until('the join', async () => (await you.api.calls.list())[`dm:${dm.friend}`]?.people?.length > 1);
    await friend.api.calls.leave(`dm:${dm.you}`);
    await you.api.calls.leave(`dm:${dm.friend}`);
  }, [you, friend]);
}

/** A call both are in, whose windows say every few seconds that they still are; → its id, and how to stop them. */
async function openCall(you, friend, dm) {
  const inCall = async (e, c) => (await e.api.calls.list())[c];
  const [mine, theirs] = [`dm:${dm.friend}`, `dm:${dm.you}`];
  await you.api.calls.start(mine);
  await until('the ringing', async () => (await inCall(friend, theirs))?.mine === 'ringing');
  await friend.api.calls.join(theirs);
  await until('the join', async () => (await inCall(you, mine))?.people.length > 1);
  const { id } = await inCall(you, mine);
  const sides = [[you, mine], [friend, theirs]];
  const windows = setInterval(() => {
    for (const [e, c] of sides) void e.api.calls.set(c, {}).catch(() => undefined);
  }, 5_000);
  const left = async () => {
    const out = [];
    for (const [e, c] of sides) {
      const call = await inCall(e, c);
      if (call?.id !== id || call.people.length !== 2) out.push(`${e.name} is not in the call any more`);
    }
    return out;
  };
  return { left, stop: () => clearInterval(windows) };
}

/** Half an hour (or as long as asked) of an ordinary busy day: → what went wrong. */
async function soak(you, friend, dm) {
  const project = you.state().projects.find((p) => p.name === 'shop');
  const busy = [];
  for (const n of [1, 2, 3]) busy.push(await you.api.workspaces.newWorktree(project.id, `busy-${n}`));
  const call = await openCall(you, friend, dm);
  const ticker = setInterval(() => {
    for (const id of busy) if (!running(you, id)) void you.api.session.submit('LONG answer, please.', { channel: `ws:${id}` }).catch(() => undefined);
  }, 1000);
  for (const e of [you, friend]) await e.ask('begin');
  const end = Date.now() + SOAK_MIN * 60_000;
  let rounds = 0;
  for (; Date.now() < end; rounds++) {
    const id = await you.api.workspaces.newWorktree(project.id, `soak-${rounds}`);
    await until('the worktree', () => workspace(you, id) && !workspace(you, id).pending);
    writeFileSync(path.join(workspace(you, id).path, 'src', 'new.ts'), `export const fresh = ${rounds};\n`);
    await you.api.workspaces.archive(id, true);
    await until('the archive', () => workspace(you, id)?.archived);
    await you.api.workspaces.restore(id);
    await until('the restore', () => workspace(you, id) && !workspace(you, id).archived);
    await you.api.workspaces.remove(id);
    await until('the delete', () => !workspace(you, id));
    await you.api.network['dm.send'](dm.friend, `soak ${rounds}`);
    await you.api.workbench.refreshPrs();
    if (rounds % 5 === 0) say(`${Math.round((end - Date.now()) / 60_000)} min to go, ${rounds + 1} rounds`);
    await sleep(Math.min(20_000, Math.max(0, end - Date.now())));
  }
  const wrong = await call.left();
  clearInterval(ticker);
  call.stop();
  for (const e of [you, friend]) {
    const m = await e.ask('end');
    say(`${e.name}: the longest block was ${Math.round(m.longest)} ms in ${SOAK_MIN} min and ${rounds} rounds; ${m.stalls.length} of ${LIMIT} ms or more`);
    for (const s of m.stalls) say(`  ${new Date(s.at).toLocaleTimeString('en-GB')} ${s.ms} ms: ${s.cause}`);
    // A long one is right only when its cause is known, and then a person decides.
    for (const s of m.stalls) if (s.ms >= 500) wrong.push(`${e.name} blocked for ${s.ms} ms: ${s.cause}`);
    if (m.longest >= 500 && !m.stalls.some((s) => s.ms >= 500)) wrong.push(`${e.name} blocked for ${Math.round(m.longest)} ms with no cause`);
  }
  return wrong;
}

/** One engine held up in a call, as a long block does: → what went wrong. */
async function longStall(you, friend, dm) {
  const call = await openCall(you, friend, dm);
  await sleep(6_000);
  say(`holding ${you.name}'s engine up for ${STALL_S} s`);
  you.child.send({ stall: STALL_S * 1000 });
  const sent = [];
  const send = async (from, to, text) => (sent.push(text), from.api.network['dm.send'](to, text));
  await sleep(1_000);
  const sending = [];
  for (const n of [1, 2, 3]) {
    sending.push(send(friend, dm.you, `to the stalled one ${n}`), send(you, dm.friend, `from the stalled one ${n}`));
    await sleep((STALL_S * 1000) / 5);
  }
  await Promise.all(sending);
  // Longer than either side waits for a quiet one: a link or a person given up on shows by then.
  await sleep(36_000);
  // The network's lines are in the black box, written once a minute.
  const boxFile = (e) => path.join(e.home, '.beluga', 'logs', 'blackbox.jsonl');
  const ended = Date.now();
  await until('both black boxes', () => [you, friend].every((e) => statSync(boxFile(e)).mtimeMs > ended), 90_000);
  const box = (e) => readFileSync(boxFile(e), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.text);
  const wrong = await call.left();
  if (!box(you).some((l) => /the engine was stalled for/.test(l.text))) wrong.push('the stall is not in the log');
  for (const e of [you, friend]) if (box(e).some((l) => /the computer woke/.test(l.text))) wrong.push(`${e.name} took it for sleep`);
  // The transport under a link gives up after 13 s with no answer: the friend may let one go then, never the stalled one first.
  const closings = (e) => box(e).filter((l) => /link to .* closed \(dropped/.test(l.text));
  for (const l of closings(you)) if (!closings(friend).some((f) => f.t < l.t)) wrong.push(`the stalled one dropped a link the friend still held: ${l.text}`);
  for (const [e, c] of [[you, dm.friend], [friend, dm.you]]) {
    const history = JSON.stringify(await e.api.network['dm.history'](c));
    for (const text of sent) if (history.split(`"${text}"`).length !== 2) wrong.push(`${e.name} has "${text}" ${history.split(`"${text}"`).length - 1} times`);
  }
  for (const e of [you, friend]) for (const l of box(e)) if (/network:|link to|blocked/.test(l.text)) say(`${new Date(l.t).toISOString().slice(11, 23)} ${e.name}: ${l.text}`);
  call.stop();
  return wrong;
}

let failed = 2;
try {
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  testnet = await createTestnet(3);
  const opts = { dht: testnet.bootstrap[0].port, modelPort: model.address().port };
  say(`making a project, a board and 400 chats in ${base}`);
  // One after the other: writing the project holds this process up, and the test network the engines join is in it.
  const you = await startEngine('you', opts);
  const friend = await startEngine('friend', opts);
  await until('both networks', () => [you, friend].every((e) => e.state().network.self));
  const { code } = await you.api.network['friends.invite']();
  // The network may not have the code yet.
  await until('the invitation', () => friend.api.network['friends.accept'](code).then(() => true, () => sleep(500)));
  const online = (e) => e.state().network.friends.find((f) => f.online);
  await until('the friends to meet', () => online(you) && online(friend), 90_000);
  const dm = { friend: online(you).peerId, you: online(friend).peerId };
  if (STALL_S || SOAK_MIN) {
    const wrong = await (STALL_S ? longStall : soak)(you, friend, dm);
    say(wrong.length ? `FAIL: ${wrong.join('; ')}` : STALL_S ? `PASS: after ${STALL_S} s the call goes on, no link the friend still held was dropped, and each message arrived once` : 'PASS: no block of 500 ms or more, and the call is still on');
    const left = await cleanUp();
    process.exit(wrong.length || left.length ? 1 : 0);
  }
  await you.api.workbench.checkAgents();
  const opencode = you.state().runtimes.find((r) => r.id === 'opencode');
  const agents = [['Claude Code', undefined], ...(opencode?.state === 'ready' ? [['OpenCode', { runtime: 'opencode', label: 'OpenCode' }]] : [])];
  say(`agents here: ${agents.map(([label]) => label).join(', ')}; measuring each action alone`);
  await round(you, friend, dm, agents);
  load = 'loaded';
  const project = you.state().projects.find((p) => p.name === 'shop');
  const busy = [];
  for (const n of [1, 2, 3]) busy.push(await you.api.workspaces.newWorktree(project.id, `busy-${n}`));
  const keepBusy = async () => {
    for (const id of busy) if (!running(you, id)) await you.api.session.submit('LONG answer, please.', { channel: `ws:${id}` });
  };
  await keepBusy();
  await until('three answers streaming', () => long >= busy.length);
  const ticker = setInterval(() => void keepBusy().catch(() => undefined), 1000);
  say('and while three chats stream');
  await round(you, friend, dm, agents).finally(() => clearInterval(ticker));

  const bad = rows.filter((r) => r.longestMs > LIMIT || (process.platform === 'win32' && r.starts));
  const cells = [['action', 'with', 'longest', 'starts', 'took', 'cause'], ...rows.map((r) => [r.action, r.load, `${r.longestMs} ms`, String(r.starts), `${r.tookMs} ms`, r.cause])];
  const widths = cells[0].slice(0, -1).map((_, c) => Math.max(...cells.map((row) => row[c].length)));
  for (const row of cells) say(row.map((cell, c) => cell.padEnd(widths[c] ?? 0)).join('  '));
  const worst = rows.reduce((a, b) => (b.longestMs > a.longestMs ? b : a));
  say(`${bad.length ? 'FAIL' : 'PASS'}: the longest block was ${worst.longestMs} ms (${worst.action}, ${worst.load}); ${rows.reduce((n, r) => n + r.starts, 0)} programs started on the main thread; ${bad.length} of ${rows.length} rows over the limit`);
  if (JSON_FILE) writeFileSync(JSON_FILE, JSON.stringify({ limitMs: LIMIT, built: Boolean(BUILT), rows }, null, 2));
  failed = bad.length ? 1 : 0;
} catch (err) {
  say(`error: ${err instanceof Error ? err.stack : String(err)}`);
  for (const e of engines) say(`${e.name}'s log ends:\n${e.log()}`);
}
const left = await cleanUp();
if (left.length) say(`left behind (and ended): ${left.join(', ')}`);
process.exit(failed || (left.length ? 3 : 0));
