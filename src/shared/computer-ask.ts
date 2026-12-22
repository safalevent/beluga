import { z } from 'zod';

/**
 * What an agent on a factory may ask the computer of the member it works for (BLG-1701), and the
 * answer, as they cross the member's one link (factory/member-link.ts). Browser-safe: zod only.
 * The member's computer decides every one (machines/factory-asks.ts); nothing here grants anything.
 */

/** The most of one file that is sent, and of an answer as a whole. */
export const MAX_ASK_FILE_BYTES = 128 * 1024;
export const MAX_ASK_ANSWER_CHARS = 256 * 1024;
export const MAX_ASK_COMMAND = 500;
export const MAX_ASK_SECONDS = 120;

/** The most a branch's new commits, or a file, may be. As base64 it stays under one frame of the link (4 MB). */
export const MAX_SENT_BYTES = 2 * 1024 * 1024;
const Sent = z.string().min(1).max(Math.ceil(MAX_SENT_BYTES / 3) * 4);

/** The most of a tool's input (as JSON) one call may give, and of its answer. */
export const MAX_TOOL_INPUT_CHARS = 16 * 1024;
export const MAX_TOOL_ANSWER_CHARS = 64 * 1024;
export const TOOL_SECONDS = 120;

/**
 * Pictures of a tool's answer (BLG-1718): how many, how big one is, and all of one answer together (in
 * base64). Well under a link's frame, and small enough that a slow one still answers its heartbeat.
 */
export const MAX_PICTURES = 4;
export const MAX_PICTURE_BYTES = 1024 * 1024;
export const MAX_PICTURES_CHARS = 3 * 1024 * 1024;

const project = z.string().trim().min(1).max(200);

export const ComputerWant = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('projects') }),
  z.object({ kind: z.literal('read'), path: z.string().min(1).max(1000), project: project.optional() }),
  z.object({ kind: z.literal('run'), command: z.string().min(1).max(MAX_ASK_COMMAND), project: project.optional(), timeoutSec: z.number().int().min(1).max(MAX_ASK_SECONDS).optional() }),
  // Their own MCP servers' tools and their Chrome (BLG-1703): search them, then call one by its whole name.
  z.object({ kind: z.literal('find'), query: z.string().max(200) }),
  z.object({
    kind: z.literal('tool'),
    tool: z.string().min(1).max(300),
    input: z.record(z.string(), z.unknown()).refine((i) => JSON.stringify(i).length <= MAX_TOOL_INPUT_CHARS),
    /** The run's model reads pictures: send the answer's too. An older computer doesn't know this and sends text. */
    pictures: z.literal(true).optional(),
  }),
  // Its branch's new commits as a git bundle, to push with their GitHub; one file; and its chat, to go on there (BLG-1747, BLG-1748).
  z.object({ kind: z.literal('branch'), branch: z.string().min(1).max(200), bundle: Sent, project: project.optional() }),
  z.object({ kind: z.literal('save'), name: z.string().min(1).max(200), data: Sent, to: z.string().max(1000).optional(), project: project.optional() }),
  z.object({ kind: z.literal('take') }),
]);
export type ComputerWant = z.infer<typeof ComputerWant>;

export const ComputerAsk = z.object({
  /** The factory's chat it is for ("ws:<id>"): the computer checks it against its own record. */
  chat: z.string().min(1).max(200),
  want: ComputerWant,
});
export type ComputerAsk = z.infer<typeof ComputerAsk>;

/** What a computer says to a request it doesn't know: one with an older Beluga says it to a newer kind. */
export const NOT_KNOWN = 'That is not something this computer can be asked.';
/** The kinds an older Beluga doesn't know. */
export const NEWER_WANTS: ReadonlySet<ComputerWant['kind']> = new Set(['branch', 'save', 'take']);

/** `working`: it is being answered. `asking`: a card waits for the member. */
export const AskAck = z.enum(['working', 'asking']);
export type AskAck = z.infer<typeof AskAck>;

/** A picture as base64. Its kind is what its first bytes say, not a claim: a model's API refuses one that lies. */
export const AnswerPicture = z
  .object({ mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string().min(1).max(Math.ceil(MAX_PICTURE_BYTES / 3) * 4) })
  .refine((p) => p.data.startsWith({ 'image/png': 'iVBORw0KGgo', 'image/jpeg': '/9j/', 'image/gif': 'R0lGOD', 'image/webp': 'UklGR' }[p.mime]));
export type AnswerPicture = Readonly<z.infer<typeof AnswerPicture>>;

export const ComputerAnswer = z.object({
  /** `not_here`: this computer has no record of the chat (another of the member's may). */
  state: z.enum(['sent', 'refused', 'declined', 'unanswered', 'not_here']),
  text: z.string().max(MAX_ASK_ANSWER_CHARS),
  /** Only when the ask said `pictures`. */
  pictures: z.array(AnswerPicture).max(MAX_PICTURES).readonly().optional(),
});
export type ComputerAnswer = z.infer<typeof ComputerAnswer>;

/** An Always of yours, for one factory: a project's files, one exact command in it, or one tool that only reads. */
export interface FactoryAlways {
  readonly id: string;
  readonly factory: string;
  readonly factoryName: string;
  readonly root: string;
  /** The project's name, or the tool's server. */
  readonly project: string;
  /** A tool of your MCP servers, by its whole name (then `root` is empty). */
  readonly tool?: string;
  /** That tool's server as it was set up then (a hash): set up otherwise, it is asked for again. */
  readonly setup?: string;
  /** Unset, with no `tool`: the project's files. */
  readonly command?: string;
}
