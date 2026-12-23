// Gradients as Flash draws them: its pixels under adl, read back through
// getPixel32, for the ramp, the spreads and the radial gradient's centre.
import assert from "node:assert/strict";
import { test } from "node:test";
import { unmultiply } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  drawnFocal,
  index,
  leastEntry,
  radialIndex,
  radialPixels,
  ramp,
  rampRecord,
  transformsStops,
} from "../../../../packages/player/dist/display/gradients.js";
import { RAMP_BYTES, RAMP_COLORS, rampOf } from "../../../../packages/render/dist/index.js";

const at = [0, 1, 2, 9, 40, 41, 70, 100, 101, 160, 220, 221, 254, 255];
const read = (colors: Uint32Array) =>
  at.map((i) => unmultiply(colors[i]).toString(16).padStart(8, "0"));
const stops = (...s: [number, number][]) => s.map(([ratio, color]) => ({ ratio, color }));

test("a ramp is Flash's: straight interpolation truncated, premultiplied as c * (a + 1) >> 8", () => {
  // Red to green, opaque to clear.
  assert.deepEqual(read(ramp(stops([0, 0xffff0000], [255, 0x0000ff00]), false)), [
    "ffff0000",
    "fefe0000",
    "fdfd0100",
    "f6f50800",
    "d7d62700",
    "d6d52900",
    "b9b84500",
    "9b9b6300",
    "9a9a6500",
    "5f5ea100",
    "231ddb00",
    "221ee100",
    "0100ff00",
    "00000000",
  ]);
  // Three stops at uneven ratios, the middle half transparent: the first colour up to the first.
  assert.deepEqual(
    read(ramp(stops([40, 0xff000000], [100, 0x7fff8000], [220, 0xffffffff]), false)),
    [
      "ff000000",
      "ff000000",
      "ff000000",
      "ff000000",
      "ff000000",
      "fc030100",
      "bf7f4000",
      "7fff8000",
      "80ff8102",
      "bffebe7f",
      "ffffffff",
      "ffffffff",
      "ffffffff",
      "ffffffff",
    ],
  );
  // Linear RGB: through sRGB's linear light, the ends too, which takes 255 to 254.
  assert.deepEqual(read(ramp(stops([0, 0xffff0000], [255, 0xff0000ff]), true)), [
    "fffe0000",
    "fffe000c",
    "fffe0015",
    "fffb0034",
    "ffec006e",
    "ffec006f",
    "ffdd008e",
    "ffcc00a8",
    "ffcc00a8",
    "ffa400cf",
    "ff6700ee",
    "ff6600ef",
    "ff0c00fe",
    "ff0000fe",
  ]);
  // No stops: black. A ratio that goes back spans one entry, of the colour before it, and the
  // last colour goes on from there to the end.
  assert.equal(ramp([], false)[128], 0xff000000);
  const unsorted = ramp(stops([0, 0xff000000], [200, 0xffffffff], [100, 0xffff0000]), false);
  assert.deepEqual(
    [unsorted[200], unsorted[240]].map((p) => p.toString(16)),
    ["ffffffff", "ffff0000"],
  );
});

test("a ramp is spanned in integers, a span taking one entry at least, as adl's read back", () => {
  // Opaque stops at their ratios; the entries asked for, as adl draws them a pixel each.
  const entries = (s: [number, number][], linearRgb: boolean, ks: number[]) => {
    const r = ramp(
      s.map(([ratio, color]) => ({ ratio, color: (0xff000000 | color) >>> 0 })),
      linearRgb,
    );
    return ks.map((k) => (r[k] & 0xffffff).toString(16).padStart(6, "0"));
  };
  // 209 + (5 - 209) * 140 / 255 is 97 whole, which a double's 140 / 255 takes to 96.
  assert.deepEqual(
    entries(
      [
        [0, 0x1c47d1],
        [255, 0xa1e405],
      ],
      false,
      [140],
    ),
    ["659d61"],
  );
  assert.deepEqual(
    entries(
      [
        [17, 0x3b7ab8],
        [251, 0x7e1a16],
      ],
      false,
      [160],
    ),
    ["633f55"],
  );
  // A span of no width takes one entry, its first stop's colour, and so does one that goes back.
  const red = 0xff0000;
  const green = 0x00ff00;
  const blue = 0x0000ff;
  assert.deepEqual(
    entries(
      [
        [100, red],
        [100, green],
        [200, blue],
      ],
      false,
      [100, 101, 102],
    ),
    ["ff0000", "ff0000", "00f905"],
  );
  assert.deepEqual(
    entries(
      [
        [100, red],
        [50, green],
        [200, blue],
      ],
      false,
      [101, 102],
    ),
    ["ff0000", "00a658"],
  );
  assert.deepEqual(
    entries(
      [
        [0, red],
        [0, green],
      ],
      false,
      [0, 1, 2],
    ),
    ["ff0000", "ff0000", "00ff00"],
  );
  assert.deepEqual(
    entries(
      [
        [254, red],
        [254, green],
      ],
      false,
      [255],
    ),
    ["ff0000"],
  );
  // One that ends behind where the ramp has got to is carried past its end, wrapped into bytes.
  assert.deepEqual(
    entries(
      [
        [10, 0x204060],
        [10, 0x406080],
        [11, 0xc0a080],
      ],
      false,
      [11, 12, 13],
    ),
    ["204060", "40e080", "c0a080"],
  );
  assert.deepEqual(
    entries(
      [
        [100, red],
        [101, green],
        [101, blue],
        [102, 0x808080],
      ],
      false,
      [102, 103, 104],
    ),
    ["00ff00", "000001", "808080"],
  );
  // Linear RGB through 8-bit linear light both ways, the stops' own colours too.
  assert.deepEqual(
    entries(
      [
        [33, 0x6246ff],
        [234, 0x4c512a],
      ],
      true,
      [0],
    ),
    ["6144fe"],
  );
  assert.deepEqual(
    entries(
      [
        [10, 0x204060],
        [10, 0x406080],
        [11, 0xc0a080],
      ],
      true,
      [11, 12, 13],
    ),
    ["1c3f5e", "fec97f", "bf9f7f"],
  );
});

test("pad clamps, repeat wraps and reflect mirrors the ramp's index", () => {
  // A 64 pixel gradient, read at pixel corners x, is 4x into the ramp.
  const indices = (spread: number) =>
    [60, 63, 64, 65, 127, 128].map((x) => index((x * 4) / 256, spread));
  assert.deepEqual(indices(0), [240, 252, 255, 255, 255, 255]);
  assert.deepEqual(indices(2), [240, 252, 0, 4, 252, 0]);
  assert.deepEqual(indices(1), [240, 252, 255, 251, 3, 0]);
});

test("a radial gradient's centre is the first stop, a focal point off it the last", () => {
  const colors = ramp(stops([0, 0xff000000], [255, 0xffffffff]), false);
  // The square to 20 by 20 pixels centred at (10, 10), over a 20 by 20 region.
  const m = { a: 20 / 1638.4, b: 0, c: 0, d: 20 / 1638.4, tx: 10, ty: 10 };
  const region = { x: 0, y: 0, width: 20, height: 20 };
  const centred = radialPixels(colors, m, 0, 0, region, 20, 20);
  assert.equal(centred[10 * 20 + 10], colors[8]);
  // 4 pixels out of a radius of 10: 0.4 of the way, entry 102.4, rounded.
  assert.equal(centred[10 * 20 + 14], colors[102]);
  // The focus at 0.5, (15, 10): the last stop there, as Flash draws it.
  const focal = radialPixels(colors, m, 0.5, 0, region, 20, 20);
  assert.equal(focal[10 * 20 + 15], 0xffffffff);
});

test("a radial gradient's place is rounded to its entry, and a padded one centred reads 8 at least", () => {
  // As adl draws them: a 1024 pixel radius along its centre row reads 8 out to a place of 8.25
  // entries and 9 from 8.5; a focus off the centre reads 3 beside it; repeated, the centre is 0.
  assert.equal(radialIndex(8.25 / 256, 0, 0), 8);
  assert.equal(radialIndex(8.5 / 256, 0, 0), 9);
  assert.equal(radialIndex(9.25 / 256, 0, 0), 9);
  assert.equal(radialIndex(0, 0, 0), 8);
  assert.equal(radialIndex(3.2 / 256, 0, 0.5), 3);
  assert.equal(radialIndex(0, 2, 0), 0);
  assert.equal(radialIndex(255.6 / 256, 2, 0), 0);
  assert.equal(radialIndex(2, 0, 0), 255);
  assert.equal(leastEntry({ radial: true, spread: 0, focal: 0 }), 8);
  assert.equal(leastEntry({ radial: true, spread: 1, focal: 0 }), 0);
  assert.equal(leastEntry({ radial: true, spread: 0, focal: 0.5 }), 0);
  assert.equal(leastEntry({ radial: false, spread: 0, focal: 0 }), 0);
});

test("a focal point is drawn 250 of 256 out at most, as adl draws one on the circle", () => {
  assert.equal(drawnFocal(0.5), 0.5);
  assert.equal(drawnFocal(250 / 256), 250 / 256);
  assert.equal(drawnFocal(251 / 256), 250 / 256);
  assert.equal(drawnFocal(-1), -250 / 256);
});

test("a radial gradient whose matrix collapses the plane is the colour at its centre throughout", () => {
  const colors = ramp(stops([0, 0xff000000], [255, 0xffffffff]), false);
  const region = { x: 0, y: 0, width: 20, height: 20 };
  for (const m of [
    { a: 0, b: 0, c: 0, d: 0, tx: 10, ty: 10 },
    { a: 0.02, b: 0.01, c: 0.04, d: 0.02, tx: -300, ty: 0 },
  ]) {
    // The centre's entry, 8; seen from a focus at 0.5, the centre is a third of the way.
    assert.deepEqual(new Set(radialPixels(colors, m, 0, 0, region, 20, 20)), new Set([colors[8]]));
    assert.deepEqual(
      new Set(radialPixels(colors, m, 0.5, 0, region, 20, 20)),
      new Set([colors[85]]),
    );
  }
});

test("a colour transform clamping a stop is taken into the stops, which the ramp then spans", () => {
  const ct = (aMul: number, aAdd: number, rAdd = 0) => ({
    rMul: 1,
    gMul: 1,
    bMul: 1,
    aMul,
    rAdd,
    gAdd: 0,
    bAdd: 0,
    aAdd,
  });
  const fade = stops([0, 0xff0000ff], [255, 0x000000ff]);
  // Within 0 to 255 at every stop, transforming each pixel of the ramp is the same.
  assert.equal(transformsStops(fade, false, ct(0.5, 0)), false);
  assert.equal(transformsStops(fade, false, ct(1, 0, 255)), false);
  assert.equal(transformsStops(fade, false, ct(1, 0, -1)), true);
  assert.equal(transformsStops(fade, false, ct(1, -128)), true);
  assert.equal(transformsStops(fade, false, ct(2, -128)), true);
  // Spanned in linear light, any change of colour; alpha is spanned straight.
  assert.equal(transformsStops(fade, true, ct(0.5, 0)), false);
  assert.equal(transformsStops(fade, true, ct(1, 0, 1)), true);
  // Alpha 255 to 0 offset by -128 spans 127 to 0, not 127 to 0 by the middle (gradient-color-transforms).
  const transformed = (offset: number, multiplier: number) => {
    const record = new Uint8Array(RAMP_BYTES);
    rampRecord(record, fade, false, ct(multiplier, offset));
    return record;
  };
  const colors = (record: Uint8Array) => [...record.subarray(RAMP_COLORS, RAMP_COLORS + 8)];
  assert.deepEqual(colors(transformed(-128, 1)), [0, 0, 255, 0x7f, 0, 0, 255, 0]);
  assert.equal(rampOf(transformed(-128, 1), new Uint32Array(256))[128] >>> 24, 63);
  assert.deepEqual(colors(transformed(-128, 2)), [0, 0, 255, 0xff, 0, 0, 255, 0]);
});

test("a ramp spanned swapped is the ramp with red and blue swapped in each entry", () => {
  let seed = 3;
  const random = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 4294967296;
  };
  for (let n = 0; n < 500; n++) {
    const count = 1 + Math.floor(random() * 4);
    const ratios = Array.from({ length: count }, () => Math.floor(random() * 256)).sort(
      (a, b) => a - b,
    );
    const s = ratios.map((ratio) => ({ ratio, color: Math.floor(random() * 4294967296) >>> 0 }));
    for (const linear of [false, true]) {
      const argb = ramp(s, linear);
      const swapped = ramp(s, linear, new Uint32Array(256), true);
      for (let i = 0; i < 256; i++) {
        const c = argb[i];
        const expected = ((c & 0xff00ff00) | ((c >>> 16) & 0xff) | ((c & 0xff) << 16)) >>> 0;
        assert.equal(swapped[i], expected, `entry ${i} of ${JSON.stringify(s)}`);
      }
    }
  }
});
