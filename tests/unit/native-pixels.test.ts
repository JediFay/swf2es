// BitmapData's pixel operations in the render module (pixels.zig), held to
// the JS the player had (player/bitmap/pixels-reference.ts) on random
// bitmaps, rects and arguments: copies onto other bitmaps and onto their
// own, moved any way, so that a pixel reads what the pixels before it wrote;
// bitmaps large enough to be done in several bands; transparent and opaque.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BitmapKernel,
  transferRows,
  WORDS_PLAIN,
  WORDS_PREMULTIPLY,
  WORDS_SOLID,
  WORDS_UNMULTIPLY,
} from "@swf2es/native/render";
import { BitmapStore, premultiply, readColor } from "../../packages/player/dist/bitmap/bitmap.js";
import { applyFilter } from "../../packages/player/dist/bitmap/filters.js";
import { bitmapKernel } from "../../packages/player/dist/bitmap/kernel.js";
import {
  colorTransform,
  copyChannel,
  histogram,
  merge,
  noise,
  paletteMap,
  perlinNoise,
  threshold,
} from "../../packages/player/dist/bitmap/ops.js";
import { filterDefaults } from "../../packages/player/dist/display/filters.js";
import {
  colorMatrixReference,
  colorTransformReference,
  copyChannelReference,
  mergeReference,
  noiseReference,
  paletteMapReference,
  perlinNoiseReference,
} from "./player/bitmap/pixels-reference.ts";

function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A store of random premultiplied pixels, a third of them translucent. */
function store(r: () => number, w: number, h: number, transparent: boolean): BitmapStore {
  const s = new BitmapStore(w, h, transparent, 0);
  for (let i = 0; i < s.pixels.length; i++) {
    const a = !transparent || r() < 0.6 ? 255 : Math.floor(r() * 256);
    const c = Math.floor(r() * 0x1000000);
    s.pixels[i] = s.premultiplied(((a << 24) | c) >>> 0);
  }

  return s;
}

/** Two pairs of stores alike, the destination either the source or another, for the op and its reference. */
function pairs(r: () => number, w: number, h: number, same: boolean) {
  const transparent = r() < 0.7;
  const source = store(r, w, h, transparent);
  const dest = same ? source : store(r, w + 3, h + 2, r() < 0.7);
  const clone = (s: BitmapStore) => {
    const c = new BitmapStore(s.width, s.height, s.transparent, 0);
    c.pixels.set(s.pixels);
    return c;
  };
  const source2 = clone(source);
  const dest2 = same ? source2 : clone(dest);
  return { source, dest, source2, dest2 };
}

function rect(r: () => number, w: number, h: number) {
  return {
    x: Math.floor(r() * (w + 4)) - 2,
    y: Math.floor(r() * (h + 4)) - 2,
    width: Math.floor(r() * (w + 2)),
    height: Math.floor(r() * (h + 2)),
  };
}

test("copyChannel, merge and paletteMap copy as the reference does, onto their own bitmap too", () => {
  const r = random(41);
  const tables = [0, 1, 2, 3].map(() =>
    Uint32Array.from({ length: 256 }, () => Math.floor(r() * 2 ** 32)),
  ) as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
  for (let k = 0; k < 1500; k++) {
    const w = 1 + Math.floor(r() * 24);
    const h = 1 + Math.floor(r() * 20);
    const same = r() < 0.4;
    const { source, dest, source2, dest2 } = pairs(r, w, h, same);
    const area = rect(r, w, h);
    const dx = Math.floor(r() * 9) - 4;
    const dy = Math.floor(r() * 9) - 4;
    const kind = k % 3;
    if (kind === 0) {
      const channels = [1, 2, 4, 8, 3, 0];
      const from = channels[Math.floor(r() * channels.length)];
      const to = channels[Math.floor(r() * 4)];
      copyChannel(dest, source, area, dx, dy, from, to);
      copyChannelReference(dest2, source2, area, dx, dy, from, to);
    } else if (kind === 1) {
      const pick = () => [0, 128, 256, 257, -257 >>> 0, 2 ** 32 - 1][Math.floor(r() * 6)];
      const muls: [number, number, number, number] = [pick(), pick(), pick(), pick()];
      merge(dest, source, area, dx, dy, muls);
      mergeReference(dest2, source2, area, dx, dy, muls);
    } else {
      paletteMap(dest, source, area, dx, dy, tables);
      paletteMapReference(dest2, source2, area, dx, dy, tables);
    }

    assert.deepEqual(dest.pixels, dest2.pixels, `case ${k} (kind ${kind}, same ${same})`);
  }
});

test("copyChannel, merge and paletteMap read reduced alpha on opaque stores as stored", () => {
  // adl, after setting the two alphas to half plus nine, in an opaque bitmap.
  const source = new BitmapStore(9, 1, false, 0);
  source.pixels.fill(0x88506c2f);
  source.holdsAlpha = true;
  const area = { x: 0, y: 0, width: 9, height: 1 };
  const make = () => {
    const dest = new BitmapStore(9, 1, false, 0);
    dest.pixels.fill(0x885b6d7f);
    dest.holdsAlpha = true;
    return dest;
  };
  for (const [from, to, result] of [
    [1, 1, 0xff506d7f],
    [8, 1, 0xff886d7f],
    [8, 2, 0xff5b887f],
    [1, 8, 0xff5b6d7f],
  ]) {
    const dest = make();
    copyChannel(dest, source, area, 0, 0, from, to);
    assert.deepEqual(dest.pixels, new Uint32Array(9).fill(result));
  }

  const merged = make();
  merge(merged, source, area, 0, 0, [127, 201, 57, 51]);
  assert.deepEqual(merged.pixels, new Uint32Array(9).fill(0xff556c6d));
  const mapped = make();
  paletteMap(mapped, source, area, 0, 0, [
    Uint32Array.from({ length: 256 }, (_, k) => k * 7919),
    Uint32Array.from({ length: 256 }, (_, k) => k << 8),
    Uint32Array.from({ length: 256 }, (_, k) => k),
    Uint32Array.from({ length: 256 }, (_, k) => k << 24),
  ]);
  assert.deepEqual(mapped.pixels, new Uint32Array(9).fill(0xff0a16df));
});

test("copies read earlier writes across four-pixel groups and partial tails", () => {
  const rand = random(34902);
  const word = () => Math.floor(rand() * 2 ** 32);
  const tables = [0, 1, 2, 3].map(() => Uint32Array.from({ length: 256 }, word)) as [
    Uint32Array,
    Uint32Array,
    Uint32Array,
    Uint32Array,
  ];
  for (const transparent of [false, true]) {
    for (let shift = -6; shift <= 6; shift++) {
      for (let width = 1; width <= 21; width++) {
        const w = width + 12;
        const original = store(rand, w, 3, transparent);
        if (!transparent) {
          original.holdsAlpha = true;
          original.pixels.set(Uint32Array.from({ length: w * 3 }, word));
        }

        const area = { x: 6, y: 0, width, height: 3 };
        const dx = 6 + shift;
        for (const kind of ["channel", "merge", "palette"]) {
          const a = original.clone();
          const b = original.clone();
          switch (kind) {
            case "channel":
              copyChannel(a, a, area, dx, 0, 4, 1);
              copyChannelReference(b, b, area, dx, 0, 4, 1);
              break;
            case "merge": {
              const muls: [number, number, number, number] = [word(), word(), word(), word()];
              merge(a, a, area, dx, 0, muls);
              mergeReference(b, b, area, dx, 0, muls);
              break;
            }
            case "palette":
              paletteMap(a, a, area, dx, 0, tables);
              paletteMapReference(b, b, area, dx, 0, tables);
              break;
          }

          assert.deepEqual(a.pixels, b.pixels, `${kind} by ${shift} of width ${width}`);
        }
      }
    }
  }
});

test("a copy of a large bitmap onto itself, moved, matches the reference across its bands", () => {
  const r = random(7);
  for (const [dx, dy] of [
    [3, 2],
    [-5, 1],
    [0, -4],
    [200, 0],
  ]) {
    const { source, source2 } = pairs(r, 900, 700, true);
    const area = { x: 0, y: 0, width: 900, height: 700 };
    merge(source, source, area, dx, dy, [100, 200, 30, 256]);
    mergeReference(source2, source2, area, dx, dy, [100, 200, 30, 256]);
    assert.deepEqual(source.pixels, source2.pixels, `moved ${dx}, ${dy}`);
  }
});

test("whole rows transfer as bands, including the last partial band and subarray offsets", () => {
  const kernel = new BitmapKernel();
  const width = 512;
  const height = 515;
  const n = width * height;
  const source = Uint32Array.from({ length: n + width }, (_, i) => 0xff000000 | i);
  const buffer = new Uint32Array(n + 2 * width + 16).fill(0x80402010);
  const into = buffer.subarray(8, -8);
  const expected = buffer.slice();
  expected.set(source.subarray(width), 8 + width);

  const transfers: number[] = [];
  into.set = (pixels, offset) => {
    transfers.push(pixels.length);
    Uint32Array.prototype.set.call(into, pixels, offset);
  };

  const region = { x: 0, y: 1, width, height };
  assert.ok(kernel.copy(into, width, source, width, region, 0, 1, true, { op: "over" }));
  assert.deepEqual(buffer, expected);
  assert.ok(transfers.length > 1 && transfers.length < height);
  assert.ok(transfers.every((length) => length % width === 0));
  assert.equal(
    transfers.reduce((a, b) => a + b),
    n,
  );
});

test("a short pixel view neither reads the preceding band nor commits a partial copy", () => {
  const kernel = new BitmapKernel();
  const region = { x: 0, y: 0, width: 512, height: 515 };
  const n = region.width * region.height;
  const from = new Uint32Array(n).fill(0xff234567);
  const into = new Uint32Array(n);
  const op = {
    op: "threshold" as const,
    comparison: 0,
    mask: 0xffffffff,
    target: 0,
    fill: 0,
    copySource: true,
  };
  const copy = (dest: Uint32Array, src: Uint32Array, stride = 512, sx = 0, sy = 0) =>
    kernel.copyBands(dest, 512, src, stride, region, sx, sy, true, op);
  assert.deepEqual(copy(into, from), { row: region.height, matches: 0 });
  assert.deepEqual(into, from);

  const none = { row: 0, matches: 0 };
  into.fill(0x10203040);
  const original = into.slice();
  assert.deepEqual(copy(into, from.subarray(0, 0)), none);
  assert.deepEqual(copy(into, from.subarray(1)), none);
  assert.deepEqual(copy(into.subarray(0, -1), from), none);
  assert.deepEqual(copy(into, from, 511), none);
  assert.deepEqual(copy(into, from, 512, -1), none);
  // The untyped caller may omit a coordinate. It must not be checked
  // with a default and then used as supplied.
  assert.deepEqual(
    Reflect.apply(kernel.copyBands, kernel, [into, 512, from, 512, region, undefined, 0, true, op]),
    none,
  );
  assert.deepEqual(copy(into, from, 512, 0, 1), none);
  assert.equal(kernel.transform(into.subarray(1), 512, region, [0, 0, 0, 0], [0, 0, 0, 0]), false);
  assert.deepEqual(into, original);
});

test("incomplete palette tables cannot use entries from an earlier copy", () => {
  const kernel = new BitmapKernel();
  const into = new Uint32Array(1);
  const from = new Uint32Array([0xff0000ff]);
  const region = { x: 0, y: 0, width: 1, height: 1 };
  const table = new Uint32Array(256);
  const copy = (blue: Uint32Array) =>
    kernel.copy(into, 1, from, 1, region, 0, 0, true, {
      op: "palette",
      tables: [table, table, blue, table],
    });
  assert.ok(copy(new Uint32Array(256).fill(0xff123456)));
  assert.equal(into[0], 0xff123456);

  into[0] = 0;
  assert.equal(copy(table.subarray(1)), false);
  assert.equal(into[0], 0);
});

test("copyPixels with an alpha bitmap matches separate rows across tiles, cropped masks and bands", () => {
  const r = random(57);
  for (const [w, h] of [
    [64, 64],
    [63, 47],
    [513, 400],
  ]) {
    const source = store(r, w + 4, h + 1, true);
    const alpha = store(r, w + 2, h + 5, true);
    for (let i = 0; i < w; i++) {
      // Also exercise clear pixels with colour, and colours above alpha.
      source.pixels[source.width + i + 1] = (i << 24) | 0xff807f;
      alpha.pixels[alpha.width * 4 + i + 2] = ((i & 255) << 24) >>> 0;
    }

    for (const [transparent, merge] of [
      [true, true],
      [false, false],
      [true, false],
    ]) {
      for (const use of ["offset", "cropped", "source", "destination"]) {
        const into = store(r, w + 6, h + 2, transparent);
        const expected = new BitmapStore(
          into.width,
          into.height,
          transparent,
          0,
          into.pixels.slice(),
        );
        const mask = use === "source" ? source : use === "destination" ? into : alpha;
        const ax = use === "cropped" ? -3 : 2;
        const ay = use === "offset" ? 4 : 0;
        const area = { x: 1, y: 1, width: w, height: h };
        into.copyPixels(source, area, 3, 1, merge, mask, ax, ay);

        // A single row stays in the player's scalar path.
        for (let y = 0; y < h; y++) {
          const row = { ...area, y: y + 1, height: 1 };
          expected.copyPixels(
            source,
            row,
            3,
            1 + y,
            merge,
            mask === into ? expected : mask,
            ax,
            ay + y,
          );
        }

        assert.deepEqual(into.pixels, expected.pixels, `${w}×${h} ${use} ${transparent} ${merge}`);
      }
    }
  }
});

test("threshold counts and writes the same as separate rows over all six comparisons", () => {
  const r = random(148);
  for (const w of [128, 129, 130, 131]) {
    const h = 45;
    const source = store(r, w + 3, h + 4, true);
    for (const op of ["<", "<=", ">", ">=", "!=", "=="]) {
      for (const transparent of [true, false]) {
        for (const copy of [true, false]) {
          const into = store(r, w + 13, h + 7, transparent);
          const expected = new BitmapStore(
            into.width,
            into.height,
            transparent,
            0,
            into.pixels.slice(),
          );
          const area = { x: 2, y: 1, width: w, height: h };
          const value = source.pixels[2 * source.width + 3];
          const mask = copy ? 0xfff80000 : 0x80f000ff;
          const fill = 0x70123abc;
          const hits = threshold(into, source, area, 5, 6, op, value, fill, mask, copy);
          let total = 0;
          for (let y = 0; y < h; y++) {
            total += threshold(
              expected,
              source,
              { ...area, y: y + 1, height: 1 },
              5,
              6 + y,
              op,
              value,
              fill,
              mask,
              copy,
            );
          }

          const label = JSON.stringify({ w, op, transparent, copy });
          assert.equal(hits, total, label);
          assert.deepEqual(into.pixels, expected.pixels, label);
        }
      }
    }
  }
});

test("in-place threshold reads through writes even across a large overlapping area", () => {
  const b = new BitmapStore(257, 1024, true, 0);
  b.pixels[0] = 0xff111111;
  const area = { x: 0, y: 0, width: 257, height: 1023 };
  assert.equal(threshold(b, b, area, 0, 1, ">", 0, 0xff123456, 0xffffffff, true), 1023);
  assert.equal(b.pixels[b.pixels.length - b.width], 0xff123456);
  assert.equal(b.pixels[b.pixels.length - b.width + 1], 0);
});

test("histogram counts cropped bands and a scalar tail, including unconverted channels", () => {
  const kernel = new BitmapKernel();
  const stride = 518;
  const pixels = new Uint32Array(stride * 525);
  const area = { x: 2, y: 1, width: 513, height: 523 };
  const bins = new Uint32Array(1024);
  const rng = random(616);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = rng() * 0x100000000;
  }

  for (const transparent of [true, false]) {
    const expected = new Uint32Array(1024);
    for (let y = area.y; y < area.y + area.height; y++) {
      for (let x = area.x; x < area.x + area.width; x++) {
        const word = pixels[y * stride + x];
        const p = transparent ? readColor(word) : word;
        expected[(p >>> 16) & 255]++;
        expected[256 + ((p >>> 8) & 255)]++;
        expected[512 + (p & 255)]++;
        expected[768 + (p >>> 24)]++;
      }
    }

    assert.ok(kernel.histogram(pixels, stride, area, transparent, bins));
    assert.deepEqual(bins, expected);
  }

  bins.fill(42);
  assert.equal(kernel.histogram(pixels, 512, area, true, bins), false);
  assert.equal(kernel.histogram(pixels.subarray(stride * 2), stride, area, true, bins), false);
  assert.equal(kernel.histogram(pixels, stride, area, true, bins.subarray(1)), false);
  assert.ok(bins.every((v) => v === 42));
  kernel.dispose();
});

test("a refused band counts or writes each pixel once, including retries in JS", () => {
  const wasm = globalThis.WebAssembly as unknown as {
    Instance: new (module: WebAssembly.Module, imports?: object) => WebAssembly.Instance;
    RuntimeError: new (message: string) => Error;
  };
  const Instance = wasm.Instance;
  const kernel = bitmapKernel();
  assert.ok(kernel);
  const w = 512;
  const h = 530;
  const area = { x: 0, y: 0, width: w, height: h };
  const source = new BitmapStore(w, h, true, 0x80802010);
  const mask = new BitmapStore(w, h, true, 0x80ffffff);
  let calls = 0;
  let trapped = false;
  function interrupted(op: WebAssembly.Instance["exports"][string]) {
    return (...args: number[]) => {
      const result = (op as (...values: number[]) => number)(...args);
      if (++calls === 1) {
        return result;
      }

      // Even a trap after writing scratch has left the store alone.
      if (trapped) {
        throw new wasm.RuntimeError("test trap");
      }

      return 0;
    };
  }

  wasm.Instance = new Proxy(Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args) as WebAssembly.Instance;
      return {
        exports: {
          ...instance.exports,
          overPixels: interrupted(instance.exports.overPixels),
          thresholdPixels: interrupted(instance.exports.thresholdPixels),
          histogramPixels: interrupted(instance.exports.histogramPixels),
        },
      };
    },
  });
  try {
    for (const fail of [true, false]) {
      kernel.dispose();
      calls = 0;
      trapped = fail;
      const bins = new Uint32Array(1024).fill(1234);
      assert.equal(kernel.histogram(source.readable, w, area, true, bins), false);
      assert.equal(calls, fail ? 3 : 2);
      assert.ok(bins.every((v) => v === 1234));

      kernel.dispose();
      calls = 0;
      const counts = histogram(source, area);
      assert.equal(calls, fail ? 3 : 2);
      assert.equal(counts[3][128], w * h);
      for (const channel of counts) {
        assert.equal(
          channel.reduce((a, b) => a + b),
          w * h,
        );
      }
    }

    for (const alpha of [mask, null]) {
      for (const fail of [true, false]) {
        kernel.dispose();
        calls = 0;
        trapped = fail;
        const into = new BitmapStore(w, h, true, 0x507080ff);
        const first = new BitmapStore(1, 1, true, 0x507080ff);
        first.copyPixels(source, { x: 0, y: 0, width: 1, height: 1 }, 0, 0, true, alpha);
        into.copyPixels(source, area, 0, 0, true, alpha);
        assert.equal(calls, fail ? 3 : 2);
        const pixel = first.pixels[0];
        assert.ok(into.pixels.every((p) => p === pixel));
      }
    }

    for (const fail of [true, false]) {
      kernel.dispose();
      calls = 0;
      trapped = fail;
      const into = new BitmapStore(w, h, false, 0);
      const n = threshold(into, source, area, 0, 0, ">", 0x7fffffff, 0xff1357bf, 0xffffffff, true);
      assert.equal(calls, fail ? 3 : 2);
      assert.equal(n, w * h);
      assert.ok(into.pixels.every((p) => p === 0xff1357bf));
    }
  } finally {
    wasm.Instance = Instance;
    kernel.dispose();
  }
});

const tint = {
  rMul: 0.9,
  gMul: 0.8,
  bMul: 1.1,
  aMul: 0.95,
  rAdd: 12,
  gAdd: -5,
  bAdd: 7,
  aAdd: 3,
};

test("colorTransform changes rounding at 16 pixels across and at the tail of each row", () => {
  for (const width of [1, 4, 15, 16, 17, 18, 19, 20, 33]) {
    const b = new BitmapStore(width + 4, 3, true, 0x3f044939);
    colorTransform(b, { x: 1, y: 0, width, height: 3 }, tint);
    for (let y = 0; y < 3; y++) {
      for (let i = 0; i < width; i++) {
        const vector = width >= 16 && i < width - (width % 4);
        assert.equal(b.getPixel32(i + 1, y), vector ? 0x3e0c3546 : 0x3e0c3142);
      }

      assert.equal(b.pixels[y * b.width], 0x3f01120e);
      assert.equal(b.pixels[y * b.width + width + 1], 0x3f01120e);
    }
  }
});

test("colorTransform matches the stored pixels in adl for every grey value and alpha", () => {
  const b = new BitmapStore(256, 256, true, 0);
  const pixels = b.pixels;
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = premultiply(((i >>> 8) << 24) | ((i & 255) * 0x010101));
  }

  colorTransform(b, { x: 0, y: 0, width: 256, height: 256 }, tint);
  // In adl, read the 32 stored bits separately with threshold("!=", 0)
  // under each one-bit mask. getVector would divide the alpha out.
  let hash = 0x811c9dc5;
  for (const p of pixels) {
    hash = Math.imul(hash ^ p, 0x01000193);
  }

  assert.equal(hash >>> 0, 0xa4a262f8);
});

test("colorTransform with alpha alone scales the stored pixel even on short rows", () => {
  const b = new BitmapStore(19, 1, true, 0x807f7f7f);
  const area = { x: 0, y: 0, width: b.width, height: 1 };
  const id = { rMul: 1, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  colorTransform(b, area, id);
  assert.ok(b.pixels.every((p) => p === 0x80404040));
  colorTransform(b, area, { ...id, aMul: 0.5 });
  assert.ok(b.pixels.every((p) => p === 0x40202020));

  b.setPixel32(0, 0, 0x09555555);
  colorTransform(b, { ...area, width: 1 }, { ...id, aMul: 0, aAdd: 255 });
  assert.equal(b.getPixel32(0, 0), 0xff545454);
});

test("colorTransform on an opaque store with a previously reduced alpha uses the stored colours", () => {
  const b = new BitmapStore(19, 1, false, 0xff70503f);
  const area = { x: 0, y: 0, width: b.width, height: 1 };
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
  colorTransform(b, area, { ...tint, aMul: 1.1, rAdd: 4, gAdd: 12, bAdd: -7, aAdd: 0 });
  assert.ok(b.pixels.every((p) => p === 0x8b362b1b));
});

test("colorTransform narrows through signed int and short, including at the scalar tail", () => {
  const b = new BitmapStore(17, 1, true, 0xff444444);
  const area = { x: 0, y: 0, width: b.width, height: 1 };
  colorTransform(b, area, {
    rMul: 0,
    gMul: 0,
    bMul: 0,
    aMul: 1,
    rAdd: 16777217,
    gAdd: -2147483611,
    bAdd: 1e12,
    aAdd: 0,
  });
  assert.ok(b.pixels.every((p) => p === 0xff012500));
});

test("colorTransform transforms as the reference does, whatever the multipliers", () => {
  const r = random(5);
  const values = [0, 0.5, 1, 1.7, -0.3, 255, 1e12, Number.NaN, Number.POSITIVE_INFINITY];
  const offsets = [0, 10, -20, 300, -300, 0.7, Number.NaN, 1e12, 65537, -32769];
  for (let k = 0; k < 600; k++) {
    const w = 1 + Math.floor(r() * 30);
    const h = 1 + Math.floor(r() * 30);
    const { dest, dest2 } = pairs(r, w, h, false);
    const pick = (list: number[]) => list[Math.floor(r() * list.length)];
    const ct = {
      rMul: pick(values),
      gMul: pick(values),
      bMul: pick(values),
      aMul: pick(values),
      rAdd: pick(offsets),
      gAdd: pick(offsets),
      bAdd: pick(offsets),
      aAdd: pick(offsets),
    };
    const area = rect(r, w + 3, h + 2);
    colorTransform(dest, area, ct);
    colorTransformReference(dest2, area, ct);
    assert.deepEqual(dest.pixels, dest2.pixels, `case ${k}: ${JSON.stringify(ct)}`);
  }
});

test("a colour matrix rounds pairs and a row's tail as adl does", () => {
  const src = new BitmapStore(5, 1, true, 0x809a35bb);
  const rect = { x: 0, y: 0, width: 5, height: 1 };
  const filter = {
    ...filterDefaults("colorMatrix"),
    matrix: [0.7, 0, 0, 0, 2, 0, 0.6, 0, 0, 4, 0, 0, 1, 0, 5, 0, 0, 0, 0.4, 71],
  };
  const dest = new BitmapStore(5, 1, true, 0);
  applyFilter(dest, src, rect, 0, 0, filter);
  assert.deepEqual(dest.pixels, new Uint32Array(5).fill(0x7a34115c).fill(0x7a34115b, 4));

  const opaque = new BitmapStore(5, 1, false, 0);
  applyFilter(opaque, src, rect, 0, 0, filter);
  assert.deepEqual(opaque.pixels, new Uint32Array(5).fill(0xff6e25c1).fill(0xff6d24c0, 4));
  applyFilter(opaque, src, rect, 0, 0, filterDefaults("colorMatrix"));
  assert.deepEqual(opaque.pixels, src.readable);
  assert.equal(opaque.holdsAlpha, true);

  // The second pixel is clear but paired with colour. Only the next
  // pair and the last pixel take the matrix's constant fill.
  src.fillRect({ x: 1, y: 0, width: 4, height: 1 }, 0);
  applyFilter(dest, src, rect, 0, 0, filter);
  assert.deepEqual(
    dest.pixels,
    Uint32Array.of(0x7a34115c, 0x47000101, 0x47020001, 0x47020001, 0x47020001),
  );
});

test("a colour matrix filter maps as the reference does, onto its own bitmap too", () => {
  const r = random(9);
  for (let k = 0; k < 800; k++) {
    const w = 1 + Math.floor(r() * 30);
    const h = 1 + Math.floor(r() * 24);
    const same = r() < 0.4;
    const { source, dest, source2, dest2 } = pairs(r, w, h, same);
    // Mix clear pairs, clear pixels beside colour, and short row tails.
    if (r() < 0.5) {
      for (let i = 0; i < source.pixels.length; i++) {
        if (r() < 0.7) {
          source.pixels[i] = 0;
          source2.pixels[i] = 0;
        }
      }
    }

    const special = [Number.NaN, Number.POSITIVE_INFINITY, 1e308, -1e308, 0.5, -2.5];
    const matrix = Array.from({ length: 20 }, (_, i) =>
      r() < 0.05
        ? special[Math.floor(r() * special.length)]
        : (r() * 4 - 2) * (i % 5 === 4 ? 80 : 1),
    );
    const area = rect(r, w, h);
    const dx = Math.floor(r() * 9) - 4;
    const dy = Math.floor(r() * 9) - 4;
    applyFilter(dest, source, area, dx, dy, { ...filterDefaults("colorMatrix"), matrix });
    colorMatrixReference(dest2, source2, area, dx, dy, matrix);
    assert.deepEqual(dest.pixels, dest2.pixels, `case ${k} (same ${same})`);
  }
});

test("noise draws the reference's sequence, across bands too", () => {
  const r = random(13);
  for (const [w, h] of [
    [1, 1],
    [17, 9],
    [600, 500],
  ]) {
    for (let k = 0; k < 12; k++) {
      const transparent = r() < 0.5;
      const a = new BitmapStore(w, h, transparent, 0);
      const b = new BitmapStore(w, h, transparent, 0);
      const seed = [0, 1, -1, -2147483648, 2147483647, 77, Math.floor(r() * 2 ** 31)][k % 7];
      const low = Math.floor(r() * 300) - 20;
      const high = Math.floor(r() * 300) - 20;
      const channels = Math.floor(r() * 16);
      const gray = r() < 0.3;
      noise(a, seed, low, high, channels, gray);
      noiseReference(b, seed, low, high, channels, gray);
      assert.deepEqual(a.pixels, b.pixels, `${w}x${h} case ${k}`);
    }
  }
});

test("perlinNoise stores colours capped at alpha, including when a later operation reads raw bits", () => {
  const b = new BitmapStore(17, 7, true, 0);
  perlinNoise(b, [1.65, 1.25], [[0, 0]], 73049, false, true, 15, false);
  // In adl getPixel32 gives white for the third pixel either way, but
  // threshold under a one-bit mask reveals the stored channel values.
  assert.equal(b.getPixel32(2, 0), 0x5fffffff);
  assert.equal(b.pixels[2], 0x5f5f5f5f);
  assert.equal(b.pixels[1], 0xb88f96ab);
  let hash = 0x811c9dc5;
  for (const p of b.pixels) {
    hash = Math.imul(hash ^ p, 0x01000193);
  }

  assert.equal(hash >>> 0, 0xc93eb7ca);
});

test("perlinNoise draws the reference's noise, stitched or not, across bands too", () => {
  const kernel = bitmapKernel();
  assert.ok(kernel);
  kernel.dispose();
  let smallestCapacity = 0;
  const r = random(17);
  for (const [w, h] of [
    [1, 1],
    [33, 21],
    [512, 520],
  ]) {
    for (let k = 0; k < 8; k++) {
      const transparent = r() < 0.5;
      const a = new BitmapStore(w, h, transparent, 0);
      const b = new BitmapStore(w, h, transparent, 0);
      const base: [number, number] = [
        [0, 1, 7.5, 64, -30, 1e-9][Math.floor(r() * 6)],
        [0, 1, 7.5, 64, -30][Math.floor(r() * 5)],
      ];
      const octaves = Math.floor(r() * 5) + (k === 7 ? 40 : 0);
      const offsets: [number, number][] = Array.from({ length: octaves }, () => [
        r() * 100 - 50,
        r() * 100 - 50,
      ]);
      const seed = Math.floor(r() * 2 ** 31) - 2 ** 30;
      const stitch = r() < 0.5;
      const fractal = r() < 0.5;
      const channels = Math.floor(r() * 16);
      const gray = r() < 0.3;
      perlinNoise(a, base, offsets, seed, stitch, fractal, channels, gray);
      perlinNoiseReference(b, base, offsets, seed, stitch, fractal, channels, gray);
      assert.deepEqual(a.pixels, b.pixels, `${w}x${h} case ${k}`);
    }

    if (w === 1) {
      smallestCapacity = kernel.capacity;
    }
  }

  assert.ok(
    smallestCapacity > 0 && smallestCapacity < kernel.capacity,
    "small bitmaps need less scratch than a full band",
  );
});

test("a band that traps is made again in a new instance, the bands before it not twice", () => {
  const wasm = globalThis.WebAssembly as unknown as {
    Instance: new (module: WebAssembly.Module, imports?: object) => WebAssembly.Instance;
    RuntimeError: new (message: string) => Error;
  };
  const Instance = wasm.Instance;
  let calls = 0;
  let instances = 0;
  wasm.Instance = new Proxy(Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args) as WebAssembly.Instance;
      instances++;
      return {
        exports: {
          ...instance.exports,
          mergePixels: (params: number) => {
            // The second band's first try traps.
            if (++calls === 2) {
              throw new wasm.RuntimeError("test trap");
            }

            return (instance.exports.mergePixels as (params: number) => number)(params);
          },
        },
      };
    },
  });
  try {
    const r = random(23);
    const { dest, source, dest2, source2 } = pairs(r, 900, 700, false);
    const muls: [number, number, number, number] = [90, 180, 40, 256];
    const kernel = new BitmapKernel();
    const region = { x: 0, y: 0, width: 900, height: 700 };
    const ok = kernel.copy(
      dest.pixels,
      dest.width,
      source.pixels,
      source.width,
      region,
      0,
      0,
      dest.transparent,
      {
        op: "merge",
        muls,
      },
    );
    assert.ok(ok);
    mergeReference(dest2, source2, region, 0, 0, muls);
    assert.deepEqual(dest.pixels, dest2.pixels);
    assert.equal(instances, 2);
  } finally {
    wasm.Instance = Instance;
  }
});

/** `w` with its bytes in the other order. */
const reversed = (w: number) => new DataView(new Uint32Array([w]).buffer).getUint32(0, false);

test("words are made pixels and values four at a time as one at a time, in either byte order, across bands", () => {
  const r = random(41);
  const kernel = new BitmapKernel();
  // Under a band, a band and three words over, and counts that leave one, two and three after the fours.
  for (const count of [1, 2, 3, 5, 67, 1 << 18, (1 << 18) + 3, 600001]) {
    const from = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const x = Math.floor(r() * 2 ** 32);
      from[i] = i % 7 === 0 ? x | 0xff000000 : i % 7 === 1 ? x & 0xffffff : x;
    }

    for (const swap of [false, true]) {
      const value = (w: number) => (swap ? reversed(w) : w);
      const kinds: [number, (w: number) => number][] = [
        [WORDS_SOLID, (w) => (value(w) | 0xff000000) >>> 0],
        [WORDS_PREMULTIPLY, (w) => premultiply(value(w))],
        [WORDS_UNMULTIPLY, (w) => value(readColor(w))],
        [WORDS_PLAIN, (w) => value(w)],
      ];
      for (const [kind, one] of kinds) {
        const into = new Uint32Array(count);
        const done = kernel.words(
          new Uint8Array(into.buffer),
          new Uint8Array(from.buffer),
          kind,
          swap,
        );
        assert.equal(done, count * 4);
        assert.deepEqual(into, from.map(one), `${count} words, kind ${kind}, swap ${swap}`);
      }
    }
  }

  // In place, and from bytes that begin at no multiple of four.
  const bytes = new Uint8Array(4 * 300 + 3);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.floor(r() * 256);
  }

  const odd = bytes.subarray(3);
  const expected = new Uint32Array(odd.slice().buffer).map((w) => premultiply(reversed(w)));
  assert.equal(kernel.words(odd, odd, WORDS_PREMULTIPLY, true), 1200);
  assert.deepEqual(new Uint32Array(odd.slice().buffer), expected);

  // Bytes that are no whole words, or of another length than their place, are refused.
  assert.equal(kernel.words(new Uint8Array(6), new Uint8Array(6), WORDS_SOLID, false), 0);
  assert.equal(kernel.words(new Uint8Array(8), new Uint8Array(4), WORDS_SOLID, false), 0);
  kernel.dispose();
});

test("words the module refuses or traps on are made by the store's own loops, from where it stopped", () => {
  const wasm = globalThis.WebAssembly as unknown as {
    Instance: new (module: WebAssembly.Module, imports?: object) => WebAssembly.Instance;
    RuntimeError: new (message: string) => Error;
  };
  const Instance = wasm.Instance;
  let calls = 0;
  let fail: (call: number) => "reject" | "trap" | null = () => null;
  wasm.Instance = new Proxy(Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args) as WebAssembly.Instance;
      return {
        exports: {
          ...instance.exports,
          wordsPixels: (params: number) => {
            switch (fail(++calls)) {
              case "trap":
                throw new wasm.RuntimeError("test trap");
              case "reject":
                return 0;
              default:
                return (instance.exports.wordsPixels as (params: number) => number)(params);
            }
          },
        },
      };
    },
  });
  try {
    const r = random(57);
    // 1200 by 500 are three bands whole, and 41 of its rows of 1100 as many runs for the module.
    const w = 1200;
    const h = 500;
    const rects = [
      { x: 0, y: 0, width: w, height: h },
      { x: 11, y: 200, width: 1100, height: 41 },
    ];
    const fails: [string, (call: number) => "reject" | "trap" | null][] = [
      ["none", () => null],
      ["the second band on", (call) => (call >= 2 ? "reject" : null)],
      ["every band", () => "reject"],
      ["the second band once", (call) => (call === 2 ? "trap" : null)],
      ["the second band on, by a trap", (call) => (call >= 2 ? "trap" : null)],
      ["every third", (call) => (call % 3 === 0 ? "reject" : null)],
    ];
    for (const [name, failing] of fails) {
      for (const transparent of [true, false]) {
        for (const rect of rects) {
          for (const little of [true, false]) {
            const label = `${name}, ${transparent}, ${rect.width} wide, ${little}`;
            const count = rect.width * rect.height;
            const view = new DataView(new ArrayBuffer(count * 4 + 4));
            const expected = store(r, w, h, transparent);
            const set = new BitmapStore(w, h, transparent, 0);
            set.pixels.set(expected.pixels);
            const values: number[] = [];
            for (let i = 0; i < count; i++) {
              const v = Math.floor(r() * 2 ** 32);
              values.push(v);
              view.setUint32(i * 4, v, little);
              const x = rect.x + (i % rect.width);
              const y = rect.y + Math.floor(i / rect.width);
              if (i >= count - rect.width && i < count - 2) {
                // AIR leaves the incomplete row straight. It still converts
                // the two final words written separately with setPixel32.
                expected.pixels[y * w + x] = v;
              } else {
                expected.setPixel32(x, y, v);
              }
            }

            // An instance of its own for each, made under the proxy.
            bitmapKernel()?.dispose();
            calls = 0;
            fail = failing;
            // Two pixels short: the last row's run ends within it.
            set.setWords(rect, new Uint8Array(view.buffer), 0, count - 2, little);
            const last = { x: rect.x + rect.width - 2, y: rect.y + rect.height - 1 };
            for (let i = 0; i < 2; i++) {
              set.setPixel32(last.x + i, last.y, values[count - 2 + i]);
            }

            assert.deepEqual(set.pixels, expected.pixels, `setWords: ${label}`);
            assert.ok(calls > 0, label);

            bitmapKernel()?.dispose();
            calls = 0;
            const read = Array.from({ length: count }, (_, i) =>
              expected.getPixel32(rect.x + (i % rect.width), rect.y + Math.floor(i / rect.width)),
            );
            const out = new Uint8Array(count * 4 + 5);
            expected.getWords(rect, out, 5, little);
            const got = new DataView(out.buffer, 5);
            assert.deepEqual(
              read.map((_, i) => got.getUint32(i * 4, little)),
              read,
              `getWords: ${label}`,
            );
            // An opaque store's pixels in the module's order are copied here.
            assert.equal(calls > 0, transparent || !little, label);

            bitmapKernel()?.dispose();
            calls = 0;
            assert.deepEqual(expected.getVector(rect), read, `getVector: ${label}`);
            assert.equal(calls > 0, transparent, label);
          }
        }
      }
    }
  } finally {
    wasm.Instance = Instance;
    bitmapKernel()?.dispose();
  }
});

test("transferRows reuses row views and follows writes, crops and replacement buffers", () => {
  const sink = new Uint32Array(47 * 33);
  const views = new Set<ArrayLike<number>>();
  const copy = sink.set;
  sink.set = (source, offset) => {
    views.add(source);
    copy.call(sink, source, offset);
  };
  const expected = new Uint32Array(sink.length);

  function crop(pixels: Uint32Array, start: number, stride: number, width: number) {
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (pixels[i] + i + 1) >>> 0;
    }

    transferRows(sink, 3, 47, pixels, start, stride, width, 32);
    for (let row = 0; row < 32; row++) {
      const first = start + stride * row;
      expected.set(pixels.subarray(first, first + width), 3 + 47 * row);
    }

    assert.deepEqual(sink.subarray(0), expected);
  }

  const sheet = new Uint32Array(4 * 32 * 33);
  for (let i = 0; i < 16; i++) {
    crop(sheet, 32 * (i % 4), 128, 32);
  }
  views.clear();
  for (let i = 0; i < 12; i++) {
    crop(sheet, 32 * (i % 4), 128, 32);
  }
  assert.equal(views.size, 4 * 32);

  // The same address within different views refers to different pixels.
  for (const offset of [1, 0, 7]) {
    const sub = sheet.subarray(offset, 32 * 128 + offset);
    for (let i = 0; i < 16; i++) {
      crop(sub, 64, 128, 32);
    }
    crop(sub, 28, 128, 28);
  }

  const { Memory } = globalThis.WebAssembly as unknown as {
    Memory: new (options: {
      initial: number;
    }) => WebAssembly.Memory & { grow(pages: number): number };
  };
  const memory = new Memory({ initial: 1 });
  for (let generation = 0; generation < 2; generation++) {
    for (const offset of [384, 512]) {
      for (let i = 0; i < 6; i++) {
        crop(new Uint32Array(memory.buffer), offset, 32, 32);
      }
    }

    memory.grow(1);
  }
});

test("transferRows keeps overlap order for cached rows and clips the last partial row", () => {
  const actual = Uint32Array.from({ length: 64 * 32 }, (_, i) => i + 1);
  const expected = actual.slice();
  for (let i = 0; i < 12; i++) {
    const start = i % 2 ? 32 : 0;
    const dest = start + 7;
    transferRows(actual, dest, 64, actual, start, 64, 32, 31);
    for (let y = 0; y < 31; y++) {
      const at = start + y * 64;
      expected.set(expected.subarray(at, at + 32), dest + y * 64);
    }

    assert.deepEqual(actual, expected);
  }

  const short = new Uint32Array(32 * 8 - 1).fill(1);
  const out = new Uint32Array(64 * 8).fill(2);
  transferRows(out, 0, 64, short, 0, 32, 32, 8);
  assert.equal(out[64 * 7 + 30], 1);
  assert.equal(out[64 * 7 + 31], 2);
});
