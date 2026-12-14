// BitmapData.draw of a bitmap in the normal blend mode by the render
// module's draw kernel (draw.zig, through draw-kernel.ts), held to the draw
// a pixel at a time (player/bitmap/draw-reference.ts) on random bitmaps:
// scaled, mirrored, turned and moved by whole pixels, smoothed or not,
// through colour transforms, clipped, into transparent and opaque stores;
// what it leaves to the JS (a disposed source, numbers too far out), a
// trap, and the instance let go of when its players end or it goes idle.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DrawKernel } from "@swf2es/native/render";
import { BitmapStore } from "../../packages/player/dist/bitmap/bitmap.js";
import { drawBitmap } from "../../packages/player/dist/bitmap/composite.js";
import {
  drawKernel,
  drawKernelFrame,
  drawKernelLetGo,
  drawKernelUsed,
} from "../../packages/player/dist/bitmap/kernel.js";
import {
  type Affine,
  type ColorTransformValues,
  referenceDraw,
} from "./player/bitmap/draw-reference.ts";

function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A store of random premultiplied pixels, some clear, some translucent. */
function store(r: () => number, w: number, h: number, transparent: boolean): BitmapStore {
  const s = new BitmapStore(w, h, transparent, 0);
  for (let i = 0; i < s.pixels.length; i++) {
    const roll = r();
    const a = !transparent || roll < 0.5 ? 255 : roll < 0.6 ? 0 : Math.floor(r() * 256);
    s.pixels[i] = s.premultiplied(((a << 24) | Math.floor(r() * 0x1000000)) >>> 0);
  }

  return s;
}

function copy(s: BitmapStore): BitmapStore {
  const c = new BitmapStore(s.width, s.height, s.transparent, 0);
  c.pixels.set(s.pixels);
  return c;
}

function matrix(r: () => number): Affine {
  const tx = r() * 30 - 8;
  const ty = r() * 30 - 8;
  switch (Math.floor(r() * 4)) {
    case 0:
      // Moved by whole pixels: composite's.
      return { a: 1, b: 0, c: 0, d: 1, tx: Math.round(tx), ty: Math.round(ty) };
    case 1: {
      // Scaled and mirrored, unturned: the columns and rows worked out once.
      const sx = (0.2 + r() * 3) * (r() < 0.3 ? -1 : 1);
      const sy = (0.2 + r() * 3) * (r() < 0.3 ? -1 : 1);
      return { a: sx, b: 0, c: 0, d: sy, tx: sx < 0 ? tx + 20 : tx, ty: sy < 0 ? ty + 20 : ty };
    }
    case 2: {
      const turn = r() * 7;
      const scale = 0.3 + r() * 2;
      return {
        a: Math.cos(turn) * scale,
        b: Math.sin(turn) * scale,
        c: -Math.sin(turn) * scale,
        d: Math.cos(turn) * scale,
        tx: tx + 10,
        ty: ty + 10,
      };
    }
    default:
      return { a: 1, b: 0, c: 0, d: 1, tx, ty };
  }
}

function transform(r: () => number): ColorTransformValues | null {
  if (r() < 0.5) {
    return null;
  }

  const mul = () => (r() < 0.2 ? 1 : r() * 2 - 0.2);
  const add = () => (r() < 0.4 ? 0 : Math.round(r() * 400 - 200));
  return {
    rMul: mul(),
    gMul: mul(),
    bMul: mul(),
    aMul: mul(),
    rAdd: add(),
    gAdd: add(),
    bAdd: add(),
    aAdd: add(),
  };
}

test("the kernel draws what a draw a pixel at a time draws, every pixel", () => {
  const kernel = drawKernel();
  assert.ok(kernel, "the realm has the module");
  const before = kernel.drawn;
  let skipped = 0;
  const r = random(17);
  for (let i = 0; i < 600; i++) {
    const source = store(r, 2 + Math.floor(r() * 20), 2 + Math.floor(r() * 20), r() < 0.8);
    const into = store(r, 24 + Math.floor(r() * 16), 20 + Math.floor(r() * 16), r() < 0.7);
    const expected = copy(into);
    const m = matrix(r);
    const ct = transform(r);
    const clip =
      r() < 0.3 ? { x: Math.floor(r() * 10), y: Math.floor(r() * 10), width: 12, height: 9 } : null;
    const smooth = r() < 0.4;
    const drawn = kernel.drawn;
    const version = into.version;
    drawBitmap(into, source, m, ct, "normal", clip, smooth);
    referenceDraw(expected, source, m, ct, "normal", clip, smooth);
    const what = `draw ${i}: ${JSON.stringify({ m, ct, clip, smooth })}`;
    assert.deepEqual(into.pixels, expected.pixels, what);
    // Drawn by the kernel, not the JS, but where the draw reaches no pixel of the destination.
    if (kernel.drawn === drawn) {
      skipped++;
      assert.equal(into.version, version, `${what} left to the JS`);
    }
  }

  assert.ok(kernel.drawn - before > 400 && skipped + kernel.drawn - before === 600);
});

test("a plain move skips the border check and a sampled Bitmap remembers it", (t) => {
  const kernel = drawKernel();
  assert.ok(kernel);
  let src = new BitmapStore(3, 3, true, 0);
  const draw = (a: number, tx: number) => {
    const dest = new BitmapStore(2, 3, true, 0);
    const m = { a, b: 0, c: 0, d: 1, tx, ty: 0 };
    drawBitmap(dest, src, m, null, "normal", null, false, false, "bitmap", 23, 4, "never");

    return dest.readable;
  };
  // A plain move skips the border check. The next draw sees the red edge.
  draw(1, 0);
  src.setPixel32(0, 1, 0xffff0000);
  const native = t.mock.method(kernel, "draw");
  const actual = draw(0.02, 0.5);
  assert.equal(native.mock.callCount(), 1);
  assert.equal(native.mock.calls[0].result, "untouched");
  native.mock.restore();
  assert.deepEqual(actual, new Uint32Array(6));

  const fallback = t.mock.method(kernel, "draw", () => "refused" as const);
  assert.deepEqual(draw(0.02, 0.5), actual);
  fallback.mock.restore();

  // With the clear border remembered the sampler visits the bounding
  // rectangle even when both edges hit the centre of one pixel.
  src = new BitmapStore(3, 3, true, 0);
  draw(1.02, 0);
  src.setPixel32(0, 1, 0xffff0000);
  const sampled = draw(0.02, 0.5);
  assert.equal(sampled[2], 0xffff0000);
  t.mock.method(kernel, "draw", () => "refused" as const);
  assert.deepEqual(draw(0.02, 0.5), sampled);
});

test("smoothed minification draws the bilinear interior natively and composites every edge once", (t) => {
  const kernel = drawKernel();
  assert.ok(kernel);
  const r = random(1337);
  const source = store(r, 85, 67, true);
  const m = { a: 0.75, b: 0, c: 0, d: 0.875, tx: 1.25, ty: 2.5 };

  for (const clip of [null, { x: 8, y: 8, width: 40, height: 30 }]) {
    const into = store(r, 74, 66, true);
    const expected = copy(into);
    const before: number = kernel.drawn;
    drawBitmap(into, source, m, null, "normal", clip, true, true, null, 15);
    assert.equal(kernel.drawn, before + 1);

    const js = t.mock.method(kernel, "draw", () => "refused" as const);
    drawBitmap(expected, source, m, null, "normal", clip, true, true, null, 15);
    js.mock.restore();
    assert.deepEqual(into.pixels, expected.pixels);
    assert.equal(into.version, 1);
    assert.equal(expected.version, 1);
  }
});

test("the native and JS tint paths match adl on every alpha and channel value", (t) => {
  const kernel = drawKernel();
  assert.ok(kernel);
  const source = new BitmapStore(256, 256, true, 0);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      source.setPixel32(x, y, (y << 24) | (x << 16) | ((255 - x) << 8) | ((3 * x + y) & 255));
    }
  }

  // In adl draw the grid with each transform onto clear pixels. Use
  // threshold with copySource into an opaque store to read the stored
  // words, and hash their bytes in ARGB order.
  const cases: [ColorTransformValues, string][] = [
    [
      { rMul: 0.9, gMul: 1.3, bMul: 1, aMul: 1.05, rAdd: 3, gAdd: -17, bAdd: 0, aAdd: -6 },
      "20f8d53f941563fba1b83b7122eafdc129f835a08dab145ecbbaacc00b3e10a7",
    ],
    [
      { rMul: 1, gMul: 1, bMul: 1, aMul: 0.75, rAdd: 0, gAdd: 3, bAdd: -3, aAdd: 20 },
      "574b7ada0ec5b7def3bbcb7e2caba28d104ba0f67f3e5cc68e2cb1b5850afa44",
    ],
    [
      { rMul: -1, gMul: -1.35, bMul: 2.1, aMul: 1, rAdd: 255, gAdd: 255, bAdd: 12, aAdd: 0 },
      "8f2a07e826590c6a57abef113b66ae6fd0a58796f5b9072fb52fa2b0dd2dc3ad",
    ],
  ];
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  for (const [ct, expected] of cases) {
    const native = new BitmapStore(256, 256, true, 0);
    const js = new BitmapStore(256, 256, true, 0);
    const before: number = kernel.drawn;
    drawBitmap(native, source, m, ct, "normal", null, false);
    assert.equal(kernel.drawn, before + 1);

    const refused = t.mock.method(kernel, "draw", () => "refused" as const);
    drawBitmap(js, source, m, ct, "normal", null, false);
    refused.mock.restore();
    assert.deepEqual(js.readable, native.readable);

    const pixels = native.readable;
    const bytes = Buffer.alloc(pixels.length * 4);
    for (let i = 0; i < pixels.length; i++) {
      bytes.writeUInt32BE(pixels[i], i * 4);
    }

    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
  }
});

test("reading a texture can start another draw without replacing the active grid", (t) => {
  const kernel = drawKernel();
  assert.ok(kernel);
  const r = random(319);
  const src = store(r, 17, 15, true);
  const gpu = new BitmapStore(17, 15, true, 0);
  const into = store(r, 25, 30, true);
  const expected = copy(into);
  const m = { a: 1.2, b: 0.25, c: -0.375, d: 0.9, tx: 6, ty: 0.5 };
  drawBitmap(expected, src, m, null, "normal", null, true);
  const nested = new BitmapStore(2, 1, false, 0);
  gpu.drawnOnGpu({
    version: 0,
    read() {
      const other = new BitmapStore(1, 1, false, 0xff8844ee);
      drawBitmap(
        nested,
        other,
        { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 0 },
        null,
        "normal",
        null,
        false,
      );
      return src.readable.slice();
    },
    copy: () => false,
    fill: () => false,
    destroy() {},
  });

  const draw = t.mock.method(kernel, "draw");
  drawBitmap(into, gpu, m, null, "normal", null, true);
  assert.equal(nested.getPixel32(1, 0), 0xff8844ee);
  assert.deepEqual(into.readable, expected.readable);
  assert.equal(draw.mock.callCount(), 2);

  const first = draw.mock.calls[0].arguments[0];
  const second = draw.mock.calls[1].arguments[0];
  assert.notEqual(first, second);
  for (const job of [first, second]) {
    assert.equal(job.source.length, 0);
    assert.equal(job.into.length, 0);
  }
});

test("an invalid grid or a short input cannot reuse a previous draw's scratch", () => {
  const kernel = new DrawKernel();
  const job = DrawKernel.job();
  Object.assign(job, {
    source: new Uint32Array(4).fill(0xff112233),
    sourceWidth: 2,
    sourceHeight: 2,
    sourceRows: 2,
    into: new Uint32Array(4),
    intoWidth: 2,
    width: 2,
    height: 2,
  });
  job.inverse.set([1, 0, 0, 1, 0.5, 0.5]);
  // An inverse without an outline is not enough to sample an edge.
  assert.equal(kernel.draw(job), "refused");
  job.corners.set([0, 0, 8, 0, 8, 8, 0, 8]);
  assert.equal(kernel.draw(job), "written");

  for (const change of [
    { sourceTop: -1 },
    { sourceTop: 1 },
    { sourceHeight: 0x100000002 },
    { samples: 3 },
    { samples: 0x100000004 },
    { width: 2.5 },
    { intoWidth: 1 },
    { x: 1 },
    { y: -1 },
    { into: job.into.subarray(1) },
    { source: job.source.subarray(1) },
    { corners: job.corners.subarray(1) },
    { inverse: job.inverse.subarray(1) },
    { inverse: Float64Array.of(1, 0, 0, 1, 1e30, 0) },
    { corners: Float64Array.of(0, 0, 8, 0, 8, 8, 0, Infinity) },
  ]) {
    assert.equal(kernel.draw({ ...job, ...change }), "refused");
  }

  assert.equal(kernel.drawn, 1);
  assert.deepEqual(job.into, new Uint32Array(4));
  assert.equal(kernel.draw(job), "written");
  kernel.writeBack(job, job.into);
  assert.deepEqual(job.into, job.source);
});

test("tiny clipped draws halve only the source texels they need and reuse them until a write", (t) => {
  const source = new BitmapStore(512, 512, true, 0xff123456);
  const target = new BitmapStore(1, 1, true, 0);
  const m = { a: 0.25, b: 0, c: 0, d: 0.25, tx: -40, ty: -60 };
  const full = t.mock.method(source, "halfSize");
  const part = t.mock.method(source, "clippedMip");
  const draw = () => drawBitmap(target, source, m, null, "normal", null, false, true, null, 23);
  draw();
  assert.equal(part.mock.callCount(), 1);
  const first = part.mock.calls[0].result;
  assert.ok(first && first.width * first.height < 64);
  assert.equal(target.getPixel32(0, 0), 0xff123456);
  assert.equal(source.solidPixel, 0xff123456);
  draw();
  assert.equal(part.mock.calls[1].result, first);

  source.setPixel32(162, 243, 0xffffffff);
  draw();
  assert.notEqual(part.mock.calls[2].result, first);
  assert.equal(target.getPixel32(0, 0), 0xff204060);
  assert.equal(full.mock.callCount(), 0);
});

test("larger repeated clips promote to a full native mip until the source changes", (t) => {
  const kernel = drawKernel();
  assert.ok(kernel);
  const source = new BitmapStore(1024, 1024, false, 0);
  // An opaque store after erase draws its stored RGB with alpha forced to 255.
  source.pixels.fill(0x44112233);
  source.holdsAlpha = true;
  const opaqueCopy = t.mock.getter(source, "drawable");
  const target = new BitmapStore(64, 64, true, 0);
  const m = { a: 0.375, b: 0, c: 0, d: 0.375, tx: -5.25, ty: -9.5 };
  const draw = () => drawBitmap(target, source, m, null, "normal", null, true, true, null, 23);
  draw();
  assert.equal(source.cachedHalf, null);
  assert.equal(target.getPixel32(0, 0), 0xff112233);

  const before = kernel.drawn;
  draw();
  assert.ok(source.cachedHalf);
  assert.equal(kernel.drawn, before + 1);
  assert.equal(target.getPixel32(0, 0), 0xff112233);

  source.setPixel32(0, 0, 0xff99aabb);
  draw();
  assert.equal(source.cachedHalf, null);
  assert.equal(opaqueCopy.mock.callCount(), 0);
});

test("clipped mip pixels and edge coverage match draws from complete mip levels", () => {
  const r = random(1338);
  const source = store(r, 160, 192, true);
  const full = copy(source);
  full.halfSize().halfSize().halfSize();
  const cases = [
    { a: 0.25, b: 0, c: 0, d: 0.25, tx: -3, ty: -7 },
    { a: 0.375, b: 0, c: 0, d: 0.15, tx: 1.75, ty: 2.25 },
    { a: -0.02, b: 0.23, c: 0.31, d: 0.04, tx: 2.5, ty: 0.25 },
    { a: -0.125, b: 0, c: 0, d: -0.125, tx: 20.25, ty: 24.5 },
  ];
  for (const m of cases) {
    for (const smooth of [false, true]) {
      for (const blend of ["normal", "multiply", "alpha", "erase"]) {
        for (const [x, y] of [
          [0, 0],
          [1, 2],
          [15, 7],
          [19, 23],
          [60, 28],
        ]) {
          const clip = { x, y, width: 3, height: 2 };
          const into = store(r, 66, 50, false);
          const expected = copy(into);
          drawBitmap(into, source, m, null, blend, clip, smooth, false, "bitmap", 14);
          drawBitmap(expected, full, m, null, blend, clip, smooth, false, "bitmap", 14);
          assert.deepEqual(
            into.pixels,
            expected.pixels,
            JSON.stringify({ m, smooth, blend, x, y }),
          );
          assert.equal(into.version, expected.version);
        }
      }
    }
  }
});

test("wide source rows behind a small clip stay in JS only where copying costs more", () => {
  const kernel = drawKernel();
  assert.ok(kernel);
  const r = random(23);
  const source = store(r, 2048, 512, true);
  const clip = { x: 16, y: 16, width: 32, height: 32 };
  for (const [a, d, native] of [
    [0.25, 0.25, false],
    [0.125, 0.125, false],
    [1, 1, false],
    [640 / 2048, 480 / 512, true],
  ] as const) {
    for (const smooth of [false, true]) {
      for (const transparent of [false, true]) {
        const into = store(r, 640, 480, transparent);
        const expected = copy(into);
        const m = { a, b: 0, c: 0, d, tx: 0, ty: 0 };
        const before: number = kernel.drawn;
        drawBitmap(into, source, m, null, "normal", clip, smooth);
        referenceDraw(expected, source, m, null, "normal", clip, smooth);
        assert.deepEqual(into.pixels, expected.pixels);
        assert.equal(kernel.drawn - before, native ? 1 : 0);
      }
    }
  }
});

test("a store drawn into, then drawn, is drawn as the draw left it", () => {
  const kernel = drawKernel() as DrawKernel;
  const r = random(5);
  const source = store(r, 9, 7, true);
  const middle = store(r, 20, 20, true);
  const into = store(r, 30, 30, false);
  const expectedMiddle = copy(middle);
  const expectedInto = copy(into);
  const before = kernel.drawn;
  const m = { a: 1.5, b: 0, c: 0, d: -1.25, tx: 2.5, ty: 15 };
  drawBitmap(middle, source, m, null, "normal", null, true);
  referenceDraw(expectedMiddle, source, m, null, "normal", null, true);
  const turned = { a: 0.8, b: 0.6, c: -0.6, d: 0.8, tx: 10, ty: 2 };
  drawBitmap(into, middle, turned, null, "normal", null, false);
  referenceDraw(expectedInto, expectedMiddle, turned, null, "normal", null, false);
  assert.deepEqual(into.pixels, expectedInto.pixels);
  assert.equal(kernel.drawn - before, 2);
});

test("a disposed source and a matrix reaching too far are left to the JS, as it draws them", () => {
  const kernel = drawKernel() as DrawKernel;
  const r = random(9);
  const source = store(r, 6, 6, true);
  source.dispose();
  const into = store(r, 16, 16, true);
  const before = kernel.drawn;
  drawBitmap(into, source, { a: 2, b: 0, c: 0, d: 2, tx: 1, ty: 1 }, null, "normal", null, false);
  assert.equal(kernel.drawn, before, "its pixels are not as many as its size says");

  // A scale so small that the source's points are past any number: the JS's path draws it.
  const live = store(r, 6, 6, true);
  for (const smooth of [false, true]) {
    const target = store(r, 16, 16, true);
    const expected = copy(target);
    const m = { a: 1, b: 0, c: 0, d: 1e-308, tx: 1, ty: 3 };
    drawBitmap(target, live, m, null, "normal", null, smooth);
    referenceDraw(expected, live, m, null, "normal", null, smooth);
    assert.deepEqual(target.pixels, expected.pixels);
  }

  assert.equal(kernel.drawn, before);
});

test("a draw that throws in the kernel is refused, and the next is drawn by a new instance", () => {
  const kernel = drawKernel() as DrawKernel;
  const job = DrawKernel.job();
  Object.assign(job, {
    sourceWidth: 2,
    sourceHeight: 1,
    sourceRows: 1,
    intoWidth: 1,
    width: 1,
    height: 1,
  });
  job.source = new Uint32Array(2);
  job.into = {
    length: 2,
    subarray() {
      throw new Error("a trap");
    },
  } as unknown as Uint32Array;
  assert.equal(kernel.draw(job), "refused");
  assert.equal(kernel.held, false);

  const r = random(11);
  const into = store(r, 10, 10, true);
  const expected = copy(into);
  const source = store(r, 4, 4, true);
  const before = kernel.drawn;
  drawBitmap(into, source, { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 2 }, null, "normal", null, false);
  referenceDraw(
    expected,
    source,
    { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 2 },
    null,
    "normal",
    null,
    false,
  );
  assert.deepEqual(into.pixels, expected.pixels);
  assert.equal(kernel.drawn, before + 1);
  assert.equal(kernel.held, true);
});

test("the kernel lets its instance go when its last player ends, or after idle frames", () => {
  const kernel = drawKernel() as DrawKernel;
  const r = random(13);
  const draw = () =>
    drawBitmap(
      store(r, 8, 8, true),
      store(r, 3, 3, true),
      { a: 2, b: 0, c: 0, d: 2, tx: 0, ty: 0 },
      null,
      "normal",
      null,
      false,
    );

  drawKernelUsed();
  drawKernelUsed();
  draw();
  assert.equal(kernel.held, true);
  drawKernelLetGo();
  assert.equal(kernel.held, true, "a player still plays");
  drawKernelLetGo();
  assert.equal(kernel.held, false);

  draw();
  for (let i = 0; i < 100; i++) {
    drawKernelFrame();
  }

  assert.equal(kernel.held, true, "not idle long enough");
  for (let i = 0; i < 30; i++) {
    drawKernelFrame();
  }

  assert.equal(kernel.held, false);
});

test("a source drawn again after it changed is drawn as it is now", () => {
  const r = random(3);
  const source = store(r, 6, 5, true);
  const into = new BitmapStore(16, 16, true, 0);
  const m = { a: 2, b: 0, c: 0, d: 2, tx: 1, ty: 1 };
  drawBitmap(into, source, m, null, "normal", null, false);

  // Changed in place, then given a new array: each drawn as it is, not as the module held it.
  source.fillRect({ x: 0, y: 0, width: 6, height: 5 }, 0xff102030);
  const first = new BitmapStore(16, 16, true, 0);
  drawBitmap(first, source, m, null, "normal", null, false);
  assert.equal(first.pixels[3 * 16 + 3], 0xff102030);

  source.pixels = new Uint32Array(30).fill(0xff405060);
  const second = new BitmapStore(16, 16, true, 0);
  drawBitmap(second, source, m, null, "normal", null, false);
  assert.equal(second.pixels[3 * 16 + 3], 0xff405060);
});
