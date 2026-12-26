import { z } from 'zod';

/** What happens to a container when its chat goes. */
export const FATES = ['keep', 'stop', 'remove'] as const;
export type Fate = (typeof FATES)[number];

/** The two ways a chat goes. */
export type Leaving = 'archive' | 'delete';

/**
 * What a project does with the containers of a chat that goes (yours only, Project Settings › General, or
 * "Remember for this project" in the dialog). Only ever about containers the chat alone uses.
 */
export const DockerRule = z.object({
  /** Unset: stop. */
  archive: z.enum(FATES).optional(),
  /** Unset: remove. */
  delete: z.enum(FATES).optional(),
  /** Compose services (or container names) that always stay as they are. */
  keep: z.array(z.string().min(1).max(200)).max(100).optional(),
});
export type DockerRule = z.infer<typeof DockerRule>;

/** What someone picked in the dialog, for the archive or delete that follows it. */
export const DockerChoice = z.object({
  /** By container id: each one the dialog showed. */
  containers: z.record(z.string().min(1).max(80), z.enum(FATES)),
  /** Volumes to delete, by name (a delete only). */
  volumes: z.array(z.string().min(1).max(300)).max(200),
  /** Save it as the project's rule for this way of leaving. */
  remember: z.enum(['archive', 'delete']).optional(),
});
export type DockerChoice = z.infer<typeof DockerChoice>;

const DEFAULTS: Readonly<Record<Leaving, Fate>> = { archive: 'stop', delete: 'remove' };

export const fateByRule = (rule: DockerRule | undefined, key: string, leaving: Leaving): Fate => (rule?.keep?.includes(key) ? 'keep' : (rule?.[leaving] ?? DEFAULTS[leaving]));

/**
 * The project's rule after someone's picks for the chat's own containers. All kept: that is the rule.
 * Some kept: those services always stay. A mix of stop and remove saves stop, which loses nothing.
 */
export function rememberedRule(rule: DockerRule | undefined, picks: ReadonlyArray<{ readonly key: string; readonly fate: Fate }>, leaving: Leaving): DockerRule {
  if (!picks.length) return rule ?? {};
  const kept = picks.filter((p) => p.fate === 'keep').map((p) => p.key);
  const rest = picks.filter((p) => p.fate !== 'keep');
  const fate: Fate = !rest.length ? 'keep' : rest.some((p) => p.fate === 'stop') ? 'stop' : 'remove';
  const free = new Set(rest.map((p) => p.key));
  const keep = [...new Set([...(rule?.keep ?? []), ...(rest.length ? kept : [])])].filter((k) => !free.has(k));
  const { keep: _was, ...others } = rule ?? {};
  return { ...others, [leaving]: fate, ...(keep.length ? { keep } : {}) };
}
