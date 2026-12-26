import { z } from 'zod';

/** What a computer asks of a place that keeps copies of its worktrees (factory/warm-copies.ts). Browser-safe: zod only. */

/** A commit's id. */
export const Sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const ScratchNote = z.object({ path: z.string().min(1).max(500), hash: z.string().regex(/^[0-9a-f]{40}$/) }).strict();
export type ScratchNote = z.infer<typeof ScratchNote>;
const ProjectAsk = z.object({ name: z.string().min(1).max(200), origin: z.string().max(400) }).strict();
const Source = z.string().min(1).max(100);

export const CopyReadyAsk = z.object({ source: Source, project: ProjectAsk, commits: z.array(Sha).max(200), scratch: z.array(ScratchNote).max(2_000) }).strict();
export type CopyReadyAsk = z.infer<typeof CopyReadyAsk>;

export interface CopyReady {
  /** Of the commits asked about, those here. */
  readonly have: readonly string[];
  /** The snapshot this worktree's copy is at. */
  readonly snap?: string;
  /** The scratch files to send (the others are here as they are). */
  readonly scratch: readonly string[];
  /** The project's setup waits here for a yes: the computer that asked says whether its owner allowed that command there (machines.ready.say). */
  readonly setup?: { readonly run: string; readonly command: string; readonly why?: string };
}

export const CopyRunAsk = z
  .object({
    source: Source,
    project: ProjectAsk,
    name: z.string().min(1).max(200),
    /** Which computer it comes from ("Kayra’s MacBook"). */
    from: z.string().min(1).max(120),
    snap: Sha,
    /** The package with what was missing here (workspaces.moveReceive). */
    token: z.string().uuid(),
    scratch: z.array(ScratchNote).max(2_000),
    command: z.string().trim().min(1).max(4000),
    keep: z.boolean().optional(),
    timeoutSec: z.number().int().min(1).max(3600).optional(),
    artifacts: z.array(z.string().min(1).max(400)).max(20).optional(),
  })
  .strict();
export type CopyRunAsk = z.infer<typeof CopyRunAsk>;
