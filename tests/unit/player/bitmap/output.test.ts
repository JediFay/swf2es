// A drawer's plain draw completed over a store: the same pixels whether it
// is small and composited in JavaScript or large and the draw kernel's, and
// the kernel's past the size it is the faster at.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { BitmapOutput } from "../../../../packages/player/dist/bitmap/output.js";

/** Source over as the rasterizer composites a pixel (pixels.zig's overOne). */
function over(s: number, d: number): number {
  const k = 256 - (s >>> 24);
  let out = 0;
  for (const shift of [24, 16, 8, 0]) {
    const c = ((s >>> shift) & 255) + ((((d >>> shift) & 255) * k) >> 8);
    out |= Math.min(255, c) << shift;
  }

  return out >>> 0;
}

/** Premultiplied pixels of every alpha, clear and opaque ones among them, in memory threads share. */
function pixelsOf(count: number, seed: number): Uint32Array {
  const pixels = new Uint32Array(new SharedArrayBuffer(count * 4));
  let n = seed;
  const next = (limit: number) => {
    n = (Math.imul(n, 1103515245) + 12345) & 0x7fffffff;
    return (n >>> 8) % limit;
  };
  for (let i = 0; i < count; i++) {
    const kind = next(4);
    const a = kind === 0 ? 0 : kind === 1 ? 255 : next(256);
    pixels[i] = ((a << 24) | (next(a + 1) << 16) | (next(a + 1) << 8) | next(a + 1)) >>> 0;
  }

  return pixels;
}

test("a completed draw's pixels are the same at every size", () => {
  for (const transparent of [true, false]) {
    for (const [width, height] of [
      [1, 1],
      [23, 24],
      [24, 24],
      [25, 24],
      [96, 7],
      [130, 90],
    ]) {
      const store = new BitmapStore(140, 100, transparent, 0);
      store.pixels.set(pixelsOf(140 * 100, 7));
      if (!transparent) {
        store.pixels.forEach((p, i, all) => {
          all[i] = (p | 0xff000000) >>> 0;
        });
      }

      const expected = store.pixels.slice();
      const drawn = pixelsOf(width * height, 11);
      for (let i = 0; i < drawn.length; i++) {
        const at = (3 + Math.floor(i / width)) * 140 + 5 + (i % width);
        expected[at] = over(drawn[i], expected[at]);
      }

      new BitmapOutput(store, 5, 3).complete(drawn, width, height);
      assert.deepEqual(store.pixels.slice(), expected, `${width}x${height}, ${transparent}`);
    }
  }
});

test("only a small draw is composited in JavaScript", (t) => {
  const composited = t.mock.method(BitmapOutput.prototype as unknown as { over(): void }, "over");
  for (const [side, calls] of [
    [24, 1],
    [25, 1],
    [640, 1],
  ]) {
    const store = new BitmapStore(side, side, true, 0);
    new BitmapOutput(store, 0, 0).complete(pixelsOf(side * side, 3), side, side);
    assert.equal(composited.mock.callCount(), calls, `${side} a side`);
  }
});
