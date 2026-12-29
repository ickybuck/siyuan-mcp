/**
 * Collects a request body in one growing buffer, so that what is held depends on the number of bytes
 * received and not on the number of chunks they arrived in.
 */
export class BodyBuffer {
  private buffer = Buffer.alloc(0);
  private length = 0;
  /** True once more than the limit has arrived; nothing is held from then on. */
  tooLarge = false;

  constructor(private limit: number) {}

  add(chunk: Buffer): void {
    if (this.tooLarge) return;
    const end = this.length + chunk.length;
    if (end > this.limit) {
      this.tooLarge = true;
      this.buffer = Buffer.alloc(0);
      this.length = 0;
      return;
    }
    if (end > this.buffer.length) {
      const size = Math.min(this.limit, Math.max(end, this.buffer.length * 2, 64 * 1024));
      const next = Buffer.allocUnsafe(size);
      this.buffer.copy(next, 0, 0, this.length);
      this.buffer = next;
    }
    chunk.copy(this.buffer, this.length);
    this.length = end;
  }

  bytes(): Buffer {
    return this.buffer.subarray(0, this.length);
  }
}
