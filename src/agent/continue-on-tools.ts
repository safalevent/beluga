import { z } from 'zod';
import { tool } from './tool-kit.js';

/**
 * continue_on (BLG-1536): the chat's agent moves its worktree to another computer of your user's, or
 * a factory, when asked ("move this to build-box and keep working there"), as the Continue On chip
 * does. It moves once this turn ends.
 */

export interface PlacesBridge {
  /** Start the move (it waits for this turn to end) → what the agent tells the user. */
  continueOn(computer: string, opts: { readonly open?: boolean }): string | Promise<string>;
  /** run_there (BLG-1538): a copy of this worktree runs `command` on a factory → its output, as words. */
  runThere?(computer: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number }): Promise<string>;
  /** run_on_place (BLG-1668): a copy of this worktree runs `command` on any place, its artifacts brought back → its output, as words. */
  runOnPlace?(place: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number; readonly artifacts?: readonly string[] }): Promise<string>;
}

export const CONTINUE_ON_TOOL = 'mcp__beluga__continue_on';

/** run_there (BLG-1538): the heavy part (the tests, a build) on a factory; the output comes back here. */
export function runThereToolDef(places: PlacesBridge) {
  return tool(
    'run_there',
    'The older name of run_on_place, for a factory. Run one command (the project’s tests, a build) on a factory your user is in, on a copy of this worktree as it is now (its branch and changes not committed, but never secret files; nothing here is committed, moved or pushed). The factory gets the project ready, runs it and returns the output and exit code. The copy stays there for about an hour, so a rerun after a fix sends only what changed; keep: true keeps it until your user deletes it. Use it for heavy work while you keep working here.',
    {
      computer: z.string().min(1).max(80).describe('The factory’s name (run_options lists it)'),
      command: z.string().min(1).max(4000).describe('The command, run in the worktree’s folder there'),
      keep: z.boolean().optional().describe('Keep its copy on the factory until your user deletes it. Not needed for a rerun'),
      timeout_sec: z.number().int().min(1).max(3600).optional().describe('Stop it after this long (default 120)'),
    },
    async (a) => {
      try {
        return { content: [{ type: 'text' as const, text: await places.runThere!(a.computer, a.command, { ...(a.keep ? { keep: true } : {}), ...(a.timeout_sec ? { timeoutSec: a.timeout_sec } : {}) }) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}

export function continueOnToolDef(places: PlacesBridge) {
  return tool(
    'continue_on',
    "Move this worktree's chat to another computer of your user's, or a factory (run_options lists them), when your user asks you to (\"move this to build-box and keep working there\"). Its branch, changes not committed, scratch folder and this conversation go along; it moves once this turn ends and the conversation goes on there. On a factory it is your user's and private, unless open: true (only when your user asks for the team to see and edit it).",
    {
      computer: z.string().min(1).max(80).describe('The computer’s name, as run_options or the app shows it'),
      open: z.boolean().optional().describe('On a factory: every member sees it and can write in it'),
    },
    async (a) => {
      try {
        return { content: [{ type: 'text' as const, text: await places.continueOn(a.computer, a.open ? { open: true } : {}) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}
