import { BitmapStore } from "./bitmap.js";
import { type ColorTransformValues, drawBitmap } from "./composite.js";

/**
 * The most pixels `over` composites: past about 24 by 24 the draw kernel is
 * the faster, by three to four times at the size of a stage.
 */
const SMALL = 24 * 24;

/** A plain source-over draw. On a snapshot, use drawObject's usual
 * composition. The rasterizer can also do it while it owns the bands. */
export class BitmapOutput {
  written: boolean | undefined;
  /** A snapshot consumed by complete before the drawer can use its storage again. */
  scratch?: Uint32Array;
  private readonly store: BitmapStore;
  private readonly x: number;
  private readonly y: number;

  constructor(store: BitmapStore, x: number, y: number) {
    this.store = store;
    this.x = x;
    this.y = y;
  }

  /** A flat offset would let an overhanging row wrap into the next. */
  fits(width: number, height: number): boolean {
    const { store, x, y } = this;
    return (
      !store.disposed &&
      !store.newerOnGpu &&
      !store.holdsAlpha &&
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      x >= 0 &&
      y >= 0 &&
      width > 0 &&
      height > 0 &&
      x + width <= store.width &&
      y + height <= store.height
    );
  }

  get readable(): Uint32Array {
    return this.store.readable;
  }

  get pixels(): Uint32Array {
    return this.store.pixels;
  }

  get offset(): number {
    return this.y * this.store.width + this.x;
  }

  get stride(): number {
    return this.store.width;
  }

  get opaque(): boolean {
    return !this.store.transparent;
  }

  /** `pixels` drawn over the store, tinted by `ct` first where given, unless the drawer wrote them itself. */
  complete(
    pixels: Uint32Array,
    width: number,
    height: number,
    ct: ColorTransformValues | null = null,
  ): void {
    if (this.written === undefined && !ct && width * height <= SMALL && this.fits(width, height)) {
      this.over(pixels, width, height);
    } else if (this.written === undefined) {
      const at = { a: 1, b: 0, c: 0, d: 1, tx: this.x, ty: this.y };
      drawBitmap(
        this.store,
        new BitmapStore(width, height, true, 0, pixels),
        at,
        ct,
        "normal",
        null,
        false,
        false,
        "drawing",
      );
    } else if (this.written) {
      this.store.changed();
    }
  }

  /**
   * Few `pixels` source over the store where they fit whole, as the rasterizer
   * composites (pixels.zig's overOne): drawBitmap's placing and sampling
   * is most of the cost of a small draw composited again from kept pixels.
   */
  private over(pixels: Uint32Array, width: number, height: number): void {
    const { store } = this;
    const stride = store.width;
    // The store is asked for its pixels only once one is drawn, and as the
    // draw kernel asks, readable then writable: an empty draw leaves a
    // shared buffer shared.
    let into: Uint32Array | null = null;
    let from = 0;
    for (let row = 0, at = this.offset; row < height; row++, at += stride) {
      for (let i = at; i < at + width; i++) {
        const s = pixels[from++];
        const sa = s >>> 24;
        if (sa === 0) {
          continue;
        }

        if (!into) {
          void store.readable;
          into = store.pixels;
        }

        if (sa === 255) {
          into[i] = s;
          continue;
        }

        const d = into[i];
        const k = 256 - sa;
        const a = Math.min(255, sa + (((d >>> 24) * k) >> 8));
        const r = Math.min(255, ((s >>> 16) & 255) + ((((d >>> 16) & 255) * k) >> 8));
        const g = Math.min(255, ((s >>> 8) & 255) + ((((d >>> 8) & 255) * k) >> 8));
        const b = Math.min(255, (s & 255) + (((d & 255) * k) >> 8));
        into[i] = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
      }
    }

    if (into) {
      store.changed();
    }
  }
}
