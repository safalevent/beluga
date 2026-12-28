
import { describe, expect, it } from 'vitest';
import { factsOf, messageStep, parseLine } from '../src/core/claude-code/transcript.js';

/**
 * Agents messaging each other in Claude Code (SendMessage): a message to an agent shows in its
 * transcript and wakes it, the sender's transcript says whom it went to, and named agents that
 * message each other show as a team with a timeline. Fake transcripts in Claude Code's shapes.
 */

const T0 = Date.parse('2026-10-18T20:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const SID = 'c40fea54-5cab-4cc2-9384-84792e63291d';
const CWD = '/work/klaude/madrid';
const line = (o: Record<string, unknown>, at: number): string => JSON.stringify({ timestamp: iso(at), sessionId: SID, cwd: CWD, ...o });
const user = (content: unknown, at: number, extra: Record<string, unknown> = {}): string => line({ type: 'user', message: { role: 'user', content }, ...extra }, at);
const HANDBACK = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user.\nThe harness indents every line of the report.\n\n    Fixed both bugs.\n    Tests pass.';

describe('messages between sessions, line by line', () => {
  it('reads a message from the lead session, from another agent, and a report handed back', () => {
    expect(messageStep('The coordinator sent a message while you were working:\nReview the diff instead.', 1)).toMatchObject({ kind: 'message', from: 'lead', text: 'Review the diff instead.' });
    expect(messageStep('Another Claude session sent a message while you were working:\n<agent-message from="a1">\nFound 2 bugs\n</agent-message>', 1)).toMatchObject({ kind: 'message', from: 'a1', text: 'Found 2 bugs' });
    const report = messageStep(`Another Claude session sent a message:\n<agent-message from="a2">\n${HANDBACK}\n</agent-message>`, 1, { kind: 'peer', from: 'a2', name: 'fixer' });
    expect(report).toMatchObject({ kind: 'message', from: 'a2', report: true, text: 'Fixed both bugs.\nTests pass.' });
    expect(messageStep('just a message you typed', 1)).toBeUndefined();
  });

  it('sees a lead message even as a meta entry, and messages delivered while working as attachments', () => {
    const lead = factsOf(parseLine(user('The coordinator sent a message while you were working:\nStop and commit.', T0, { isMeta: true, origin: { kind: 'coordinator' } }))!);
    expect(lead.steps).toMatchObject([{ kind: 'message', from: 'lead', text: 'Stop and commit.' }]);
    expect(lead.final).toBe(false);
    const queued = factsOf(parseLine(line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<agent-message from="reviewer">\nPlease send your findings.\n</agent-message>' } }, T0))!);
    expect(queued.steps).toMatchObject([{ kind: 'message', from: 'reviewer', text: 'Please send your findings.' }]);
  });
});
