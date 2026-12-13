import { BitmapStore } from "./bitmap.js";
import { drawBitmap } from "./composite.js";

/** A plain source-over draw. On a snapshot, use drawObject's usual
 * composition. The rasterizer can also do it while it owns the bands. */
export class BitmapOutput {
  written: boolean | undefined;
  private readonly store: BitmapStore;
  private readonly x: number;
  private readonly y: number;

  constructor(store: BitmapStore, x: number, y: number) {
    this.store = store;
    this.x = x;
    this.y = y;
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

  complete(pixels: Uint32Array, width: number, height: number): void {
    if (this.written === undefined) {
      const at = { a: 1, b: 0, c: 0, d: 1, tx: this.x, ty: this.y };
      drawBitmap(
        this.store,
        new BitmapStore(width, height, true, 0, pixels),
        at,
        null,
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
