// Pixels kept of a small drawing composited into a store again, as a game
// stamps one object into a bitmap thousands of times a frame
// (scene/stamps.ts): the bytes drawBitmap gives for them, whose placing and
// sampling is most of the cost of a draw so small.
import { BitmapStore } from "./bitmap.js";
import { blend, type ColorTransformValues, drawBitmap, modeOf } from "./composite.js";

/** Whether `mode` has a loop of its own, a fraction of the time the others take a pixel. */
export function drawsKeptQuickly(mode: string, ct: ColorTransformValues | null): boolean {
  return !ct && (mode === "add" || mode === "screen" || mode === "multiply");
}

/** A drawing's `pixels` composited into `store`, which they lie whole within at (x, y). */
export function drawKept(
  store: BitmapStore,
  pixels: Uint32Array,
  x: number,
  y: number,
  width: number,
  height: number,
  ct: ColorTransformValues | null,
  mode: string,
): void {
  const masks = mode === "erase" || mode === "alpha";
  const code = modeOf(mode);
  // Alpha held by an opaque store changes under clear pixels too, and a mask leaves it some.
  if (ct || !code || store.holdsAlpha || (masks && !store.transparent)) {
    const at = { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
    const source = new BitmapStore(width, height, true, 0, pixels);
    drawBitmap(store, source, at, ct, mode, null, false, false, "drawing");
    return;
  }

  const opaque = store.transparent ? 0 : 0xff000000;
  const into = store.pixels;
  const at = y * store.width + x;
  switch (mode) {
    case "add":
      add(into, at, store.width, pixels, width, height, opaque);
      break;
    case "screen":
      screen(into, at, store.width, pixels, width, height, opaque);
      break;
    case "multiply":
      multiply(into, at, store.width, pixels, width, height, opaque);
      break;
    default: {
      // Overlay takes one off a colour under a clear pixel; the others leave what is there.
      const clears = mode === "overlay";
      let from = 0;
      for (let row = 0, start = at; row < height; row++, start += store.width) {
        for (let i = start; i < start + width; i++) {
          const s = pixels[from++];
          if (masks ? s >>> 24 : s || clears) {
            into[i] = (blend(code, s, (into[i] | opaque) >>> 0) | opaque) >>> 0;
          }
        }
      }
    }
  }

  store.changed();
}

/** Two channels at a time, each sum's ninth bit filling it to 255. */
function add(
  into: Uint32Array,
  at: number,
  stride: number,
  pixels: Uint32Array,
  width: number,
  height: number,
  opaque: number,
): void {
  let from = 0;
  for (let row = 0, start = at; row < height; row++, start += stride) {
    for (let i = start; i < start + width; i++) {
      const s = pixels[from++];
      if (s === 0) {
        continue;
      }

      const d = into[i] | opaque;
      const low = (s & 0xff00ff) + (d & 0xff00ff);
      const high = ((s >>> 8) & 0xff00ff) + ((d >>> 8) & 0xff00ff);
      const lowPast = low & 0x1000100;
      const highPast = high & 0x1000100;
      into[i] =
        ((low | (lowPast - (lowPast >>> 8))) & 0xff00ff) |
        (((high | (highPast - (highPast >>> 8))) & 0xff00ff) << 8);
    }
  }
}

function screen(
  into: Uint32Array,
  at: number,
  stride: number,
  pixels: Uint32Array,
  width: number,
  height: number,
  opaque: number,
): void {
  let from = 0;
  for (let row = 0, start = at; row < height; row++, start += stride) {
    for (let i = start; i < start + width; i++) {
      const s = pixels[from++];
      if (s === 0) {
        continue;
      }

      const d = into[i] | opaque;
      into[i] =
        (screened(s >>> 24, d >>> 24) << 24) |
        (screened((s >>> 16) & 255, (d >>> 16) & 255) << 16) |
        (screened((s >>> 8) & 255, (d >>> 8) & 255) << 8) |
        screened(s & 255, d & 255);
    }
  }
}

function screened(s: number, d: number): number {
  return (((s + d) * 255 - s * d) / 255) | 0;
}

function multiply(
  into: Uint32Array,
  at: number,
  stride: number,
  pixels: Uint32Array,
  width: number,
  height: number,
  opaque: number,
): void {
  let from = 0;
  for (let row = 0, start = at; row < height; row++, start += stride) {
    for (let i = start; i < start + width; i++) {
      const s = pixels[from++];
      if (s === 0) {
        continue;
      }

      const d = into[i] | opaque;
      const past = 255 - (s >>> 24);
      const under = 255 - (d >>> 24);
      into[i] =
        (screened(s >>> 24, d >>> 24) << 24) |
        (multiplied((s >>> 16) & 255, (d >>> 16) & 255, past, under) << 16) |
        (multiplied((s >>> 8) & 255, (d >>> 8) & 255, past, under) << 8) |
        multiplied(s & 255, d & 255, past, under);
    }
  }
}

function multiplied(s: number, d: number, past: number, under: number): number {
  return Math.min(255, ((s * d + s * under + d * past) / 255) | 0);
}
