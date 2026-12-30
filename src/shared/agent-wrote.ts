import type { AgentRef } from '../protocol.js';
import { RUNTIME_NAMES, agentName } from './agent-label.js';

/**
 * A direct message an agent wrote for its owner (message_person). On the wire its words start with a
 * line that says so ("Kayra's Claude, for Kayra:"), which every Beluga can show; a newer one also gets
 * which agent it was (`ChatExtras.wrote`), takes the line off and draws it as the agent's card.
 * Browser-safe, imports types only: the screens and the phone import it.
 */

const LINE = /^(.{1,80})['’]s (.{1,64}), for \1:\n\n/;

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The line an agent's message starts with. */
export const agentLine = (owner: string, agent: AgentRef | undefined): string => `${owner}'s ${agentName(agent)}, for ${owner}:\n\n`;

/** The line at the start of `text`, as it stands there (none: ''). */
export const agentLineIn = (text: string): string => LINE.exec(text)?.[0] ?? '';

/** The agent an unmarked line names: a runtime Beluga knows, else a local model under its own name. */
function agentNamed(label: string): AgentRef {
  const runtime = Object.entries(RUNTIME_NAMES).find(([, name]) => name === label)?.[0];
  return { runtime: runtime ?? 'local', label };
}

/**
 * A direct message's words without the line, and the agent that wrote them. The line has to be there
 * (it is what the author's signature covers): `marked` only says which agent it was. With no mark (an
 * older Beluga sent it), the line counts only when it names the message's own author, so someone else's
 * message pasted into a chat stays plain text. Undefined: a person wrote it.
 */
export function agentWrote(text: string, author: string, marked: AgentRef | undefined): { readonly text: string; readonly agent: AgentRef } | undefined {
  const line = LINE.exec(text);
  if (!line || (!marked && !same(line[1]!, author))) return undefined;
  const words = text.slice(line[0].length);
  return words.trim() ? { text: words, agent: marked ?? agentNamed(line[2]!) } : undefined;
}
