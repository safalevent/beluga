import { readFileSync, statSync, watch } from 'node:fs';
import path from 'node:path';

/** Beluga's and the version control's own folders: they change as a status is read, so a change there is never the user's edit. */
const OWN = /^(\.plastic|\.beluga|\.git)([\\/]|$)/;

/**
 * Top folders the workspace's ignore.conf names plainly (`Library`, `/Temp/`): Unity and builds write
 * there all the time, and Plastic never shows them as pending.
 * shortcut: only plain top-level names, no wildcards or deeper paths; parse the full rules if a project needs them.
 */
function ignoredTops(dir: string): ReadonlySet<string> {
  try {
    const lines = readFileSync(path.join(dir, 'ignore.conf'), 'utf8').split(/\r?\n/);
    return new Set(lines.map((l) => l.trim().replace(/^\//, '').replace(/\/$/, '')).filter((l) => l && !/[*?!#/\\]/.test(l)));
  } catch {
    return new Set();
  }
}

/**
 * Tell when files under `dir` change (a hand edit in a task's folder), once per burst: `onChange`
 * runs `quietMs` after the last change. Nothing runs while nothing changes. → stop watching.
 * A folder that can't be watched (gone, or a disk that has no change events) is left alone.
 * On Windows a file that is only read (cm hashing it for a status) also sends an event: a file still
 * there whose content and name didn't change since the last call is not a change.
 */
export function watchFolder(dir: string, onChange: () => void, quietMs = 1000): () => void {
  let timer: NodeJS.Timeout | undefined;
  const skip = ignoredTops(dir);
  let since = Date.now();
  const fire = (): void => {
    since = Date.now();
    onChange();
  };
  try {
    const watcher = watch(dir, { recursive: true, persistent: false }, (_event, file) => {
      if (file && OWN.test(String(file))) return;
      if (file && skip.has(String(file).split(/[\\/]/)[0]!)) return;
      if (file) {
        const st = statSync(path.join(dir, String(file)), { throwIfNoEntry: false });
        // Gone (deleted or moved away): a change. Still there and untouched since the last call: only read.
        if (st && Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) < since - 2000) return;
      }
      clearTimeout(timer);
      timer = setTimeout(fire, quietMs);
      timer.unref();
    });
    watcher.on('error', () => undefined);
    return () => {
      clearTimeout(timer);
      watcher.close();
    };
  } catch {
    return () => undefined;
  }
}
