import { z } from 'zod';
import { tool, toolSuite } from './tool-kit.js';
import type { ShareTools } from './types.js';

/**
 * Your shared folders as Claude's tools (server `beluga_shares`, core/share-tools.ts): what the
 * Files page and the Share a Folder sheet do. They run in Beluga itself: no token, no app controls.
 */

export const SHARE_TOOL_NAMES = ['share_list', 'share_folder', 'share_stop'].map((n) => `mcp__beluga_shares__${n}`);

/** The ones that change what you share: a run someone else asked for asks you before each (core/share-tools.ts). */
export const SHARE_CHANGE_TOOLS: ReadonlySet<string> = new Set(['mcp__beluga_shares__share_folder', 'mcp__beluga_shares__share_stop']);

async function guarded(fn: () => string | Promise<string>): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

export function createShareToolDefs(shares: ShareTools) {
  return [
    tool('share_list', 'The folders you share now, one per line: its name, its folder, who sees it (the room or only some friends), read-only or synced, and whether your agent may edit it.', {}, () => guarded(() => shares.list())),
    tool(
      'share_folder',
      'Share a folder, or change how one you share now is shared (the same folder again changes it; what you leave out stays as it is). Friends see the change in their Files at once. The whole home folder or disk, and secret folders (~/.ssh, ~/.beluga…), are refused. When someone other than the user asked for this, the user approves it first.',
      {
        path: z.string().min(1).max(4096).describe('The folder: a full path, or ~/…'),
        who: z.enum(['room', 'friends']).optional().describe('room: everyone in the room; friends: only the people in `friends`'),
        friends: z.array(z.string().min(1).max(80)).max(50).optional().describe('Names (from list_peers or who_can) or peer ids'),
        mode: z.enum(['read-only', 'synced']).optional().describe('read-only: they look; synced: they may add, change and remove files, and keep it in step with a folder of theirs'),
        agent_may_edit: z.boolean().optional().describe('Your agent may edit files there when friends ask it'),
      },
      (a) => guarded(() => shares.share({ path: a.path, ...(a.who ? { who: a.who } : {}), ...(a.friends ? { friends: a.friends } : {}), ...(a.mode ? { mode: a.mode } : {}), ...(a.agent_may_edit !== undefined ? { agent_may_edit: a.agent_may_edit } : {}) })),
    ),
    tool(
      'share_stop',
      'Stop sharing a folder (its name from share_list, or its folder). Friends no longer see it; the files stay where they are. When someone other than the user asked for this, the user approves it first.',
      { share: z.string().min(1).max(4096) },
      (a) => guarded(() => shares.stop(a.share)),
    ),
  ];
}

export function createShareTools(shares: ShareTools) {
  return toolSuite({ name: 'beluga_shares', version: '0.1.0', tools: createShareToolDefs(shares) });
}

/** What Claude is told when it has these tools. */
export function buildSharesAppend(): string {
  return (
    '\n\nYour shared folders (mcp__beluga_shares__*): share_list shows the folders the user shares, who sees each, read-only or synced, ' +
    'and whether you may edit it. share_folder shares a folder or changes how one is shared (the room or only some friends, read-only or synced, ' +
    'agent may edit); share_stop stops sharing one. These run inside Beluga and change Files at once: never say you cannot change ' +
    'share settings, and never look for the daemon\'s token or use the app\'s controls for this. When someone other than the user asked, ' +
    'Beluga asks the user to approve each change.'
  );
}
