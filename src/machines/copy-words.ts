/** A copied Beluga (BLG-1328) as the screens show it: browser-safe, for the Mac app and the daemon. */

/** What Settings and the copy's sheet read (machines.copy). */
export interface CopyView {
  readonly copied: boolean;
  /** When the copied files were first set up, on the computer they came from. */
  readonly since?: number;
  /** The name of the computer it came from, as the copied settings say. */
  readonly from?: string;
}

/** The words for a copy held offline: what happened, and that it isn't you on the network yet. */
export function copyWords(from: string | undefined): string {
  const there = from ? `from ${from}` : 'from another computer';
  return `This Beluga was copied ${there} (Migration Assistant, a backup, or a copy of ~/.beluga). It stays offline as you until you choose what this computer becomes, so there is never a second you on the network.`;
}
