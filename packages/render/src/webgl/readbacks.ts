/**
 * How long the synchronous readbacks of a context waited: readPixels returns only once the GPU
 * has finished everything queued before it, which costs a fraction of a millisecond on some
 * systems and tens of milliseconds, however small the read, on others (ANGLE over Direct3D 11
 * among them). The automatic drawer weighs a GPU trial that must read back against it
 * (WebGLBackend.readbackFloor).
 */
export class ReadbackWaits {
  /** The last KEPT waits, in ms, and when each ended, a ring. */
  private readonly waits = new Float64Array(KEPT);
  private readonly ends = new Float64Array(KEPT);
  private next = 0;
  private count = 0;

  /** `read` done, its wait noted; what it returns. */
  time<T>(read: () => T): T {
    const start = performance.now();
    const result = read();
    const end = performance.now();
    const i = this.next;
    this.waits[i] = end - start;
    this.ends[i] = end;
    this.next = (i + 1) % KEPT;
    this.count = Math.min(KEPT, this.count + 1);
    return result;
  }

  /**
   * The least of the recent waits, within FRESH_MS: what a readback costs here at the least,
   * the read itself and the work queued before it; 0 where none is recent, which leaves the
   * drawer to measure again.
   */
  floor(now = performance.now()): number {
    let least = Number.POSITIVE_INFINITY;
    for (let k = 0; k < this.count; k++) {
      if (now - this.ends[k] <= FRESH_MS) {
        least = Math.min(least, this.waits[k]);
      }
    }

    return least === Number.POSITIVE_INFINITY ? 0 : least;
  }
}

/** The waits kept. */
const KEPT = 8;
/** How long a wait stands for the context's: a GPU's load and clocks change. */
const FRESH_MS = 30_000;
