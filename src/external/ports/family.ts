/** What goes with a chat besides itself: a thread, or a worktree in its folder. */
export interface FamilyMember {
  readonly projectId: string;
  /** An agent works there, or it waits for a person. */
  readonly working: boolean;
}

export interface FamilyReads {
  /** What an archive, a restore or a delete of these chats takes along. */
  family(chats: readonly string[], what: 'archive' | 'restore' | 'delete'): readonly FamilyMember[];
  /** What deleting a project takes in other projects. */
  familyOfProject(project: string): readonly FamilyMember[];
}
