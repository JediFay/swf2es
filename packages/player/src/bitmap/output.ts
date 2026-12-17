import { BitmapStore } from "./bitmap.js";
import { type ColorTransformValues, drawBitmap } from "./composite.js";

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
    if (this.written === undefined) {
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
}
