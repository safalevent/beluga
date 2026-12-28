// The test files that can share one load of the app's code. Loading it again for each file was the
// biggest part of a run. A file is simple when its text shows nothing that could leak into the next
// one: no mocks or fake timers, no environment of its own, no sockets, no helpers that keep state. vitest.config.ts runs
// these without isolation, and every other file alone as before. A new test needs no list to be kept.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const LEAKS = new RegExp(
  [
    String.raw`\bvi\.(?!fn\b)`,
    // tests/setup.ts gives each file its own BELUGA_ settings and home; anything else set would stay.
    String.raw`process\.env(?!\.(BELUGA_HOME|CI)\b)`,
    String.raw`process\.(on|once|chdir|exit|std|umask)\b`,
    // src/workspaces/git.ts keeps git's settings from when it loads: they'd be the first file's, whose home is gone.
    String.raw`child_process|src/workspaces/|src/terminal/|core/session\.js|\bgit\(`,
    String.raw`node:(net|http|https|worker_threads|module|v8|vm)`,
    String.raw`from '\./(?!helpers\.js)`,
    String.raw`from '\.\./(?!src/|packages/|helpers\.js)`,
    String.raw`globalThis|Object\.defineProperty|await import|startDaemon|createDemo|setPriority|launch`,
  ].join('|'),
);

/** Whether a test file's text is safe to run beside others in one module graph. */
export const isSimple = (text) => !LEAKS.test(text);

/** The simple test files under `root`/tests, relative to `root`, with forward slashes. */
export function simpleFiles(root) {
  return readdirSync(path.join(root, 'tests'), { recursive: true })
    .map((f) => `tests/${String(f).split(path.sep).join('/')}`)
    .filter((f) => f.endsWith('.test.ts') && isSimple(readFileSync(path.join(root, f), 'utf8')))
    .sort();
}
