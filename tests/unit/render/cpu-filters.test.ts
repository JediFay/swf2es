// Frame records at one unit per pixel, translated and run over a display
// layer. The JS references take the filters directly, before planFilters.
// A layer and BitmapData.applyFilter use different blur passes, rounding
// and colour matrices. Check each against its reference, and the shared
// convolution and displacement kernels against applyFilter in their box.
// A gradient layer draws nothing beyond its region, where applyFilter
// draws the gradient's colour at 0.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapKernel } from "@swf2es/native/render";
import { BitmapStore, rgbaOf } from "../../../packages/player/dist/bitmap/bitmap.js";
import { applyFilter } from "../../../packages/player/dist/bitmap/filters.js";
import { type Filter, filterDefaults } from "../../../packages/player/dist/display/filters.js";
import { planFilters } from "../../../packages/player/dist/scene/filters.js";
import { chainRuns, runChain } from "../../../packages/render/dist/cpu/filters.js";
import { Filters, Textures } from "../../../packages/render/dist/index.js";
import { applyBlurFamily, layerReference } from "../player/bitmap/blur-reference.ts";
import { colorMatrixReference } from "../player/bitmap/pixels-reference.ts";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const STEPS = Number(process.env.SWF2ES_FUZZ_STEPS ?? 600);
const SEED = Number(process.env.SWF2ES_FUZZ_SEED ?? 4103);

const pick = <T>(r: () => number, values: readonly T[]): T =>
  values[Math.floor(r() * values.length)];

const BLURS = [0, 0.5, 1, 2, 3.5, 4, 5.25, 8, 13];
const STRENGTHS = [0, 0.5, 1, 1.25, 2, 3.5, 10, 300];
const ALPHAS = [0, 0.25, 0.5, 0.75, 1];
const DISTANCES = [0, 1, 2, 3, 4.5, 6, -2];
const ANGLES = [0, 45, 90, 135, 180, 225, 270, 315, 30, 60, -120];
const TYPES = ["inner", "outer", "full"];
const KINDS = [
  "blur",
  "glow",
  "dropShadow",
  "bevel",
  "gradientGlow",
  "gradientBevel",
  "colorMatrix",
  "convolution",
  "displacementMap",
] as const;

/** An object's pixels, premultiplied, in a frame of clear ones: an edge, half alphas, holes. */
function objectPixels(r: () => number, w: number, h: number): Uint32Array {
  return Uint32Array.from({ length: w * h }, () => {
    const a = pick(r, [0, 255, 255, 128, 1, Math.floor(r() * 256)]);
    const c = () => Math.floor((Math.floor(r() * 256) * a) / 255);
    return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
  });
}

/**
 * Whether an offset of `distance` at `angle` falls in the same 256ths as a
 * float as it does as a double, as the kernels read it: where it does not,
 * as 4.5 at -120° is -2.25 as a float and just past it as a double, the
 * record's float is what the GPU's passes, and so the CPU's, take.
 */
function sameIn256ths(distance: number, angle: number): boolean {
  const radians = (angle * Math.PI) / 180;
  return [Math.cos(radians), Math.sin(radians)].every((c) => {
    const v = distance * c;
    const whole = Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v;
    return Math.trunc(whole * 256) === Math.trunc(Math.fround(v) * 256);
  });
}

/** A random filter of `kind`, and its map for a displacement. */
function randomFilter(
  r: () => number,
  kind: (typeof KINDS)[number],
): { f: Filter; map: BitmapStore | null } {
  const f: Filter = filterDefaults(kind);
  f.blurX = pick(r, BLURS);
  f.blurY = r() < 0.5 ? f.blurX : pick(r, BLURS);
  f.quality = pick(r, [0, 1, 1, 2, 3]);
  f.strength = pick(r, STRENGTHS);
  f.alpha = pick(r, ALPHAS);
  f.color = Math.floor(r() * 0x1000000);
  f.distance = pick(r, DISTANCES);
  f.angle = pick(r, ANGLES);
  if (!sameIn256ths(f.distance, f.angle)) {
    f.angle = 0;
  }

  f.inner = r() < 0.4;
  f.knockout = r() < 0.3;
  f.hideObject = r() < 0.3;
  f.highlightColor = Math.floor(r() * 0x1000000);
  f.shadowColor = Math.floor(r() * 0x1000000);
  f.highlightAlpha = pick(r, ALPHAS);
  f.shadowAlpha = pick(r, ALPHAS);
  // A type is a bevel's and a gradient filter's alone: the rest keep their default, as their objects do.
  f.type = kind === "bevel" || kind.startsWith("gradient") ? pick(r, TYPES) : f.type;
  const stops = 1 + Math.floor(r() * 4);
  f.colors = Array.from({ length: stops }, () => Math.floor(r() * 0x1000000));
  f.alphas = Array.from({ length: stops }, () => pick(r, ALPHAS));
  f.ratios = Array.from({ length: stops }, () => Math.floor(r() * 256)).sort((a, b) => a - b);
  f.matrix = Array.from({ length: 20 }, (_, k) =>
    k % 5 === 4 ? Math.floor(r() * 511) - 255 : (Math.floor(r() * 33) - 16) / 8,
  );
  f.matrixX = 1 + Math.floor(r() * 5);
  f.matrixY = 1 + Math.floor(r() * 5);
  f.matrix =
    kind === "convolution"
      ? Array.from({ length: f.matrixX * f.matrixY }, () => (Math.floor(r() * 17) - 8) / 2)
      : f.matrix;
  f.divisor = pick(r, [0, 1, 2, 3, 4.5, 9]);
  f.bias = pick(r, [0, 10, -20, 128]);
  f.clamp = r() < 0.5;
  f.preserveAlpha = r() < 0.3;
  let map: BitmapStore | null = null;
  if (kind === "displacementMap") {
    map = new BitmapStore(4 + Math.floor(r() * 16), 4 + Math.floor(r() * 16), true, 0);
    map.pixels.set(objectPixels(r, map.width, map.height));
    f.mapBitmap = { $store: map };
    f.mapPoint = [Math.floor(r() * 9) - 4, Math.floor(r() * 9) - 4];
    f.componentX = pick(r, [0, 1, 2, 4, 8]);
    f.componentY = pick(r, [0, 1, 2, 4, 8]);
    f.scaleX = (Math.floor(r() * 161) - 80) / 4;
    f.scaleY = (Math.floor(r() * 161) - 80) / 4;
    f.mode = pick(r, ["wrap", "clamp", "ignore", "color"]);
  }

  return { f, map };
}

/** Straight colours are mapped before the layer premultiplies and truncates.
 * Beyond the one-pixel ring around its content, the clear colour rounds. */
function layerMatrix(dest: BitmapStore, source: BitmapStore, m: number[]): void {
  const { pixels, width, height } = source;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] >>> 24) {
      left = Math.min(left, i % width);
      right = Math.max(right, i % width);
      top = Math.min(top, Math.floor(i / width));
      bottom = Math.max(bottom, Math.floor(i / width));
    }
  }

  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const empty = dest.premultiplied(
    (byte(m[19]) << 24) | (byte(m[4]) << 16) | (byte(m[9]) << 8) | byte(m[14]),
  );
  const into = dest.pixels;
  into.fill(empty);
  if (right < 0) {
    return;
  }

  for (let y = Math.max(0, top - 1); y <= Math.min(height - 1, bottom + 1); y++) {
    for (let x = Math.max(0, left - 1); x <= Math.min(width - 1, right + 1); x++) {
      const i = y * width + x;
      const p = pixels[i];
      const a = p >>> 24;
      const s = a ? 255 / a : 0;
      const r = ((p >>> 16) & 255) * s;
      const g = ((p >>> 8) & 255) * s;
      const b = (p & 255) * s;
      const map = (i: number) =>
        byte(m[i] * r + m[i + 1] * g + m[i + 2] * b + m[i + 3] * a + m[i + 4]);
      const alpha = map(15);
      const channel = (row: number) => Math.floor((map(row) * alpha) / 255);
      into[i] = (alpha << 24) | (channel(0) << 16) | (channel(5) << 8) | channel(10);
    }
  }
}

test("each filter's records give the layer's pixels and applyFilter gives the bitmap's", () => {
  const r = random(SEED);
  const kernel = new BitmapKernel();
  const counts = new Map<string, number>();
  for (let step = 0; step < STEPS * KINDS.length; step++) {
    const kind = KINDS[step % KINDS.length];
    const { f, map } = randomFilter(r, kind);
    const plan = planFilters([f], 1);
    assert.ok(plan, `step ${step}: ${kind} is planned`);
    const [pass] = plan.passes;
    const inset = plan.padding;
    const ow = 3 + Math.floor(r() * 18);
    const oh = 3 + Math.floor(r() * 18);
    const width = ow + 2 * inset;
    const height = oh + 2 * inset;
    // The layer: the object in its padding, clear round it, as a draw's filtered layer is.
    const object = objectPixels(r, ow, oh);
    const layer = new Uint32Array(width * height);
    for (let y = 0; y < oh; y++) {
      layer.set(object.subarray(y * ow, (y + 1) * ow), (y + inset) * width + inset);
    }

    const textures = new Textures();
    const filters = new Filters();
    let texture = -1;
    if (pass.colors) {
      texture = textures.add(256, 1, pass.colors.slice()).id;
    } else if (map) {
      texture = textures.add(map.width, map.height, rgbaOf(map.pixels)).id;
    }

    filters.add(pass.kind, pass.values, texture);
    const chain = filters.close();
    assert.ok(chainRuns(filters, chain, textures), `step ${step}: ${kind} runs`);
    const ours = runChain(kernel, filters, chain, textures, layer, width, height);
    assert.ok(ours, `step ${step}: ${kind} is filtered`);

    const source = new BitmapStore(width, height, true, 0);
    source.pixels.set(layer);
    const dest = new BitmapStore(width, height, true, 0);
    if (kind !== "convolution" && kind !== "displacementMap") {
      const original = new BitmapStore(width, height, true, 0);
      const bitmap = new BitmapStore(width, height, true, 0);
      const whole = { x: 0, y: 0, width, height };
      const kept = { ...f, strength: Math.min(f.strength, 255) };
      if (kind === "colorMatrix") {
        layerMatrix(dest, source, f.matrix);
        colorMatrixReference(original, source, whole, 0, 0, f.matrix);
      } else {
        layerReference(dest, source, kept);
        assert.ok(applyBlurFamily(original, source, whole, 0, 0, kept));
      }

      applyFilter(bitmap, source, whole, 0, 0, f);
      assert.deepEqual(bitmap.pixels, original.pixels, `step ${step}: ${kind} on a bitmap`);
    }

    // Where the two are compared: the layer, or what the GPU's pass draws of it.
    let compared = { x: 0, y: 0, width, height };
    // The object's pixels and the one more right and down, which a displacement reads.
    const box = {
      x: inset,
      y: inset,
      width: width - 2 * inset + 1,
      height: height - 2 * inset + 1,
    };
    switch (kind) {
      case "convolution": {
        // The record's box, which a layer cut to an object's pixels, as here, gives no pixel more.
        const v = pass.values;
        const box = {
          x: v[11],
          y: v[12],
          width: width - v[11] - v[13],
          height: height - v[12] - v[14],
        };
        const bitmap = new BitmapStore(box.width, box.height, true, 0);
        for (let y = 0; y < box.height; y++) {
          const at = (box.y + y) * width + box.x;
          bitmap.pixels.set(layer.subarray(at, at + box.width), y * box.width);
        }

        applyFilter(
          dest,
          bitmap,
          { x: 0, y: 0, width: box.width, height: box.height },
          box.x,
          box.y,
          f,
        );
        // Round it as far as the matrix reaches the GPU's pass draws too, which the checking drawer holds it to.
        compared = box;
        break;
      }

      case "displacementMap":
        applyFilter(dest, source, box, box.x, box.y, f, map);
        compared = box;
        break;
      case "gradientGlow":
      case "gradientBevel": {
        // The object's box grown by the filter's rect, as the pass's region.
        const v = pass.values;
        const x0 = Math.max(0, v[10] - v[14]);
        const y0 = Math.max(0, v[11] - v[15]);
        compared = {
          x: x0,
          y: y0,
          width: Math.min(width, width - v[12] + 1 + v[16]) - x0,
          height: Math.min(height, height - v[13] + 1 + v[17]) - y0,
        };
        break;
      }
    }

    for (let y = compared.y; y < compared.y + compared.height; y++) {
      for (let x = compared.x; x < compared.x + compared.width; x++) {
        const at = y * width + x;
        if (ours[at] !== dest.pixels[at]) {
          assert.fail(
            `step ${step}: ${kind} ${JSON.stringify({ ...f, mapBitmap: null })} at (${x}, ${y}) ` +
              `of ${width}×${height}: ${ours[at].toString(16)} for the layer's ` +
              `${dest.pixels[at].toString(16)}`,
          );
        }
      }
    }

    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }

  assert.equal(counts.size, KINDS.length);
});

test("a chain runs each filter over the one before's output, as large", () => {
  const r = random(SEED + 1);
  const kernel = new BitmapKernel();
  for (let step = 0; step < 100; step++) {
    const records = [
      randomFilter(r, "blur").f,
      randomFilter(r, "colorMatrix").f,
      randomFilter(r, "glow").f,
    ];
    const plan = planFilters(records, 1);
    assert.ok(plan);
    const inset = plan.padding;
    const ow = 4 + Math.floor(r() * 10);
    const width = ow + 2 * inset;
    const layer = new Uint32Array(width * width);
    const object = objectPixels(r, ow, ow);
    for (let y = 0; y < ow; y++) {
      layer.set(object.subarray(y * ow, (y + 1) * ow), (y + inset) * width + inset);
    }

    const textures = new Textures();
    const filters = new Filters();
    for (const pass of plan.passes) {
      filters.add(pass.kind, pass.values, -1);
    }

    const chain = filters.close();
    const whole = runChain(kernel, filters, chain, textures, layer, width, width);
    // One filter at a time, each a chain of its own.
    let each: Uint32Array | null = layer;
    for (const pass of plan.passes) {
      const one = new Filters();
      one.add(pass.kind, pass.values, -1);
      each = runChain(kernel, one, one.close(), textures, each as Uint32Array, width, width);
    }

    assert.deepEqual(whole, each);
  }
});

test("a colour matrix maps the object grown by the filters before it, and leaves the rest clear", () => {
  // adl's drawing of a chain: an alpha offset fills the clear pixels of the bitmap the filters
  // before it grew, none past it (tests/player's filter-chain-edges).
  const kernel = new BitmapKernel();
  const offset: Filter = {
    ...filterDefaults("colorMatrix"),
    matrix: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 128],
  };
  const shadow: Filter = {
    ...filterDefaults("dropShadow"),
    distance: 4,
    angle: 0,
    blurX: 2,
    blurY: 2,
  };
  const blur: Filter = { ...filterDefaults("blur"), blurX: 4, blurY: 4 };
  const alphas = (records: Filter[]) => {
    const plan = planFilters(records, 1);
    assert.ok(plan);
    const inset = plan.padding;
    const ow = 6;
    const width = ow + 2 * inset;
    const layer = new Uint32Array(width * width);
    for (let y = 0; y < ow; y++) {
      layer.fill(0xffd04020, (y + inset) * width + inset, (y + inset) * width + inset + ow);
    }

    const filters = new Filters();
    for (const pass of plan.passes) {
      filters.add(pass.kind, pass.values, -1);
    }

    const out = runChain(kernel, filters, filters.close(), new Textures(), layer, width, width);
    assert.ok(out);
    // The middle row's alphas, the object's from `inset`.
    const row = (inset + (ow >> 1)) * width;
    return { inset, ow, row: Array.from(out.subarray(row, row + width), (p) => p >>> 24) };
  };

  // First: the object's pixels alone, all opaque already, and nothing round them.
  const first = alphas([offset, blur]);
  const plain = alphas([blur]);
  assert.deepEqual(
    first.row.slice(0, first.inset - plain.inset),
    new Array(first.inset - plain.inset).fill(0),
  );
  // After a blur: every pixel the blur grew the object by, clear ones too, and none past.
  const after = alphas([blur, offset]);
  assert.ok(after.row.every((a) => a >= 128));
  // After a shadow cast right: the object and its right, not its left.
  const cast = alphas([shadow, offset]);
  assert.deepEqual(cast.row.slice(0, cast.inset), new Array(cast.inset).fill(0));
  assert.ok(cast.row.slice(cast.inset).every((a) => a >= 128));
});

test("a chain the CPU does not run, or at other units, is refused", () => {
  const textures = new Textures();
  const filters = new Filters();
  filters.add(8, [1, 0, 0, 0, 0, 0, 0, 0]);
  const shader = filters.close();
  const plan = planFilters([filterDefaults("blur")], 2);
  assert.ok(plan);
  filters.add(plan.passes[0].kind, plan.passes[0].values, -1);
  const doubled = filters.close();
  filters.add(6, [16, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 2, 2, 2, ...new Array(16).fill(1)]);
  const wide = filters.close();
  // A gradient's texture of another size than its 256 colours.
  const ramp = planFilters([filterDefaults("gradientGlow")], 1);
  assert.ok(ramp);
  filters.add(
    ramp.passes[0].kind,
    ramp.passes[0].values,
    textures.add(4, 1, new Uint8Array(16)).id,
  );
  const gradient = filters.close();
  for (const chain of [shader, doubled, wide, gradient]) {
    assert.equal(chainRuns(filters, chain, textures), false, `chain ${chain}`);
  }
});

test("the displacement kernel reads a thin map wider than a raster fill accepts", () => {
  const kernel = new BitmapKernel();
  const r = random(SEED);
  const { f } = randomFilter(r, "displacementMap");
  f.mapPoint = [0, 0];
  f.scaleX = 8;
  f.scaleY = 0;
  f.componentX = 1;
  f.mode = "wrap";
  const layer = objectPixels(r, 48, 48);
  const draw = (width: number) => {
    const map = new BitmapStore(width, 1, true, 0xffcc0000);
    f.mapBitmap = { $store: map };
    const plan = planFilters([f], 1);
    assert.ok(plan);
    const [pass] = plan.passes;
    const filters = new Filters();
    const textures = new Textures();
    const id = textures.add(width, 1, rgbaOf(map.texels)).id;
    filters.add(pass.kind, pass.values, id);
    const chain = filters.close();
    assert.ok(chainRuns(filters, chain, textures));
    const pixels = runChain(kernel, filters, chain, textures, layer.slice(), 48, 48);
    assert.ok(pixels);
    return pixels;
  };
  assert.deepEqual(draw(32768), draw(48));
  kernel.dispose();
});

test("a displacement copies only the map texels the layer can read", (t) => {
  const kernel = new BitmapKernel();
  const displace = t.mock.method(kernel, "displace");
  const layer = objectPixels(random(SEED), 6, 5);
  const draw = (width: number, height: number, x: number, y: number, pixels?: Uint32Array) => {
    const f = filterDefaults("displacementMap");
    f.mapBitmap = { $store: new BitmapStore(width, height, true, 0xffc08000) };
    f.mapPoint = [x, y];
    f.componentX = 1;
    f.scaleX = 4;
    const plan = planFilters([f], 1, 0);
    assert.ok(plan);
    const [pass] = plan.passes;
    const filters = new Filters();
    const textures = new Textures();
    const map = pixels
      ? textures.add(width, height, rgbaOf(pixels))
      : textures.addFilled(width, height, 0xffc08000);
    filters.add(pass.kind, pass.values, map.id);
    const chain = filters.close();
    assert.ok(chainRuns(filters, chain, textures));
    const out = runChain(kernel, filters, chain, textures, layer.slice(), 6, 5);
    assert.ok(out);
    const call = displace.mock.calls.at(-1);
    assert.ok(call);
    const [, , , filter, input] = call.arguments;
    return { point: filter.mapPoint, input, out };
  };

  const pixels = objectPixels(random(SEED), 12, 9);
  const crop = draw(12, 9, -8, 2, pixels);
  assert.deepEqual(crop.point, [0, 2]);
  assert.deepEqual(crop.input, {
    width: 4,
    height: 3,
    transparent: true,
    pixels: Uint32Array.of(
      ...pixels.slice(8, 12),
      ...pixels.slice(20, 24),
      ...pixels.slice(32, 36),
    ),
  });
  const solid = draw(1024, 1024, -2, -1);
  assert.deepEqual(solid.point, [0, 0]);
  assert.equal(solid.input?.pixels.length, 6 * 5);
  assert.deepEqual(solid.out, draw(6, 5, 0, 0).out);
  for (const [x, y] of [
    [6, 0],
    [0, -9],
    [0, Infinity],
    [-Infinity, 0],
  ]) {
    const outside = draw(12, 9, x, y);
    assert.equal(outside.input, null);
    assert.deepEqual(outside.out, layer);
  }
  kernel.dispose();
});
