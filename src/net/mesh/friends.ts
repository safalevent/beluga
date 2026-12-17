import { z } from 'zod';
import { readJson, writeJson } from './files.js';
import { type Card, verifyCard } from './keys.js';
import { CardSchema, NameSchema } from './schemas.js';

/** Your friends on the Beluga network, kept in ~/.beluga/friends.json (readable only by you). */

export const FriendRecord = z.object({
  peerId: z.string(),
  /** Their identity key (as on their card). */
  publicKey: z.string(),
  name: NameSchema,
  addedAt: z.number(),
  card: CardSchema,
});
export type FriendRecord = z.infer<typeof FriendRecord>;

/** Two names that read the same (case, spaces and punctuation aside). */
const sameName = (name: string): string => name.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

const FriendsFile = z.object({ version: z.literal(1), friends: z.array(z.unknown()) });

export class FriendBook {
  private list: readonly FriendRecord[];

  constructor(private readonly file: string) {
    const parsed = FriendsFile.safeParse(readJson(file));
    this.list = (parsed.success ? parsed.data.friends : []).flatMap((raw) => {
      const f = FriendRecord.safeParse(raw);
      // A friend whose card doesn't check out (edited by hand?) is dropped rather than trusted.
      return f.success && verifyCard(f.data.card) && f.data.card.peerId === f.data.peerId ? [f.data] : [];
    });
  }

  all = (): readonly FriendRecord[] => this.list;
  get = (peerId: string): FriendRecord | undefined => this.list.find((f) => f.peerId === peerId);
  has = (peerId: string): boolean => this.list.some((f) => f.peerId === peerId);

  /** Add someone (or refresh their card and name if they're already a friend). */
  add(card: Card, name: string): FriendRecord {
    if (!verifyCard(card)) throw new Error("That person's keys don't check out");
    const existing = this.get(card.peerId);
    // One address, one person (BLG-1076): an address comes from its owner's identity and never changes,
    // so a card moving a friend to a new address, or naming another friend's, is someone else's doing.
    if (existing && existing.card.address !== card.address) throw new Error(`That isn't ${existing.name}'s address on the network`);
    const taken = this.list.find((f) => f.peerId !== card.peerId && f.card.address === card.address);
    if (taken) throw new Error(`That address on the network is ${taken.name}'s`);
    const record: FriendRecord = { peerId: card.peerId, publicKey: card.publicKey, name, addedAt: existing?.addedAt ?? Date.now(), card };
    this.save(existing ? this.list.map((f) => (f.peerId === card.peerId ? record : f)) : [...this.list, record]);
    return record;
  }

  /**
   * A friend now goes by another name (their hello says so; BLG-1229): their record follows it,
   * unless another friend already goes by that name (nobody takes on a friend's name). → whether it changed.
   */
  rename(peerId: string, raw: string): boolean {
    const name = NameSchema.safeParse(raw);
    const friend = this.get(peerId);
    if (!name.success || !friend || friend.name === name.data) return false;
    const key = sameName(name.data);
    if (this.list.some((f) => f.peerId !== peerId && sameName(f.name) === key)) return false;
    this.save(this.list.map((f) => (f.peerId === peerId ? { ...f, name: name.data } : f)));
    return true;
  }

  /**
   * A friend moved to another identity (moves.ts, checked before this): one record on the new id, with
   * the name and the date you became friends kept. Already a friend on the new id too: that one stays,
   * dated from the older of the two. → the record on the new id.
   */
  move(from: string, card: Card): FriendRecord {
    if (!verifyCard(card)) throw new Error("That person's keys don't check out");
    const old = this.get(from);
    if (!old) throw new Error('Not a friend');
    const there = this.get(card.peerId);
    const taken = this.list.find((f) => f.peerId !== from && f.peerId !== card.peerId && f.card.address === card.address);
    if (taken) throw new Error(`That address on the network is ${taken.name}'s`);
    const record: FriendRecord = { peerId: card.peerId, publicKey: card.publicKey, name: there?.name ?? old.name, addedAt: Math.min(old.addedAt, there?.addedAt ?? old.addedAt), card };
    this.save([...this.list.filter((f) => f.peerId !== from && f.peerId !== card.peerId), record]);
    return record;
  }

  remove(peerId: string): boolean {
    if (!this.has(peerId)) return false;
    this.save(this.list.filter((f) => f.peerId !== peerId));
    return true;
  }

  private save(next: readonly FriendRecord[]): void {
    this.list = next;
    writeJson(this.file, { version: 1, friends: next });
  }
}
