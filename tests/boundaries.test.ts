import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The core (everything the background daemon runs) must not depend on how it's shown:
 * no Ink or React, nothing from the terminal UI, and no reading or writing the terminal.
 * Both clients (the terminal UI and the Mac app) attach to the same core.
 */
const CORE = ['src/core', 'src/agent', 'src/workspaces', 'src/net', 'src/terminal', 'src/image', 'src/shared', 'src/ipc', 'src/daemon', 'src/external', 'src/protocol.ts'];

const FORBIDDEN: ReadonlyArray<{ readonly what: string; readonly re: RegExp }> = [
  { what: 'imports ink', re: /from\s+['"]ink['"]/ },
  { what: 'imports react', re: /from\s+['"]react(\/[^'"]*)?['"]/ },
  { what: 'imports the terminal UI', re: /from\s+['"](\.\.\/)+ui\// },
  { what: 'uses the terminal directly', re: /process\.(stdout|stdin)\b/ },
];

function sources(entry: string): string[] {
  const abs = path.resolve(entry);
  let stat;
  try {
    stat = statSync(abs);
  } catch {
    return [];
  }
  if (stat.isFile()) return [abs];
  return readdirSync(abs, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? sources(path.join(entry, d.name)) : /\.tsx?$/.test(d.name) ? [path.resolve(entry, d.name)] : []));
}

describe('core boundaries', () => {
  const files = CORE.flatMap(sources);

  it('finds the core sources', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it.each(FORBIDDEN)('no core file $what', ({ re }) => {
    const offenders = files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => path.relative(process.cwd(), f));
    expect(offenders).toEqual([]);
  });
});

/** On Windows a process start holds its thread up, for seconds at worst: the engine's own must never do it (src/core/proc.ts). */
describe('the engine starts programs through core/proc.ts', () => {
  const DIRECT: Readonly<Record<string, string>> = {
    'src/core/proc.ts': 'the runner itself',
    'src/core/proc-worker.ts': 'the thread that starts them',
    'src/daemon/stall.ts': 'times the starts that go around the runner',
    'src/core/computer-name.ts': 'macOS only',
    'src/core/pid-owner.ts': 'while the engine starts, before it serves anyone; later askWriter asks ahead',
    'src/core/stale-daemons.ts': 'macOS and Linux only, while the engine starts',
    'src/factory/drop/supervisor.ts': 'a process of its own, on Linux',
    'src/factory/lock.ts': "only where an administrator's lock file is: who may come in must be known at once",
    'src/factory/pressure.ts': 'macOS only',
    'src/factory/update-here.ts': 'a Linux factory only',
    'src/machines/hardware.ts': 'once, while the engine starts',
    'src/workspaces/heavy-work.ts': 'macOS only, and the script it writes for a shell',
  };

  it('no other file starts one itself', () => {
    // The command line and the demo's setup aren't the engine.
    const files = sources('src').filter((f) => !/^src[\\/](cli[\\/]|cli\.ts|demo)/.test(path.relative(process.cwd(), f)));
    const direct = files.filter((f) => /import\s+(?!type\b)(?!\{(\s*type\s+\w+\s*,?)+\s*\})[^;]*from\s+'(node:)?child_process'|(import|require)\(\s*'(node:)?child_process'/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(process.cwd(), f).replaceAll('\\', '/'));
    expect(direct.sort()).toEqual(Object.keys(DIRECT).sort());
  });
});
