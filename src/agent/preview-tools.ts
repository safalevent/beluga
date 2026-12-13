import { z } from 'zod';
import { MAX_SCENE } from '../shared/preview/ref.js';
import { tool, toolSuite } from './tool-kit.js';
import type { PreviewTools } from './types.js';

/**
 * Checking a live preview before showing it (server `beluga_preview`, BLG-1269): the agent passes
 * the block it means to write; Beluga builds it and draws it off screen in the Mac window, and says
 * whether it draws, why not, and where its picture is. Only with Live previews on, in your own runs.
 */

export const CHECK_PREVIEW_TOOL = 'mcp__beluga_preview__check_preview';

export function createPreviewTools(previews: PreviewTools) {
  return toolSuite({
    name: 'beluga_preview',
    version: '0.1.0',
    tools: [
      tool(
        'check_preview',
        'Check a ```beluga-preview block before you show it: Beluga builds it and draws it off screen, then says whether it draws (or why not, in detail) and where its picture is, which you can Read to see it looks right. Pass the block’s text as you would write it (its first line, props:, scene: and the rest; the fences are optional). If it draws, show the block as you checked it. If it doesn’t, fix it (props, a scene with sample data, a preview-wrapper) and check again, or show a screenshot instead and say why.',
        { block: z.string().min(1).max(MAX_SCENE + 4000).describe('The beluga-preview block’s text') },
        async (a) => {
          try {
            const out = await previews.check(a.block);
            return { content: [{ type: 'text' as const, text: out.text }], ...(out.ok ? {} : { isError: true }) };
          } catch (err) {
            return { content: [{ type: 'text' as const, text: `The check couldn’t run: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
          }
        },
      ),
    ],
  });
}
