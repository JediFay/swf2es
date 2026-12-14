// Row scratch for draws the native kernel leaves to the player. A
// bitmap can be drawn into itself. How much of the source is fetched
// before each write is then visible to the next part of the row.
import type { DrawGrid } from "./draw-grid.js";
import type { PixelRect } from "./pixel-rect.js";

/** Only draws into the same store need to interrupt a row. */
export type WriteOrder = "row" | "move" | "buffer" | "direct" | "tint";

export class DrawRow {
  readonly pixels: Uint32Array;
  readonly hits: Uint16Array;
  readonly us: Float64Array;
  readonly vs: Float64Array;
  first = 0;
  end = 0;
  firstWhole = 0;
  wholeEnd = 0;
  full = 0;
  past = 0;
  private split = 0;
  private fullEnd = 0;
  private last = 0;

  constructor(n: number) {
    this.pixels = new Uint32Array(n);
    this.hits = new Uint16Array(n);
    this.us = new Float64Array(n);
    this.vs = new Float64Array(n);
  }

  /** Find three nested spans. The outline touches [first, end),
   * covers [firstWhole, wholeEnd) entirely, and all samples of
   * [full, past) can be taken without clamping a tap. */
  map(grid: DrawGrid, area: PixelRect, y: number, direct: boolean): boolean {
    const { width, height, smooth, coverage, job } = grid;
    const { samples, inverse } = job;
    const { hits, us, vs } = this;
    const n = area.width;
    const ia = inverse[0];
    const ib = inverse[1];
    const ic = inverse[2];
    const id = inverse[3];
    const itx = inverse[4];
    const ity = inverse[5];

    coverage.scan(job.corners, y, samples);

    let first = n;
    let end = n;
    let firstWhole = n;
    let wholeEnd = 0;
    let full = n;
    let past = n;
    for (let k = 0; k < n; k++) {
      const x = area.x + k;
      const sx = ia * x + ic * y + itx;
      const sy = ib * x + id * y + ity;
      const hit = coverage.hits(x, samples);
      hits[k] = hit;
      if (!hit) {
        continue;
      }

      first = Math.min(first, k);
      end = k + 1;
      us[k] = sx;
      vs[k] = sy;
      if (hit === 256) {
        firstWhole = Math.min(k, firstWhole);
        wholeEnd = k + 1;
      }
      if (
        hit === 256 &&
        (smooth
          ? sx >= 1.5 && sy >= 1.5 && sx < width - 0.5 && sy < height - 0.5
          : sx >= 0 && sy >= 0 && sx < width && sy < height)
      ) {
        full = Math.min(full, k);
        past = k + 1;
      }
    }

    if (first === n) {
      return false;
    }

    // Each 256-pixel block starts its own groups of four. Only the
    // first and last blocks can have an incomplete interior group.
    const split = direct ? n : firstWhole + 256 * (1 + Math.floor((full - firstWhole) / 256));
    const firstEnd = Math.min(past, split);
    const fullEnd = firstEnd - ((firstEnd - full) % 4);
    const last = past - ((past - firstWhole) % 4);

    this.first = first;
    this.end = end;
    this.firstWhole = firstWhole;
    this.wholeEnd = wholeEnd;
    this.full = full;
    this.past = past;
    this.fullEnd = fullEnd;
    this.split = split;
    this.last = last;

    return true;
  }

  /** A complete group takes the two-pass bilinear filter. */
  paired(k: number): boolean {
    return (k >= this.full && k < this.fullEnd) || (k >= this.split && k < this.last);
  }

  /** End of the run read before the next write, observed under adl
   * with a one-pixel shift at each row alignment. The addresses in
   * Flash's store are bottom-up. */
  next(grid: DrawGrid, order: WriteOrder, k: number, x: number, pos: number): number {
    const { end, firstWhole, wholeEnd } = this;
    if (order === "row") {
      return end;
    }

    const { inverse, samples } = grid.job;
    const aligned = inverse[1] === 0;
    if (order === "buffer" || this.hits[k] !== 256) {
      const limit = order !== "buffer" && k < firstWhole && wholeEnd ? firstWhole : end;
      const stop = Math.min(k + 256, limit);

      return aligned && inverse[2] === 0
        ? stop
        : grid.coverage.nextBreak(x + k, x + stop, samples) - x;
    }

    if (order === "move") {
      return k + ((pos + k) % 4 === 0 && k + 4 <= end ? 4 : 1);
    }

    // The ends that need clamping write one pixel at a time.
    if (k < this.full || k >= this.past) {
      return k + 1;
    }

    if (grid.smooth) {
      if (order === "tint" || grid.best) {
        return Math.min(this.past, k + 256);
      }

      return k < this.fullEnd ? k + (aligned ? 2 : 4) : k + 1;
    }

    const band = this.full + ((k - this.full) & ~255);
    const stop = Math.min(this.past, band + 256);
    if (order === "tint") {
      return stop;
    }

    // A unit step over the run goes through Flash's row copy. At
    // twenty pixels it starts moving sixteen aligned source words.
    const { us } = this;
    const sequential =
      aligned && Math.floor(us[stop - 1] + inverse[0]) - Math.floor(us[band]) === stop - band;
    if (sequential) {
      const index = pos - x + Math.floor(us[k]);

      return k + (index % 4 === 0 && stop - band >= 20 && k + 16 <= stop ? 16 : 1);
    }

    return k + (aligned && (pos + k) % 4 === 0 && k + 4 <= stop ? 4 : 1);
  }
}
