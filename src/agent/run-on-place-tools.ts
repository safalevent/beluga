import { z } from 'zod';
import type { PlacesBridge } from './continue-on-tools.js';
import { tool } from './tool-kit.js';

/**
 * run_on_place (BLG-1668): one command on any place your user has (a computer of theirs or a
 * factory), on a copy of this worktree, with its output and the artifacts asked for brought back
 * into this worktree's scratch folder. run_there stays as its older name for factories.
 */

export const RUN_ON_PLACE_TOOL = 'mcp__beluga__run_on_place';

export function runOnPlaceToolDef(places: PlacesBridge) {
  return tool(
    'run_on_place',
    'Run one command (the project’s tests, a build) on another place your user has: one of their computers or a factory they are in (run_options lists them with their state), on a copy of this worktree as it is now (its branch and changes not committed, but never secret files; nothing here is committed, moved or pushed). In a chat with no worktree, the chat’s own files go instead. The copy stays there for about an hour after a run, passed or failed, with its installed dependencies and build caches: after a fix here, run it again and only what changed goes. Each run starts from exactly these files, so what an earlier run changed there is undone (what git ignores stays). It is deleted after that hour, or when this chat is archived or deleted; keep: true keeps it until your user deletes it. Its output and exit code come back, and the files you name in artifacts (paths or globs in the worktree, like "coverage/**" or "test-results.xml"; up to 10 MB each, 25 MB in all) are saved in this worktree’s .beluga/scratch/from-<place>/. Use it for heavy work while you keep working here.',
    {
      place: z.string().min(1).max(200).describe('The computer’s or factory’s name'),
      command: z.string().min(1).max(4000).describe('The command, run in the worktree’s folder there'),
      artifacts: z.array(z.string().min(1).max(400)).max(20).optional().describe('Paths or globs in the worktree to bring back (test reports, a build)'),
      keep: z.boolean().optional().describe('Keep its copy there until your user deletes it. Not needed for a rerun'),
      timeout_sec: z.number().int().min(1).max(3600).optional().describe('Stop it after this long (default 120)'),
    },
    async (a) => {
      try {
        if (!places.runOnPlace) throw new Error('run_on_place needs the Beluga app with your computers or a factory.');
        return { content: [{ type: 'text' as const, text: await places.runOnPlace(a.place, a.command, { ...(a.keep ? { keep: true } : {}), ...(a.timeout_sec ? { timeoutSec: a.timeout_sec } : {}), ...(a.artifacts?.length ? { artifacts: a.artifacts } : {}) }) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}
