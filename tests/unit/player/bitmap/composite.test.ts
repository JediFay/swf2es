// Small AIR probes. Read stored colours in adl by copying a draw to
// an opaque bitmap with threshold and copySource before getVector.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  type BitmapQuality,
  drawBitmap,
} from "../../../../packages/player/dist/bitmap/composite.js";

const shifted = { a: 1.02, b: 0, c: 0, d: 1.02, tx: 0.5, ty: 0.5 };

test("a Bitmap snaps at near-unit scale, while a direct draw keeps its partial edges", () => {
  const src = new BitmapStore(5, 5, false, 0xffffffff);
  const alpha = (scale: number, snap?: string) => {
    const out = new BitmapStore(7, 7, true, 0);
    const m = { ...shifted, a: scale, d: scale };
    drawBitmap(out, src, m, null, "normal", null, true, !snap, snap ? "bitmap" : null, 18, 4, snap);

    return [0, 1, 7, 8, 12, 35, 40].map((k) => out.readable[k] >>> 24);
  };
  const partial = [63, 127, 127, 255, 127, 63, 63];
  const whole = [0, 0, 0, 255, 255, 0, 255];
  for (const scale of [0.997, 1, 1.0001, 1.001]) {
    assert.deepEqual(alpha(scale), partial);
    assert.deepEqual(alpha(scale, "never"), partial);
    assert.deepEqual(alpha(scale, "always"), whole);
    assert.deepEqual(alpha(scale, "auto"), scale === 1 || scale === 1.0001 ? whole : partial);
  }
});

test("linear quality converts partially covered Bitmap pixels in linear light", () => {
  const src = new BitmapStore(256, 2, true, 0);
  for (let x = 0; x < 256; x++) {
    const p = 0xa3000000 | (x << 16) | ((255 - x) << 8) | ((131 * x + 47) & 255);
    src.setPixel32(x, 0, p);
    src.setPixel32(x, 1, p);
  }

  const m = { a: 1, b: 0, c: 0, d: 1.01, tx: 0, ty: 0.35 };
  const samples = (quality: BitmapQuality, bitmap: boolean) => {
    const out = new BitmapStore(256, 3, true, 0);
    drawBitmap(
      out,
      src,
      m,
      null,
      "normal",
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      quality,
      bitmap ? "never" : undefined,
    );

    return [0, 37, 293, 549].map((i) => out.readable[i]);
  };
  const eight = [0x7a007a16, 0x7a12680e, 0xa3188b13, 0x28062204];
  const sixteen = [0x70007014, 0x70105f0d, 0xa3188b13, 0x32072b05];
  assert.deepEqual(samples(8, true), eight);
  assert.deepEqual(samples(16, true), sixteen);
  assert.deepEqual(samples("8x8linear", false), eight);
  assert.deepEqual(samples("16x16linear", false), sixteen);
  assert.deepEqual(samples("8x8linear", true), [0x7a007a17, 0x7a12680e, 0xa3188b13, 0x28062205]);
  assert.deepEqual(samples("16x16linear", true), [0x70007016, 0x7010600d, 0xa3188b13, 0x32072b06]);
});

test("alpha and erase resolve a partial edge after blending the layer", () => {
  const src = new BitmapStore(2, 2, true, 0xa27d6cf5);
  const sample = (mode: string, bitmap: boolean) => {
    const out = new BitmapStore(4, 4, true, 0x6cb49768);
    drawBitmap(
      out,
      src,
      shifted,
      null,
      mode,
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      4,
      bitmap ? "never" : undefined,
    );

    return [out.readable[0], out.readable[1], out.readable[5], out.readable[15]];
  };
  const noLayer = [0x7b564932, 0x8b615238, 0x6c4c402c, 0x6c4c402c];
  assert.deepEqual(sample("alpha", false), noLayer);
  assert.deepEqual(sample("erase", false), noLayer);
  assert.deepEqual(sample("alpha", true), [0x7552452f, 0x7f594b33, 0x4430281b, 0x6c4c402c]);
  assert.deepEqual(sample("erase", true), [0x714f422e, 0x76534630, 0x271b1710, 0x6c4c402c]);
});

test("clear padding around a second shape leaves the first erased pixel alone", () => {
  const d = new BitmapStore(4, 1, false, 0xff33cc66);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  for (const [x, color] of [
    [1, 0xff000000],
    [2, 0x7f000000],
  ]) {
    const snapshot = new BitmapStore(4, 1, true, 0);
    snapshot.setPixel32(x, 0, color);
    drawBitmap(d, snapshot, m, null, "erase", null, false, false, "drawing");
  }
  assert.deepEqual([...d.readable], [0xff33cc66, 0, 0x80196633, 0xff33cc66]);
});

test("a second mask reads stored source alpha but treats an opaque target as opaque", () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const mask = new BitmapStore(1, 1, true, 0x80000000);
  const erased = () => {
    const d = new BitmapStore(1, 1, false, 0xffffffff);
    drawBitmap(d, mask, identity, null, "erase", null, false, false, "bitmap", 18, 4, "auto");
    assert.equal(d.getPixel32(0, 0), 0x7f7f7f7f);
    return d;
  };
  for (const [mode, expected] of [
    ["alpha", 0x7f3f3f3f],
    ["erase", 0x803f3f3f],
    ["normal", 0x7f7f7f7f],
    ["layer", 0xffbebebe],
  ] as const) {
    for (const self of [true, false]) {
      const d = erased();
      drawBitmap(
        d,
        self ? d : d.clone(),
        identity,
        null,
        mode,
        null,
        false,
        false,
        "bitmap",
        18,
        4,
        "auto",
      );
      assert.equal(d.getPixel32(0, 0), expected, mode);
    }
  }

  const d = erased();
  const tint = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  drawBitmap(d, d.clone(), identity, tint, "normal", null, false, false, "bitmap", 18, 4, "auto");
  assert.equal(d.getPixel32(0, 0), 0x9e9e9e9e);
});

test("erasing a masked opaque bitmap distinguishes whole and split scanlines", () => {
  const half = new BitmapStore(9, 8, true, 0x80000000);
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const mask = new BitmapStore(5, 3, true, 0xff223344);
  const origin = { ...identity, tx: 1.5, ty: 1.5 };
  for (const quality of [4, "8x8linear"] as const) {
    const dest = new BitmapStore(9, 8, false, 0xffffffff);
    drawBitmap(dest, half, identity, null, "erase", null, false, false, "bitmap", 18, 4, "auto");
    drawBitmap(
      dest,
      mask,
      origin,
      null,
      "erase",
      null,
      false,
      false,
      "bitmap",
      18,
      quality,
      "never",
    );

    const pixels = dest.readable;
    assert.equal(pixels[10], 0x7f7f7f7f);
    assert.equal(pixels[11], 0xff7f7f7f);
    assert.equal(pixels[19], 0x7f7f7f7f);
    assert.equal(pixels[20], 0);
  }
});

test("a shifted Bitmap carries stored alpha to an opaque destination", () => {
  const src = new BitmapStore(5, 7, false, 0xffffffff);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 0 };
  src.pixels.fill(0x7f7f7f7f);
  src.holdsAlpha = true;
  for (const bitmap of [true, false]) {
    const dest = new BitmapStore(5, 9, false, 0xffff0000);
    drawBitmap(
      dest,
      src,
      m,
      null,
      "normal",
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      4,
      bitmap ? "auto" : undefined,
    );
    assert.equal(dest.getPixel32(0, 0), 0xffff0000);
    assert.equal(dest.getPixel32(1, 0), bitmap ? 0x7f7f7f7f : 0xff7f7f7f);
    assert.equal(dest.drawable[1], 0xff7f7f7f);
  }
});

test("a transparent border is remembered across writes on the same data but checked on a clone", () => {
  const sample = (src: BitmapStore) => {
    const out = new BitmapStore(1, 1, true, 0x7f414f88);
    drawBitmap(out, src, shifted, null, "multiply", null, false, false, "bitmap", 18, 4, "never");
    return out.readable[0];
  };
  const src = new BitmapStore(8, 8, true, 0);
  assert.equal(sample(src), 0x7f202744);
  src.setPixel32(0, 0, 0xff193887);
  assert.equal(sample(src), 0xff0f2467);
  assert.equal(sample(src.clone()), 0x9e1b264c);
});

test("the first and last edges snap in drawing order when a clear border was found", () => {
  const src = new BitmapStore(3, 3, true, 0);
  const out = new BitmapStore(4, 4, true, 0);
  drawBitmap(out, src, shifted, null, "normal", null, true, false, "bitmap", 18, 4, "never");
  src.fillRect({ x: 0, y: 0, width: 3, height: 3 }, 0xffff0000);

  const first = (tx: number) => {
    const m = { a: -0.02, b: 0, c: 0, d: 1, tx, ty: 0 };
    out.fillRect({ x: 0, y: 0, width: 4, height: 4 }, 0x7f414f88);
    drawBitmap(out, src, m, null, "multiply", null, true, false, "bitmap", 18, 16, "never");

    return out.readable[0];
  };

  assert.equal(first(0.25), 0xffa00000);
  assert.equal(first(1), 0x7f202744);
});

test("whole horizontal steps can skip smoothing even when the image is taller", () => {
  const src = new BitmapStore(3, 3, false, 0xffffffff);
  src.fillRect({ x: 0, y: 0, width: 3, height: 1 }, 0xff000000);
  for (const a of [1, -1]) {
    const out = new BitmapStore(3, 6, true, 0);
    const m = { a, b: 0, c: 0, d: 2, tx: a > 0 ? 0 : 3, ty: 0 };
    drawBitmap(out, src, m, null, "normal", null, true, true, null, 18);
    assert.equal(out.readable[4], 0xff000000);
    assert.equal(out.readable[7], 0xffffffff);

    // One destination pixel is half a source texel here.
    drawBitmap(out, src, { ...m, ty: 1 }, null, "normal", null, true, true, null, 18);
    assert.equal(out.readable[7], 0xff3f3f3f);
  }
});

test("whole-pixel moves clip to the exact width and height even past single precision", (t) => {
  const red = new BitmapStore(1, 1, true, 0xffff0000);
  const side = 2 ** 24 + 1;
  const pixels = new Uint32Array(side);
  const move = (src: BitmapStore, tx: number, ty: number) => {
    const dest = new BitmapStore(1, 1, true, 0xff123456);
    const m = { a: 1, b: 0, c: 0, d: 1, tx, ty };
    drawBitmap(dest, src, m, null, "layer", null, false, true, null, 18);

    return dest;
  };
  // The earlier draw leaves a red pixel in the reusable row.
  assert.equal(move(red, 0, 0).readable[0], 0xffff0000);
  for (const [w, h] of [
    [side, 1],
    [1, side],
  ]) {
    const src = new BitmapStore(w, h, true, 0, pixels);
    const read = t.mock.getter(src, "drawable");
    const dest = move(src, w === side ? -w : 0, h === side ? -h : 0);
    assert.equal(dest.version, 0);
    assert.equal(dest.readable[0], 0xff123456);
    assert.equal(read.mock.callCount(), 0);
  }
});

test("a direct shift over itself reads ahead from the first aligned source column", () => {
  const src = new BitmapStore(21, 4, false, 0);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 0 };
  const pixels = src.pixels;
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = 0xff000000 | i;
  }

  drawBitmap(src, src, m, null, "normal", null, false, true, null, 18);
  const indices = Array.from(src.readable, (p) => p & 255);
  // Twenty shifted pixels let AIR take a block of sixteen. Each row
  // has a different start alignment because the stride is 21.
  assert.deepEqual(
    indices.slice(0, 21),
    [0, 0, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 16, 16, 16],
  );
  assert.deepEqual(
    indices.slice(63),
    [63, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 78, 78, 78, 78],
  );
});

test("a sheared self-draw can sample before the preceding partial pixel is resolved", () => {
  const edge = (height: number, b: number, c: number, d: number, tx: number, ty: number) => {
    const src = new BitmapStore(27, height, true, 0);
    const pixels = src.pixels;
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (i % 2 === 0 ? 0xff33bbcc : 0xffcc3377) + i;
    }

    const m = { a: 1, b, c, d, tx, ty };
    drawBitmap(src, src, m, null, "normal", null, false, false, "bitmap", 18, 8, "never");

    return [...src.readable.subarray(0, 5)];
  };

  assert.deepEqual(
    edge(1, 0.25, 0, 1, 1, 0),
    [0xff33bbcc, 0xff50a0bb, 0xff886e9d, 0xff9c5d94, 0xff3cb3ca],
  );
  assert.deepEqual(
    edge(3, -0.5, -0.25, 1, 1, 0),
    [0xff32bbcc, 0xff32bbcc, 0xff33bbe8, 0xffcc3394, 0xff32bc19],
  );
  assert.deepEqual(
    edge(3, 0, -0.125, 0.5, 2, 0.25),
    [0xff33bbcc, 0xffc5387b, 0xff32bbcd, 0xffc6367a, 0xff32bbce],
  );
});

test("an opaque self-draw samples clamped ends inward before reading the middle", () => {
  const src = new BitmapStore(19, 9, false, 0);
  const pixels = src.pixels;
  const draw = (b: number, ty: number, quality: BitmapQuality) => {
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (i % 2 === 0 ? 0xff33bbcc : 0xffcc3377) + i;
    }

    const m = { a: 1, b, c: -0.5 * b, d: 1, tx: 1, ty };
    drawBitmap(src, src, m, null, "normal", null, true, true, null, 18, quality);

    return src.readable;
  };

  const last = [0xffba421b, 0xff678c4a, 0xffc03d1b];
  assert.deepEqual([...draw(-0.125, 0, 4).subarray(157, 160)], last);
  assert.deepEqual([...draw(-0.125, 0, "best").subarray(157, 160)], last);
  // Best quality reads the whole interior before writing the first group.
  assert.deepEqual(
    [...draw(0, 0.25, "best").subarray(42, 47)],
    [0xffbe3e9f, 0xff47a7e1, 0xffbc40a1, 0xff46a9e3, 0xffbb41a3],
  );
});
