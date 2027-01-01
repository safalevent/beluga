import type { BodyInput } from '../protocol.js';
import { withLegacyLinks } from './attachment-share.js';
import { mapStrings } from './move-cargo.js';

/** Messages that carry what people and agents said. Files, diffs and command output go as they are. */
const SAID: ReadonlySet<BodyInput['kind']> = new Set(['chat', 'agent_request', 'agent_event', 'agent_question', 'agent_answer', 'ws_invite', 'ws_request', 'ws_handoff', 'report']);

/** A message for other people's computers: its image links as an older Beluga reads them (see withLegacyLinks). */
export const forOlderBelugas = (body: BodyInput): BodyInput => (SAID.has(body.kind) ? mapStrings(body, withLegacyLinks) : body);
