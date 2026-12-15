import type { CopyView } from '../../../../src/machines/copy-words.js';

/** What a copied Beluga's sheet says (BLG-1339): what happened, and what each choice does. */
export function copySheetWords(copy: Pick<CopyView, 'from'>, here: string): { title: string; what: string; mine: string; fresh: string } {
  const there = copy.from ? `from ${copy.from}` : 'from another computer';
  return {
    title: `This Beluga was copied ${there}`,
    what: `Migration Assistant, a backup or a copy of ~/.beluga brought your account to ${here}. It stays offline until you choose, so there is never a second you on the network.`,
    mine: `${here} joins your devices with its own key and address. Your friends, chats and network stay as they are, and your other devices list it.`,
    fresh: `The copied account is kept aside in ~/.beluga, not deleted, and ${here} starts as someone new.`,
  };
}
