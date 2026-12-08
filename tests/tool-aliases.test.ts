import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBoardToolDefs } from '../src/agent/board-tools.js';
import { createDashboardToolDefs } from '../src/agent/dashboard-tools.js';
import { createRoomToolDefs } from '../src/agent/tools.js';

/**
 * Ratel B3: agents guess argument names (send_chat {message}, task_note {note}…). The names they
 * send are taken for the real ones, as the tool's schema reads them and as its handler gets them.
 */

type Def = { name: string; inputSchema: z.ZodRawShape; handler: (a: never, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };

/** Parse the call the way the MCP server does, then run the handler. */
async function call(defs: readonly Def[], name: string, args: Record<string, unknown>) {
  const def = defs.find((d) => d.name === name)!;
  const parsed = z.object(def.inputSchema).safeParse(args);
  if (!parsed.success) return { isError: true, text: parsed.error.message };
  const res = await def.handler(parsed.data as never, {});
  return { isError: Boolean(res.isError), text: res.content[0]?.text ?? '' };
}

describe('argument names agents send', () => {
  const calls: unknown[][] = [];
  const record =
    (what: string) =>
    (...args: unknown[]) => {
      calls.push([what, ...args]);
      return 'ok';
    };
  const room = createRoomToolDefs({ sendChat: record('chat'), writeReport: async (...a: unknown[]) => record('report')(...a) } as never) as unknown as Def[];
  const board = createBoardToolDefs({ note: record('note'), editBrief: record('brief'), attachProof: record('proof') } as never) as unknown as Def[];

  it('send_chat message, write_report content', async () => {
    calls.length = 0;
    expect((await call(room, 'send_chat', { message: 'hi' })).isError).toBe(false);
    expect((await call(room, 'write_report', { title: 'T', content: '# x' })).isError).toBe(false);
    expect(calls).toEqual([
      ['chat', 'hi'],
      ['report', 'T', '# x'],
    ]);
    expect((await call(room, 'send_chat', {})).isError).toBe(true);
  });

  it('task_note note, task_brief_edit text and acceptance_criteria', async () => {
    calls.length = 0;
    expect((await call(board, 'task_note', { key: 'BLG-1', note: 'found it' })).isError).toBe(false);
    expect((await call(board, 'task_brief_edit', { key: 'BLG-1', section: 'acceptance_criteria', text: '- [x] a' })).isError).toBe(false);
    expect(calls).toEqual([
      ['note', 'BLG-1', 'found it'],
      ['brief', 'BLG-1', 'acceptance', '- [x] a', undefined, undefined],
    ]);
    expect((await call(board, 'task_note', { key: 'BLG-1' })).isError).toBe(true);
  });

  it('task_attach_proof: label is the title, and kind is inferred', async () => {
    calls.length = 0;
    await call(board, 'task_attach_proof', { key: 'BLG-1', path: '/s/shot.PNG' });
    await call(board, 'task_attach_proof', { key: 'BLG-1', label: 'Log', path: '/s/run.log' });
    await call(board, 'task_attach_proof', { key: 'BLG-1', label: 'PR', url: 'https://example.com/pr/1' });
    await call(board, 'task_attach_proof', { key: 'BLG-1', kind: 'graph', title: 'G', body: '{}' });
    expect(calls).toEqual([
      ['proof', 'BLG-1', { kind: 'image', title: 'shot.PNG', path: '/s/shot.PNG' }],
      ['proof', 'BLG-1', { kind: 'file', title: 'Log', path: '/s/run.log' }],
      ['proof', 'BLG-1', { kind: 'url', title: 'PR', url: 'https://example.com/pr/1' }],
      ['proof', 'BLG-1', { kind: 'graph', title: 'G', body: '{}' }],
    ]);
    expect((await call(board, 'task_attach_proof', { key: 'BLG-1' })).isError).toBe(true);
  });

  it('sentinel_measure: a value too long says the limit and what to send', async () => {
    const dash = createDashboardToolDefs({ measure: record('measure') } as never) as unknown as Def[];
    const res = await call(dash, 'sentinel_measure', { name: 'subscribers', value: '1,204 subscribers as of this morning, up from last week' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('40');
    expect(res.text).toContain('label');
  });
});
