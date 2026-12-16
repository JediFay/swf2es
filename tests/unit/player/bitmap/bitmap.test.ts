// The pixel store on its own: Flash's premultiplication arithmetic, that
// a store holds the Bitmaps showing it weakly, that one made of a colour
// makes its pixels only when used, and its reads of words, bounds and a
// texture's bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  argbOf,
  BitmapStore,
  noticesRead,
  premultiply,
  readColor,
  unmultiply,
} from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawBitmap } from "../../../../packages/player/dist/bitmap/composite.js";
import {
  colorBounds,
  colorTransform,
  comparePixels,
  floodFill,
  histogram,
  hitPixels,
  hitPoint,
  merge,
  scroll,
  threshold,
} from "../../../../packages/player/dist/bitmap/ops.js";
import { BitmapObject } from "../../../../packages/player/dist/display/display.js";
import { type Affine, referenceDraw, storeOf } from "./draw-reference.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

test("a pixel goes in premultiplied and comes back as Flash rounds it", () => {
  assert.equal(premultiply(0x80ff8040).toString(16), "80804020");
  assert.equal(unmultiply(premultiply(0x80ff8040)).toString(16), "80ff7f40");
  assert.equal(unmultiply(premultiply(0x7f3366cc)).toString(16), "7f3266cd");
  assert.equal(premultiply(0x00123456), 0);
});

test("every alpha and channel premultiplies as the division does, and divides back as the reciprocals do", () => {
  for (let a = 0; a < 256; a++) {
    const k = a === 0 ? 0 : Math.floor(0xff00 / a);
    for (let c = 0; c < 256; c++) {
      // Three channels apart, so that none spills into the next; a store may hold a channel past its alpha.
      const argb = ((a << 24) | (c << 16) | ((255 - c) << 8) | (c ^ 0x5a)) >>> 0;
      const scaled = (v: number) => (a === 0 ? 0 : Math.floor((v * a + 127) / 255));
      const divided = (v: number) => (a === 0 ? 0 : Math.min(255, (v * k + 127) >> 8));
      const of = (f: (v: number) => number) =>
        ((a << 24) | (f(c) << 16) | (f(255 - c) << 8) | f(c ^ 0x5a)) >>> 0;
      assert.equal(premultiply(argb), of(scaled), argb.toString(16));
      assert.equal(unmultiply(argb), of(divided), argb.toString(16));
      assert.equal(
        readColor(argb),
        of((v) => (v * k + 127) >> 8),
        argb.toString(16),
      );
    }
  }
});

test("a store tells the Bitmaps showing it of a change, and lets go of one dropped", async () => {
  const store = new BitmapStore(2, 2, true, 0);
  const kept = new BitmapObject(store);
  kept.dirty = 0;
  store.setPixel32(0, 0, 0xffffffff);
  assert.notEqual(kept.dirty, 0);

  // A Bitmap no one holds, shown by the same store: collected all the same.
  (() => {
    new BitmapObject(store);
  })();
  assert.equal(store.views.size, 2);
  await new Promise((resolve) => setImmediate(resolve));
  gc();
  // A change after a render, which tells the views again.
  noticesRead();
  store.setPixel32(1, 1, 0xffffffff);
  assert.equal(store.views.size, 1);

  // Shown no more: it leaves the store's views.
  kept.store = null;
  assert.equal(store.views.size, 0);
});

test("a store tells its Bitmaps of its first change till a render or a draw reads them, and of its disposal always", () => {
  const store = new BitmapStore(2, 2, true, 0);
  const shown = new BitmapObject(store);
  let told = 0;
  const pixelsChanged = shown.pixelsChanged.bind(shown);
  shown.pixelsChanged = (disposed: boolean) => {
    told++;
    pixelsChanged(disposed);
  };

  noticesRead();
  store.setPixel32(0, 0, 0xffffffff);
  store.setPixel(1, 0, 0xff0000);
  store.fillRect({ x: 0, y: 1, width: 2, height: 1 }, 0xff00ff00);
  assert.equal(told, 1);
  assert.equal(store.version, 3);

  // A render clears the marks: the next change marks the Bitmap again.
  noticesRead();
  shown.dirty = 0;
  store.setPixel32(1, 1, 0xff0000ff);
  assert.equal(told, 2);
  assert.notEqual(shown.dirty, 0);

  store.dispose();
  assert.equal(told, 3);
});

test("pixelDissolve fills with premultiplied colour and copies stored alpha into opaque stores", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  const rect = { x: 0, y: 0, width: 3, height: 3 };
  const rgba = new BitmapStore(3, 3, true, 0x80123456);
  const opaque = new BitmapStore(4, 4, false, 0);
  pixelDissolve(opaque, rgba, rect, 1, 1, 7, 8, 0);
  assert.equal(opaque.getPixel32(1, 1), 0x80091a2b);
  assert.equal(opaque.drawable[5], 0xff091a2b);

  const copy = new BitmapStore(4, 4, false, 0);
  pixelDissolve(copy, opaque, rect, 0, 0, 7, 8, 0);
  assert.equal(copy.getPixel32(1, 1), 0x80091a2b);
  assert.equal(copy.drawable[5], 0xff091a2b);
  pixelDissolve(rgba, opaque, rect, 0, 0, 7, 8, 0);
  assert.equal(rgba.getPixel32(1, 1), 0xff091a2b);

  pixelDissolve(opaque, opaque, rect, 1, 1, 7, 8, 0x80123456);
  assert.equal(opaque.getPixel32(0, 0), 0xff091a2b);
  assert.equal(opaque.getPixel32(3, 3), 0x80091a2b);
});

test("pixelDissolve visits pixels in Flash's order and returns its seeds", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // What Flash writes and returns call by call under adl, numPixels 1 from seed 0.
  const runs: [number, number, string][] = [
    [
      4,
      4,
      "[0,12]>6 [6]>3 [3]>13 [13]>10 [10]>5 [5]>14 [14]>7 [7]>15 [15]>11 [11]>9 [9]>8 [8]>4 [4]>2 [2]>1 [1]>12 []>6",
    ],
    [
      10,
      10,
      "[0,17]>179 [64]>50 [32]>25 [19]>180 [57]>147 [93]>241 [60]>48 [30]>24 [18]>12 [6]>3 [3]>185 [72]>57",
    ],
    [
      3,
      5,
      "[0,8]>5 [4]>22 [13]>28 [11]>7 [9]>6 [5]>3 [10]>18 [14]>9 [7]>16 [12]>8 [6]>4 [3]>2 [2]>1 [1]>20 []>5",
    ],
    [7, 1, "[]>0 []>0"],
  ];
  // From seed 12345 on 10x10: stepped down to state 105, the pixel at (9, 6), the origin with it.
  const seeded = new BitmapStore(10, 10, false, 0);
  assert.equal(
    pixelDissolve(
      seeded,
      seeded,
      { x: 0, y: 0, width: 10, height: 10 },
      0,
      0,
      12345,
      1,
      0xffff0000,
    ),
    140,
  );
  assert.deepEqual(
    [...seeded.pixels.keys()].filter((i) => seeded.pixels[i] === 0xffff0000),
    [0, 69],
  );
  for (const [w, h, expected] of runs) {
    const store = new BitmapStore(w, h, false, 0);
    let seed = 0;
    const got: string[] = [];
    for (const _ of expected.split(" ")) {
      const before = store.pixels.slice();
      seed = pixelDissolve(
        store,
        store,
        { x: 0, y: 0, width: w, height: h },
        0,
        0,
        seed,
        1,
        0xffff0000,
      );
      const hit = [...before.keys()].filter((i) => store.pixels[i] !== before[i]);
      got.push(`[${hit.join(",")}]>${seed}`);
    }

    assert.equal(got.join(" "), expected, `${w}x${h}`);
  }
});

test("threshold takes its six operations and no name Object's prototype has", async () => {
  const { isThresholdOperation } = await import("../../../../packages/player/dist/bitmap/ops.js");
  for (const op of ["<", "<=", ">", ">=", "==", "!="]) {
    assert.ok(isThresholdOperation(op), op);
  }

  for (const op of ["constructor", "toString", "hasOwnProperty", "__proto__", "=", "equals"]) {
    assert.ok(!isThresholdOperation(op), op);
  }
});

test("pixelDissolve takes a count past every pixel as Flash does, in a bounded number of steps", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // The seed Flash returns and the pixels it fills under adl, by count, from seeds 0 and 5.
  const runs: [number, number, number, number, number, number][] = [
    [4, 4, 0, 14, 1, 15],
    [4, 4, 0, 16, 6, 16],
    [4, 4, 0, 100, 9, 16],
    [4, 4, 0, 2147483647, 7, 16],
    [4, 4, 5, 15, 5, 16],
    [4, 4, 5, 100, 12, 16],
    [4, 4, 5, 2147483647, 4, 16],
    [3, 5, 0, 16, 22, 15],
    [3, 5, 0, 2147483647, 5, 15],
    [3, 5, 5, 17, 7, 15],
    [3, 5, 5, 2147483647, 22, 15],
  ];
  for (const [w, h, seed, count, next, filled] of runs) {
    const store = new BitmapStore(w, h, false, 0);
    const started = performance.now();
    const got = pixelDissolve(
      store,
      store,
      { x: 0, y: 0, width: w, height: h },
      0,
      0,
      seed,
      count,
      0xffff0000,
    );
    // Bounded, it takes well under a millisecond; unbounded, 2^31 steps take seconds.
    // The margin is for a busy runner, not for the loop.
    assert.ok(performance.now() - started < 1000, "bounded");
    assert.equal(got, next, `${w}x${h} seed ${seed} count ${count}`);
    assert.equal(store.pixels.filter((p) => p === 0xffff0000).length, filled);
  }
});

test("pixelDissolve steps a seed past its states down, and gives back one it does not use", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // adl, from AS3 and AVM1 alike (the dissolve-noise case): a 5 by 5 source into a 5 by 5
  // destination at (1, 1), by rect, seed, and counts 0, 1, 2, 3 and 40.
  const runs: [number, number, number, number[]][] = [
    [2, 2, 0, [3, 2, 1, 3, 2]],
    [2, 2, 4, [4, 1, 3, 2, 1]],
    [2, 2, 7, [7, 0, 0, 0, 0]],
    [2, 2, 100, [100, 1, 3, 2, 1]],
    [2, 2, -1, [-1, 2, 1, 3, 2]],
    [3, 3, 100, [100, 0, 0, 0, 0]],
    [3, 3, -2, [-2, 4, 2, 1, 8]],
    [2, 1, 10, [10, 10, 10, 10, 10]],
  ];
  for (const [w, h, seed, answers] of runs) {
    const got = [0, 1, 2, 3, 40].map((count) =>
      pixelDissolve(
        new BitmapStore(5, 5, true, 0xaabbccdd),
        new BitmapStore(5, 5, true, 0x12345678),
        { x: 0, y: 0, width: w, height: h },
        1,
        1,
        seed,
        count,
        0,
      ),
    );
    assert.deepEqual(got, answers, `${w}x${h} seed ${seed}`);
  }

  // A count of 0 writes the origin, and tells what shows the store.
  const store = new BitmapStore(3, 3, true, 0);
  const version = store.version;
  pixelDissolve(
    store,
    new BitmapStore(3, 3, true, 0xff00ff00),
    { x: 0, y: 0, width: 2, height: 2 },
    0,
    0,
    5,
    0,
    0,
  );
  assert.equal(store.pixels[0], 0xff00ff00);
  assert.notEqual(store.version, version);
});

test("perlinNoise drops a base's sign and stitches each frequency by its own side", async () => {
  const { perlinNoise } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // adl, from AS3 and AVM1 alike (the dissolve-noise case): 6 by 6, two octaves moved by
  // (1, 2) and (-3, 0.5), seed 100, every channel, the pixels at (0, 0), (1, 0) and (4, 5).
  const runs: [number, number, boolean, number[]][] = [
    [3, 5, false, [0x3ba8ff6c, 0x787d6e24, 0x5ab8b84a]],
    [-3, 5, false, [0x3ba8ff6c, 0x787d6e24, 0x5ab8b84a]],
    [3, -5, true, [0x27ffe5ff, 0x38e44d40, 0x11ffffff]],
    [-2.5, -4, true, [0x2cffffff, 0x76ee3f52, 0x1c76ffd1]],
    [-1, 3, true, [0x60ffffaf, 0x6f49e36e, 0x1fffffff]],
    [-2.5, -4, false, [0x64c2ad57, 0x8fa6a937, 0x2eff43ac]],
    [-1, 3, false, [0x60ffffaf, 0x6f49e36e, 0x4078ffdb]],
  ];
  for (const [x, y, stitch, pixels] of runs) {
    const store = new BitmapStore(6, 6, true, 0);
    perlinNoise(
      store,
      [x, y],
      [
        [1, 2],
        [-3, 0.5],
      ],
      100,
      stitch,
      false,
      15,
      false,
    );
    assert.deepEqual(
      [store.getPixel32(0, 0), store.getPixel32(1, 0), store.getPixel32(4, 5)],
      pixels,
      `${x}, ${y} ${stitch}`,
    );
  }
});

test("a draw at a whole pixel, unscaled, composites as the general path does", () => {
  let seed = 3;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed;
  };
  const filled = (width: number, height: number, transparent: boolean) => {
    const store = new BitmapStore(width, height, transparent, 0);
    for (let i = 0; i < store.pixels.length; i++) {
      store.pixels[i] = store.premultiplied(random() | (i % 3 === 0 ? 0 : 0x40000000));
    }

    return store;
  };
  const source = filled(7, 5, true);
  const ct = { rMul: 0.5, gMul: 1, bMul: 1.5, aMul: 0.75, rAdd: 10, gAdd: -20, bAdd: 0, aAdd: 5 };
  for (const transparent of [true, false]) {
    for (const mode of ["normal", "multiply", "difference", "invert"]) {
      for (const colors of [null, ct]) {
        const clip = { x: 1, y: 0, width: 8, height: 6 };
        const fast = filled(10, 8, transparent);
        const general = fast.clone();
        // A skew too small to move any sample keeps the general path.
        drawBitmap(
          fast,
          source,
          { a: 1, b: 0, c: 0, d: 1, tx: 3, ty: 2 },
          colors,
          mode,
          clip,
          false,
        );
        drawBitmap(
          general,
          source,
          { a: 1, b: 0, c: 1e-12, d: 1, tx: 3, ty: 2 },
          colors,
          mode,
          clip,
          false,
        );
        assert.deepEqual(fast.pixels, general.pixels, `${mode} ${transparent} ${!!colors}`);
      }
    }
  }
});

test("a store written on the GPU is read back once, when its pixels are next read", () => {
  const store = new BitmapStore(2, 1, true, 0);
  let reads = 0;
  let destroyed = false;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return Uint32Array.of(0xff102030, 0x80402010);
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {
      destroyed = true;
    },
  };
  store.copies.add(copy);
  const seen: boolean[] = [];
  const view = { pixelsChanged: (disposed: boolean) => seen.push(disposed) };
  store.views.add(new WeakRef(view));

  const version = store.version;
  store.drawnOnGpu(copy);
  // The change is told and counted at once; nothing comes back yet.
  assert.deepEqual([store.newerOnGpu, store.version, reads, seen], [true, version + 1, 0, [false]]);

  assert.equal(store.getPixel32(0, 0).toString(16), "ff102030");
  assert.equal(store.getPixel32(1, 0).toString(16), "807f4020");
  assert.deepEqual([store.newerOnGpu, reads], [false, 1]);

  store.dispose();
  assert.equal(destroyed, true);
  assert.equal(store.gpu, null);
  assert.deepEqual(seen, [false, true]);
});

test("moves and fills of a store newer on the GPU stay there; the rest bring it back once", () => {
  const store = new BitmapStore(4, 4, true, 0);
  const done: string[] = [];
  let reads = 0;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return new Uint32Array(16).fill(0xff0000ff);
    },
    copy: (
      source: BitmapStore,
      r: { x: number; y: number; width: number; height: number },
      dx: number,
      dy: number,
    ) => {
      done.push(
        `copy ${source === store ? "self" : "other"} ${r.x},${r.y} ${r.width}x${r.height} to ${dx},${dy}`,
      );
      return true;
    },
    fill: (r: { x: number; y: number; width: number; height: number }, pixel: number) => {
      done.push(`fill ${r.x},${r.y} ${r.width}x${r.height} ${pixel.toString(16)}`);
      return true;
    },
    destroy: () => {},
  };
  const opaque = new BitmapStore(2, 2, false, 0x00ff00);
  const faint = new BitmapStore(2, 2, true, 0x8000ff00);
  store.copies.add(copy);
  store.drawnOnGpu(copy);

  // A draw then a scroll a frame, as a trail does: nothing comes back.
  for (let frame = 0; frame < 3; frame++) {
    store.drawnOnGpu(copy);
    scroll(store, 0, -1);
  }

  scroll(store, 9, 0);
  scroll(store, 0, 0);
  // A scroll by nothing keeps the copy current: else the next move on it, finding its
  // texture behind, would read the store back and leave the CPU's pixels behind the GPU's.
  assert.equal(copy.version, store.version);
  store.fillRect({ x: -1, y: 1, width: 3, height: 9 }, 0x80ff0000);
  store.copyPixels(store, { x: 0, y: 0, width: 2, height: 2 }, 1, 0, false);
  store.copyPixels(opaque, { x: 0, y: 0, width: 2, height: 2 }, 3, 3, true);
  assert.deepEqual(done, [
    "copy self 0,1 4x3 to 0,0",
    "copy self 0,1 4x3 to 0,0",
    "copy self 0,1 4x3 to 0,0",
    "fill 0,1 2x3 80800000",
    "copy self 0,0 2x2 to 1,0",
    "copy other 0,0 1x1 to 3,3",
  ]);
  assert.deepEqual([reads, store.newerOnGpu, copy.version], [0, true, store.version]);

  // Moved down and left in place, Flash's order smears: the pixels come back, once.
  store.copyPixels(store, { x: 1, y: 0, width: 2, height: 2 }, 0, 1, false);
  assert.deepEqual([reads, store.newerOnGpu, done.length], [1, false, 6]);

  // Merged over a transparent store, the arithmetic is Flash's, on the CPU.
  store.drawnOnGpu(copy);
  store.copyPixels(faint, { x: 0, y: 0, width: 2, height: 2 }, 0, 0, true);
  assert.deepEqual([reads, store.newerOnGpu, done.length], [2, false, 6]);
  assert.equal(store.getPixel32(3, 3).toString(16), "ff0000ff");
});

test("a copy in place moved right and down by no more than its rect leaves what lay past the edge empty", () => {
  const store = new BitmapStore(16, 16, false, 0);
  const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  // The rect, the point, and the gaps: none where it moves left or up, or further than its size.
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 3, 4), [rect(3, 4, 3, 4)]);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 5, 6), [rect(5, 6, 3, 4)]);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 6, 3), []);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 2, 0), []);
  assert.deepEqual(store.copyGaps(rect(2, -3, 4, 8), 6, 5), [rect(6, 5, 4, 3)]);
  assert.deepEqual(store.copyGaps(rect(-3, -3, 8, 8), 0, 0), [rect(0, 0, 3, 8), rect(3, 0, 5, 3)]);
  assert.deepEqual(store.copyGaps(rect(-2, -1, 4, 3), 3, 4), []);
  assert.deepEqual(store.copyGaps(rect(2, 3, 5, 4), 3, 4), []);

  // Filled opaque black, the copy itself clipped and moved as any other.
  for (let x = 0; x < 16; x++) {
    store.setPixel32(x, 2, 0xff000000 | x);
  }

  store.copyPixels(store, rect(-3, 2, 8, 1), 3, 4, false);
  const row = Array.from({ length: 12 }, (_, x) => store.getPixel32(x, 4).toString(16));
  assert.deepEqual(row.slice(3), [
    "ff000000",
    "ff000000",
    "ff000000",
    "ff000000",
    "ff000001",
    "ff000002",
    "ff000003",
    "ff000004",
    "ff000000",
  ]);

  // From another bitmap, the rect is clipped and the point moved with it.
  const other = new BitmapStore(16, 16, true, 0x80ffffff);
  const into = new BitmapStore(16, 16, true, 0);
  into.copyPixels(other, rect(-3, 2, 8, 1), 3, 4, false);
  assert.deepEqual(
    Array.from({ length: 12 }, (_, x) => into.getPixel32(x, 4) >>> 24),
    [0, 0, 0, 0, 0, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0],
  );

  // A rect wholly left of the bitmap copies nothing, but its gap is still a change shown.
  store.setPixel32(0, 1, 0xff123456);
  const version = store.version;
  store.copyPixels(store, rect(-5, 1, 3, 2), -2, 1, false);
  assert.equal(store.getPixel32(0, 1), 0xff000000);
  assert.notEqual(store.version, version);
});

test("a gap of a copy in place on the GPU is filled there, after the copy", () => {
  for (const transparent of [false, true]) {
    const store = new BitmapStore(8, 8, transparent, 0xff102030);
    const done: string[] = [];
    const copy = {
      version: -1,
      read: () => new Uint32Array(64),
      copy: (
        _: BitmapStore,
        r: { x: number; y: number; width: number; height: number },
        dx: number,
        dy: number,
      ) => {
        done.push(`copy ${r.x},${r.y} ${r.width}x${r.height} to ${dx},${dy}`);
        return true;
      },
      fill: (r: { x: number; y: number; width: number; height: number }, pixel: number) => {
        done.push(`fill ${r.x},${r.y} ${r.width}x${r.height} ${pixel.toString(16)}`);
        return true;
      },
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    store.copyPixels(store, { x: -2, y: 1, width: 5, height: 3 }, 1, 2, false);
    assert.deepEqual(done, [
      "copy 0,1 3x3 to 3,2",
      `fill 1,2 2x3 ${transparent ? "0" : "ff000000"}`,
    ]);
    assert.equal(store.newerOnGpu, true);
  }
});

test("merge in place reads each pixel as the ones before it left it", () => {
  const store = new BitmapStore(4, 1, false, 0);
  for (let x = 0; x < 4; x++) {
    store.setPixel32(x, 0, 0xff000000 | x);
  }

  merge(store, store, { x: 0, y: 0, width: 3, height: 1 }, 1, 0, [256, 256, 256, 256]);
  assert.deepEqual(
    Array.from({ length: 4 }, (_, x) => store.getPixel32(x, 0) & 0xff),
    [0, 0, 0, 0],
  );
});

test("a draw that covers no pixel leaves a store the GPU drew last where it is", () => {
  const store = new BitmapStore(8, 8, true, 0);
  let reads = 0;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return new Uint32Array(64);
    },
    copy: () => true,
    fill: () => true,
    destroy: () => {},
  };
  store.copies.add(copy);
  store.drawnOnGpu(copy);

  // A pixel's tenth, short of every sample of the pixel it lies in, and a clear pixel at a
  // whole one: neither puts a pixel, so neither counts as a change.
  const version = store.version;
  const source = new BitmapStore(1, 1, true, 0xffffffff);
  const tenth = { a: 0.1, b: 0, c: 0, d: 0.1, tx: 2, ty: 2 };
  drawBitmap(store, source, tenth, null, "normal", null, false);
  const clear = new BitmapStore(1, 1, true, 0);
  drawBitmap(store, clear, { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 2 }, null, "normal", null, false);
  assert.equal(reads, 0);
  assert.equal(store.version, version);

  drawBitmap(store, source, { a: 2, b: 0, c: 0, d: 2, tx: 2, ty: 2 }, null, "normal", null, false);
  assert.equal(reads, 1);
});

test("alpha coverage of 64 projected bitmaps matches AIR at every pixel", () => {
  // A white source over clear exposes the coverage of the projected
  // outline. adl ran the same 64 matrices and source sizes at high quality.
  const hash = createHash("sha256");
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const matrices = [
    { a: 1, b: 0, c: 0, d: 1, tx: 3.25, ty: 2.75 },
    { a: -2, b: 0, c: 0, d: 0.5, tx: 30.125, ty: 1.5 },
    { a: 0, b: 1.5, c: -1.5, d: 0, tx: 28, ty: 0.25 },
    { a: 2e-6, b: 1, c: -1, d: 0, tx: 20, ty: 3 },
  ];
  for (let i = 0; i < 60; i++) {
    const turn = random() * 7;
    const scale = 0.3 + random() * 3;
    matrices.push({
      a: Math.cos(turn) * scale * (random() < 0.3 ? -1 : 1),
      b: Math.sin(turn) * scale,
      c: -Math.sin(turn) * scale,
      d: Math.cos(turn) * scale,
      tx: random() * 40,
      ty: random() * 40,
    });
  }

  for (const m of matrices) {
    const source = new BitmapStore(
      7 + Math.floor(random() * 9),
      5 + Math.floor(random() * 9),
      true,
      0xffffffff,
    );
    const store = new BitmapStore(48, 48, true, 0);
    drawBitmap(store, source, m, null, "normal", null, false, true);

    const expected = new BitmapStore(48, 48, true, 0);
    referenceDraw(expected, source, m, null, "normal", null, false, true);
    assert.deepEqual(store.pixels, expected.pixels, JSON.stringify(m));
    hash.update(Uint8Array.from(store.pixels, (p) => p >>> 24));
  }

  assert.equal(
    hash.digest("hex"),
    "2d97f2d58d8b3ced180e07732050b70ac710da144f23a828d65d5fd29312dd6b",
  );
});

test("draw rounds blend channels as AIR does for two translucent colours and exact high ties", () => {
  // Read the stored bytes in adl by copying them to an opaque bitmap
  // with threshold and copySource. The last two pairs are exact ties.
  const source = storeOf(3, 1, true, [0x361a3333, 0xffff0000, 0xffffffff]);
  const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const targets: Record<string, number[]> = {
    multiply: [0x81103878, 0xff330000, 0xffffffff],
    screen: [0x811a477b, 0xffffbb11, 0xffffffff],
    lighten: [0x811a4679, 0xffffbb11, 0xffffffff],
    darken: [0x81103879, 0xff330000, 0xffffffff],
    difference: [0x811a4166, 0xffccbb11, 0xff000000],
    invert: [0x81364469, 0xffcc44ee, 0xff000000],
    overlay: [0x81103d7a, 0xff667600, 0xfffefefe],
    hardlight: [0x8110467a, 0xfffe0000, 0xfffefefe],
  };
  for (const [mode, expected] of Object.entries(targets)) {
    const dest = storeOf(3, 1, true, [0x6000195a, 0xff33bb11, 0xffffffff]);
    drawBitmap(dest, source, matrix, null, mode, null, false);
    assert.deepEqual([...dest.pixels], expected, mode);
  }
});

test("a draw by rows puts what a draw a pixel at a time puts, into itself and at whole pixels too", () => {
  let seed = 11;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const below = (n: number) => Math.floor(random() * n);
  const pixel = () => {
    const a = random() < 0.4 ? 255 : random() < 0.3 ? 0 : below(256);
    const c = () => Math.round((below(256) * a) / 255);
    return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
  };
  const modes = [
    "normal",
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
  ];

  for (let i = 0; i < 400; i++) {
    const width = 1 + below(14);
    const height = 1 + below(12);
    const transparent = random() < 0.7;
    const pixels = Array.from({ length: width * height }, () => {
      const p = pixel();
      return transparent ? p : (p | 0xff000000) >>> 0;
    });
    // Into itself, a row at a time or in scan order; at a whole pixel; or anywhere.
    const kind = i % 4;
    const turn = random() * 7;
    const scale = 0.4 + random() * 2;
    const m: Affine =
      kind === 2
        ? { a: 1, b: 0, c: 0, d: 1, tx: below(9) - 4, ty: below(9) - 4 }
        : {
            a: Math.cos(turn) * scale,
            b: Math.sin(turn) * scale,
            c: -Math.sin(turn) * scale,
            d: Math.cos(turn) * scale,
            tx: random() * 12 - 4,
            ty: random() * 12 - 4,
          };
    const ct =
      random() < 0.5
        ? null
        : {
            rMul: random() * 2,
            gMul: 1,
            bMul: random(),
            aMul: random() * 1.2,
            rAdd: below(80) - 40,
            gAdd: 0,
            bAdd: 10,
            aAdd: below(120) - 80,
          };
    const mode = modes[below(modes.length)];
    const smooth = random() < 0.5;
    const rows = kind === 0;
    const self = kind < 2;
    const sourcePixels = Array.from({ length: 36 }, pixel);

    const drawn = storeOf(width, height, transparent, pixels);
    const expected = storeOf(width, height, transparent, pixels);
    const from = self ? drawn : storeOf(6, 6, true, sourcePixels);
    drawBitmap(drawn, from, m, ct, mode, null, smooth, rows);
    const reference = self ? expected : storeOf(6, 6, true, sourcePixels);
    referenceDraw(expected, reference, m, ct, mode, null, smooth, rows);
    const label = JSON.stringify({ i, m, ct, mode, smooth, rows, self });
    assert.deepEqual(drawn.pixels, expected.pixels, label);
  }
});

test("copyPixels through the tile's own alpha agrees with a separate identical mask", () => {
  const tile = new BitmapStore(16, 16, true, 0);
  for (let i = 0; i < 256; i++) {
    tile.setPixel32(i % 16, i >> 4, (i << 24) | 0xc07b53);
  }
  const whole = { x: 0, y: 0, width: 16, height: 16 };
  const version = tile.version;
  const shared = tile.clone();
  const expectedShared = tile.clone();
  expectedShared.copyPixels(tile, whole, 0, 0, true, tile.clone());
  shared.copyPixels(tile, whole, 0, 0, true, tile);
  assert.deepEqual(shared.readable, expectedShared.readable);
  assert.equal(tile.version, version);
  assert.equal(tile.getPixel32(0, 8) >>> 24, 128);

  for (const transparent of [true, false]) {
    for (const [dx, dy, ax, ay] of [
      [2, 1, 0, 0],
      [-1, 2, 0, 0],
      [1, 1, 1, -2],
    ]) {
      const actual = new BitmapStore(19, 18, transparent, 0x918baa03);
      const expected = actual.clone();
      expected.copyPixels(tile, whole, dx, dy, true, tile.clone(), ax, ay);
      actual.copyPixels(tile, whole, dx, dy, true, tile, ax, ay);
      assert.deepEqual(actual.readable, expected.readable);
      assert.equal(actual.version, expected.version);
    }
  }
});

test("copyPixels reads a shared mask before each row and sees earlier writes to it", () => {
  // adl, moving right and left across the mask, then down and across it.
  const cases: [number, number, number, number, number, number, number, number, number[]][] = [
    [2, 0, 1, 0, 0, 0, 3, 1, [1, 3, 7]],
    [0, 0, 1, 0, 2, 0, 3, 1, [1, 3, 7]],
    [0, 0, 0, 1, 0, 0, 1, 3, [0, 0, 0]],
    // Only the mask overlaps the destination, above it or below it.
    [0, 0, 1, 1, 1, 0, 1, 2, [0, 0]],
    [0, 0, 1, 1, 1, 2, 1, 2, [5, 55]],
    [0, 0, 0, 2, 0, 1, 1, 2, [2, 0]],
    [0, 0, 1, 1, 0, 0, 3, 3, [0, 1, 4, 19, 0, 0, 66, 10, 0]],
    [0, 0, 1, 1, 2, 1, 3, 3, [3, 9, 15, 42, 53, 65, 108, 125, 143]],
    [1, 0, 0, 1, 1, 0, 3, 3, [1, 4, 8, 0, 0, 43, 0, 7, 107]],
  ];
  for (const [x, y, dx, dy, ax, ay, width, height, expected] of cases) {
    const b = new BitmapStore(5, 4, true, 0);
    for (let i = 0; i < 20; i++) {
      b.setPixel32(i % 5, Math.floor(i / 5), (10 + i * 12) << 24);
    }

    b.copyPixels(b, { x, y, width, height }, dx, dy, false, b, ax, ay);
    assert.deepEqual(
      b.getVector({ x: dx, y: dy, width, height }).map((p) => p >>> 24),
      expected,
    );
  }
});

test("a shared mask sees the rows written so far and the source keeps its original pixels", () => {
  for (const dy of [1, 5, 257, 315, 500]) {
    const width = 257;
    const height = 524;
    const b = new BitmapStore(width, height + dy, true, 0);
    const p = b.pixels;
    for (let i = 0; i < p.length; i++) {
      p[i] = (120 + (i % 135)) << 24;
    }

    const initial = p.slice();
    const expected = p.slice();
    for (let i = 0; i < height * width; i++) {
      const alpha = ((initial[i] >>> 24) * (expected[i] >>> 24)) >> 8;
      expected[i + dy * width] = alpha << 24;
    }

    b.copyPixels(b, { x: 0, y: 0, width, height }, 0, dy, false, b, 0, 0);
    assert.ok(
      p.every((value, i) => value === expected[i]),
      String(dy),
    );
  }
});

test("copyPixels between opaque bitmaps preserves stored alpha unless a mask selects blending", () => {
  for (const [w, h] of [
    [1, 1],
    [65, 65],
  ]) {
    const rect = { x: 0, y: 0, width: w, height: h };
    const opaque = new BitmapStore(w, h, false, 0);
    const clear = new BitmapStore(w, h, true, 0);
    threshold(opaque, clear, rect, 0, 0, "==", 0, 0x80123456, 0, false);
    const mask = new BitmapStore(w, h, true, 0x80000000);
    for (const merge of [false, true]) {
      const dst = new BitmapStore(w, h, false, 0);
      dst.copyPixels(opaque, rect, 0, 0, merge);
      assert.ok(dst.pixels.every((p) => p === 0x80091a2b));
      assert.ok(dst.drawable.every((p) => p === 0xff091a2b));
      const clone = dst.clone();
      assert.equal(clone.getPixel32(0, 0), 0x80091a2b);
      assert.equal(clone.drawable[0], 0xff091a2b);
      const tiny = new BitmapStore(1, 1, false, 0);
      threshold(tiny, clear, rect, 0, 0, "==", 0, 0, 0, false);
      dst.fillRect(rect, 0);
      dst.copyPixels(clone, rect, 0, 0, merge, tiny, 1, 1);
      assert.ok(dst.pixels.every((p) => p === 0x80091a2b));
      threshold(dst, clear, rect, 0, 0, "==", 0, 0x7fabcdef, 0, false);
      dst.copyPixels(opaque, rect, 0, 0, merge, mask);
      assert.ok(dst.pixels.every((p) => p === 0xbe2e4050));
      const src = new BitmapStore(w, h, true, 0x80123456);
      threshold(dst, clear, rect, 0, 0, "==", 0, 0x7fabcdef, 0, false);
      dst.copyPixels(src, rect, 0, 0, merge);
      assert.ok(dst.pixels.every((p) => p === 0xbf334d66));
    }
  }
});

test("copyPixels with an all-opaque mask gives the same visible pixels as without one", () => {
  // An opaque mask scales nothing. Compare the masked and plain copies
  // in the short loops, the native paths and Flash's in-place order.
  let seed = 3;
  const next = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed >>> 8;
  };
  const fill = (store: InstanceType<typeof BitmapStore>, holdsAlpha = false) => {
    const pixels = store.pixels;
    for (let i = 0; i < pixels.length; i++) {
      // Clear, solid and between, about a third each.
      const kind = next() % 3;
      const a = kind === 0 ? 0 : kind === 1 ? 255 : 1 + (next() % 254);
      const argb = ((a << 24) | (next() & 0xffffff)) >>> 0;
      pixels[i] = store.transparent || holdsAlpha ? premultiply(argb) : argb | 0xff000000;
    }

    store.holdsAlpha = holdsAlpha;
    store.changed();
  };
  const full = new BitmapStore(80, 80, true, 0xff000000);
  const moves = [-3, 0, 2];
  // Small copies stay in JS; large ones blend in the native module.
  for (const [w, h] of [
    [8, 5],
    [64, 40],
  ]) {
    for (const into of ["transparent", "opaque", "holds alpha"]) {
      for (const source of ["transparent", "opaque", "holds alpha", "self"]) {
        for (const mergeAlpha of [false, true]) {
          for (const dx of moves) {
            for (const dy of moves) {
              const make = () => {
                seed = 11;
                const dest = new BitmapStore(w + 4, h + 4, into === "transparent", 0);
                fill(dest, into === "holds alpha");
                const from =
                  source === "self"
                    ? dest
                    : new BitmapStore(w + 2, h + 2, source === "transparent", 0);
                if (from !== dest) {
                  fill(from, source === "holds alpha");
                }

                return { dest, from };
              };
              const rect = { x: 1, y: 1, width: w, height: h };
              const fast = make();
              fast.dest.copyPixels(fast.from, rect, 1 + dx, 2 + dy, mergeAlpha);
              const general = make();
              general.dest.copyPixels(general.from, rect, 1 + dx, 2 + dy, mergeAlpha, full, 0, 0);
              // Only an unmasked copy between opaque stores carries
              // the source's lowered alpha. Both draw that pixel opaque.
              const raw = fast.from.holdsAlpha && !fast.dest.transparent;
              assert.deepEqual(
                Array.from(raw ? fast.dest.drawable : fast.dest.pixels),
                Array.from(raw ? general.dest.drawable : general.dest.pixels),
                JSON.stringify({ w, h, into, source, mergeAlpha, dx, dy }),
              );
            }
          }
        }
      }
    }
  }
});

/** A 32-bit LCG's next numbers, as a function. */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

/** A store of `w` by `h` of random pixels, kept as `transparent` keeps them; some clear, some solid. */
function randomStore(next: () => number, w: number, h: number, transparent: boolean): BitmapStore {
  const store = new BitmapStore(w, h, transparent, 0);
  const pixels = store.pixels;
  for (let i = 0; i < pixels.length; i++) {
    const k = next() % 4;
    const a = k === 0 ? 0 : k === 1 ? 255 : next() >>> 24;
    pixels[i] = store.premultiplied(((a << 24) | (next() & 0xffffff)) >>> 0);
  }

  store.changed();
  return store;
}

test("a store of one colour makes its array only when it needs individual pixels", () => {
  for (const [transparent, fill, pixel] of [
    [true, 0x80402010, 0x80201008],
    [true, 0, 0],
    [true, 0x00ffffff, 0],
    [false, 0x12336699, 0xff336699],
    [false, 0, 0xff000000],
  ] as const) {
    const label = `${transparent} ${fill.toString(16)}`;
    const fresh = () => new BitmapStore(3, 2, transparent, fill);
    const all = (p: number) => new Uint32Array(6).fill(p);

    // Read: the colour, premultiplied as made, opaque in an opaque store.
    let store = fresh();
    assert.equal(store.solidPixel, pixel, label);
    const value = transparent ? unmultiply(pixel) : pixel;
    assert.equal(store.getPixel32(2, 1), value, label);
    assert.equal(store.getPixel(0, 0), value & 0xffffff, label);
    assert.equal(store.solidPixel, pixel, label);
    assert.equal(store.lastRead, store.version, label);
    assert.deepEqual(store.pixels, all(pixel), label);
    assert.equal(store.solidPixel, null, label);

    // Written.
    store = fresh();
    store.setPixel32(1, 1, 0xff010203);
    const written = all(pixel);
    written[4] = 0xff010203;
    assert.deepEqual([store.solidPixel, store.pixels], [null, written], label);

    // Cloned, the copy is of the colour too, and neither makes pixels.
    store = fresh();
    const twin = store.clone();
    assert.deepEqual([store.solidPixel, twin.solidPixel], [pixel, pixel], label);
    assert.deepEqual(twin.pixels, all(pixel), label);
    assert.equal(store.solidPixel, pixel, label);
    store.setPixel32(0, 0, 0xff00ff00);
    assert.deepEqual(twin.pixels, all(pixel), "a clone of its own");
    const copied = store.clone();
    assert.deepEqual(copied.pixels, store.pixels, label);
    copied.setPixel32(0, 0, 0xff0000ff);
    assert.equal(store.getPixel32(0, 0), 0xff00ff00, "a copy's pixels of their own");

    // Copied from and into.
    store = fresh();
    const other = new BitmapStore(3, 2, true, 0xff808080);
    other.copyPixels(store, { x: 0, y: 0, width: 2, height: 2 }, 1, 0, false);
    const expected = all(0xff808080);
    for (const p of [1, 2, 4, 5]) {
      expected[p] = pixel;
    }

    assert.deepEqual(other.pixels, expected, label);
    store = fresh();
    store.copyPixels(
      randomStore(lcg(3), 2, 2, true),
      { x: 0, y: 0, width: 2, height: 2 },
      0,
      0,
      false,
    );
    assert.equal(store.solidPixel, null, label);
    assert.equal(store.pixels[2], pixel, "the pixels the copy left");

    // Disposed: no pixels at all.
    store = fresh();
    store.dispose();
    assert.deepEqual([store.solidPixel, store.pixels.length], [null, 0], label);

    // Drawn into on the GPU and read back: the GPU's pixels, never the colour's.
    store = fresh();
    const gpu = Uint32Array.of(1, 2, 3, 4, 5, 0xff000006);
    const copy = {
      version: -1,
      read: () => gpu.slice(),
      copy: () => false,
      fill: () => false,
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    // Its pixels unmade still, but no longer one colour to a renderer that has no texture of it.
    assert.equal(store.solidPixel, null, "the GPU's drawing, not the fill");
    const clone = store.clone();
    assert.deepEqual([clone.solidPixel, clone.pixels], [null, gpu], label);
    assert.deepEqual([store.solidPixel, store.pixels], [null, gpu], label);
  }
});

test("clones share private pixels only until a write or the first public view", () => {
  const box = { x: 0, y: 0, width: 3, height: 2 };
  const words = [1, 2, 3, 4, 5, 6].map((n) => 0xff000000 + n);
  // A public getter would itself detach the clone.
  const backing = (b: BitmapStore) => Reflect.get(b, "cpu") as Uint32Array;
  for (const original of [false, true]) {
    for (const view of ["readable", "texels", "pixels"] as const) {
      const first = new BitmapStore(3, 2, true, 0);
      first.setVector(box, words);
      const second = first.clone();
      const last = second.clone();
      const a = original ? first : second;
      const b = original ? second : first;
      const initial = backing(first);
      assert.equal(a.getPixel32(1, 0), words[1]);
      assert.deepEqual(b.getVector(box), words);
      assert.equal(backing(second), initial);
      assert.equal(backing(last), initial);

      const held = a[view].subarray(1, 3);
      assert.notEqual(backing(a), initial);
      const next = a.clone();
      a.setPixel32(1, 0, 0xff654321);
      assert.equal(held[0], 0xff654321);
      a.fillRect(box, 0xffabcdef);
      assert.deepEqual(held, Uint32Array.of(0xffabcdef, 0xffabcdef));
      held[1] = 0xff002244;
      assert.deepEqual(next.getVector(box), words);

      b.setPixel32(0, 0, 0xff223344);
      assert.notEqual(backing(b), initial);
      assert.equal(backing(last), initial);
      assert.deepEqual(last.getVector(box), words);
      last.dispose();
      assert.equal(b.getPixel32(0, 0), 0xff223344);
      assert.equal(a.getPixel32(2, 0), 0xff002244);
    }
  }
});

test("a write to a clone retains neither another clone's pixels nor an input view", () => {
  const box = { x: 0, y: 0, width: 2, height: 2 };
  const first = new BitmapStore(2, 2, false, 0);
  first.setWords(box, Uint8Array.of(255, 1, 2, 3, 255, 4, 5, 6), 0, 2, false);
  const a = first.clone();
  const b = a.clone();
  first.fillRect(box, 0xff765432);
  a.setWords(box, Uint8Array.of(255, 9, 8, 7), 0, 1, false);
  const c = b.clone();
  b.setVector(box, [0xff040506, 0xff112233]);
  assert.equal(first.solidPixel, 0xff765432);
  assert.equal(a.getPixel32(0, 0), 0xff090807);
  assert.equal(b.getPixel32(0, 0), 0xff040506);
  assert.deepEqual(c.getVector(box), [0xff010203, 0xff040506, 0xff000000, 0xff000000]);

  const library = Uint32Array.of(0xff010203, 0xff040506, 0xff000000, 0xff000000);
  for (const assigned of [false, true]) {
    const source = new BitmapStore(2, 2, false, 0, assigned ? undefined : library);
    if (assigned) {
      source.pixels = library;
    }

    const clone = source.clone();
    const previous = library[0];
    library[0] = 0xff123456;
    assert.equal(clone.getPixel32(0, 0), previous);
    library[0] = previous;
    assert.equal(source.readable, library);
  }
});

test("a clone made from an input getter takes a snapshot between writes", () => {
  const store = new BitmapStore(3, 1, false, 0);
  const box = { x: 0, y: 0, width: 3, height: 1 };
  const snapshots: BitmapStore[] = [];
  store.setVector(box, {
    length: 3,
    0: 0xff102030,
    get 1() {
      snapshots.push(store.clone());
      store.fillRect(box, 0xffabcdef);
      return 0xff112233;
    },
    2: 0xff445566,
  });
  assert.deepEqual(snapshots[0].getVector(box), [0xff102030, 0xff000000, 0xff000000]);
  assert.deepEqual(store.getVector(box), [0xffabcdef, 0xff112233, 0xff445566]);

  assert.throws(
    () =>
      store.setVector(box, {
        length: 1,
        get 0(): number {
          throw Error("value");
        },
      }),
    /value/,
  );
  store.fillRect(box, 0xff444444);
  assert.equal(store.solidPixel, 0xff444444);
});

test("a GPU fill detaches from a clone before it publishes a view", () => {
  const box = { x: 0, y: 0, width: 3, height: 2 };
  for (const key of ["readable", "texels"] as const) {
    const source = new BitmapStore(3, 2, true, 0xff112233);
    source.setPixel32(1, 0, 0xff445566);
    const clone = source.clone();
    const copy = {
      version: -1,
      read: () => assert.fail("read back a full GPU fill"),
      copy: () => false,
      fill: () => true,
      destroy: () => {},
    };
    source.drawnOnGpu(copy);
    source.fillRect(box, 0xff123456);
    const view = source[key].subarray(0, 2);
    assert.deepEqual(view, Uint32Array.of(0xff123456, 0xff123456));
    source.fillRect(box, 0xffabcdef);
    assert.deepEqual(view, Uint32Array.of(0xffabcdef, 0xffabcdef));
    assert.equal(clone.getPixel32(1, 0), 0xff445566);
  }
});

test("only private buffers can be reused after disposal, always fully overwritten", () => {
  const size = 257;
  const backing = (b: BitmapStore) => Reflect.get(b, "cpu") as Uint32Array;
  const create = (color = 0) => {
    const b = new BitmapStore(size, size, true, color);
    b.setPixel32(2, 0, 0xffccbbaa);
    return b;
  };

  const a = create(0xff001122);
  const bytes = backing(a);
  a.dispose();
  const b = create();
  assert.equal(backing(b), bytes);
  assert.equal(b.getPixel32(0, 0), 0);
  assert.equal(b.getPixel32(256, 256), 0);
  b.dispose();
  const c = create(0xff654321);
  assert.equal(backing(c), bytes);
  assert.equal(c.getPixel32(256, 256), 0xff654321);
  const clone = c.clone();
  c.dispose();
  const d = create(0xff123456);
  assert.notEqual(backing(d), bytes);
  assert.equal(clone.getPixel32(256, 256), 0xff654321);

  for (const key of ["readable", "pixels", "texels"] as const) {
    const store = create(0xff123456);
    const held = store[key].subarray(53, 59);
    store.dispose();
    const next = create(0xffabcdef);
    assert.notEqual(backing(next).buffer, held.buffer);
    held.fill(0xff0000ff);
    assert.equal(next.getPixel32(53, 0), 0xffabcdef);
    next.dispose();
  }

  const outside = new Uint32Array(size * size);
  const store = create();
  store.pixels = outside;
  store.dispose();
  const next = create(0xff123456);
  assert.notEqual(backing(next), outside);
  assert.equal(outside[2], 0);
  const tooLarge = new BitmapStore(513, 512, true, 0);
  tooLarge.setPixel32(0, 0, 1);
  const large = backing(tooLarge);
  tooLarge.dispose();
  const other = new BitmapStore(513, 512, true, 0);
  other.setPixel32(0, 0, 0xff888888);
  assert.notEqual(backing(other), large);
});

test("dispose drops the opaque view even when a Bitmap still holds the store", () => {
  const b = new BitmapStore(2, 1, false, 0);
  b.pixels[0] = 0x40102030;
  b.holdsAlpha = true;
  const view = b.drawable;
  assert.equal(view[0], 0xff102030);
  assert.equal(Reflect.get(b, "opaqueCopy"), view);

  b.dispose();
  assert.equal(Reflect.get(b, "opaqueCopy"), null);
  assert.equal(view[0], 0xff102030);
});

test("disposal midway through setVector cannot recycle the array that write is using", () => {
  const b = new BitmapStore(3, 1, false, 0);
  const other = new BitmapStore(3, 1, false, 0);
  const area = { x: 0, y: 0, width: 3, height: 1 };
  b.setVector(area, {
    length: 3,
    0: 0xff101010,
    get 1() {
      b.dispose();
      other.setPixel32(1, 0, 0xff202020);
      return 0xff303030;
    },
    2: 0xff404040,
  });
  assert.deepEqual(other.getVector(area), [0xff000000, 0xff202020, 0xff000000]);
});

test("full fills reuse private pixels and update every view once the array is exposed", () => {
  const full = { x: 0, y: 0, width: 23, height: 17 };
  const partial = { x: 2, y: 1, width: 4, height: 4 };
  for (const transparent of [true, false]) {
    for (const key of ["readable", "pixels", "texels"] as const) {
      const store = new BitmapStore(23, 17, transparent, 0xffabbccd);
      for (const color of [0, 0x7f102030, 0xff0000ff, 0]) {
        store.setPixel(1, 0, 0x123456);
        store.setPixel32(2, 0, 0x80ffaaff);
        store.fillRect(partial, 0xffff0099);
        store.getPixel32(1, 0);
        store.fillRect(full, color);
        const pixel = store.premultiplied(color);
        assert.equal(store.solidPixel, pixel);
        assert.equal(store.getPixel32(2, 0), store.unmultiplied(pixel));
        store.setPixel32(1, 0, 0xff123456);
        assert.equal(store.getPixel32(2, 2), store.unmultiplied(pixel));
      }

      const view = store[key].subarray(1, 9);
      assert.equal(view[0], 0xff123456);
      store.fillRect(full, 0x80ff0000);
      assert.ok(view.every((p) => p === store.premultiplied(0x80ff0000)));
      const replacement = new Uint32Array(23 * 17);
      store.pixels = replacement;
      store.fillRect(full, 0xff123456);
      assert.ok(replacement.every((p) => p === 0xff123456));
    }
  }
});

test("a full fill detaches without restoring or overwriting shared pixels", () => {
  const full = { x: 0, y: 0, width: 3, height: 2 };
  for (const uploaded of [true, false]) {
    const original = new Uint32Array(6).fill(0xffabcdef);
    const store = new BitmapStore(3, 2, true, 0, original, () => assert.fail("restored"));
    assert.equal(store.readable, original);
    if (uploaded) {
      store.uploaded();
    }

    store.fillRect(full, 0xff101010);
    assert.equal(store.solidPixel, 0xff101010);
    assert.equal(store.releasedPixels, false);
    store.setPixel32(2, 1, 0xff111111);
    assert.deepEqual(store.pixels, new Uint32Array(6).fill(0xff101010).fill(0xff111111, 5));
    assert.deepEqual(original, new Uint32Array(6).fill(0xffabcdef));
  }
});

test("a deferred fill over private pixels yields to a newer GPU fill", () => {
  const full = { x: 0, y: 0, width: 3, height: 2 };
  const shared = new Uint32Array(6).fill(0xffabcdef);
  for (const pixels of [undefined, shared]) {
    const store = new BitmapStore(3, 2, true, 0, pixels);
    if (!pixels) {
      store.setPixel32(0, 0, 0xff888888);
      store.fillRect(full, 0xff999999);
      assert.equal(store.solidPixel, 0xff999999);
    }

    const copy = {
      version: -1,
      read: () => assert.fail("read back a full GPU fill"),
      copy: () => false,
      fill: () => true,
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    store.fillRect(full, 0xff123456);
    assert.equal(store.getPixel32(0, 0), 0xff123456);
    const view = store.lostOnGpu(copy);
    assert.deepEqual(view, new Uint32Array(6).fill(0xff123456));
    store.fillRect(full, 0xff333333);
    assert.deepEqual(view, new Uint32Array(6).fill(0xff333333));
    assert.deepEqual(shared, new Uint32Array(6).fill(0xffabcdef));
  }
});

test("full fills stay lazy across pixel reads and update an array already given out", () => {
  const full = { x: -1, y: -2, width: 4, height: 5 };
  for (const transparent of [true, false]) {
    const store = new BitmapStore(3, 2, transparent, 0xff123456);
    const partial = { x: 1, y: 1, width: 2, height: 1 };
    for (const color of [0, 0x80402010, 0x00ffffff, 0xff336699]) {
      const before = store.version;
      store.fillRect(full, color);
      const pixel = store.premultiplied(color);
      assert.equal(store.version, before + 1);
      assert.equal(store.getPixel32(2, 1), store.unmultiplied(pixel));
      assert.equal(store.getPixel32(3, 1), 0);
      assert.equal(store.lastRead, store.version);
      assert.equal(store.solidPixel, pixel);
      assert.equal(store.clone().solidPixel, pixel);
    }

    store.fillRect(partial, 0xffabcdef);
    const pixels = store.readable;
    assert.deepEqual(pixels, new Uint32Array(6).fill(0xff336699).fill(0xffabcdef, 4));
    store.fillRect(full, 0x80336699);
    assert.equal(store.solidPixel, null);
    assert.equal(store.readable, pixels);
    assert.deepEqual(pixels, new Uint32Array(6).fill(store.premultiplied(0x80336699)));
  }
});

test("a large store made of one colour makes its pixels as it is made", () => {
  const store = new BitmapStore(4097, 4096, true, 0x80ffffff);
  assert.equal(store.solidPixel, null);
  assert.equal(store.pixels[4097 * 4096 - 1], 0x80808080);
  assert.equal(new BitmapStore(4096, 4096, true, 0).solidPixel, 0);
});

/** Compare every stored pixel, including the ones within the bounds already found. */
function referenceBounds(store: BitmapStore, mask: number, color: number, find: boolean) {
  let x0 = store.width;
  let y0 = store.height;
  let x1 = -1;
  let y1 = -1;
  const m = !store.transparent ? (mask | 0xff000000) >>> 0 : mask;
  const target = premultiply(store.transparent ? color : (color | 0xff000000) >>> 0);
  for (let y = 0; y < store.height; y++) {
    for (let x = 0; x < store.width; x++) {
      const pixel = store.pixels[y * store.width + x];
      if (((pixel & m) >>> 0 === target) === find) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }

  return x1 <= 0 && y1 <= 0
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

test("colour bounds mask the stored pixel alone, as in adl", () => {
  const b = new BitmapStore(3, 2, true, 0x80e04020);
  const none = { x: 0, y: 0, width: 0, height: 0 };
  const full = { x: 0, y: 0, width: 3, height: 2 };
  assert.deepEqual(colorBounds(b, 0xffffffff, 0x80e04020, true), full);
  // A non-zero alpha in the target cannot match a mask that omits it.
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x80e04020, true), none);
  // The target premultiplies to zero. Only the clear pixel matches it.
  b.setPixel32(2, 1, 0);
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x00e04020, true), {
    x: 2,
    y: 1,
    width: 1,
    height: 1,
  });
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x00e04020, false), full);

  const opaque = new BitmapStore(3, 2, false, 0xffe04020);
  assert.deepEqual(colorBounds(opaque, 0x00ffffff, 0x80e04020, true), full);
  assert.deepEqual(colorBounds(opaque, 0x00ff0000, 0x00e04020, true), none);
  assert.deepEqual(colorBounds(opaque, 0x00ff0000, 0x00e00000, true), full);
});

test("colour bounds on a full fill leave its pixels deferred", () => {
  for (const [width, height] of [
    [1, 1],
    [1, 6],
    [7, 1],
    [9, 5],
  ] as const) {
    for (const transparent of [true, false]) {
      const store = new BitmapStore(width, height, transparent, 0);
      const full = { x: 0, y: 0, width, height };
      for (const color of [0, 0x80e04020, 0xff336699]) {
        store.fillRect(full, color);
        const pixel = store.premultiplied(color);
        const reference = store.clone();
        const version = store.version;
        for (const mask of [0, 0x00ffffff, 0xff000000, 0xffffffff]) {
          for (const find of [true, false]) {
            assert.deepEqual(
              colorBounds(store, mask, color, find),
              referenceBounds(reference, mask, color, find),
            );
            assert.equal(store.lastRead, version);
            assert.equal(store.solidPixel, pixel);
            assert.equal(store.version, version);
          }
        }
      }
    }
  }
});

test("colour bounds on a newer GPU copy ignore the deferred fill", () => {
  const store = new BitmapStore(3, 2, true, 0xffffffff);
  const copy = {
    version: -1,
    read: () => Uint32Array.of(0, 0, 0, 0, 0, 0xff000000),
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  };
  store.copies.add(copy);
  store.drawnOnGpu(copy);
  // The target has a bit outside the mask. No pixel can match it, even on the GPU.
  assert.deepEqual(colorBounds(store, 0x00ffffff, 0xff000000, true), {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  assert.equal(store.lastRead, store.version);
  assert.equal(store.newerOnGpu, true);

  assert.deepEqual(colorBounds(store, 0xff000000, 0, false), { x: 2, y: 1, width: 1, height: 1 });
  assert.equal(store.lastRead, store.version);
  assert.equal(store.newerOnGpu, false);
});

test("colour bounds on dense rows distinguish shared bits from a matching pixel", () => {
  const width = 37;
  const store = new BitmapStore(width, 7, true, 0);
  const pixels = store.pixels;
  const alpha = 0xff000000;
  const none = { x: 0, y: 0, width: 0, height: 0 };

  // Each alpha bit is set somewhere and clear somewhere, but no alpha is 0 or 255.
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = i % 2 ? 0x55000000 : 0xaa000000;
  }

  assert.deepEqual(colorBounds(store, alpha, 0, true), none);
  assert.deepEqual(colorBounds(store, alpha, alpha, true), none);

  const ink = 0xff330011;
  for (let i = 0; i < 8; i++) {
    pixels.fill(ink);
    pixels[width + 12 + i] = 0;
    pixels[2 * width + i] = 0;
    pixels[5 * width - 1 - i] = 0;
    pixels[5 * width + 12 + i] = 0;
    const bounds = { x: i, y: 1, width: width - 2 * i, height: 5 };
    assert.deepEqual(colorBounds(store, alpha, 0, true), bounds);
    assert.deepEqual(colorBounds(store, alpha, alpha, false), bounds);
    assert.deepEqual(colorBounds(store, 0xffffffff, ink, false), bounds);
    assert.deepEqual(colorBounds(store, 0x00ffffff, ink, false), {
      x: 0,
      y: 0,
      width,
      height: 7,
    });
  }
});

test("colour bounds include sparse hits in the margins of long rows", () => {
  for (const width of [15, 16, 17, 31, 32, 33, 65, 257]) {
    const store = new BitmapStore(width, 8, true, 0);
    const middle = width >> 1;
    for (const [x, y] of [
      [0, 0],
      [middle, 1],
      [middle + 1, 6],
      [width - 2, 4],
      [2, 3],
      [0, 4],
      [width - 1, 7],
    ] as const) {
      store.setPixel32(x, y, 0xff00ff00);
      for (const mask of [0xff000000, 0x00ff0000, 0x0000ff00, 0xffffffff]) {
        assert.deepEqual(
          colorBounds(store, mask, 0, false),
          referenceBounds(store, mask, 0, false),
        );
      }

      for (const [mask, color] of [
        [0xff000000, 0xff000000],
        [0xffffffff, 0xff00ff00],
        [0xffffffff, 0xff000000],
      ] as const) {
        assert.deepEqual(
          colorBounds(store, mask, color, true),
          referenceBounds(store, mask, color, true),
        );
      }

      if (x === 0 && y === 0) {
        store.setPixel32(0, 0, 0);
      }
    }
  }
});

test("colour bounds by any mask find the same extents as a full scan", () => {
  const next = lcg(21);
  for (let round = 0; round < 40; round++) {
    const transparent = round % 2 === 0;
    const store = randomStore(next, 1 + (next() % 9), 1 + (next() % 9), transparent);
    if (!transparent && round % 4 === 1) {
      store.pixels[next() % store.pixels.length] = 0x30101010;
      store.holdsAlpha = true;
    }

    // A pixel's own value, so that some masks find it.
    const some = unmultiply(store.pixels[next() % store.pixels.length]);
    for (const mask of [
      0xff000000, 0x80000000, 0x0f000000, 0xffffffff, 0x00ff0000, 0xff00ff00, 0x00ffffff, 0,
    ]) {
      for (const color of [0, some, 0xff000000, next()]) {
        for (const find of [true, false]) {
          assert.deepEqual(
            colorBounds(store, mask, color, find),
            referenceBounds(store, mask, color, find),
            JSON.stringify({ round, transparent, mask, color, find }),
          );
        }
      }
    }
  }
});

test("a texture's bytes read back are its pixels, aligned or not", () => {
  const next = lcg(5);
  const bytes = new Uint8Array(4 * 37 + 3);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = next() >>> 24;
  }

  for (const shift of [0, 1, 2, 3]) {
    const from = bytes.subarray(shift, shift + 4 * 37);
    const expected = Array.from(
      { length: 37 },
      (_, i) =>
        ((from[i * 4 + 3] << 24) |
          (from[i * 4] << 16) |
          (from[i * 4 + 1] << 8) |
          from[i * 4 + 2]) >>>
        0,
    );
    assert.deepEqual([...argbOf(from)], expected, `shifted ${shift}`);
    assert.deepEqual(
      [...argbOf(new Uint8ClampedArray(from.buffer, from.byteOffset, from.length))],
      expected,
    );
  }
});

test("words read into bytes at any offset are each pixel's value in the order given", () => {
  const next = lcg(9);
  for (const transparent of [true, false]) {
    for (const holdsAlpha of transparent ? [false] : [false, true]) {
      const store = randomStore(next, 13, 7, transparent);
      if (holdsAlpha) {
        // As erase leaves an opaque store: alpha below 255, read as it is.
        store.pixels[5] = 0x40102030;
        store.pixels[20] = 0;
        store.holdsAlpha = true;
        store.changed();
      }

      for (const rect of [
        { x: 0, y: 0, width: 13, height: 7 },
        { x: 2, y: 1, width: 9, height: 5 },
        { x: 12, y: 6, width: 1, height: 1 },
      ]) {
        for (const little of [true, false]) {
          for (let at = 0; at < 4; at++) {
            for (const shift of [0, 1, 3]) {
              const label = JSON.stringify({ transparent, holdsAlpha, rect, little, at, shift });
              const count = rect.width * rect.height;
              const buffer = new Uint8Array(new ArrayBuffer(count * 4 + 12), shift, count * 4 + 8);
              buffer.fill(0xa5);
              store.getWords(rect, buffer, at, little);
              const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
              for (let i = 0; i < count; i++) {
                const x = rect.x + (i % rect.width);
                const y = rect.y + Math.floor(i / rect.width);
                const value = store.unmultiplied(store.pixels[y * 13 + x]);
                assert.equal(view.getUint32(at + i * 4, little), value, `${label} ${i}`);
              }

              // Nothing written before or past them.
              assert.deepEqual(
                [...buffer.subarray(0, at), ...buffer.subarray(at + count * 4)],
                new Array(8).fill(0xa5),
                label,
              );
            }
          }
        }
      }
    }
  }
});

// The operations as they were written before, a pixel or a closure at a time, which the faster ones
// must equal pixel for pixel.

/** A generator of numbers from 0 to 2^32 - 1, the same every run. */
function generator(seed: number): () => number {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
}

/** A store of random pixels, of few colours where `few`, transparent or opaque, holding alpha or not. */
function shuffledStore(next: () => number, few: boolean): BitmapStore {
  const width = 1 + (next() % 24);
  const height = 1 + (next() % 24);
  const transparent = next() % 2 === 0;
  const store = new BitmapStore(width, height, transparent, 0);
  const colours = [next(), next(), next()];
  const pixels = store.pixels;
  for (let i = 0; i < pixels.length; i++) {
    const argb = few ? colours[next() % 3] : next();
    pixels[i] = store.premultiplied(argb);
  }

  // An opaque store an erase left alpha in.
  if (!transparent && next() % 3 === 0) {
    store.holdsAlpha = true;
    for (let i = 0; i < pixels.length; i += 3) {
      pixels[i] = premultiply((next() & 0xff000000) | (pixels[i] & 0xffffff));
    }
  }

  return store;
}

test("scroll moves the pixels as a pixel at a time does, leaving what nothing moved onto", () => {
  const next = generator(7);
  for (let k = 0; k < 400; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const x = (next() % (width * 2 + 5)) - width - 2;
    const y = (next() % (height * 2 + 5)) - height - 2;
    const old = store.pixels.slice();
    const expected = old.slice();
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const sx = col - x;
        const sy = row - y;
        if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
          expected[row * width + col] = old[sy * width + sx];
        }
      }
    }

    scroll(store, x, y);
    assert.deepEqual(store.pixels, expected, `${width}x${height} by ${x}, ${y}`);
  }
});

test("a flood follows runs back around a corner and across a growing stack", () => {
  const width = 2053;
  const store = new BitmapStore(width, 5, true, 0xff00ff00);
  const wall = 0xff0000ff;
  for (let x = 1; x < width; x += 2) {
    store.setPixel32(x, 1, wall);
  }

  // The bottom row is reached through just one gap. Its two wings
  // then reach back up, stopping at an isolated pocket of green.
  const pixels = store.pixels;
  pixels.fill(wall, width * 3, width * 4);
  pixels[width * 3 + 1026] = 0xff00ff00;
  pixels[width * 4 - 1] = 0xff00ff00;
  pixels[width * 3 - 1] = wall;
  pixels[width * 5 - 1] = wall;
  const expected = pixels.slice();
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] !== wall && i !== width * 4 - 1) {
      expected[i] = 0xffff0000;
    }
  }

  // Start in the middle so the span extending back reaches both ends.
  floodFill(store, 1026, 1, 0xffff0000);
  assert.deepEqual(store.pixels, expected);
});

test("scans of a solid store and a flood leave its pixels deferred", () => {
  const a = new BitmapStore(19, 7, true, 0x80ff0000);
  const b = new BitmapStore(19, 7, true, 0x40000000);
  assert.equal(hitPoint(a, 128, 9, 0), true);
  assert.equal(hitPixels(a, 128, 0, 0, 19, 7, b, 64), true);
  assert.equal(hitPixels(a, 128, 0, 0, 19, 7, b, 65), false);
  const bins = histogram(a, { x: 4, y: -3, width: 10, height: 7 });
  assert.equal(bins[0][255], 40);
  assert.equal(bins[3][128], 40);
  assert.equal(a.solidPixel, 0x80800000);
  assert.equal(b.solidPixel, 0x40000000);
  assert.equal(floodFill(a, 7, 5, 0xffabcdef), true);
  assert.equal(floodFill(a, 7, 5, 0xffabcdef), false);
  assert.equal(floodFill(a, -1, 5, 0xffabcdef), false);
  assert.equal(a.solidPixel, 0xffabcdef);
  assert.equal(a.getPixel32(0, 0), 0xffabcdef);
});

test("a histogram counts every stored byte and keeps its results across later scans", () => {
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  const b = new BitmapStore(256, 256, true, 0);
  const pixels = b.pixels;
  // Include colours above alpha. Some AVM1 operations leave them in the store.
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = ((i << 16) | (((i * 13 + 19) & 255) << 8) | ((i >>> 8) ^ (i & 255))) >>> 0;
  }

  const bins = histogram(b, rect);
  const expected = Array.from({ length: 4 }, () => new Array<number>(256).fill(0));
  for (const word of pixels) {
    const p = readColor(word);
    expected[0][(p >>> 16) & 255]++;
    expected[1][(p >>> 8) & 255]++;
    expected[2][p & 255]++;
    expected[3][p >>> 24]++;
  }

  assert.deepEqual(bins, expected);
  pixels.fill(0);
  assert.equal(histogram(b, rect)[0][0], 65536);
  assert.deepEqual(bins, expected);
});

test("eight alphas combined can exceed a threshold even when every pixel misses it", () => {
  const a = new BitmapStore(22, 3, true, 0);
  const b = new BitmapStore(19, 5, true, 0);
  for (let x = 0; x < 19; x++) {
    b.setPixel32(x, 2, x & 1 ? 0x80000000 : 0x40000000);
  }

  a.setPixel32(20, 1, 0xff555555);
  assert.equal(hitPixels(b, 192, 0, 0, 19, 5), false);
  assert.equal(hitPixels(a, 1, 2, -1, 19, 5, b, 192), false);
  b.setPixel32(18, 2, 0xc0000000);
  assert.equal(hitPixels(a, 1, 2, -1, 19, 5, b, 192), true);
  assert.equal(hitPixels(b, 192, -2, 1, 22, 3, a, 1), true);
});

test("floodFill fills the 4-connected region of the start's value, as a pixel at a time does", () => {
  const next = generator(11);
  for (let k = 0; k < 400; k++) {
    const store = shuffledStore(next, true);
    const { width, height } = store;
    const x = (next() % (width + 2)) - 1;
    const y = (next() % (height + 2)) - 1;
    const color = k % 4 === 0 ? store.getPixel32(0, 0) : next();
    const expected = store.pixels.slice();
    if (x >= 0 && y >= 0 && x < width && y < height) {
      const from = expected[y * width + x];
      const to = store.premultiplied(color >>> 0);
      const stack = from === to ? [] : [y * width + x];
      while (stack.length) {
        const i = stack.pop() as number;
        if (expected[i] !== from) {
          continue;
        }

        expected[i] = to;
        const px = i % width;
        if (px > 0) {
          stack.push(i - 1);
        }

        if (px < width - 1) {
          stack.push(i + 1);
        }

        if (i >= width) {
          stack.push(i - width);
        }

        if (i + width < width * height) {
          stack.push(i + width);
        }
      }
    }

    floodFill(store, x, y, color);
    assert.deepEqual(store.pixels, expected, `${width}x${height} from ${x}, ${y}`);
  }
});

test("threshold tests and writes each pixel as the operations a pixel at a time do", () => {
  const next = generator(13);
  const ops: Record<string, (a: number, b: number) => boolean> = {
    "<": (a, b) => a < b,
    "<=": (a, b) => a <= b,
    ">": (a, b) => a > b,
    ">=": (a, b) => a >= b,
    "==": (a, b) => a === b,
    "!=": (a, b) => a !== b,
  };
  const names = Object.keys(ops);
  const masks = [0xffffffff, 0xff000000, 0x00ff00ff, 0x0000ff00, 0, 0x80808080];
  for (let k = 0; k < 600; k++) {
    const store = shuffledStore(next, true);
    const source = k % 3 === 0 ? store : shuffledStore(next, true);
    const rect = {
      x: (next() % (source.width + 4)) - 2,
      y: (next() % (source.height + 4)) - 2,
      width: next() % (source.width + 3),
      height: next() % (source.height + 3),
    };
    const dx = (next() % (store.width + 4)) - 2;
    const dy = (next() % (store.height + 4)) - 2;
    const op = names[next() % names.length];
    const mask = k % 2 ? masks[next() % masks.length] : next();
    // A pixel's own value now and then, so that == and != hold for some.
    const value = k % 5 === 0 ? source.getPixel32(0, 0) : next();
    const color = next();
    const copySource = next() % 2 === 0;

    // Work on copies so an overlapping write also changes the following reads.
    const into = new BitmapStore(store.width, store.height, store.transparent, 0);
    into.pixels.set(store.pixels);
    into.holdsAlpha = store.holdsAlpha;
    const from = source === store ? into : source;
    let count = 0;
    const s = from.clip(rect);
    const d =
      s &&
      into.clip({
        x: dx + s.x - rect.x,
        y: dy + s.y - rect.y,
        width: s.width,
        height: s.height,
      });
    if (s && d) {
      const sx = s.x + (d.x - (dx + s.x - rect.x));
      const sy = s.y + (d.y - (dy + s.y - rect.y));
      const target = (value & mask) >>> 0;
      const fill = premultiply(color >>> 0);
      for (let row = 0; row < d.height; row++) {
        for (let i = 0; i < d.width; i++) {
          const to = (d.y + row) * into.width + d.x + i;
          const raw = from.pixels[(sy + row) * from.width + sx + i];
          if (ops[op]((raw & mask) >>> 0, target)) {
            into.pixels[to] = fill;
            count++;
          } else if (copySource) {
            into.pixels[to] = raw;
          }
        }
      }
    }

    const got = threshold(store, source, rect, dx, dy, op, value, color, mask, copySource);
    const label = `${op} ${mask.toString(16)}`;
    assert.equal(got, count, label);
    assert.deepEqual(store.pixels, into.pixels, label);
  }
});

test("plain copies respect an offset view, narrow rows, both strides and whole bands", () => {
  for (const w of [1, 16, 23, 24, 64]) {
    const h = 7;
    const from = Uint32Array.from({ length: 11 + w * h }, (_, i) => (0xff000000 | i) >>> 0);
    const src = new BitmapStore(w, h, false, 0, from.subarray(9, 9 + w * h));
    for (const padding of [0, 3]) {
      const dst = new BitmapStore(w + padding, h, true, 0);
      const region = { x: 0, y: 1, width: w, height: 5 };
      dst.copyPixels(src, region, padding, 2, false);
      const expected = new Uint32Array(dst.width * h);
      for (let y = 0; y < 5; y++) {
        const first = 9 + (y + 1) * w;
        expected.set(from.subarray(first, first + w), (y + 2) * dst.width + padding);
      }

      assert.deepEqual(dst.pixels, expected);
    }
  }
});

test("fillRect keeps row padding and clips narrow and wide rectangles alike", () => {
  const store = new BitmapStore(71, 5, true, 0);
  const pixels = store.pixels;
  const expected = pixels.slice();
  for (const w of [1, 15, 16, 63, 64, 65, 71]) {
    for (const x of [-2, 0, 3]) {
      const color = (0x80801234 + 883 * w + x) >>> 0;
      store.fillRect({ x, y: 1, width: w, height: 6 }, color);
      for (let y = 1; y < store.height; y++) {
        const row = y * store.width;
        expected.fill(premultiply(color), row + Math.max(0, x), row + Math.min(store.width, x + w));
      }

      assert.deepEqual(pixels, expected);
    }
  }
});

test("compare skips identical words only when the two stores read them alike", () => {
  const values = Uint32Array.of(0xff102030, 0x80404040, 0, 0x00123456);
  const a = new BitmapStore(4, 1, true, 0, values);
  const b = new BitmapStore(4, 1, true, 0, values.slice());
  assert.equal(comparePixels(a, b), null);
  b.pixels[3] = 0;
  assert.equal(comparePixels(a, b), null, "transparent colours can read the same");

  const c = new BitmapStore(4, 1, false, 0, values);
  assert.deepEqual(comparePixels(a, c), Uint32Array.of(0, 0xff3f3f3f, 0x01010101, 0xffeeccaa));
  assert.equal(a.readable, values);
  b.pixels[2] = 0x01000000;
  assert.deepEqual(comparePixels(a, b), Uint32Array.of(0, 0, 0xffffffff, 0));
});

test("compare treats alpha as 255 on opaque stores, even after colorTransform", () => {
  const b = new BitmapStore(2, 1, false, 0xff123456);
  const area = { x: 0, y: 0, width: 2, height: 1 };
  colorTransform(b, area, {
    rMul: 1,
    gMul: 1,
    bMul: 1,
    aMul: 0.5,
    rAdd: 0,
    gAdd: 0,
    bAdd: 0,
    aAdd: 0,
  });

  assert.equal(b.getPixel32(1, 0), 0x7f091a2b);
  assert.equal(b.drawable[1], 0xff091a2b);
  assert.equal(comparePixels(b, new BitmapStore(2, 1, false, 0xff091a2b)), null);
  const t = new BitmapStore(2, 1, true, 0xff091a2b);
  assert.equal(comparePixels(t, b), null);
  t.setPixel32(0, 0, 0x7f123456);
  assert.equal(comparePixels(t, b)?.[0], 0xff091a2b);
  assert.equal(comparePixels(b, t)?.[0], 0xfff7e6d5);
});

test("histogram reads the clipped colours without detaching shared library pixels", () => {
  const pixels = Uint32Array.of(0x80402010, 0, 0xff123456, 0x80402010);
  const store = new BitmapStore(2, 2, true, 0, pixels);
  const bins = histogram(store, { x: 1, y: -1, width: 3, height: 3 });
  assert.equal(store.readable, pixels);
  assert.deepEqual(
    bins.map((row) => row.reduce((a, b) => a + b)),
    [2, 2, 2, 2],
  );
  assert.ok(bins.every((row) => row[0] === 1));
  assert.equal(bins[0][127], 1);
  assert.equal(bins[1][64], 1);
  assert.equal(bins[2][32], 1);
  assert.equal(bins[3][128], 1);
});

test("at the exact threshold a point misses black but a rectangle hits it", () => {
  const b = new BitmapStore(2, 1, true, 0);
  for (let a = 0; a <= 255; a++) {
    b.setPixel32(0, 0, a << 24);
    b.setPixel32(1, 0, (a << 24) | 255);
    assert.equal(hitPoint(b, a, 0, 0), false);
    assert.equal(hitPoint(b, a, 1, 0), a !== 0);
    assert.equal(hitPoint(b, a, 2, 0), false);
    assert.equal(hitPixels(b, a, 0, 0, 1, 1), true);
  }
});

test("only two opaque bitmaps hit where just their edges touch", () => {
  const opaque = new BitmapStore(4, 3, false, 0);
  const a = new BitmapStore(2, 2, false, 0);
  const b = new BitmapStore(2, 2, true, 0xffffffff);
  for (const [x, y] of [
    [-2, -2],
    [0, -2],
    [4, 2],
    [4, 3],
    [-1, 3],
  ]) {
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2, a, 1), true);
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2, b, 1), false);
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2), false);
  }

  assert.equal(hitPixels(opaque, 1, 5, 3, 2, 2, a, 1), false);
  assert.equal(hitPixels(opaque, 1, -2, -3, 2, 2, a, 1), false);
});

test("hitTest reads only the overlap and defers the second bitmap until a first hit", () => {
  const a = new BitmapStore(5, 3, true, 0);
  const b = new BitmapStore(3, 5, true, 0x40000000);
  assert.equal(hitPixels(a, 1, -2, 0, 3, 5, b, 64), false);
  assert.equal(b.lastRead, -1);
  a.setPixel32(1, 2, 0x80000000);
  assert.equal(hitPixels(a, 128, -2, 0, 3, 5, b, 64), false);
  assert.equal(hitPixels(a, 128, -1, 0, 3, 5, b, 64), true);
  assert.equal(hitPixels(a, 128, -1, 0, 3, 5, b, 65), false);
  assert.equal(hitPixels(a, 129, -1, 0, 3, 5), false);
  assert.equal(hitPixels(a, 128, 1, 2, 1, 1), true);
  assert.equal(hitPixels(a, 0, 5, 0, 1, 1), false);
  assert.equal(hitPixels(a, 0, -1, -1, 2, 2), true);

  const opaque = new BitmapStore(2, 2, false, 0);
  opaque.pixels[0] = 0;
  assert.equal(hitPixels(opaque, 255, 0, 0, 1, 1), true);
  assert.equal(hitPoint(opaque, 255, 2, 2), true);
  assert.equal(hitPixels(opaque, 255, 2, 2, 1, 1), false);
  assert.equal(hitPixels(a, 128, 1, 2, 2, 2, opaque, 255), true);
  assert.equal(hitPixels(opaque, 255, -1, -2, 5, 3, a, 128), true);
});

test("threshold writes alpha on opaque stores, which histogram reads but a copy to transparency ignores", () => {
  const rect = { x: 0, y: 0, width: 2, height: 1 };
  const src = new BitmapStore(2, 1, true, 0x80123456);
  src.setPixel32(1, 0, 0);
  const dst = new BitmapStore(2, 1, false, 0xff112233);
  const fill = 0x7f112233;
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 0, fill, 0xffffffff, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(0x80091a2b, 0x7f081119));
  assert.equal(dst.getPixel32(0, 0), 0x80091a2b);
  assert.equal(dst.getPixel32(1, 0), 0x7f081119);
  const bins = histogram(dst, rect);
  assert.equal(bins[0][9], 1);
  assert.equal(bins[0][8], 1);
  assert.equal(bins[3][127], 1);
  assert.equal(bins[3][128], 1);

  const copy = new BitmapStore(2, 1, true, 0);
  copy.copyPixels(dst, rect, 0, 0, false);
  assert.deepEqual(copy.pixels, Uint32Array.of(0xff091a2b, 0xff081119));
  assert.equal(threshold(copy, dst, rect, 0, 0, "!=", 0, 0, 0, true), 0);
  assert.deepEqual(copy.pixels, dst.pixels);
});

test("threshold compares the stored colour of a transparent source, as adl does", () => {
  const rect = { x: 0, y: 0, width: 2, height: 1 };
  const src = new BitmapStore(2, 1, true, 0x80700000);
  src.setPixel32(1, 0, 0x01ffffff);
  const dst = new BitmapStore(2, 1, true, 0);
  const fill = 0xff00ff00;
  assert.equal(src.getPixel32(0, 0), 0x80700000);

  // The stored red channels are 56 and 1. Neither is the value getPixel32 returns.
  const mask = 0x00ff0000;
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 56 << 16, fill, mask, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(fill, 0x01010101));
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 112 << 16, fill, mask, false), 0);
  assert.equal(threshold(dst, src, rect, 0, 0, "<", 2 << 16, fill, mask, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(0x80380000, fill));
  assert.equal(threshold(dst, src, rect, 0, 0, ">", 0x7fffffff, fill, 0xffffffff, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(fill, 0x01010101));
});

test("threshold compares an opaque source's stored pixel, its alpha lowered by colorTransform, as adl does", () => {
  const source = new BitmapStore(4, 1, false, 0x808080);
  colorTransform(
    source,
    { x: 0, y: 0, width: 4, height: 1 },
    {
      rMul: 1,
      gMul: 1,
      bMul: 1,
      aMul: 0.5,
      rAdd: 0,
      gAdd: 0,
      bAdd: 0,
      aAdd: 0,
    },
  );
  assert.equal(source.pixels[0], 0x7f404040);

  // The counts adl gives for dst.threshold(bd, bd.rect, new Point(), "==", value, 0xFFFF0000, mask).
  const cases: [value: number, mask: number, count: number][] = [
    [0x808080, 0xffffff, 0],
    [0x404040, 0xffffff, 4],
    [0x7f404040, 0xffffffff, 4],
    [0x7f808080, 0xffffffff, 0],
  ];
  for (const [value, mask, count] of cases) {
    const store = new BitmapStore(4, 1, true, 0);
    const got = threshold(
      store,
      source,
      { x: 0, y: 0, width: 4, height: 1 },
      0,
      0,
      "==",
      value,
      0xffff0000,
      mask,
      false,
    );
    assert.equal(got, count, `value ${value.toString(16)}, mask ${mask.toString(16)}`);
  }
});

test("fillRect sets each pixel of its rect, clipped, as a pixel at a time does", () => {
  const next = generator(17);
  for (let k = 0; k < 300; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const expected = store.pixels.slice();
    const rect = {
      x: (next() % (width + 4)) - 2,
      y: (next() % (height + 4)) - 2,
      width: k % 3 === 0 ? width + 4 : next() % (width + 3),
      height: next() % (height + 3),
    };
    const argb = next();
    for (let y = Math.max(0, rect.y); y < Math.min(height, rect.y + rect.height); y++) {
      for (let x = Math.max(0, rect.x); x < Math.min(width, rect.x + rect.width); x++) {
        expected[y * width + x] = store.premultiplied(argb);
      }
    }

    store.fillRect(rect, argb);
    assert.deepEqual(store.pixels, expected, `${width}x${height}`);
  }
});

test("setPixel keeps each pixel's alpha and sets its colour, and setPixel32 sets both, as premultiplying does", () => {
  const next = generator(19);
  for (let k = 0; k < 300; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const expected = store.pixels.slice();
    for (let n = 0; n < 40; n++) {
      const x = (next() % (width + 2)) - 1;
      const y = (next() % (height + 2)) - 1;
      const rgb = next();
      if (x >= 0 && y >= 0 && x < width && y < height) {
        const alpha = unmultiply(expected[y * width + x]) & 0xff000000;
        expected[y * width + x] = store.premultiplied((alpha | (rgb & 0xffffff)) >>> 0);
      }

      store.setPixel(x, y, rgb);
      if (n % 4 === 0 && x >= 0 && y >= 0 && x < width && y < height) {
        expected[y * width + x] = store.premultiplied(rgb);
        store.setPixel32(x, y, rgb);
      }
    }

    assert.deepEqual(store.pixels, expected, `${width}x${height}`);
  }
});
