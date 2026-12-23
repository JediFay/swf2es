// Kept pixels composited by loops of their own (bitmap/kept.ts) against drawBitmap: the same
// bytes in every mode, whole or tinted, onto transparent and opaque bitmaps and one holding alpha.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawBitmap } from "../../../../packages/player/dist/bitmap/composite.js";
import { drawKept } from "../../../../packages/player/dist/bitmap/kept.js";

const MODES = [
  "normal",
  "layer",
  "multiply",
  "screen",
  "lighten",
  "darken",
  "difference",
  "add",
  "subtract",
  "invert",
  "overlay",
  "hardlight",
  "erase",
  "alpha",
];
const SIDE = 128;
const STORE = 160;

let state = 1;
function below(n: number): number {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) % n;
}

/** Clear, whole and translucent pixels, one in 16 with colours past its alpha. */
function randomPixels(count: number, opaque: boolean): Uint32Array {
  return Uint32Array.from({ length: count }, () => {
    const a = opaque ? 255 : [0, 255, 1, below(256), below(256)][below(5)];
    const most = below(16) ? a + 1 : 256;
    return ((a << 24) | (below(most) << 16) | (below(most) << 8) | below(most)) >>> 0;
  });
}

const tint = { rMul: 0.5, gMul: 1, bMul: 1, aMul: 0.7, rAdd: 20, gAdd: 0, bAdd: -9, aAdd: 0 };

for (const mode of MODES) {
  for (const over of ["transparent", "opaque", "holding alpha"]) {
    test(`kept pixels in ${mode} over a bitmap ${over}`, () => {
      const opaque = over !== "transparent";
      const under = randomPixels(STORE * STORE, opaque);
      const pixels = randomPixels(SIDE * SIDE, false);
      for (const ct of [null, tint]) {
        const [actual, expected] = [0, 1].map(() => {
          const store = new BitmapStore(STORE, STORE, !opaque, 0, under.slice());
          if (over === "holding alpha") {
            const hole = new BitmapStore(40, 40, true, 0x80000000);
            const at = { a: 1, b: 0, c: 0, d: 1, tx: 20, ty: 20 };
            drawBitmap(store, hole, at, null, "alpha", null, false, false, "drawing");
            assert.equal(store.holdsAlpha, true);
          }

          return store;
        });
        drawKept(actual, pixels, 7, 11, SIDE, SIDE, ct, mode);
        const source = new BitmapStore(SIDE, SIDE, true, 0, pixels.slice());
        const at = { a: 1, b: 0, c: 0, d: 1, tx: 7, ty: 11 };
        drawBitmap(expected, source, at, ct, mode, null, false, false, "drawing");
        const wrong = actual.readable.findIndex((p, i) => p !== expected.readable[i]);
        const values = [actual, expected].map((s) => s.readable[wrong]?.toString(16));
        assert.equal(wrong, -1, `pixel ${wrong}: ${values}`);
        assert.equal(actual.holdsAlpha, expected.holdsAlpha);
        assert.equal(actual.version, expected.version);
      }
    });
  }
}
