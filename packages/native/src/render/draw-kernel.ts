// BitmapData.draw of a bitmap in the normal blend mode, in the render
// module (draw.zig), one call a draw. Each draw copies into the module's
// input the rows of the source it reads and the destination's area, and
// the area back out after: no source is kept between draws, which costs no
// more than keeping them did for a game drawing hundreds of small bitmaps
// a frame, and holds nothing for them. Its own instance, so that the
// filters' calls (BitmapKernel) do not reset its input, let go of when its
// owner says it went idle, and after a draw that grew it past KEEP_BYTES.
import { measureInstance, renderInstance } from "./module.js";
import { transferRows } from "./pixel-ops.js";

interface DrawExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  drawPixels(params: number): number;
  compositePixels(params: number): number;
}

/**
 * A draw, which its caller keeps and fills for each: the source's pixels
 * and size and the rows it reads, the destination's pixels (read only) and
 * width and the area drawn, and the numbers draw.zig takes.
 */
export interface DrawJob {
  source: Uint32Array;
  sourceWidth: number;
  sourceHeight: number;
  /** The first row the draw reads, and how many. */
  sourceTop: number;
  sourceRows: number;
  into: Uint32Array;
  intoWidth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** composite's, unscaled at whole pixels (tx, ty), rather than drawBitmap's through the matrix. */
  moved: boolean;
  /** Samples per side of a destination pixel. */
  samples?: number;
  /** The projected outline in subpixels, in drawing order. */
  corners?: Float64Array;
  /** From integer destination coordinates to source samples. */
  inverse: Float64Array;
  /** The prepared colour transform, multipliers in 256ths then offsets, red, green, blue, alpha. */
  transform: Float64Array;
  tx: number;
  ty: number;
  flags: number;
}

/** draw.zig's flags. */
export const DRAW_SMOOTH = 1;
export const DRAW_TRANSFORM = 2;
export const DRAW_OPAQUE = 4;
export const DRAW_SKIP_ZERO_ALPHA = 8;
export const DRAW_BEST = 16;
export const DRAW_SOURCE_OPAQUE = 32;
export const DRAW_FULL_EDGE = 64;
/** Use BitmapData.colorTransform on sampled pixels. A snapshot of a
 * display object takes the scalar colour transform of a layer. */
export const DRAW_BITMAP_TRANSFORM = 128;
export const DRAW_CLEAR_BORDER = 256;

// draw.zig's results.
const INVALID = 0;
const WRITTEN = 2;
/** draw.zig's DrawParams: 14 doubles, 14 words, then the outline. */
const PARAMS = 232;
/** The most a draw copies in, its source's rows and its area; a larger one is drawn by the caller. */
const DRAWN_BYTES = 32 << 20;
/** The input a new instance takes first. */
const FIRST_BYTES = 1 << 20;
/** The memory an instance keeps after a draw; past it, the instance is let go of. */
const KEEP_BYTES = 16 << 20;

/**
 * What a draw did: refused, where the module could not take it and the
 * caller draws it itself; drew nothing; or wrote the area, which `writeBack`
 * then copies into the store.
 */
export type DrawResult = "refused" | "untouched" | "written";

function positive(n: number): boolean {
  return n >>> 0 === n && n !== 0;
}

export class DrawKernel {
  private wasm: DrawExports | null = null;
  /** Whether making an instance failed once, after which the module is never tried again. */
  private broken = false;
  /** The input resetArena gave, and its bytes. */
  private input = 0;
  private inputBytes = 0;
  private buffer: ArrayBuffer | null = null;
  private words = new Uint32Array(0);
  private doubles = new Float64Array(0);
  private ints = new Int32Array(0);
  /** Where the last draw's area lies in the input. */
  private area = 0;
  /** Whether the module drew since `idle` last asked. */
  private busy = false;
  /** How many draws the module took. */
  drawn = 0;

  /** A job to fill for each draw. */
  static job(): DrawJob & { samples: number; corners: Float64Array } {
    return {
      source: new Uint32Array(0),
      sourceWidth: 0,
      sourceHeight: 0,
      sourceTop: 0,
      sourceRows: 0,
      into: new Uint32Array(0),
      intoWidth: 0,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      moved: false,
      samples: 4,
      // Callers which supply just the inverse can still move a bitmap.
      // Refuse a projection until they have filled in its outline.
      corners: new Float64Array(8).fill(Number.NaN),
      inverse: new Float64Array(6),
      transform: new Float64Array(8),
      tx: 0,
      ty: 0,
      flags: 0,
    };
  }

  /** Whether an instance is held, with its memory. */
  get held(): boolean {
    return this.wasm !== null;
  }

  /** The job drawn in the module; never a write to the destination, which `writeBack` makes. */
  draw(job: DrawJob): DrawResult {
    try {
      return this.run(job);
    } catch {
      // A trap: never resume that instance.
      this.release();
      return "refused";
    } finally {
      measureInstance(this.wasm);
    }
  }

  /** The area the last draw wrote, copied into `into`. */
  writeBack(job: DrawJob, into: Uint32Array): void {
    const { x, y, width: w, height: h, intoWidth } = job;
    const base = this.area >> 2;
    this.refresh();
    transferRows(into, y * intoWidth + x, intoWidth, this.words, base, w, w, h);
  }

  /** Whether the module drew nothing since this was last asked. */
  idle(): boolean {
    const idle = !this.busy;
    this.busy = false;
    return idle;
  }

  /** The instance let go of, and its memory with it; the next draw makes another. */
  release(): void {
    measureInstance(this.wasm);
    this.wasm = null;
    this.buffer = null;
    this.words = new Uint32Array(0);
    this.doubles = new Float64Array(0);
    this.ints = new Int32Array(0);
    this.input = 0;
    this.inputBytes = 0;
  }

  private run(job: DrawJob): DrawResult {
    const { sourceWidth: sw, sourceRows: rows, width: w, height: h } = job;
    const { sourceHeight: sh, sourceTop: first, into, intoWidth, x, y, corners } = job;
    const samples = job.samples ?? 4;
    // The Zig checks see the staged rows and integer arguments. Check the
    // original views and ranges here, before a clipped read could leave
    // pixels behind from the preceding draw.
    if (
      !positive(sw) ||
      !positive(sh) ||
      !positive(rows) ||
      !positive(w) ||
      !positive(h) ||
      !positive(intoWidth) ||
      !positive(samples) ||
      samples > 16 ||
      first >>> 0 !== first ||
      first + rows > sh ||
      x >>> 0 !== x ||
      y >>> 0 !== y ||
      x + w > intoWidth ||
      (y + h - 1) * intoWidth + x + w > into.length ||
      job.flags >>> 0 !== job.flags ||
      job.inverse.length !== 6 ||
      job.transform.length !== 8 ||
      (job.moved ? (job.tx | 0) !== job.tx || (job.ty | 0) !== job.ty : corners?.length !== 8)
    ) {
      return "refused";
    }

    const sourceBytes = sw * rows * 4;
    const areaBytes = w * h * 4;
    if (
      job.source.length !== sw * sh ||
      sourceBytes + areaBytes > DRAWN_BYTES ||
      !this.room(PARAMS + sourceBytes + areaBytes)
    ) {
      return "refused";
    }

    const wasm = this.wasm as DrawExports;
    this.refresh();
    const { words, doubles, ints } = this;
    const p = this.input;
    const src = p + PARAMS;
    this.area = src + sourceBytes;
    const top = job.sourceTop * sw;
    transferRows(words, src >> 2, sw, job.source, top, sw, sw, rows);

    const base = this.area >> 2;
    transferRows(words, base, w, into, y * intoWidth + x, intoWidth, w, h);

    const d = p >> 3;
    doubles.set(job.inverse, d);
    doubles.set(job.transform, d + 6);
    const i = (p + 112) >> 2;
    words[i] = src;
    words[i + 1] = sw;
    words[i + 2] = job.sourceHeight;
    words[i + 3] = this.area;
    ints[i + 4] = x;
    ints[i + 5] = y;
    words[i + 6] = w;
    words[i + 7] = h;
    words[i + 8] = job.flags;
    ints[i + 9] = job.tx;
    ints[i + 10] = job.ty;
    words[i + 11] = job.sourceTop;
    words[i + 12] = rows;
    words[i + 13] = samples;
    if (!job.moved && corners) {
      doubles.set(corners, d + 21);
    }

    const result = job.moved ? wasm.compositePixels(p) : wasm.drawPixels(p);
    if (result === INVALID) {
      return "refused";
    }

    this.drawn++;
    this.busy = true;
    return result === WRITTEN ? "written" : "untouched";
  }

  /**
   * Whether the input holds `bytes`: an instance made where there is none,
   * one grown past KEEP_BYTES made anew, and the input taken anew where it
   * is smaller.
   */
  private room(bytes: number): boolean {
    if (this.broken) {
      return false;
    }

    // Grown past what it keeps by a large draw before, it goes, and its memory with it.
    if (this.wasm && this.wasm.memory.buffer.byteLength > KEEP_BYTES) {
      this.release();
    }

    if (this.wasm && this.inputBytes >= bytes) {
      return true;
    }

    if (!this.wasm) {
      try {
        this.wasm = renderInstance(() => {
          throw new Error("the draw kernel takes no tessellator");
        }) as unknown as DrawExports;
      } catch {
        this.broken = true;
        return false;
      }
    }

    // Half again what is asked, so that a few larger draws do not each take it anew.
    const want = Math.max(FIRST_BYTES, bytes + (bytes >> 1));
    this.input = this.wasm.resetArena(want);
    if (!this.input) {
      // Out of memory: the instance goes, and the next draw that fits makes another.
      this.release();
      return false;
    }

    this.inputBytes = want;
    return true;
  }

  /** The views of the memory made again where it grew, which detached them. */
  private refresh(): void {
    const buffer = (this.wasm as DrawExports).memory.buffer;
    if (buffer !== this.buffer) {
      this.buffer = buffer;
      this.words = new Uint32Array(buffer);
      this.doubles = new Float64Array(buffer);
      this.ints = new Int32Array(buffer);
    }
  }
}
