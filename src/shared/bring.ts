import { z } from 'zod';
import { MAX_DOWNLOAD_BYTES } from '../protocol.js';
import { UPLOAD_PIECE } from './uploads.js';

const Sha = z.string().regex(/^[0-9a-f]{40}$/);

/** A branch name as git allows it, said again here so a name from another computer never reaches git as anything else. */
export const isBranchName = (b: string): boolean =>
  b.length > 0 && b.length <= 200 && !/[\x00-\x20\x7f~^:?*[\\]|\.\.|\/\/|@\{|\/\.|\.lock(?:\/|$)/.test(b) && !/^[-./]|[./]$/.test(b) && b !== '@' && b !== 'HEAD';
const BranchName = z.string().refine(isBranchName);

/** Which project it is, wherever it goes: an id the sender's computer keeps for it, and its first commit. */
export const SentId = z.object({ id: z.string().uuid(), root: Sha }).strict();
export type SentId = z.infer<typeof SentId>;

/** The sender's computer can send it itself: `id` is good for this one message, `tip` is where it is now. */
export const BringOffer = z.object({ id: z.string().uuid(), project: SentId, tip: Sha }).strict();
export type BringOffer = z.infer<typeof BringOffer>;

/** Why the sender's computer can't send it itself. */
export const CANNOT = ['empty', 'plastic', 'shallow'] as const;

/** The most branches that go with a project. */
export const MAX_HEADS = 1000;

/** What a sent project's bundle holds (none: the factory has every commit already). */
export const SentAbout = z
  .object({
    /** The branch its main folder is on, and where that is. */
    branch: BranchName,
    tip: Sha,
    heads: z.array(z.object({ name: BranchName, sha: Sha }).strict()).min(1).max(MAX_HEADS),
    /** Its changes not committed, as one commit on top of `tip`. */
    work: Sha.optional(),
    changed: z.number().int().min(0),
    /** Changed files that hold secrets: they stayed. */
    secrets: z.number().int().min(0),
    /** The changes not committed were too big to come. */
    workLeft: z.literal(true).optional(),
  })
  .strict()
  .refine((a) => a.heads.some((h) => h.name === a.branch && h.sha === a.tip));
export type SentAbout = z.infer<typeof SentAbout>;

/** A piece of the bundle (`about` with the first), or that it can't be sent: a code, as an error's own words may hold paths and file names. */
export const BringPiece = z.union([
  z.object({ off: z.number().int().min(0), size: z.number().int().min(0).max(MAX_DOWNLOAD_BYTES), b64: z.string().max(Math.ceil(UPLOAD_PIECE / 3) * 4 + 4), about: SentAbout.optional() }).strict(),
  z.object({ cannot: z.enum(['too-big', 'failed', 'secrets']), size: z.number().int().min(0).optional() }).strict(),
]);
export type BringPiece = z.infer<typeof BringPiece>;

/** What the factory answers a sender's computer about one offer: `off`, how many bytes it has; `have`, commits it has; `only`: just the branch its main folder is on and its changes not committed (it has the rest from origin). */
export const BringNext = z.object({ state: z.enum(['unknown', 'waiting', 'wanted', 'over']), off: z.number().int().min(0).optional(), have: z.array(Sha).max(MAX_HEADS).optional(), only: z.literal('branch').optional() });
export type BringNext = z.infer<typeof BringNext>;

/** The most commits of origin's one branch's own work is said to stand on (one, but for merges). */
export const MAX_ON = 50;

/**
 * A project a message to a factory @mentions, as the sender's computer has it: the name it was
 * mentioned by, its git address (none: no remote the factory could clone), how much of its main
 * folder's work isn't on that remote, and an offer to send it from there when it can't be cloned.
 * Never a path, a file's name or its contents. Browser-safe.
 */
export const BringProject = z.object({
  /** Shown in the chat and told to the agent: one line, with nothing that could pass for Beluga's own words. */
  name: z.string().trim().min(1).max(100).transform((n) => n.replace(/[\p{Cc}\p{Cf}\u2028\u2029[\]]+/gu, ' ').trim() || 'project'),
  /** https or ssh, with no password in it. */
  origin: z
    .string()
    .max(500)
    .regex(/^(?:https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)[^\s]+$/)
    .optional(),
  /** Files changed and not committed. */
  changed: z.number().int().min(0).max(1_000_000).optional(),
  /** Commits on its branch that origin lacks. */
  unpushed: z.number().int().min(0).max(1_000_000).optional(),
  /** origin's commits that its work not pushed or not committed stands on: that computer can send just that work. */
  on: z.array(Sha).max(MAX_ON).optional(),
  offer: BringOffer.optional(),
  cannot: z.enum(CANNOT).optional(),
});
export type BringProject = z.infer<typeof BringProject>;

/** The most projects one message brings. */
export const MAX_BRING = 5;
export const Bring = z.array(BringProject).max(MAX_BRING);

/** Words that name an agent, whatever a project is called. */
const AGENT_WORDS = new Set(['claude', 'claudes', 'agents']);

const withoutCode = (text: string): string => text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');

/**
 * Which of `names` the words tag ("@transkribe", any case), in the order given. A longer name
 * ("@app.js"), a path ("@app/src") or a tag in code is not the project; `taken`: names that mean
 * someone else first (a friend's tag).
 */
export function projectsTagged(text: string, names: readonly string[], taken: readonly string[] = []): string[] {
  if (!text.includes('@')) return [];
  const words = withoutCode(text);
  const others = new Set(taken.map((t) => t.toLowerCase()));
  return names.filter((name) => {
    const low = name.toLowerCase();
    if (!name || AGENT_WORDS.has(low) || others.has(low)) return false;
    return new RegExp(`(?:^|[\\s({"'“])@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_/+-]|[.:][\\p{L}\\p{N}_])`, 'iu').test(words);
  });
}
