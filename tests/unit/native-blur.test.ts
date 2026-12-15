// BitmapData.applyFilter's blur, glow, drop shadow, bevel and gradient glow
// and bevel, by the render module (blur.zig), held to the JS the player had
// (blur-reference.ts) bit for bit: random sources, rects, destinations and
// filters, their values as the player's filter objects hold them (alphas
// in 255ths, strength in 256ths, blurs to 255 or NaN, quality to 15),
// distances and angles anything.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapKernel } from "@swf2es/native/render";
import { BitmapStore } from "../../packages/player/dist/bitmap/bitmap.js";
import { applyFilter } from "../../packages/player/dist/bitmap/filters.js";
import { type FilterKind, filterDefaults } from "../../packages/player/dist/display/filters.js";
import { applyBlurFamily } from "./player/bitmap/blur-reference.ts";

const KINDS: FilterKind[] = [
  "blur",
  "glow",
  "dropShadow",
  "bevel",
  "gradientGlow",
  "gradientBevel",
];

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// More steps, or another seed, as player/playerglobal/flash/display/BitmapData.test.ts takes them.
const STEPS = Number(process.env.SWF2ES_FUZZ_STEPS ?? 3000);
const SEED = Number(process.env.SWF2ES_FUZZ_SEED ?? 52021);

test("the kernels filter as the JS reference does, to the bit, whatever the filter", () => {
  const r = random(SEED);
  const pick = <T>(values: readonly T[]) => values[Math.floor(r() * values.length)];
  const blurs = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.7, 4, 6, 7.25, 9, 16, NaN];
  const written = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  for (let k = 0; k < STEPS; k++) {
    const kind = KINDS[k % KINDS.length];
    const sw = 1 + Math.floor(r() * 24);
    const sh = 1 + Math.floor(r() * 20);
    const transparent = r() < 0.85;
    const pixels = Uint32Array.from({ length: sw * sh }, () => {
      const a = pick([0, 0, 255, 255, 128, Math.floor(r() * 256)]);
      const c = () => Math.floor((Math.floor(r() * 256) * a) / 255);
      return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
    });
    const colors = Array.from({ length: Math.floor(r() * 4) }, () => Math.floor(r() * 0x1000000));
    const f = {
      ...filterDefaults(kind),
      // A big blur of many passes now and then: the work grows with both.
      blurX: k % 61 === 0 ? 255 : pick(blurs),
      blurY: k % 67 === 0 ? 120 : pick(blurs),
      quality: k % 61 === 0 || k % 67 === 0 ? 1 : pick([0, 1, 1, 2, 3, 4, 15]),
      strength: pick([0, 1, 2, 0.5, 255, Math.floor(r() * 255 * 256) / 256]),
      alpha: Math.floor(r() * 256) / 255,
      highlightAlpha: Math.floor(r() * 256) / 255,
      shadowAlpha: Math.floor(r() * 256) / 255,
      color: Math.floor(r() * 0x1000000),
      highlightColor: Math.floor(r() * 0x1000000),
      shadowColor: Math.floor(r() * 0x1000000),
      distance: pick([0, 1, 2.5, 4, -3, 7.75, 1e5, 4e9, NaN, Infinity, -Infinity]),
      angle: pick([0, 30, 45, 90, 135, 180, 300.00000000000006, -60, Math.floor(r() * 360), NaN]),
      inner: r() < 0.4,
      knockout: r() < 0.3,
      hideObject: r() < 0.3,
      type: pick(["inner", "outer", "full"]),
      colors,
      alphas: colors.map(() => Math.floor(r() * 256) / 255),
      ratios: colors.map(() => Math.floor(r() * 256)).sort((a, b) => a - b),
    };
    const rect = {
      x: Math.floor(r() * (sw + 8)) - 4,
      y: Math.floor(r() * (sh + 8)) - 4,
      width: Math.floor(r() * (sw + 4)),
      height: Math.floor(r() * (sh + 4)),
    };
    const dx = Math.floor(r() * 12) - 5;
    const dy = Math.floor(r() * 12) - 5;
    const dw = 1 + Math.floor(r() * 24);
    const dh = 1 + Math.floor(r() * 20);
    const destTransparent = r() < 0.7;
    const alias = r() < 0.15;
    const ground = Uint32Array.from({ length: dw * dh }, () => (r() * 2 ** 32) >>> 0);
    const run = (by: typeof applyFilter) => {
      const source = new BitmapStore(sw, sh, transparent, 0);
      source.pixels.set(pixels);
      const dest = alias ? source : new BitmapStore(dw, dh, destTransparent, 0);
      if (!alias) {
        dest.pixels.set(ground);
      }

      const drawn = by(dest, source, rect, dx, dy, f);
      return { drawn, version: dest.version, pixels: Array.from(dest.pixels) };
    };
    const expected = run(applyBlurFamily);
    assert.deepEqual(
      run(applyFilter),
      expected,
      `case ${k}, seed ${SEED}: ${JSON.stringify({ f, rect })}`,
    );
    // Cases whose filter wrote something other than what the destination held.
    if (!alias && expected.pixels.some((p, i) => p !== ground[i])) {
      written[kind]++;
    }
  }

  // Each kind wrote in many of its cases (a shadow cast to NaN or infinity writes what it held),
  // so the comparisons are of pixels filtered.
  for (const kind of KINDS) {
    assert.ok(written[kind] > STEPS / 20, `${kind} wrote in ${written[kind]} cases`);
  }
});

test("rects far past the bitmap filter as the reference does there, beyond the kernels' bounds", () => {
  const source = new BitmapStore(6, 6, true, 0);
  source.fillRect({ x: 1, y: 1, width: 4, height: 4 }, 0xff336699);
  for (const kind of KINDS) {
    const f = { ...filterDefaults(kind), blurX: 3, blurY: 3, distance: 2, type: "outer" };
    for (const x of [-0x3fffffff - 7, 0x3fffffff + 7]) {
      const rect = { x, y: 0, width: 6, height: 6 };
      const native = new BitmapStore(6, 6, true, 0x12345678);
      const reference = new BitmapStore(6, 6, true, 0x12345678);
      applyFilter(native, source, rect, 0, 0, f);
      applyBlurFamily(reference, source, rect, 0, 0, f);
      assert.deepEqual(native.pixels, reference.pixels, `${kind} at ${x}`);
    }
  }
});

/** A bitmap of pixels of every alpha, opaque and clear stretches among them. */
function large(width: number, height: number): BitmapStore {
  const store = new BitmapStore(width, height, true, 0);
  const pixels = store.pixels;
  for (let i = 0; i < pixels.length; i++) {
    const h = Math.imul(i ^ (i >>> 7), 2654435761) >>> 0;
    const a = (i >>> 5) % 3 === 0 ? 0 : (i >>> 5) % 3 === 1 ? 255 : h >>> 24;
    pixels[i] = ((a << 24) | (h & 0xffffff & (a ? 0xffffff : 0))) >>> 0;
  }

  return store;
}

test("a filter over a large bitmap is filtered whole, in tiles, as the reference has it", () => {
  for (const [width, height, f] of [
    [4000, 4000, { ...filterDefaults("glow"), blurX: 6, blurY: 6, quality: 1, strength: 2 }],
    [3000, 3000, { ...filterDefaults("blur"), blurX: 255, blurY: 255, quality: 3 }],
    [2500, 2000, { ...filterDefaults("bevel"), blurX: 9, blurY: 4, quality: 2, distance: 5 }],
  ] as const) {
    const source = large(width, height);
    const rect = { x: 0, y: 0, width, height };
    const dest = new BitmapStore(width, height, true, 0);
    applyFilter(dest, source, rect, 0, 0, f);
    // Windows of it, each the reference's over a destination of the window's size moved there.
    for (const [x, y] of [
      [0, 0],
      [width - 64, height - 64],
      [Math.floor(width / 2) - 32, Math.floor(height / 3)],
      [1023, 2047 % height],
    ]) {
      // A blur reaching every edge of the destination repeats those
      // edges and caps its widths at half the destination size. Keep
      // them beyond every sampled tap except at real bitmap edges.
      const margin =
        f.kind === "blur" ? Math.max(2 * f.blurX, Math.ceil(f.blurX / 2) * f.quality) : 0;
      const left = Math.max(0, x - margin);
      const top = Math.max(0, y - margin);
      const right = Math.min(width, x + 64 + margin);
      const bottom = Math.min(height, y + 64 + margin);
      const window = new BitmapStore(right - left, bottom - top, true, 0);
      applyBlurFamily(window, source, rect, -left, -top, f);
      for (let row = 0; row < 64; row++) {
        const at = (y + row) * width + x;
        const start = (y - top + row) * window.width + x - left;
        assert.deepEqual(
          Array.from(dest.pixels.subarray(at, at + 64)),
          Array.from(window.pixels.subarray(start, start + 64)),
          `${f.kind} ${width}x${height}, window at ${x}, ${y}, row ${row}`,
        );
      }
    }
  }
});

const glow = {
  kind: "glow" as const,
  inner: false,
  knockout: false,
  hideObject: false,
  type: "full",
  invert: false,
  quality: 2,
  blurX: 8,
  blurY: 8,
  strength: 2,
  alpha: 1,
  highlightAlpha: 0,
  shadowAlpha: 0,
  color: 0xff0000,
  highlightColor: 0,
  shadowColor: 0,
  table: null,
};

test("an odd-width layer read releases its blur scratch before the output is placed", () => {
  const area = { x: 0, y: 0, width: 512, height: 512 };
  const capacity = (width: number, height: number, blurY: number) => {
    const kernel = new BitmapKernel();
    const vertical = { ...glow, quality: 1, blurX: 0, blurY };
    assert.ok(kernel.layer(large(width, height), area, vertical, [[0, 0]]));
    assert.ok(kernel.capacity > 0);
    return kernel.capacity;
  };

  // Both read 512 alpha rows. The moved output is larger than the blur's temporary queue.
  for (const width of [511, 512]) {
    assert.ok(capacity(width, 256, 255) <= capacity(width, 512, 0), `width ${width}`);
  }
});

test("a glow over a million pixels every frame keeps its instance", () => {
  const wasm = globalThis.WebAssembly as unknown as {
    Instance: new (module: WebAssembly.Module, imports?: object) => WebAssembly.Instance;
  };
  const Instance = wasm.Instance;
  let instances = 0;
  wasm.Instance = new Proxy(Instance, {
    construct(target, args) {
      instances++;
      return Reflect.construct(target, args);
    },
  });
  try {
    const kernel = new BitmapKernel();
    const source = large(1024, 1024);
    const area = { x: -8, y: -8, width: 1040, height: 1040 };
    const capacities: number[] = [];
    for (let frame = 0; frame < 5; frame++) {
      assert.ok(kernel.layer(source, area, glow, [[0, 0]]));
      assert.ok(kernel.blur(source, area, 8, 8, 2));
      capacities.push(kernel.capacity);
    }

    assert.equal(instances, 1);
    assert.ok(capacities[0] > 0 && capacities[0] <= 8 << 20, `${capacities[0]} bytes`);
    assert.ok(capacities.every((c) => c === capacities[0]));
  } finally {
    wasm.Instance = Instance;
  }
});

test("values a SWF's filter tags hold past the player's ranges filter as their nearest within them", () => {
  const r = random(7);
  const pick = <T>(values: readonly T[]) => values[Math.floor(r() * values.length)];
  // As the player brings them within its ranges: a blur within 0 to 255, passes to 15, a strength from 0.
  const kept = <T extends { blurX: number; blurY: number; quality: number; strength: number }>(
    f: T,
  ) => ({
    ...f,
    blurX: Math.min(255, Math.max(0, f.blurX)),
    blurY: Math.min(255, Math.max(0, f.blurY)),
    quality: Math.min(15, f.quality),
    strength: Math.max(0, f.strength),
  });
  for (let k = 0; k < 300; k++) {
    const kind = KINDS[k % KINDS.length];
    const source = new BitmapStore(12, 10, true, 0);
    source.fillRect({ x: 2, y: 3, width: 6, height: 4 }, 0xff40a0c0);
    source.fillRect({ x: 5, y: 1, width: 4, height: 7 }, 0x80402010);
    // Big blurs at few passes, small ones at many: the reference's work grows with both.
    const big = r() < 0.5;
    const f = {
      ...filterDefaults(kind),
      // A 16.16 blur, signed; a pass count of 5 bits; an 8.8 strength, signed.
      blurX: big ? pick([300, 600, 32767.99]) : pick([-3, -0.5, 0, 0.75, 4]),
      blurY: big ? pick([-200, 256, 1000]) : pick([-200, 0, 2, 5.5]),
      quality: big ? pick([0, 1]) : pick([0, 2, 16, 31]),
      strength: pick([-128, -1, 0, 0.5, 3, 127.99]),
      distance: pick([0, 2, 5]),
      angle: pick([0, 45, 200]),
      type: pick(["inner", "outer", "full"]),
    };
    const run = (by: typeof applyFilter, given: typeof f) => {
      const dest = new BitmapStore(20, 18, true, 0x11223344);
      by(dest, source, { x: 0, y: 0, width: 12, height: 10 }, 4, 4, given);
      return Array.from(dest.pixels);
    };
    assert.deepEqual(
      run(applyFilter, f),
      run(applyBlurFamily, kept(f)),
      `case ${k}: ${JSON.stringify(f)}`,
    );
  }
});

test("a clamped blur counts only the taps within the destination against the memory limit", () => {
  // At quality 15 charging another 1,920 pixels on each side would
  // exceed 120 MiB. The clamped block itself takes under 13 MiB.
  const side = 1800;
  const source = new BitmapStore(side, side, true, 0xffffffff);
  const dest = new BitmapStore(side, side, true, 0);
  const rect = { x: 0, y: 0, width: side, height: side };
  applyFilter(dest, source, rect, 0, 0, {
    ...filterDefaults("blur"),
    blurX: 255,
    blurY: 255,
    quality: 15,
  });

  assert.ok(dest.readable.every((p) => p === 0xffffffff));
});

test("a blur input callback cannot reset its own scratch", () => {
  const kernel = new BitmapKernel();
  const area = { x: 0, y: 0, width: 3, height: 1 };
  const src = {
    ...area,
    transparent: true,
    pixels: new Uint32Array([0xffff0000, 0xff00ff00, 0xff0000ff]),
  };
  const other = { ...area, transparent: true, pixels: new Uint32Array(3).fill(0xffffffff) };
  const nested = () => kernel.blur(other, area, 1, 1, 1, "clamped");
  let attempted = false;
  const result = kernel.blur(src, area, 1, 1, 1, "clamped", (p, x) => {
    if (x === 1) {
      attempted = true;
      assert.equal(nested(), null);
    }

    return p;
  });

  assert.ok(attempted);
  assert.deepEqual(result, src.pixels);
  assert.deepEqual(nested(), other.pixels);
  const short = { ...src, pixels: src.pixels.subarray(1) };
  assert.equal(kernel.blur(short, area, 1, 1, 1, "clamped"), null);
});

test("a blur reaching far past a small bitmap is filtered in about the time of one block", () => {
  // 15 passes of a box 255 wide truncate a shape this size to nothing; what is timed is the work.
  const source = new BitmapStore(200, 200, true, 0);
  source.fillRect({ x: 40, y: 60, width: 100, height: 80 }, 0xff336699);
  for (const f of [
    { ...filterDefaults("blur"), blurX: 255, blurY: 255, quality: 15 },
    { ...filterDefaults("glow"), blurX: 255, blurY: 255, quality: 15, strength: 2 },
  ]) {
    const dest = new BitmapStore(200, 200, true, 0);
    const started = performance.now();
    applyFilter(dest, source, { x: 0, y: 0, width: 200, height: 200 }, 0, 0, f);
    const took = performance.now() - started;
    // Tiles of 13 pixels, each blurring all its reach again, took minutes.
    // One block, some 2,000 pixels a side, takes the blur's four channels
    // 5 or 6 seconds alone and twice that beside the other test packages.
    assert.ok(took < 60_000, `${f.kind} took ${took} ms`);
  }
});
