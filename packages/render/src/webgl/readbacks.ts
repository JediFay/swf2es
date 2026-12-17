/**
 * How long the synchronous readbacks of a context waited: readPixels returns only once the GPU
 * has finished everything queued before it, which costs a fraction of a millisecond on some
 * systems and tens of milliseconds, however small the read, on others (ANGLE over Direct3D 11
 * among them). The automatic drawer weighs a GPU trial that must read back against it
 * (WebGLBackend.readbackFloor). Each wait is kept with its size, as the draw queued just before
 * a read is part of its wait: a large draw's must not stand for a small one's. A backend keeps one
 * for its snapshots, sized by the samples drawn, and one for its stores' reads, sized by texels.
 */
export class ReadbackWaits {
  /** The last KEPT waits, in ms, when each ended and the samples drawn for it, a ring. */
  private readonly waits = new Float64Array(KEPT);
  private readonly ends = new Float64Array(KEPT);
  private readonly areas = new Float64Array(KEPT);
  private next = 0;
  private count = 0;

  /** `read` done, of `area` samples or texels, its wait noted; what it returns. */
  time<T>(area: number, read: () => T): T {
    const start = performance.now();
    const result = read();
    const end = performance.now();
    const i = this.next;
    this.waits[i] = end - start;
    this.ends[i] = end;
    this.areas[i] = area;
    this.next = (i + 1) % KEPT;
    this.count = Math.min(KEPT, this.count + 1);
    return result;
  }

  /**
   * The least of the recent waits, within FRESH_MS, of reads of at most `area`: what such a
   * readback costs here at the least, the read itself and the work queued before it; 0 where
   * none is recent, which leaves the drawer to measure again.
   */
  floor(area: number, now = performance.now()): number {
    let least = Number.POSITIVE_INFINITY;
    for (let k = 0; k < this.count; k++) {
      if (now - this.ends[k] <= FRESH_MS && this.areas[k] <= area) {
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
