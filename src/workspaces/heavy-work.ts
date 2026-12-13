import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { HEAVY_WORK_DEFAULT, type HeavyBudget, type HeavyRun, type HeavyStatus, type HeavyWork, type MachineSize, heavyBudget } from '../shared/heavy-work.js';
import { AMP, keepsRunning, simpleCommands } from './test-procs.js';

/**
 * Heavy work takes turns (BLG-1212). Every Claude run's Bash call passes Beluga's PreToolUse hook
 * (agent/runtime/claude/runner.ts); a heavy one (tests, builds, type checks) is wrapped in the shell
 * so it first takes one of this computer's slots, from a small plain-Node gate script, and gives it
 * back when it ends. A slot carries the shell's pid: a command killed outright frees its slot too.
 * While it waits, the command's output says what it waits for; a foreground one gives up before
 * Claude Code's own timeout would and says to do other work, a background one waits its turn.
 * The gated run gets its share of workers through the variables test runners and builds read, exported
 * in its shell so a package manager's script inherits them: VITEST_MAX_WORKERS (vitest reads it over its
 * config), TEST_CONCURRENCY (a script's own `--test-concurrency=${TEST_CONCURRENCY:-4}` for node --test),
 * KLAUD_TEST_WORKERS (Beluga's own suite), CARGO_BUILD_JOBS, GOMAXPROCS, PYTEST_XDIST_AUTO_NUM_WORKERS.
 */

// ── Which commands are heavy ─────────────────────────────────────────────────────────────────────

/** Programs that are heavy whatever their arguments (watch mode aside). */
const HEAVY_PROGRAMS = new Set(['vitest', 'jest', 'mocha', 'ava', 'karma', 'tsc', 'vue-tsc', 'svelte-check', 'eslint', 'pytest', 'mypy', 'pyright', 'rspec', 'phpunit', 'pest', 'ctest', 'xcodebuild', 'gradle', 'gradlew', 'mvn', 'mvnw', 'tox', 'nox']);
/** Programs heavy with one of these subcommands. */
const HEAVY_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  cargo: ['build', 'test', 'check', 'clippy', 'bench', 'nextest'],
  go: ['test', 'build', 'vet'],
  swift: ['build', 'test'],
  playwright: ['test'],
  next: ['build'],
  vite: ['build'],
  astro: ['build', 'check'],
  nuxt: ['build'],
  bun: ['test'],
  deno: ['test'],
  dotnet: ['build', 'test'],
  bazel: ['build', 'test'],
  bazelisk: ['build', 'test'],
  mix: ['test', 'compile'],
  flutter: ['test', 'build'],
  dart: ['test'],
  rails: ['test'],
  cmake: ['--build'],
};
/** A package script (or make target) that is: `test`, `test:unit`, `build`, `typecheck`, `lint`, `e2e`, `check`, `verify`. */
const HEAVY_SCRIPT = /(^|[:_.-])(test|tests|t|build|typecheck|type-check|types|tsc|lint|check|e2e|verify|ci)([:_.-]|$)/i;
/** …unless it serves or watches. */
const LIGHT_SCRIPT = /(^|[:_.-])(dev|watch|start|serve|preview|storybook)([:_.-]|$)/i;
/** Package managers and task runners whose first word is a script. */
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'make', 'just', 'turbo', 'nx', 'rake', 'task', 'mise']);
/** What runs a program for you: skipped to find the program (`bundle exec rspec`, `uv run pytest` take two words). */
const WRAPPERS = new Set(['env', 'time', 'exec', 'command', 'nice', 'npx', 'bunx', 'pnpx']);

/** `pnpm exec`, `bundle exec`, `uv run`, `poetry run`…: the program comes after both words. */
const TWO_WORD_WRAPPERS: Readonly<Record<string, readonly string[]>> = {
  pnpm: ['exec', 'dlx'],
  yarn: ['exec', 'dlx'],
  npm: ['exec'],
  bundle: ['exec'],
  uv: ['run'],
  poetry: ['run'],
  pipenv: ['run'],
  pdm: ['run'],
  hatch: ['run'],
  rye: ['run'],
};

const base = (word: string | undefined): string => (word ?? '').replace(/^\(+/, '').split('/').pop() ?? '';

/** The program and its arguments, past variables (`CI=1 npm test`) and wrappers (`npx`, `pnpm exec`). */
function programOf(words: readonly string[]): string[] {
  let w = [...words];
  for (;;) {
    const next = w.findIndex((x) => !/^\w+=/.test(x));
    w = next < 0 ? [] : w.slice(next);
    const head = base(w[0]);
    const skip = WRAPPERS.has(head) ? 1 : (TWO_WORD_WRAPPERS[head] ?? []).includes(w[1] ?? '') ? 2 : 0;
    if (!skip) return w;
    w = w.slice(skip);
    while (w[0]?.startsWith('-')) w = w.slice(1);
  }
}

/** Whether one simple command is heavy. */
function heavyWords(words: readonly string[]): boolean {
  const w = programOf(words);
  const program = base(w[0]);
  const args = w.slice(1);
  // `pytest -v` and `jest -w 4` are heavy: a short flag only says "just asking" when it's the only word.
  if (!program || args.some((a) => ['--watch', '--watchAll', '--help', '--version', '--init'].includes(a)) || (args.length === 1 && ['-h', '-v', '-V'].includes(args[0]!))) return false;
  if (HEAVY_PROGRAMS.has(program)) return !(program === 'vitest' && ['dev', 'watch'].includes(args[0] ?? ''));
  const subs = HEAVY_SUBCOMMANDS[program];
  if (subs && subs.includes(args[0] ?? '')) return true;
  if (/^(node|nodejs|tsx)$/.test(program) && args.includes('--test')) return true;
  if (/^python[\d.]*$/.test(program) && args[0] === '-m' && ['pytest', 'unittest', 'mypy'].includes(args[1] ?? '')) return true;
  if (program === 'php' && args[0] === 'artisan' && args[1] === 'test') return true;
  // A project's own script, by its name: `./scripts/test.sh`, `bash run_tests.sh`, `sh ci/build.sh`.
  const file = /^(bash|sh|zsh)$/.test(program) ? args.find((a) => !a.startsWith('-')) : w[0]?.includes('/') ? w[0] : undefined;
  if (file && /\.(sh|bash)$|^[^.]*$/.test(base(file)) && HEAVY_SCRIPT.test(base(file).replace(/\.(sh|bash)$/, '')) && !LIGHT_SCRIPT.test(base(file))) return true;
  if (RUNNERS.has(program)) {
    const plain = args.filter((x) => !x.startsWith('-'));
    // `npm test`, `npm run test:unit`, `pnpm build`, `turbo run lint`, `nx run app:build`, `make check`.
    const script = ['run', 'run-script', 'run-many'].includes(plain[0] ?? '') ? plain[1] : plain[0];
    if (!script || ['install', 'i', 'ci', 'add', 'remove', 'exec', 'dlx', 'x'].includes(script)) return false;
    return HEAVY_SCRIPT.test(script) && !LIGHT_SCRIPT.test(script);
  }
  return false;
}

/**
 * Whether a Bash command is heavy work: a test runner, a package's test/build/typecheck/lint script,
 * a compiler's build. Never a dev server, watch mode, an install, or a command sent off with `&`
 * (it goes on after the command returns: its slot couldn't be given back at the right time).
 */
export function isHeavyCommand(command: unknown): boolean {
  if (typeof command !== 'string' || !command.trim()) return false;
  if (AMP.test(command) || keepsRunning(command)) return false;
  return simpleCommands(command).some(heavyWords);
}

// ── The gate script ──────────────────────────────────────────────────────────────────────────────

/** Exit status of a heavy command that gave up waiting (EX_TEMPFAIL). */
export const GAVE_UP = 75;

/**
 * The gate: plain Node, no Beluga code, so it starts in a moment.
 *   take <dir> <id> <pid> <runs> <workers> <lowMemory> <maxWaitSec> <label>
 *     waits for a slot (slot-<n>.json, made with O_EXCL), prints the worker variables to export,
 *     and exits 0; after <maxWaitSec> (0: no limit) it says why on stderr and exits 75.
 *   give <dir> <id>
 *     frees the slot taken with <id>.
 * A slot whose pid is gone is free. While free memory is under <lowMemory>% only one runs.
 */
export const GATE_SCRIPT = `// Beluga: heavy work (tests, builds) takes turns on this computer (BLG-1212).
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';

const [verb, dir, id, pidArg, runsArg, workersArg, lowArg, waitArg, label = ''] = process.argv.slice(2);
const proc = process;
const say = (line) => proc.stderr.write('[beluga] ' + line + '\\n');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
};
const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const slotFile = (n) => path.join(dir, 'slot-' + n + '.json');
/** The slots held now; a dead holder's slot is freed on the way. */
const held = () => {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /^slot-\\d+\\.json$/.test(n));
  } catch {}
  const out = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const slot = read(file);
    if (slot && typeof slot.pid === 'number' && alive(slot.pid)) out.push({ file, ...slot });
    else if (slot || Date.now() - (statSafe(file) ?? 0) > 5000) rmSync(file, { force: true });
  }
  return out;
};
const statSafe = (file) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
};
/** Free memory, in percent: macOS's memory level, Linux's MemAvailable; unknown: 100. */
const freeMemory = () => {
  try {
    if (process.platform === 'darwin') return Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { windowsHide: true, encoding: 'utf8', timeout: 2000 }).trim()) || 100;
    if (process.platform === 'linux') {
      const info = readFileSync('/proc/meminfo', 'utf8');
      const kb = (key) => Number((new RegExp('^' + key + ':\\\\s+(\\\\d+)', 'm').exec(info) || [])[1]);
      return Math.round((100 * kb('MemAvailable')) / kb('MemTotal')) || 100;
    }
  } catch {}
  return 100;
};

if (verb === 'give') {
  for (const slot of held()) if (slot.id === id) rmSync(slot.file, { force: true });
  process.exit(0);
}
if (verb !== 'take') process.exit(0);

const pid = Number(pidArg);
const runs = Math.max(1, Number(runsArg) || 1);
const workers = Math.max(1, Number(workersArg) || 1);
const low = Number(lowArg) || 0;
const maxWait = Math.max(0, Number(waitArg) || 0);
mkdirSync(dir, { recursive: true });
const started = Date.now();
let told = 0;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

for (;;) {
  const now = held();
  const free = freeMemory();
  const tight = free < low;
  const limit = tight ? 1 : runs;
  if (now.length < limit) {
    for (let n = 0; n < runs; n++) {
      try {
        const fd = openSync(slotFile(n), 'wx', 0o600);
        writeSync(fd, JSON.stringify({ pid, id, label, since: Date.now() }));
        closeSync(fd);
        const waited = Math.round((Date.now() - started) / 1000);
        if (told) say('got a slot after ' + waited + ' s.');
        const vars = { VITEST_MAX_WORKERS: workers, TEST_CONCURRENCY: workers, KLAUD_TEST_WORKERS: workers, CARGO_BUILD_JOBS: workers, GOMAXPROCS: workers, PYTEST_XDIST_AUTO_NUM_WORKERS: workers };
        proc.stdout.write(Object.entries(vars).map(([k, v]) => 'export ' + k + '="\${' + k + ':-' + v + '}"').join('; ') + '\\n');
        process.exit(0);
      } catch {}
    }
  }
  const waited = (Date.now() - started) / 1000;
  if (maxWait && waited >= maxWait) {
    say('gave up after ' + Math.round(waited) + ' s: this computer is busy with other tests and builds (' + now.map((s) => s.label).join('; ') + ').');
    say('Do other work and run it again in a few minutes, or run it in the background (it then waits its turn). The limit is in Beluga: Settings › Claude › Working at once.');
    process.exit(${GAVE_UP});
  }
  if (Date.now() - told > 30000) {
    told = Date.now();
    const why = tight ? 'memory is low (' + free + '% free), so one at a time' : runs + ' at once on this computer';
    say('waiting for a turn for heavy work (' + why + '). Running: ' + (now.map((s) => s.label).join('; ') || 'starting') + '.');
  }
  sleep(1000);
}
`;

/** Where the gate keeps its script and slots. */
export const heavyDir = (home = belugaHome()): string => path.join(home, 'heavy');
export const slotsDir = (home = belugaHome()): string => path.join(heavyDir(home), 'slots');

/** The gate's file, written (again when it changed) under Beluga's home. */
export function gateFile(home = belugaHome()): string {
  const file = path.join(heavyDir(home), 'gate.mjs');
  let current: string | undefined;
  try {
    current = readFileSync(file, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== GATE_SCRIPT) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, GATE_SCRIPT, { mode: 0o600 });
  }
  return file;
}

// ── Wrapping a Bash call ─────────────────────────────────────────────────────────────────────────

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Claude Code's own Bash timeout when the call sets none (ms). */
const BASH_TIMEOUT_MS = 120_000;

/** How long a foreground command may wait for its turn: half its timeout, 15 s to 4 min. */
export const maxWaitSec = (timeoutMs: unknown): number => Math.min(240, Math.max(15, Math.floor((typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : BASH_TIMEOUT_MS) / 2000)));

export interface Gate {
  readonly node: string;
  readonly script: string;
  readonly slots: string;
  readonly budget: HeavyBudget;
}

/**
 * A heavy Bash call, wrapped to take its turn: the shell asks the gate for a slot (it may wait), runs
 * the command with the worker variables exported, gives the slot back, and ends with the command's
 * own status. Undefined when there's nothing to change.
 */
export function gatedBashInput(tool: string, input: Readonly<Record<string, unknown>>, gate: Gate, id: string, label: string): Record<string, unknown> | undefined {
  const command = input.command;
  if (tool !== 'Bash' || typeof command !== 'string' || command.includes(gate.script) || !isHeavyCommand(command)) return undefined;
  const wait = input.run_in_background === true ? 0 : maxWaitSec(input.timeout);
  const call = (verb: string, ...rest: string[]): string => [q(gate.node), q(gate.script), verb, q(gate.slots), q(id), ...rest].join(' ');
  const { runs, workers, lowMemory } = gate.budget;
  const take = call('take', '$$', String(runs), String(workers), String(lowMemory), String(wait), q(label.slice(0, 120)));
  return {
    ...input,
    command: `if __beluga_gate="$(${take})"; then eval "$__beluga_gate"; {\n${command}\n}; __beluga_rc=$?; ${call('give')}; (exit $__beluga_rc); else (exit ${GAVE_UP}); fi`,
  };
}

// ── This computer's setting ──────────────────────────────────────────────────────────────────────

/** This computer: total memory and cores. */
export const machineSize = (): MachineSize => ({ memGB: os.totalmem() / 1024 ** 3, cores: os.availableParallelism() });

let setting: HeavyWork | undefined;

/** The daemon says what Settings holds (at start and on each change); until then nothing is gated. */
export function configureHeavyWork(pref: HeavyWork | undefined): void {
  setting = pref;
}

/** The gate for this computer now, or undefined when heavy work isn't limited. */
export function currentGate(home = belugaHome()): Gate | undefined {
  const budget = setting ? heavyBudget(setting, machineSize()) : undefined;
  if (!budget) return undefined;
  return { node: process.execPath, script: gateFile(home), slots: slotsDir(home), budget };
}

/** A Bash call from a Claude run, gated when it's heavy (the hook's patch), or undefined. */
export function heavyBashInput(tool: string, input: Readonly<Record<string, unknown>>, toolUseId: string, cwd: string): Record<string, unknown> | undefined {
  if (tool !== 'Bash' || !isHeavyCommand(input.command)) return undefined;
  const gate = currentGate();
  if (!gate) return undefined;
  const command = String(input.command).replace(/\s+/g, ' ').trim();
  return gatedBashInput(tool, input, gate, toolUseId.slice(-12) || String(Date.now()), `${path.basename(cwd)}: ${command.slice(0, 80)}`);
}

/** Free memory now, in percent (macOS's memory level, Linux's MemAvailable); undefined when unknown. */
export function freeMemoryPercent(): number | undefined {
  try {
    if (process.platform === 'darwin') {
      const n = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { windowsHide: true, encoding: 'utf8', timeout: 2000 }).trim());
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
    if (process.platform === 'linux') {
      const info = readFileSync('/proc/meminfo', 'utf8');
      const kb = (key: string): number => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1]);
      const n = Math.round((100 * kb('MemAvailable')) / kb('MemTotal'));
      return Number.isFinite(n) ? n : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const aliveNow = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The heavy commands holding a slot now (a dead holder's slot doesn't count). */
export function runningHeavy(dir = slotsDir()): HeavyRun[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^slot-\d+\.json$/.test(n));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const slot = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as { pid?: unknown; label?: unknown; since?: unknown };
      if (typeof slot.pid !== 'number' || !aliveNow(slot.pid)) return [];
      return [{ label: typeof slot.label === 'string' ? slot.label : '', since: typeof slot.since === 'number' ? slot.since : 0 }];
    } catch {
      return [];
    }
  });
}

/** Heavy work on this computer now, for Settings. */
export function heavyStatus(pref: HeavyWork = setting ?? HEAVY_WORK_DEFAULT, home = belugaHome()): HeavyStatus {
  const size = machineSize();
  const budget = heavyBudget(pref, size);
  const free = freeMemoryPercent();
  return { size: { memGB: Math.round(size.memGB), cores: size.cores }, ...(budget ? { budget } : {}), ...(free !== undefined ? { freeMemory: free } : {}), running: runningHeavy(slotsDir(home)) };
}
