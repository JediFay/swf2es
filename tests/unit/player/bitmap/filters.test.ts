// BitmapData.applyFilter on the CPU: what a destination shows is computed
// as far as the filter reaches into it, no further, and comes out as the
// whole rect's would; a convolution's two ways, as adl takes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  applyFilter,
  blurMisses,
  filterRect,
  filterRefusal,
  integerKernel,
} from "../../../../packages/player/dist/bitmap/filters.js";
import { pixelRect } from "../../../../packages/player/dist/bitmap/pixel-rect.js";
import {
  type FilterKind,
  filterDefaults,
} from "../../../../packages/player/dist/display/filters.js";

/** A 40 by 40 source: a half-alpha red square and an opaque green one. */
function source(): BitmapStore {
  const s = new BitmapStore(40, 40, true, 0);
  s.fillRect({ x: 12, y: 10, width: 14, height: 16 }, 0x80ff0000);
  s.fillRect({ x: 20, y: 18, width: 6, height: 6 }, 0xff00ff00);
  return s;
}

test("a destination showing part of a filter's result shows what the whole result has there", () => {
  const filters = [
    { ...filterDefaults("glow"), blurX: 5, blurY: 5, strength: 3 },
    { ...filterDefaults("glow"), blurX: 4, blurY: 4, inner: true },
    { ...filterDefaults("dropShadow"), distance: 4.5, angle: 30, blurX: 3, blurY: 3 },
    {
      ...filterDefaults("convolution"),
      matrixX: 3,
      matrixY: 3,
      matrix: [1, 2, 1, 2, 4, 2, 1, 2, 1],
      divisor: 16,
    },
    {
      ...filterDefaults("convolution"),
      matrixX: 5,
      matrixY: 2,
      matrix: [1, 0, -1, 0, 2, 0, 0, 3, 0, 0],
      bias: 9,
      preserveAlpha: false,
    },
    { ...filterDefaults("bevel"), distance: 3, angle: 30, type: "full", blurX: 3, blurY: 2 },
    { ...filterDefaults("bevel"), type: "outer", knockout: true },
    {
      ...filterDefaults("gradientGlow"),
      colors: [0xff0000, 0x00ff00, 0x0000ff],
      alphas: [1, 0.5, 1],
      ratios: [0, 128, 255],
      distance: 2.5,
      type: "full",
    },
    {
      ...filterDefaults("gradientBevel"),
      colors: [0xffffff, 0x808080, 0],
      alphas: [1, 0, 1],
      ratios: [0, 128, 255],
      type: "outer",
    },
    {
      ...filterDefaults("displacementMap"),
      mapBitmap: {},
      mapPoint: [3, 2] as [number, number],
      componentX: 1,
      componentY: 2,
      scaleX: 9.5,
      scaleY: -6,
      mode: "color",
      color: 0x00ff00,
      alpha: 0.5,
    },
  ];
  // A displacement's map: each pixel its own move.
  const map = new BitmapStore(30, 30, true, 0);
  for (let i = 0; i < map.pixels.length; i++) {
    map.setPixel32(i % 30, Math.floor(i / 30), (0xff000080 | (((i * 37) & 0xffff) << 8)) >>> 0);
  }

  for (const f of filters) {
    const m = f.kind === "displacementMap" ? map : null;
    const whole = new BitmapStore(60, 60, true, 0xff0000ff);
    applyFilter(whole, source(), { x: 0, y: 0, width: 40, height: 40 }, 10, 10, f, m);
    // A window of 9 by 7, at a corner of the squares, where the filter reaches past it.
    const part = new BitmapStore(9, 7, true, 0xff0000ff);
    applyFilter(part, source(), { x: 0, y: 0, width: 40, height: 40 }, 10 - 31, 10 - 25, f, m);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 9; x++) {
        assert.equal(
          part.pixels[y * 9 + x],
          whole.pixels[(y + 25) * 60 + (x + 31)],
          `${f.kind} at ${x}, ${y}`,
        );
      }
    }
  }
});

test("AIR masks an already premultiplied shadow and rounds twice on knockout", () => {
  const src = new BitmapStore(3, 1, true, 0);
  src.setPixel32(0, 0, 0x10a363c1);
  src.setPixel32(1, 0, 0x7fa363c1);
  src.setPixel32(2, 0, 0xc9a363c1);
  const dest = new BitmapStore(3, 1, true, 0);
  const rect = { x: 0, y: 0, width: 3, height: 1 };

  const output = (inner: boolean, knockout: boolean, hideObject: boolean) => {
    applyFilter(dest, src, rect, 0, 0, {
      ...filterDefaults("dropShadow"),
      distance: 0,
      blurX: 0,
      blurY: 0,
      color: 0x33ccff,
      alpha: 140 / 255,
      strength: 345 / 256,
      inner,
      knockout,
      hideObject,
    });
    return [...dest.pixels];
  };

  assert.deepEqual(output(false, false, false), [0x1b0b0e17, 0xae5a568f, 0xe78666b6]);
  assert.deepEqual(output(true, false, false), [0x10060a0e, 0x7f3d456c, 0xc9725b9f]);
  assert.deepEqual(output(false, true, false), [0x0b02080b, 0x2f0a262f, 0x1e06181e]);
  assert.deepEqual(output(true, true, false), [0x09020709, 0x2f09262f, 0x20061920]);
  assert.deepEqual(output(false, false, true), [0x0c02090c, 0x5e134b5e, 0x8c1c708c]);
  assert.deepEqual(output(true, false, true), [0x09020709, 0x2f09262f, 0x20061920]);
});

test("AIR gives the last 256ths of a shadow to one corner and mirrors a bevel's weights", () => {
  const src = new BitmapStore(31, 17, true, 0);
  const dest = new BitmapStore(31, 17, true, 0);
  const rect = { x: 0, y: 0, width: 31, height: 17 };
  src.setPixel32(0, 0, 0xffffffff);
  const shadow = { ...filterDefaults("dropShadow"), blurX: 0, blurY: 0, hideObject: true };
  applyFilter(dest, src, rect, 0, 0, shadow);
  assert.deepEqual(
    [64, 65, 95, 96].map((i) => dest.pixels[i] >>> 24),
    [6, 35, 35, 176],
  );

  for (const [offset, alpha] of [
    [100.5, 99],
    [101.5, 101],
  ]) {
    applyFilter(dest, src, rect, 0, 0, { ...shadow, angle: 0, distance: offset / 256 });
    assert.equal(dest.pixels[1] >>> 24, alpha);
  }

  for (let i = 0; i < 31 * 17; i++) {
    src.setPixel32(i % 31, Math.floor(i / 31), ((i * 37 + 11) << 24) | 0x80eeca);
  }

  applyFilter(dest, src, rect, 0, 0, filterDefaults("bevel"));
  assert.equal(dest.pixels[6 * 31 + 27], 0xd4519982);
  applyFilter(dest, src, rect, 0, 0, {
    ...filterDefaults("bevel"),
    highlightColor: 0x33ccff,
    highlightAlpha: 0.8,
    shadowColor: 0xc79625,
    shadowAlpha: 140 / 255,
    strength: 345 / 256,
  });
  assert.equal(dest.pixels[12 * 31 + 5], 0x88467b65);
});

test("AIR blurs a glow horizontally twice before either vertical pass", () => {
  const src = new BitmapStore(31, 17, true, 0xc0a363c1);
  const dest = new BitmapStore(31, 17, true, 0);
  const rect = { x: 0, y: 0, width: 31, height: 17 };
  applyFilter(dest, src, rect, 0, 0, {
    ...filterDefaults("glow"),
    blurX: 4.2,
    blurY: 5.3,
    quality: 2,
    color: 0x33ccff,
    alpha: 0.8,
    strength: 2,
  });

  assert.deepEqual(
    [...dest.pixels.slice(0, 5)],
    [0xdb8060ac, 0xe38267b4, 0xe8836bb9, 0xec836ebd, 0xed846fbe],
  );
});

test("a blur filling its destination repeats that window's edges (AIR)", () => {
  const f = { ...filterDefaults("blur"), blurX: 7, blurY: 3.5, quality: 2 };
  const rect = { x: 0, y: 0, width: 40, height: 40 };
  const part = new BitmapStore(9, 7, true, 0xff0000ff);
  applyFilter(part, source(), rect, -21, -15, f);
  assert.deepEqual(
    [0, 4, 8, 27, 31, 35, 54, 58, 62].map((i) => part.pixels[i]),
    [
      0x85790b00, 0x4f480600, 0x03020000, 0xcf2f9f00, 0x7b1b5f00, 0x05000300, 0xfe00fd00,
      0x98009800, 0x06000600,
    ],
  );
  const whole = new BitmapStore(60, 60, true, 0xff0000ff);
  applyFilter(whole, source(), rect, 10, 10, f);
  assert.deepEqual(
    [
      [31, 25],
      [35, 28],
      [39, 31],
    ].map(([x, y]) => whole.pixels[y * 60 + x]),
    [0x7b740700, 0x731c5700, 0x1d001d00],
  );
});

test("AIR truncates each fractional blur tap before filtering", () => {
  const src = new BitmapStore(573, 1, true, 0);
  for (let i = 0; i < 573; i++) {
    src.setPixel32(i, 0, (((i * 37 + 11) & 255) << 24) | 0x80eeca);
  }

  const rect = { x: 0, y: 0, width: 573, height: 1 };
  const output = (blurX: number) => {
    const dest = new BitmapStore(573, 1, true, 0);
    applyFilter(dest, src, rect, 0, 0, { ...filterDefaults("blur"), blurX, blurY: 0 });
    return dest.pixels;
  };

  for (const [width, exact] of [
    [1.03, 1],
    [2.4, 2.375],
    [5.35, 5.25],
    [64, 63],
    [254.99, 253],
  ]) {
    assert.deepEqual(output(width), output(exact));
  }

  const tiny = new BitmapStore(3, 1, true, 0);
  const ramp = new BitmapStore(5, 11, true, 0);
  for (let i = 0; i < 55; i++) {
    ramp.setPixel32(i % 5, Math.floor(i / 5), (((i * 37 + 11) & 255) << 24) | 0x80eeca);
  }

  applyFilter(tiny, ramp, { x: 0, y: 0, width: 5, height: 11 }, 0, 0, {
    ...filterDefaults("blur"),
    blurX: NaN,
    blurY: 4.2,
  });
  assert.equal(tiny.pixels[0], 0x43213e35);
});

test("a full blur positions the source first, including its overlap with itself (AIR)", () => {
  const rect = { x: 0, y: 0, width: 13, height: 5 };
  const f = { ...filterDefaults("blur"), blurX: 4, blurY: 2 };
  const ramp = () => {
    const store = new BitmapStore(13, 5, true, 0);
    for (let i = 0; i < 65; i++) {
      store.setPixel32(i % 13, Math.floor(i / 13), (((i * 37 + 11) & 255) << 24) | 0x80eeca);
    }

    return store;
  };

  const opaque = new BitmapStore(13, 5, false, 0xaa00ffaa);
  const target = opaque.pixels.subarray(0, 3);
  applyFilter(opaque, ramp(), rect, 1, 0, f);
  assert.deepEqual([...target], [0x5f0a5e41, 0x9f119c6e, 0xdf1dda9b]);
  assert.equal(opaque.drawable[0], 0xff0a5e41);

  const across = ramp();
  applyFilter(across, across, rect, 1, 0, f);
  assert.deepEqual([...across.pixels.subarray(0, 3)], [0x05020403, 0x1309120e, 0x2b152822]);

  const down = ramp();
  applyFilter(down, down, rect, 1, 1, f);
  assert.ok(down.pixels.every((p) => p === 0));
});

test("only blurs refuse a destination strictly apart from the expanded rectangle", () => {
  const dest = { width: 13, height: 11 };
  const rect = { x: 2, y: -3, width: 9, height: 7 };
  for (const [size, quality, spread] of [
    [0, 0, 0],
    [1, 1, 1],
    [4, 1, 2],
    [6, 2, 7],
  ]) {
    const f = { ...filterDefaults("blur"), blurX: size, blurY: size, quality };
    for (const [x, y] of [
      [-9 - spread, 0],
      [13 + spread, 0],
      [0, -7 - spread],
      [0, 11 + spread],
    ]) {
      assert.equal(blurMisses(dest, rect, x, y, f), false);
      assert.equal(blurMisses(dest, rect, x + Math.sign(x), y + Math.sign(y), f), true);
    }
  }

  assert.equal(blurMisses(dest, rect, 32, 32, filterDefaults("glow")), false);
});

test("a displacement reads only a map that overlaps the visible output and keeps shared inputs", () => {
  const red = 0xffff0000;
  const blue = 0xff0000ff;
  const pixels = Uint32Array.of(0, 0, 0, 0, 0, 0, red, blue);
  const input = new BitmapStore(4, 2, true, 0, pixels);
  let reads = 0;
  const texel = Uint32Array.of(0xffc08000);
  const map = new BitmapStore(1, 1, true, 0, texel, () => {
    reads++;
    return texel;
  });
  map.uploaded();
  const output = new BitmapStore(1, 1, true, 0);
  // Only (2, 1) of the source shows, one pixel right of the rect's origin.
  const rect = { x: 1, y: 1, width: 3, height: 1 };
  const filter = filterDefaults("displacementMap");
  filter.componentX = 1;
  filter.scaleX = 4;
  for (const [x, y] of [
    [0, 0],
    [2, 0],
    [1, -1],
    [1, 1],
    [Infinity, 0],
    [1, -Infinity],
  ]) {
    filter.mapPoint = [x, y];
    assert.ok(applyFilter(output, input, rect, -1, 0, filter, map));
    assert.equal(output.readable[0], red);
    assert.equal(reads, 0);
    assert.ok(map.releasedPixels);
  }

  filter.mapPoint = [1, 0];
  assert.ok(applyFilter(output, input, rect, -1, 0, filter, map));
  assert.equal(output.readable[0], blue);
  assert.equal(reads, 1);
  assert.equal(map.readable, texel);
  assert.equal(input.readable, pixels);
  map.uploaded();
  assert.ok(map.releasedPixels);
});

test("a displacement does not read a newer GPU copy of an offscreen map", () => {
  const map = new BitmapStore(1, 1, true, 0);
  let reads = 0;
  map.drawnOnGpu({
    version: 0,
    read() {
      reads++;
      return Uint32Array.of(0xffc08000);
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  });
  const input = new BitmapStore(2, 1, true, 0, Uint32Array.of(0xffff0000, 0xff0000ff));
  const output = new BitmapStore(1, 1, true, 0);
  const filter = filterDefaults("displacementMap");
  filter.componentX = 1;
  filter.scaleX = 4;
  const draw = (x: number) => {
    filter.mapPoint = [x, 0];
    assert.ok(applyFilter(output, input, { x: 0, y: 0, width: 2, height: 1 }, 0, 0, filter, map));
    return output.readable[0];
  };
  assert.equal(draw(1), 0xffff0000);
  assert.ok(map.newerOnGpu);
  assert.equal(reads, 0);
  assert.equal(draw(0), 0xff0000ff);
  assert.equal(reads, 1);
});

test("a rect far larger than the destination is filtered as far as the destination shows", () => {
  const dest = new BitmapStore(1, 1, true, 0);
  const tiny = new BitmapStore(1, 1, true, 0xffffffff);
  const started = performance.now();
  applyFilter(dest, tiny, { x: 0, y: 0, width: 1_000_000, height: 1_000_000 }, 0, 0, {
    ...filterDefaults("blur"),
    blurX: 4,
    blurY: 4,
  });
  // This tests the clipped work directly. The AS3 size check refuses a
  // rect this large before the kernel. A complete window repeats its pixel.
  assert.equal(dest.pixels[0] >>> 24, 255);
  assert.ok(performance.now() - started < 200);

  // AIR with a one-pixel source and destination, just below and at the
  // cutoff. The small boxes include the clear surround (255 to 63 to 15).
  const f = { ...filterDefaults("blur"), blurX: 4, blurY: 4 };
  for (const side of [1, 2, 3, 4, 7, 9, 13, 16, 24, 64, 256, 1024]) {
    applyFilter(dest, tiny, { x: 0, y: 0, width: side, height: side }, 0, 0, f);
    assert.equal(dest.pixels[0] >>> 24, side < 4 ? 15 : 255);
  }
});

/** A 5 by 5 opaque black source with one pixel of red `red`, convolved by a 3 by 3 kernel with a bias of 128. */
function spot(red: number, matrix: number[], divisor: number): number[] {
  const s = new BitmapStore(5, 5, false, 0);
  s.setPixel32(2, 2, (0xff000000 | (red << 16)) >>> 0);
  const d = new BitmapStore(5, 5, true, 0);
  applyFilter(d, s, { x: 0, y: 0, width: 5, height: 5 }, 0, 0, {
    ...filterDefaults("convolution"),
    matrixX: 3,
    matrixY: 3,
    matrix,
    divisor,
    bias: 128,
  });
  return [...d.pixels].map((p) => (p >>> 16) & 0xff);
}

test("a 3 by 3 kernel of whole weights takes adl's fixed-point way inside the bitmap", () => {
  // From 1.1 for weights all positive, past 2.0001 with a negative one, within 127 each way.
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, 1], 1.05), null);
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, 1], Math.fround(1.1)), -5957);
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, 1], 2), -32767);
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, 1], 9), 7282);
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, -1], 2), null);
  assert.equal(integerKernel([1, 1, 1, 1, 1, 1, 1, 1, -1], 3), 21846);
  assert.equal(integerKernel([0.5, 1, 1, 1, 1, 1, 1, 1, 1], 9), null);
  assert.equal(integerKernel([14, 14, 14, 14, 14, 14, 14, 14, 14], 100), 656);
  assert.equal(integerKernel([15, 15, 15, 15, 15, 15, 15, 15, 15], 100), null);

  // Its last tap reads the centre: the spot's mirror at (1, 1) has none of it, the centre twice.
  const box = spot(144, [1, 1, 1, 1, 1, 1, 1, 1, 1], 9);
  assert.equal(box[1 * 5 + 1], 128);
  assert.equal(box[2 * 5 + 2], 128 + 32);
  assert.equal(box[2 * 5 + 3], 128 + 16);
  // A divisor of 2 wraps the reciprocal to -1/2: the weights' sign turns.
  assert.equal(spot(64, [1, 1, 1, 1, 1, 1, 1, 1, 1], 2)[2 * 5 + 3], 128 - 32);
  // Past the bitmap's edge pixels the general way divides as it should.
  assert.equal(spot(64, [1, 1, 1, 1, 1, 1, 1, 1, 1], 2)[0], 128);
});

test("a convolution reads the source past its rect, and clamps or colours past the bitmap", () => {
  const s = new BitmapStore(4, 1, false, 0);
  for (let x = 0; x < 4; x++) {
    s.setPixel32(x, 0, (0xff000000 | ((x * 40) << 16)) >>> 0);
  }

  const shift = { ...filterDefaults("convolution"), matrixX: 3, matrixY: 1, matrix: [1, 0, 0] };
  const d = new BitmapStore(4, 1, true, 0);
  applyFilter(d, s, { x: 1, y: 0, width: 2, height: 1 }, 1, 0, shift);
  // Grown a pixel each way: x 0 to 3 of the source, each the pixel left of it, the first clamped.
  assert.deepEqual(
    [...d.pixels].map((p) => (p >>> 16) & 0xff),
    [0, 0, 40, 80],
  );

  applyFilter(d, s, { x: 1, y: 0, width: 2, height: 1 }, 1, 0, {
    ...shift,
    clamp: false,
    color: 0x00ff00,
    alpha: 1,
  });
  assert.equal(d.pixels[0], 0xff00ff00);
});

test("a convolution with no taps copies the source, from the corner of the rect the other size grows", () => {
  // The default filter, 0 by 0: a 2 by 2 red bitmap comes out as it went in.
  const red = new BitmapStore(2, 2, true, 0xffff0000);
  const d = new BitmapStore(2, 2, true, 0);
  applyFilter(d, red, { x: 0, y: 0, width: 2, height: 2 }, 0, 0, filterDefaults("convolution"));
  assert.deepEqual([...d.pixels], [0xffff0000, 0xffff0000, 0xffff0000, 0xffff0000]);

  // 0 by 3 grows the rect a row each way: the copy lands a row up, and is as tall as the rect.
  const s = new BitmapStore(1, 3, true, 0);
  s.setPixel32(0, 0, 0xff000001);
  s.setPixel32(0, 1, 0xff000002);
  s.setPixel32(0, 2, 0xff000003);
  const into = new BitmapStore(1, 4, true, 0xff0000ff);
  applyFilter(into, s, { x: 0, y: 1, width: 1, height: 1 }, 0, 2, {
    ...filterDefaults("convolution"),
    matrixY: 3,
  });
  assert.deepEqual([...into.pixels], [0xff0000ff, 0xff000002, 0xff000003, 0xff0000ff]);
});

test("a convolution with no taps copies in place from the pixels as they were", () => {
  const rgb = () => {
    const s = new BitmapStore(3, 1, true, 0);
    s.pixels.set([0xffff0000, 0xff00ff00, 0xff0000ff]);
    return s;
  };
  const empty = filterDefaults("convolution");
  const right = rgb();
  applyFilter(right, right, { x: 0, y: 0, width: 2, height: 1 }, 1, 0, empty);
  assert.deepEqual([...right.pixels], [0xffff0000, 0xffff0000, 0xff00ff00]);
  const left = rgb();
  applyFilter(left, left, { x: 1, y: 0, width: 2, height: 1 }, 0, 0, empty);
  assert.deepEqual([...left.pixels], [0xff00ff00, 0xff0000ff, 0xff0000ff]);
});

test("a filter's rect grows as adl's generateFilterRect grows it", () => {
  const r = { x: 150, y: 150, width: 20, height: 20 };
  const grown = (f: Parameters<typeof filterRect>[1]) => {
    const g = filterRect(r, f);
    return [r.x - g.x, r.y - g.y, g.x + g.width - r.x - r.width, g.y + g.height - r.y - r.height];
  };
  // From adl: blur and glow at qualities 1, 2, 3, 15; a blur under 1 counts as 1.
  const cases: [number, number, number, number][] = [
    [0, 1, 1, 1],
    [2, 1, 1, 2],
    [4.5, 1, 3, 3],
    [6, 2, 7, 7],
    [255, 2, 268, 268],
    [2.5, 3, 4, 4],
    [255, 3, 345, 345],
    [0, 15, 4, 4],
    [7.5, 15, 27, 27],
  ];
  for (const [blur, quality, blurGrows, glowGrows] of cases) {
    assert.equal(grown({ ...filterDefaults("blur"), blurX: blur, quality })[0], blurGrows);
    assert.equal(grown({ ...filterDefaults("glow"), blurX: blur, quality })[0], glowGrows);
  }

  assert.equal(grown({ ...filterDefaults("blur"), quality: 0 })[0], 0);
  // A shadow grows by its offset on the side it moves to, never inward; a bevel by its size both ways.
  const shadow = { ...filterDefaults("dropShadow"), blurX: 2, blurY: 2, distance: 3.5 };
  assert.deepEqual(grown({ ...shadow, angle: 0 }), [0, 2, 5, 2]);
  assert.deepEqual(grown({ ...shadow, angle: 210 }), [6, 4, 0, 0]);
  assert.deepEqual(grown({ ...shadow, distance: -3.5, angle: 90 }), [2, 6, 2, 0]);
  const bevel = {
    ...filterDefaults("bevel"),
    blurX: 3,
    blurY: 5,
    quality: 2,
    distance: 6,
    angle: 30,
  };
  assert.deepEqual(grown(bevel), [9, 9, 9, 9]);
});

test("the bitmap of a display object's filters on the stage rounds a glow's reach half up", () => {
  const r = { x: 0, y: 0, width: 10, height: 10 };
  const reach = (kind: FilterKind, blur: number, quality: number, onScreen: boolean) =>
    -filterRect(r, { ...filterDefaults(kind), blurX: blur, blurY: blur, quality }, onScreen).x;
  // From adl, alpha-mode children clearing all their bitmap: where a glow's spread plus a half is
  // a half, its rect rounds it to even and its bitmap up; a blur's are alike.
  const cases: [number, number, number, number][] = [
    [2, 1, 2, 2],
    [4, 1, 2, 3],
    [6, 1, 4, 4],
    [8, 1, 4, 5],
    [32, 1, 16, 17],
    [4, 2, 5, 5],
    [3, 3, 5, 5],
  ];
  for (const [blur, quality, rect, bitmap] of cases) {
    assert.equal(reach("glow", blur, quality, false), rect);
    assert.equal(reach("glow", blur, quality, true), bitmap);
    const shadow = {
      ...filterDefaults("dropShadow"),
      blurX: blur,
      blurY: blur,
      quality,
      distance: 0,
    };
    assert.equal(-filterRect(r, shadow, true).x, bitmap);
    assert.equal(reach("blur", blur, quality, true), reach("blur", blur, quality, false));
  }
});

test("adl's refusals of a filter's rect: NaN, an edge as far as it goes, and sizes past its buffers", () => {
  const kinds: FilterKind[] = [
    "colorMatrix",
    "blur",
    "glow",
    "dropShadow",
    "convolution",
    "bevel",
    "displacementMap",
  ];
  // A convolution of 3 by 3, which reaches a pixel round, as adl's probes had it.
  const of = (kind: FilterKind) => ({ ...filterDefaults(kind), matrixX: 3, matrixY: 3 });
  const refused = (r: number[], f = of) =>
    kinds
      .filter(
        (kind) =>
          filterRefusal(pixelRect(r[0], r[1], r[2], r[3]), f(kind), {
            x: 0,
            y: 0,
            width: 16,
            height: 16,
          }) !== 0,
      )
      .join(" ");
  assert.equal(refused([NaN, 2, 3, 3]), "blur glow convolution bevel displacementMap");
  assert.equal(
    refused([2, NaN, 3, 3], (kind) => ({ ...of(kind), distance: 0 })),
    "blur glow dropShadow convolution bevel displacementMap",
  );
  assert.equal(refused([-Infinity, 2, 3, 3]), "bevel displacementMap");
  assert.equal(refused([-(2 ** 29), 2, 3, 3]), "");
  for (const r of [
    [2, 2, NaN, 3],
    [2, 2, 3, Infinity],
    [2, 2, -1e20, 3],
    [-1e9, 2, 2e9, 3],
    [2, 2, 108e6, 1],
    [2, 2, 23171, 23171],
  ]) {
    assert.equal(refused(r), "colorMatrix blur glow dropShadow convolution", `${r}`);
  }
  // A glow blurs 6 pixels round it by default, past 2^29.
  assert.equal(refused([2, 2, 106e6, 1]), "glow");
  assert.equal(refused([2, 2, 23170, 23170]), "blur glow dropShadow convolution");
});

test("a shadow's or a bevel's distance past what adl holds: wrapped, stopped, refused, or cleared", () => {
  const src = { x: 0, y: 0, width: 8, height: 8 };
  const shadow = (distance: number, angle: number, inner = false) => ({
    ...filterDefaults("dropShadow"),
    distance,
    angle,
    inner,
    blurX: 2,
    blurY: 2,
  });
  const bevel = (distance: number, angle: number) => ({
    ...filterDefaults("bevel"),
    distance,
    angle,
    blurX: 2,
    blurY: 2,
  });
  // 2^23 - 1 across wraps round to -2^23 - 256, which a reach of 2 makes -8388866; adl's
  // angle, a hair off, reaches a pixel up too.
  assert.deepEqual(filterRect(src, shadow(8388607, 0)), {
    x: -8388866,
    y: -3,
    width: 8388874,
    height: 12,
  });
  // Exactly half a 256th behind an even offset. Rounding the tie
  // with a bitwise mask would wrap a negative distance to the right.
  assert.deepEqual(filterRect(src, shadow(-8388710 - 1 / 512, 0)), {
    x: -8388712,
    y: -2,
    width: 8388720,
    height: 12,
  });
  // The biased fixed-point offset truncates towards zero. It changes
  // direction at -256 pixels and overflows at 2^23 - 256.
  assert.equal(filterRect(src, shadow(-255.5, 0)).x, -258);
  assert.equal(filterRect(src, shadow(-256.5, 0)).x, -258);
  assert.equal(filterRect(src, shadow(-257.5, 0)).x, -259);
  assert.equal(filterRect(src, shadow(8388352 - 2 / 512, 0)).x, 0);
  assert.equal(filterRect(src, shadow(8388352 - 1 / 512, 0)).x, -8388866);
  assert.equal(filterRect(src, bevel(-257.5, 90)).y, -259);
  assert.deepEqual(filterRect(src, shadow(4e9, 0)), {
    x: -8388866,
    y: -30,
    width: 8388874,
    height: 38,
  });
  assert.deepEqual(filterRect(src, shadow(1e11, 90)), {
    x: 0,
    y: -8388866,
    width: 689,
    height: 8388874,
  });
  assert.deepEqual(filterRect(src, shadow(8388900, 180)), {
    x: -8388866,
    y: -2,
    width: 8388874,
    height: 12,
  });
  assert.deepEqual(filterRect(src, shadow(1000, 180)), {
    x: -1002,
    y: -2,
    width: 1010,
    height: 12,
  });

  const refusal = (f: ReturnType<typeof filterDefaults>) => filterRefusal(src, f, src);
  assert.deepEqual(
    [
      refusal(shadow(1e5, 45)),
      refusal(shadow(1e5, 45, true)),
      refusal(shadow(1e9, 0)),
      refusal(shadow(8e9, 0)),
      refusal(shadow(Infinity, 0)),
      refusal(shadow(Number.NaN, 0)),
      refusal(shadow(Number.NaN, 0, true)),
      refusal(shadow(3, Number.NaN)),
      refusal(bevel(1e5, 45)),
      refusal(bevel(1e9, 0)),
      refusal(bevel(Infinity, 0)),
      refusal(bevel(Number.NaN, 0)),
    ],
    [2015, 0, 0, 2015, 2015, 2015, 0, 2015, 2077, 0, 2077, 0],
  );

  // An outer shadow cast as far as an offset goes writes the rect empty, its source too,
  // and works on no more than the destination shows.
  const dest = new BitmapStore(8, 8, true, 0xff0000ff);
  const square = new BitmapStore(8, 8, true, 0);
  square.fillRect({ x: 2, y: 2, width: 4, height: 4 }, 0xffff0000);
  applyFilter(dest, square, src, 0, 0, shadow(1e9, 0));
  assert.ok(dest.pixels.every((p) => p === 0));
  // A bevel so far off has nothing to light: the source as it was.
  const lit = new BitmapStore(8, 8, true, 0);
  applyFilter(lit, square, src, 0, 0, bevel(1e9, 0));
  assert.deepEqual([...lit.pixels], [...square.pixels]);
});
