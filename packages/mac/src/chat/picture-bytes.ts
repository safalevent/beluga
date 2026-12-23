/**
 * Picture files as they were read, compressed (a screenshot is a few hundred KB where its pixels are
 * 20 MB), so a thumbnail opened big needs no second read: that read waits behind whatever the daemon
 * is doing, for seconds when it's busy (BLG-1775). Capped by bytes, the least used going first.
 */

/** How much they keep, all pictures together. */
export const PICTURE_BYTES = 32 * 1024 * 1024;

export class PictureBytes {
  // Maps keep the order things went in: the first is the least used.
  private readonly kept = new Map<string, Blob>();
  private total = 0;

  constructor(private readonly max = PICTURE_BYTES) {}

  add(key: string, blob: Blob): void {
    this.drop(key);
    if (blob.size > this.max) return;
    this.kept.set(key, blob);
    this.total += blob.size;
    for (const oldest of this.kept.keys()) {
      if (this.total <= this.max) break;
      this.drop(oldest);
    }
  }

  get(key: string): Blob | undefined {
    const blob = this.kept.get(key);
    if (!blob) return undefined;
    this.kept.delete(key);
    this.kept.set(key, blob);
    return blob;
  }

  private drop(key: string): void {
    const blob = this.kept.get(key);
    if (!blob) return;
    this.kept.delete(key);
    this.total -= blob.size;
  }
}
