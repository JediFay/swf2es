// Triangles rasterized by the render module's raster kernel (raster.zig,
// through raster-kernel.ts): what a draw is, how a texture is read and
// kept, how a gradient's ramp is read along a line and about a focal
// point, how masks are counted a sample at a time, and how layers are
// composited, by cases small enough to read;
// tests/fuzz/raster.ts holds random ones to the rule, and
// tests/player/raster-kernel.ts, raster-textures.ts, raster-gradients.ts,
// raster-masks.ts and raster-blends.ts to the GPU.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RASTER_GL_MULTIPLY,
  RASTER_GL_OFF,
  RASTER_GL_OVER,
  RASTER_MESH,
  RASTER_MIRROR,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  RasterKernel,
  type RasterRect,
  type RasterTarget,
  type RasterTexture,
} from "@swf2es/native/render";

const WHITE = 0xffffffff;

function target(width: number, height: number, samples = 1, clear = 0): RasterTarget {
  return { width, height, samples, view: [2 / width, 2 / height, -1, -1], unit: 1, clear };
}

function row(): Float32Array {
  const floats = new Float32Array(16);
  floats[0] = 1;
  floats[3] = 1;
  floats.fill(1, 8, 12);

  return floats;
}

/** A rectangle as two triangles, which share its diagonal. */
function rectangle(x0: number, y0: number, x1: number, y1: number) {
  return {
    positions: Float32Array.of(x0, y0, x1, y0, x1, y1, x0, y1),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
}

interface Drawn {
  positions: Float32Array;
  indices: Uint32Array;
  colors?: Uint32Array | Float32Array;
  row?: Float32Array;
  flags?: number;
  texels?: Float32Array;
  texture?: RasterTexture;
}

function draw(kernel: RasterKernel, into: RasterTarget, fills: Drawn[]): number[] {
  const out = new Uint32Array(into.width * into.height);
  kernel.begin(into);
  for (const fill of fills) {
    const colors = fill.colors ?? new Uint32Array(fill.positions.length / 2).fill(WHITE);
    kernel.fill(
      fill.positions,
      colors,
      fill.indices,
      fill.row ?? row(),
      0,
      fill.flags ?? 0,
      fill.texels ?? null,
      fill.texture ?? null,
    );
  }

  assert.ok(kernel.finish(out));

  return Array.from(out);
}

/** A texture of `pixels`, premultiplied RGBA bytes, `width` across. */
function textureOf(id: number, width: number, pixels: number[], version = 1): RasterTexture {
  return {
    id,
    generation: 1,
    version,
    width,
    height: pixels.length / 4 / width,
    pixels: Uint8Array.from(pixels),
    fill: 0,
  };
}

/** A rectangle that reads a texture at `texels`, its own places where none are given. */
function textured(
  texture: RasterTexture,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  flags = 0,
  texels?: number[],
): Drawn {
  const fill = rectangle(x0, y0, x1, y1);
  return { ...fill, texture, flags, texels: texels ? Float32Array.from(texels) : fill.positions };
}

const RED = 0xffff0000;
const BLUE = 0xff0000ff;
/** Two texels, red and blue. */
const RED_BLUE = [255, 0, 0, 255, 0, 0, 255, 255];

test("a mesh reads the corner of the Flash pixel in perspective at every sample count", () => {
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, [...RED_BLUE, ...RED_BLUE]);
  const mesh = textured(texture, 0, 0, 4, 1, RASTER_MESH, [0, 0, 1, 0, 1, 1, 0, 1]);
  const depths = Float32Array.of(1, 1, 1, 1);
  mesh.colors = depths;
  for (const n of [1, 2, 4]) {
    const into = target(4, 1, n);
    // At u = 0.5 Flash takes the lower texel. With four times the depth
    // on the right, even the second pixel starts past the midpoint.
    depths.fill(1);
    assert.deepEqual(draw(kernel, into, [mesh]), [RED, RED, RED, BLUE]);
    depths.set([1, 4, 4, 1]);
    assert.deepEqual(draw(kernel, into, [mesh]), [RED, BLUE, BLUE, BLUE]);
    assert.deepEqual(draw(kernel, into, [{ ...mesh, texture: textureOf(2, 2, RED_BLUE) }]), [
      RED,
      RED,
      RED,
      RED,
    ]);
  }

  const into = target(4, 1);
  mesh.flags = RASTER_MESH | RASTER_REPEAT;
  mesh.texels = Float32Array.of(1, 0, 2, 0, 2, 1, 1, 1);
  depths.fill(1);
  assert.deepEqual(draw(kernel, into, [mesh]), [BLUE, RED, RED, BLUE]);
  for (const depth of [0, Number.NaN, Infinity, -Infinity]) {
    depths.fill(depth);
    assert.deepEqual(draw(kernel, into, [mesh]), new Array(4).fill(depth === 0 ? RED : BLUE));
    assert.deepEqual(draw(kernel, into, [{ ...mesh, flags: RASTER_MESH }]), [RED, RED, RED, RED]);
  }
});

test("a mesh needs both UVs and a texture, and never uses an ordinary fill's radial mode", () => {
  const kernel = new RasterKernel();
  const { positions, indices } = rectangle(0, 0, 1, 1);
  const texture = textureOf(1, 2, RED_BLUE);
  const out = Uint32Array.of(7);
  const attempt = (
    flags: number,
    uv: Float32Array | null,
    tex: RasterTexture | null,
    values: Float32Array | Uint32Array = new Float32Array(4).fill(1),
  ) => {
    kernel.begin(target(1, 1));
    kernel.fill(positions, values, indices, row(), 0, flags, uv, tex);

    return kernel.finish(out);
  };
  assert.ok(!attempt(RASTER_MESH, positions, null));
  assert.ok(!attempt(RASTER_MESH, null, texture));
  assert.ok(!attempt(RASTER_MESH | RASTER_RADIAL, positions, texture));
  assert.ok(!attempt(RASTER_MESH, positions, texture, new Uint32Array(4)));
  assert.ok(!attempt(0, positions, texture, new Float32Array(4)));
  assert.equal(out[0], 7);
  assert.ok(attempt(RASTER_MESH, positions, texture));
  assert.equal(out[0], RED);
});

test("immutable geometry follows the textures in the instance and moves with each draw's row", () => {
  const kernel = new RasterKernel();
  const key = {};
  const tex = textureOf(1, 2, RED_BLUE);
  const unit = rectangle(0, 0, 1, 1);
  // Only the first four vertices are indexed. Enough to keep in the instance.
  const positions = new Float32Array(4096);
  positions.set(unit.positions);
  const colors = new Uint32Array(2048).fill(WHITE);
  const texels = new Float32Array(positions.length).fill(1.5);
  const rgba = new Uint32Array(2);
  const fill = (x: number) => {
    const transform = row();
    transform[4] = x;
    kernel.fill(positions, colors, unit.indices, transform, 0, 0, texels, tex, 0, null, null, key);
  };
  const once = (x: number, expected: number[]) => {
    kernel.begin(target(2, 1));
    fill(x);
    assert.ok(kernel.finish(rgba));
    assert.deepEqual(Array.from(rgba), expected);
  };
  once(0, [BLUE, 0]);
  once(1, [0, BLUE]);
  assert.equal(kernel.geometryHits, 1);
  // Growing the texture displaces every kept vertex. Its new pixels
  // are read on both fills, with one copy of their geometry.
  tex.width = 3;
  tex.version++;
  tex.pixels = Uint8Array.from([0, 0, 0, 0, ...RED_BLUE]);
  kernel.begin(target(2, 1));
  fill(0);
  fill(1);
  assert.ok(kernel.finish(rgba));
  assert.deepEqual(Array.from(rgba), [RED, RED]);
  assert.equal(kernel.geometryHits, 2);
  kernel.dropTexture(tex.id);
  once(1, [0, RED]);
  assert.equal(kernel.geometryHits, 3);
  kernel.release();
  once(0, [RED, 0]);
  assert.equal(kernel.geometryHits, 3);
});

test("geometry turnover bounds the cache and a draw larger than it still fits", () => {
  const kernel = new RasterKernel();
  const unit = rectangle(0, 0, 1, 1);
  const positions = new Float32Array(2 * 65536);
  positions.set(unit.positions);
  const colors = new Uint32Array(65536).fill(WHITE);
  const out = new Uint32Array(1);
  const keys = Array.from({ length: 10 }, () => ({}));
  const offer = (key: object) =>
    kernel.fill(positions, colors, unit.indices, row(), 0, 0, null, null, 0, null, null, key);
  for (const key of keys) {
    kernel.begin(target(1, 1));
    offer(key);
    assert.ok(kernel.finish(out));
    assert.equal(out[0], WHITE);
  }
  assert.ok(kernel.capacity < 6 << 20);
  assert.equal(kernel.geometryHits, 0);
  kernel.begin(target(1, 1));
  for (const key of keys) {
    offer(key);
  }
  assert.ok(kernel.finish(out));
  assert.equal(out[0], WHITE);
  // A draw begun and dropped must leave no saved block at the next fill's position.
  kernel.begin(target(1, 1));
  offer(keys[0]);
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(2, 0, 3, 1)]), [0]);
});

test("a sample on a left or a top edge is covered, on a right or a bottom edge not", () => {
  // Edges through samples' centres: two triangles, and their shared diagonal's samples once.
  const kernel = new RasterKernel();
  const o = WHITE;
  assert.deepEqual(draw(kernel, target(4, 4), [rectangle(0.5, 0.5, 2.5, 2.5)]), [
    ...[o, o, 0, 0],
    ...[o, o, 0, 0],
    ...[0, 0, 0, 0],
    ...[0, 0, 0, 0],
  ]);

  const half = { ...rectangle(0, 0, 4, 4), colors: new Uint32Array(4).fill(0x80ffffff) };
  assert.deepEqual(draw(kernel, target(4, 4), [half]), new Array(16).fill(0x80808080));
});

test("samples lie on a grid of 1, 2 or 4 a side of a pixel, and are halved a half up", () => {
  // A pixel's left 0.3: its centre is past it; of 2 samples a side the left ones are within,
  // two of four at 255, 127.5, up; of 4 a side the leftmost, which halve to 128, then to 64.
  const kernel = new RasterKernel();
  const strip = rectangle(0, 0, 0.3, 1);
  assert.deepEqual(draw(kernel, target(1, 1, 1), [strip]), [0]);
  assert.deepEqual(draw(kernel, target(1, 1, 2), [strip]), [0x80808080]);
  assert.deepEqual(draw(kernel, target(1, 1, 4), [strip]), [0x40404040]);
});

test("a vertex lies on a 16th of a sample, or on a 256th, and snapped on a quarter of a pixel", () => {
  // 0.53 of a pixel is 8.48 16ths, 8 of them: the centre, which a left edge takes; at 256ths
  // it is past the centre.
  const edge = rectangle(0.53, 0, 2, 1);
  assert.deepEqual(draw(new RasterKernel(), target(2, 1), [edge]), [WHITE, WHITE]);
  assert.deepEqual(draw(new RasterKernel({ subpixelBits: 8 }), target(2, 1), [edge]), [0, WHITE]);

  // 0.625 is two and a half quarters, snapped to two, the even one: the centre. 0.875 is 1.
  const kernel = new RasterKernel();
  const snapped = (x: number, flags: number) =>
    draw(kernel, target(2, 1), [{ ...rectangle(x, 0, 2, 1), flags }]);
  assert.deepEqual(snapped(0.625, 0), [0, WHITE]);
  assert.deepEqual(snapped(0.625, RASTER_SNAP), [WHITE, WHITE]);
  assert.deepEqual(snapped(0.375, RASTER_SNAP), [WHITE, WHITE]);
  assert.deepEqual(snapped(0.875, RASTER_SNAP), [0, WHITE]);
});

test("a row places and colours its fill, and colours run between a triangle's vertices", () => {
  // Twice as large and moved by 1; red doubled past 1, alpha a quarter, blue's offset below 0.
  const kernel = new RasterKernel();
  const floats = new Float32Array(32);
  floats.set(row(), 16);
  floats[16] = 2;
  floats[19] = 2;
  floats[20] = 1;
  floats[24] = 2;
  floats[27] = 0.25;
  floats[30] = -1;
  const out = new Uint32Array(4);
  kernel.begin(target(4, 1));
  const unit = rectangle(0, 0, 1, 1);
  // Red 200, green 100, blue 50, opaque: red lowest. The second row of the floats.
  kernel.fill(unit.positions, new Uint32Array(4).fill(0xff3264c8), unit.indices, floats, 1, 0);
  assert.ok(kernel.finish(out));
  // Alpha 63.75 is 64, and so red, 1 times it; green 100 of 255 times it is 25.
  assert.deepEqual(Array.from(out), [0, 0x40401900, 0x40401900, 0]);

  // Red from 0 at the left to 255 at the right: each sample its centre's share, to a level.
  const ramp = {
    ...rectangle(0, 0, 8, 2),
    colors: Uint32Array.of(0xff000000, 0xff0000ff, 0xff0000ff, 0xff000000),
  };
  draw(kernel, target(8, 2), [ramp]).forEach((pixel, i) => {
    assert.equal(pixel >>> 24, 255);
    assert.ok(Math.abs(((pixel >> 16) & 0xff) - (((i % 8) + 0.5) / 8) * 255) <= 1, `sample ${i}`);
  });
});

test("fills are drawn in the order named, the source not yet rounded over what is there", () => {
  // Red 78 at alpha 128 over opaque red 1: 39.15 and 0.50, 40 together, where a rounded
  // source, 39, over it would stay 39. Then over a clear colour.
  const kernel = new RasterKernel();
  const under = { ...rectangle(0, 0, 1, 1), colors: new Uint32Array(4).fill(0xff000001) };
  const over = { ...rectangle(0, 0, 2, 1), colors: new Uint32Array(4).fill(0x8000004e) };
  assert.deepEqual(draw(kernel, target(2, 1), [under, over]), [0xff280000, 0x80270000]);
  assert.deepEqual(draw(kernel, target(2, 1, 1, 0xff010000), [over]), [0xff280000, 0xff280000]);
});

test("the fills' arrays are read when the draw is finished, and none is kept", () => {
  const kernel = new RasterKernel();
  const fill = rectangle(0, 0, 1, 1);
  const out = new Uint32Array(2);
  kernel.begin(target(2, 1));
  kernel.fill(fill.positions, new Uint32Array(4).fill(WHITE), fill.indices, row(), 0, 0);
  fill.positions.set(rectangle(1, 0, 2, 1).positions);
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0, WHITE]);

  // A draw of no fills is its clear colour: the last one's are gone.
  kernel.begin(target(2, 1, 1, 0x11223344));
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0x11223344, 0x11223344]);
});

test("source over in the instance respects the stride, clear samples and both alpha modes", () => {
  const kernel = new RasterKernel();
  // Odd width, more than one 4 by 4 band and a border on all sides.
  const w = 259;
  const h = 514;
  const unit = rectangle(1, 0, w - 1, h);
  const rgba = new Uint32Array(4).fill(0x800000ff);
  const stride = w + 4;
  const first = stride + 2;
  const into = new Uint32Array(stride * (h + 2));
  for (const n of [1, 2, 4]) {
    for (const opaque of [false, true]) {
      into.fill(0x40201008);
      kernel.begin(target(w, h, n));
      kernel.fill(unit.positions, rgba, unit.indices, row(), 0, 0);
      assert.equal(
        kernel.tryOver({ readable: into, pixels: into, offset: first, stride, opaque }),
        true,
      );
      // Half red over premultiplied ARGB 40 20 10 08.
      const color = opaque ? 0xff900804 : 0xa0900804;
      for (let i = 0; i < into.length; i++) {
        const x = (i % stride) - 2;
        const y = Math.floor(i / stride) - 1;
        const expected = x >= 1 && x < w - 1 && y >= 0 && y < h ? color : 0x40201008;
        if (into[i] !== expected) {
          assert.fail(`pixel ${x},${y} at ${n}, opaque ${opaque}`);
        }
      }
    }
  }

  const before = into.slice();
  kernel.begin(target(w, h, 4));
  assert.equal(
    kernel.tryOver({ readable: into, pixels: into, offset: first, stride, opaque: true }),
    false,
  );
  assert.deepEqual(into, before);
});

test("a small immutable fill composites its current raster over each new destination", () => {
  const kernel = new RasterKernel();
  const reference = new RasterKernel();
  let shape = rectangle(0.25, 0, 3.75, 2);
  const rgba = new Uint32Array(4).fill(0x800000ff);
  // A nonzero row index. Its transform and multiplier can change in place.
  const transform = new Float32Array(32);
  transform.set(row(), 16);
  const original = target(5, 3, 4);
  function compare(t: RasterTarget, offset: number, opaque: boolean, addFill = false): void {
    const stride = t.width + 2;
    const before = new Uint32Array((t.height + 1) * stride);
    for (let i = 0; i < before.length; i++) {
      before[i] = 0x40102001 + i;
    }
    const results = [kernel, reference].map((k) => {
      k.begin(t);
      const key = k === kernel ? shape : null;
      k.fill(shape.positions, rgba, shape.indices, transform, 1, 0, null, null, 0, null, null, key);
      if (addFill) {
        k.fill(shape.positions, rgba, shape.indices, row(), 0, 0);
      }

      let writable: Uint32Array | undefined;
      const written = k.tryOver({
        readable: before,
        get pixels() {
          assert.equal(writable, undefined);
          writable = before.slice();
          return writable;
        },
        offset,
        stride,
        opaque,
      });
      assert.notEqual(written, null);
      return { written, writable };
    });
    assert.deepEqual(results[0], results[1]);
  }

  compare(original, 1, false);
  compare(original, 3, true);
  compare(original, 2, false);
  compare({ ...original, samples: 1 }, 2, false);
  compare(original, 1, false);
  compare(original, 1, false);
  transform[20] = 1;
  compare(original, 0, false);
  transform[27] = 0.5;
  compare(original, 0, false);
  compare({ ...original, view: [0.2, 0.7, -1, -0.5] }, 1, false);
  compare(target(4, 3, 1, 0xff0000ff), 1, false);
  compare(original, 1, false);
  compare(original, 1, false);
  shape = rectangle(2, 1, 4, 3);
  compare(original, 0, false);
  compare(original, 0, false, true);
  transform[20] = 100;
  compare(original, 0, true); // All clear, including on the hit.
  compare(original, 0, false);
  compare(original, 0, true);
  kernel.release();
  compare(original, 0, false);
});

test("one large raster can be read back or composited over changing destinations", () => {
  const kernel = new RasterKernel();
  const reference = new RasterKernel();
  const t = target(256, 256, 4);
  const shape = rectangle(1.25, 0, 224.75, 255.5);
  const positions = new Float32Array(16384);
  positions.set(shape.positions);
  const colors = new Uint32Array(8192).fill(0x800000ff);
  const matrix = row();
  function begin(k: RasterKernel): void {
    // The reference has just the four vertices the triangles use.
    k.begin(t);
    if (k === reference) {
      k.fill(shape.positions, colors.subarray(0, 4), shape.indices, matrix, 0, 0);
    } else {
      k.fill(positions, colors, shape.indices, matrix, 0, 0, null, null, 0, null, null, positions);
    }
  }

  function snapshot(k: RasterKernel): Uint32Array {
    const out = new Uint32Array(t.width * t.height + 1).fill(42);
    begin(k);
    assert.ok(k.finish(out));
    return out;
  }

  const expected = snapshot(reference);
  assert.deepEqual(snapshot(kernel), expected);

  // The second draw tries to save the source. Stop it partway through.
  const instance = kernel as unknown as { wasm: { rasterBand(): number } };
  const wasm = instance.wasm;
  let bands = 0;
  instance.wasm = {
    ...wasm,
    rasterBand: () => (++bands === 2 ? 0 : wasm.rasterBand()),
  };
  begin(kernel);
  assert.equal(kernel.finish(new Uint32Array(t.width * t.height)), false);
  assert.equal(bands, 2);
  assert.deepEqual(snapshot(kernel), expected);
  const completed = bands;
  assert.ok(completed > 2);
  assert.deepEqual(snapshot(kernel), expected);
  assert.equal(bands, completed);
  instance.wasm = wasm;

  for (const opaque of [true, false]) {
    const stride = t.width + (opaque ? 4 : 2);
    const offset = opaque ? stride + 1 : 2;
    const readable = new Uint32Array(stride * (t.height + 2)).fill(
      opaque ? 0xff223344 : 0x40102001,
    );
    const outputs = [reference, kernel].map((k) => {
      begin(k);
      let writable: Uint32Array | undefined;
      const written = k.tryOver({
        readable,
        offset,
        stride,
        opaque,
        get pixels() {
          assert.equal(writable, undefined);
          writable = readable.slice();
          return writable;
        },
      });
      assert.equal(written, true);
      return writable;
    });
    assert.deepEqual(outputs[1], outputs[0]);
  }

  const readable = new Uint32Array(t.width * t.height);
  begin(kernel);
  assert.equal(
    kernel.tryOver({
      readable,
      pixels: new Uint32Array(0),
      offset: 0,
      stride: t.width,
      opaque: false,
    }),
    null,
  );
  const out = new Uint32Array(expected.length).fill(42);
  assert.ok(kernel.finish(out));
  assert.deepEqual(out, expected);

  // An all-clear source never asks the destination to detach its copy.
  matrix[4] = t.width;
  for (let i = 0; i < 3; i++) {
    begin(kernel);
    assert.equal(
      kernel.tryOver({
        readable,
        offset: 0,
        stride: t.width,
        opaque: true,
        get pixels(): Uint32Array {
          throw new Error("writing transparent pixels");
        },
      }),
      false,
    );
  }
  kernel.dispose();
  reference.dispose();
});

test("declining source over leaves the destination intact and the snapshot available", () => {
  const kernel = new RasterKernel();
  const into = new Uint32Array(1025 * 1024).fill(17);
  for (const [w, h, first, stride] of [
    [1025, 1024, 0, 1025], // past the space for a destination
    [4, 4, -1, 4],
    [4, 4, 0, 3],
    [4, 4, 1.5, 8],
    [4, 4, 0, Number.NaN],
    [4, 4, into.length - 4, 4],
  ] as const) {
    kernel.begin(target(w, h, 1, RED));
    assert.equal(
      kernel.tryOver({ readable: into, pixels: into, offset: first, stride, opaque: false }),
      null,
    );
    const out = new Uint32Array(w * h);
    assert.ok(kernel.finish(out));
    assert.ok(out.every((p) => p === RED));
  }
  kernel.begin(target(4, 4, 3, WHITE));
  assert.equal(
    kernel.tryOver({ readable: into, pixels: into, offset: 0, stride: 4, opaque: false }),
    null,
  );
  assert.equal(kernel.finish(new Uint32Array(16)), false);
  assert.ok(into.every((p) => p === 17));
});

test("what is no draw is refused, and its pixels left as they were", () => {
  const kernel = new RasterKernel();
  const fill = rectangle(0, 0, 1, 1);
  const colors = new Uint32Array(4).fill(WHITE);
  const out = new Uint32Array(4).fill(7);
  // Two rows, so that half a row lies within them.
  const rows = new Float32Array(32);
  rows.set(row());
  rows.set(row(), 16);
  const attempt = (into: RasterTarget, positions = fill.positions, at = 0, flags = 0) => {
    kernel.begin(into);
    kernel.fill(positions, colors, fill.indices, rows, at, flags);

    return kernel.finish(out);
  };
  assert.ok(!attempt(target(2, 2, 3)), "three samples a side");
  assert.ok(!attempt(target(0, 2)), "no width");
  assert.ok(!attempt(target(1.5, 2)), "half a pixel");
  assert.ok(!attempt(target(4, 2)), "more pixels than the array holds");
  assert.ok(!attempt(target(2, 2), new Float32Array(6)), "positions for three of four vertices");
  assert.ok(!attempt(target(2, 2, 2.5)), "two and a half samples a side");
  assert.ok(!attempt(target(2, 2), fill.positions, 2), "a row past the rows");
  assert.ok(!attempt(target(2, 2), fill.positions, 0.5), "half a row");
  assert.ok(!attempt(target(2, 2), fill.positions, 0, 2 ** 31), "a flag that is none");
  assert.deepEqual(Array.from(out), [7, 7, 7, 7]);

  // Numbers that are none, and indices past the vertices, draw nothing and are no trap.
  const odd = Float32Array.of(0, 0, Number.NaN, 0, 2, 2, Infinity, 2);
  kernel.begin(target(2, 2));
  kernel.fill(odd, colors, Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 9, 2, 1), row(), 0, 0);
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0, 0, 0, 0]);
  assert.ok(kernel.held);
});

/** A texture of `width` by `height` bytes, each texel its place: x in red and green, y in blue. */
function placed(id: number, width: number, height: number): RasterTexture {
  const pixels = new Uint8Array(width * height * 4);
  const words = new Uint32Array(pixels.buffer);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      words[i] = 0xff000000 | ((y & 0xff) << 16) | (x & 0xffff);
    }
  }

  return { id, generation: 1, version: 1, width, height, pixels, fill: 0 };
}

/** What a draw reads of `placed`'s texel (x, y): ARGB. */
function placedAt(x: number, y: number): number {
  return (0xff000000 | ((x & 0xff) << 16) | (((x >> 8) & 0xff) << 8) | (y & 0xff)) >>> 0;
}

test("a target is drawn a band at a time, and none of it held in the instance", () => {
  // 2400 by 2400 pixels are 22 MiB, and the instance's memory stays what a band takes.
  const kernel = new RasterKernel();
  const pixels = draw(kernel, target(2400, 2400), [rectangle(0, 0, 2400, 1200)]);
  assert.ok(
    pixels[0] === WHITE && pixels[2400 * 1199 + 2399] === WHITE && pixels[2400 * 1200] === 0,
  );
  assert.ok(kernel.capacity < 2 << 20, `${kernel.capacity} bytes for 5.76 million pixels`);

  // Bands of several rows of 2 and 4 samples a side, halved and their rows brought together:
  // each pixel the texel under it, a texel a pixel, whatever band it fell in.
  const texture = placed(1, 700, 300);
  for (const samples of [1, 2, 4]) {
    const drawn = draw(kernel, target(700, 300, samples), [textured(texture, 0, 0, 700, 300)]);
    for (let y = 0; y < 300; y++) {
      for (let x = 0; x < 700; x++) {
        if (drawn[y * 700 + x] !== placedAt(x, y)) {
          assert.fail(`pixel (${x}, ${y}) at ${samples} samples a side`);
        }
      }
    }
  }
});

test("a large texture is drawn into a target as large, which the instance could not hold both of", () => {
  // 64 MiB of texture and 64 MiB of pixels, in an instance of 128 at most with its own.
  const kernel = new RasterKernel();
  const texture = placed(1, 4096, 4096);
  const out = new Uint32Array(4096 * 4096);
  const fill = textured(texture, 0, 0, 4096, 4096);
  kernel.begin(target(4096, 4096));
  kernel.fill(
    fill.positions,
    new Uint32Array(4).fill(WHITE),
    fill.indices,
    row(),
    0,
    0,
    fill.texels as Float32Array,
    texture,
  );
  assert.ok(kernel.finish(out));
  assert.ok(kernel.capacity <= 128 << 20);
  for (let y = 0; y < 4096; y += 13) {
    for (let x = y % 7; x < 4096; x += 7) {
      if (out[y * 4096 + x] !== placedAt(x, y)) {
        assert.fail(`pixel (${x}, ${y})`);
      }
    }
  }

  assert.equal(out[4096 * 4096 - 1], placedAt(4095, 4095));
});

test("an instance grown past what it keeps is let go of at the next draw far smaller", () => {
  // A texture of 22 MiB grows it; a target does not.
  const kernel = new RasterKernel();
  assert.equal(kernel.capacity, 0);
  const texture = placed(1, 2400, 2400);
  const read = () => draw(kernel, target(1, 1), [textured(texture, 0, 0, 1, 1)])[0];
  assert.equal(read(), placedAt(0, 0));
  const grown = kernel.capacity;
  assert.ok(grown > 16 << 20, `${grown} bytes for 5.76 million texels`);

  // Another draw of it keeps the instance, and its copy: its memory is not grown again. So
  // does a small draw of no texture, while the copy may yet be named.
  const instance = Reflect.get(kernel, "wasm");
  assert.equal(read(), placedAt(0, 0));
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
  assert.equal(Reflect.get(kernel, "wasm"), instance);
  assert.equal(kernel.capacity, grown);
  assert.equal(kernel.textureCopies, 1);

  // The texture let go of, the next small draw makes an instance anew.
  kernel.dropTexture(1);
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
  assert.ok(kernel.capacity < grown, `${kernel.capacity} bytes kept of ${grown}`);

  kernel.release();
  assert.ok(!kernel.held);
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
});

test("a failed reservation still frees a dropped texture on the next untextured draw", () => {
  const kernel = new RasterKernel();
  const texture = placed(1, 2400, 2400);
  assert.deepEqual(draw(kernel, target(1, 1), [textured(texture, 0, 0, 1, 1)]), [placedAt(0, 0)]);
  assert.ok(kernel.capacity > 16 << 20);
  kernel.dropTexture(1);

  // The new copy exceeds the instance's 128 MiB limit before its loader runs.
  const large = { ...texture, width: 8192, height: 8192, pixels: null, load: () => null };
  const unit = rectangle(0, 0, 1, 1);
  kernel.begin(target(1, 1));
  kernel.fill(
    unit.positions,
    new Uint32Array(4).fill(WHITE),
    unit.indices,
    row(),
    0,
    0,
    null,
    large,
  );
  assert.ok(!kernel.finish(new Uint32Array(1)));
  assert.equal(kernel.textureBytes, 0);
  assert.deepEqual(draw(kernel, target(1, 1), [unit]), [WHITE]);
  assert.ok(kernel.capacity < 16 << 20, kernel.capacity + " bytes");
});

test("draws just under what an instance keeps keep one instance", () => {
  // 2040 by 2040 texels are 15.9 MiB, which the module's own memory takes past 16: each such
  // draw would else let go of the instance the one before grew, and copy the texture in again.
  const kernel = new RasterKernel();
  const texture = placed(1, 2040, 2040);
  const read = () => draw(kernel, target(1, 1), [textured(texture, 0, 0, 1, 1)])[0];
  read();
  assert.ok(kernel.capacity > 16 << 20, `${kernel.capacity} bytes`);
  const instance = Reflect.get(kernel, "wasm");
  for (let k = 0; k < 3; k++) {
    assert.equal(read(), placedAt(0, 0));
    assert.equal(Reflect.get(kernel, "wasm"), instance, `draw ${k}`);
  }

  assert.equal(kernel.textureCopies, 1);
});

test("a textured fill is its texels, made straight, times its vertices' colours", () => {
  // Opaque red, green at half alpha, a clear texel and an opaque dark one, a texel a pixel.
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, [255, 0, 0, 255, 0, 128, 0, 128, 0, 0, 0, 0, 10, 20, 30, 255]);
  const fill = textured(texture, 0, 0, 2, 2);
  assert.deepEqual(draw(kernel, target(2, 2), [fill]), [RED, 0x80008000, 0, 0xff0a141e]);

  // A clear texel leaves what is under it; half-alpha vertices halve the rest over it: red 128
  // and half of 17, green 64 at a quarter alpha over three quarters of 34.
  const half = { ...fill, colors: new Uint32Array(4).fill(0x80ffffff) };
  assert.deepEqual(
    draw(kernel, target(2, 2, 1, 0xff112233), [half]).map((pixel) => pixel.toString(16)),
    ["ff881119", "ff0d5a26", "ff112233", "ff0d1b28"],
  );

  // A texture of one colour has no pixels: premultiplied ARGB, as a BitmapData is made.
  const one: RasterTexture = { ...texture, id: 2, pixels: null, fill: 0x80402010 };
  assert.deepEqual(draw(kernel, target(1, 1), [textured(one, 0, 0, 1, 1)]), [0x80402010]);
  // With no texels a fill reads the texture's first corner.
  const corner = { ...rectangle(0, 0, 2, 1), texture };
  assert.deepEqual(draw(kernel, target(2, 1), [corner]), [RED, RED]);
});

test("a texture is read at the nearest texel or the four about a place mixed, and wraps three ways", () => {
  // Six pixels over texels -2 to 4 of a texture of two.
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, RED_BLUE);
  const over = [-2, 0, 4, 0, 4, 1, -2, 1];
  const [r, b] = [RED, BLUE];
  for (const smooth of [0, RASTER_SMOOTH]) {
    const drawn = (flags: number) =>
      draw(kernel, target(6, 1), [textured(texture, 0, 0, 6, 1, flags | smooth, over)]);
    assert.deepEqual(drawn(0), [r, r, r, b, b, b], "clamped");
    assert.deepEqual(drawn(RASTER_REPEAT), [r, b, r, b, r, b], "repeated");
    assert.deepEqual(drawn(RASTER_MIRROR), [b, r, r, b, b, r], "mirrored");
    assert.deepEqual(drawn(RASTER_REPEAT | RASTER_MIRROR), [r, b, r, b, r, b], "repeated first");
  }

  // A pixel whose centre is texel 0.75 across, a quarter past the first's centre: three
  // quarters of it and a quarter of the second, smoothed.
  const between = [0.25, 0, 1.25, 0, 1.25, 1, 0.25, 1];
  const at = (flags: number, texels: number[]) =>
    draw(kernel, target(1, 1), [textured(texture, 0, 0, 1, 1, flags, texels)])[0];
  assert.equal(at(RASTER_SMOOTH, between), 0xffbf0040);
  assert.equal(at(0, between), RED);
  // A quarter before the first's centre: the last's quarter where it repeats, else the first.
  const before = [-0.25, 0, 0.75, 0, 0.75, 1, -0.25, 1];
  assert.equal(at(RASTER_SMOOTH | RASTER_REPEAT, before), 0xffbf0040);
  assert.equal(at(RASTER_SMOOTH, before), RED);
  assert.equal(at(RASTER_SMOOTH | RASTER_MIRROR, before), RED);
});

test("a vertex whose texel is the stage's samples the stage's pixel under each sample", () => {
  // A checker of two by two repeated over the target, whatever the fill's own place: a pixel
  // a texel at a sample a pixel, and two pixels a texel on a stage shown twice as large.
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, [...RED_BLUE, ...RED_BLUE.slice(4), ...RED_BLUE.slice(0, 4)]);
  const stage = new Array(8).fill(-1e30);
  const fill = textured(texture, 0, 0, 4, 2, RASTER_REPEAT, stage);
  const [r, b] = [RED, BLUE];
  assert.deepEqual(draw(kernel, target(4, 2), [fill]), [r, b, r, b, b, r, b, r]);
  const zoomed = { ...target(4, 2), stage: [0, 0, 1, 0.5] };
  assert.deepEqual(draw(kernel, zoomed, [fill]), [r, r, b, b, r, r, b, b]);
  // Moved by a pixel: the stage's origin is a pixel to the left of the target's.
  const moved = { ...target(4, 2), stage: [1, 0, 1, 1] };
  assert.deepEqual(draw(kernel, moved, [fill]), [b, r, b, r, r, b, r, b]);
});

test("the instance keeps a texture's copy by id, generation, version and size", () => {
  const kernel = new RasterKernel();
  const texture = textureOf(7, 2, RED_BLUE);
  const fill = textured(texture, 0, 0, 2, 1);
  assert.deepEqual(draw(kernel, target(2, 1), [fill]), [RED, BLUE]);
  assert.equal(kernel.textureCopies, 1);
  assert.equal(kernel.textureBytes, 8);
  assert.ok(kernel.holdsTexture(7, 1, 1));
  assert.ok(!kernel.holdsTexture(7, 1, 2) && !kernel.holdsTexture(7, 2, 1));
  assert.ok(!kernel.holdsTexture(8, 1, 1));

  // Named again as it was, it is not copied again: pixels changed without a version are not seen.
  (texture.pixels as Uint8Array).set([0, 255, 0, 255]);
  assert.deepEqual(draw(kernel, target(2, 1), [fill]), [RED, BLUE]);
  assert.equal(kernel.textureCopies, 1);
  // A version on, or a generation, and they are.
  texture.version = 2;
  assert.deepEqual(draw(kernel, target(2, 1), [fill]), [0xff00ff00, BLUE]);
  assert.equal(kernel.textureCopies, 2);
  (texture.pixels as Uint8Array).set([255, 255, 255, 255], 4);
  texture.generation = 2;
  assert.deepEqual(draw(kernel, target(2, 1), [fill]), [0xff00ff00, WHITE]);
  assert.equal(kernel.textureCopies, 3);
  assert.equal(kernel.textureBytes, 8);

  // Another size is another copy in the first's place, and other textures lie beside it.
  const taller = textureOf(7, 2, [...RED_BLUE, ...RED_BLUE], 2);
  taller.generation = 2;
  const other = textureOf(9, 1, [0, 0, 255, 255]);
  const both = [textured(taller, 0, 0, 2, 2), textured(other, 0, 0, 1, 1)];
  assert.deepEqual(draw(kernel, target(2, 2), both), [BLUE, BLUE, RED, BLUE]);
  assert.equal(kernel.textureCopies, 5);
  assert.equal(kernel.textureBytes, 20);

  // One dropped, the other stays as it is, moved to where the first was, with no copy made.
  kernel.dropTexture(7);
  assert.ok(!kernel.holdsTexture(7, 2, 2) && kernel.holdsTexture(9, 1, 1));
  assert.deepEqual(draw(kernel, target(1, 1), [textured(other, 0, 0, 1, 1)]), [BLUE]);
  assert.equal(kernel.textureCopies, 5);
  assert.equal(kernel.textureBytes, 4);
  // A draw of no texture keeps the copies; the instance let go of, they go with it.
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
  assert.ok(kernel.holdsTexture(9, 1, 1));
  kernel.release();
  assert.equal(kernel.textureBytes, 0);
  assert.deepEqual(draw(kernel, target(1, 1), [textured(other, 0, 0, 1, 1)]), [BLUE]);
  assert.equal(kernel.textureCopies, 6);
});

test("a held texture needs its owner only after eviction and a failed reload stays retryable", () => {
  const kernel = new RasterKernel();
  const texture = textureOf(7, 2, RED_BLUE);
  const fill = textured(texture, 0, 0, 2, 1);
  const image = target(2, 1);
  assert.deepEqual(draw(kernel, image, [fill]), [RED, BLUE]);

  let loads = 0;
  let bytes: Uint8Array | null = null;
  texture.pixels = null;
  texture.load = (id) => {
    assert.equal(id, 7);
    loads++;
    return bytes;
  };
  assert.deepEqual(draw(kernel, image, [fill]), [RED, BLUE]);
  assert.equal(loads, 0);

  const out = new Uint32Array(2).fill(42);
  const attempt = () => {
    kernel.begin(image);
    kernel.fill(
      fill.positions,
      new Uint32Array(4).fill(WHITE),
      fill.indices,
      row(),
      0,
      0,
      fill.texels,
      texture,
    );

    return kernel.finish(out);
  };

  kernel.release();
  assert.ok(!attempt());
  assert.equal(loads, 1);
  assert.deepEqual([...out], [42, 42]);
  assert.ok(!kernel.holdsTexture(7, 1, 1));
  bytes = Uint8Array.from(RED_BLUE);
  assert.ok(attempt());
  assert.deepEqual([...out], [RED, BLUE]);
  assert.equal(loads, 2);

  texture.version++;
  bytes = bytes.subarray(0, 4);
  assert.ok(!attempt());
  assert.ok(!kernel.holdsTexture(7, 1, 2));
  bytes = Uint8Array.from([...RED_BLUE.slice(4), ...RED_BLUE.slice(0, 4)]);
  assert.deepEqual(draw(kernel, image, [fill]), [BLUE, RED]);
  assert.deepEqual(draw(kernel, image, [fill]), [BLUE, RED]);
  assert.equal(loads, 4);
});

test("a failed load after packing leaves the moved texture readable without another upload", () => {
  const kernel = new RasterKernel();
  const image = target(3, 1);
  const first = textureOf(1, 1, [0, 0, 255, 255]);
  const kept = textureOf(2, 2, RED_BLUE);
  const left = textured(kept, 0, 0, 2, 1);
  const right = textured(first, 2, 0, 3, 1);
  assert.deepEqual(draw(kernel, image, [right, left]), [RED, BLUE, BLUE]);
  kernel.dropTexture(first.id);

  // The two retained texels move down by one, overlapping their old bytes.
  // The new copy would occupy the last word of the original allocation.
  const next = { ...first, id: 3, pixels: null, load: () => null };
  kernel.begin(image);
  kernel.fill(
    right.positions,
    new Uint32Array(4).fill(WHITE),
    right.indices,
    row(),
    0,
    0,
    right.texels,
    next,
  );
  assert.ok(!kernel.finish(new Uint32Array(3)));
  assert.equal(kernel.textureBytes, 8);
  assert.ok(!kernel.holdsTexture(next.id, 1, 1));

  kept.pixels = null;
  kept.load = () => assert.fail("lost a retained copy");
  const green = textureOf(3, 1, [0, 255, 0, 255]);
  assert.deepEqual(draw(kernel, image, [left, textured(green, 2, 0, 3, 1)]), [
    RED,
    BLUE,
    0xff00ff00,
  ]);
  assert.equal(kernel.textureBytes, 12);
  assert.equal(kernel.textureCopies, 3);
});

test("the next draw reuses the space set aside for a texture that failed to load", () => {
  const kernel = new RasterKernel();
  const out = new Uint32Array(512 * 512);
  const texture: RasterTexture = {
    ...textureOf(7, 512, []),
    height: 512,
    pixels: null,
    load: () => null,
  };
  const rect = rectangle(0, 0, 1, 1);
  kernel.begin(target(1, 1));
  kernel.fill(
    rect.positions,
    new Uint32Array(4).fill(WHITE),
    rect.indices,
    row(),
    0,
    0,
    null,
    texture,
  );
  assert.ok(!kernel.finish(out));
  assert.equal(kernel.textureBytes, 0);
  const reserved = kernel.capacity;

  // A full band takes as much space as the failed texture. It must
  // fit as in a fresh instance, without a second MiB for that texture.
  const fresh = new RasterKernel();
  for (const k of [fresh, kernel]) {
    k.begin(target(512, 512));
    assert.ok(k.finish(out));
  }

  assert.equal(kernel.capacity, Math.max(reserved, fresh.capacity));
});

test("a texture's pixels are read when the draw is finished", () => {
  const kernel = new RasterKernel();
  const texture = textureOf(1, 1, [255, 0, 0, 255]);
  const out = new Uint32Array(1);
  kernel.begin(target(1, 1));
  const fill = textured(texture, 0, 0, 1, 1);
  kernel.fill(
    fill.positions,
    new Uint32Array(4).fill(WHITE),
    fill.indices,
    row(),
    0,
    0,
    fill.texels,
    texture,
  );
  (texture.pixels as Uint8Array).set([0, 0, 255, 255]);
  assert.ok(kernel.finish(out));
  assert.equal(out[0], BLUE);
});

test("what is no texture, or texels for other vertices, is refused", () => {
  const kernel = new RasterKernel();
  const out = new Uint32Array(1).fill(7);
  const good = textureOf(1, 2, RED_BLUE);
  const attempt = (texture: RasterTexture, texels = 8) => {
    const fill = rectangle(0, 0, 1, 1);
    kernel.begin(target(1, 1));
    kernel.fill(
      fill.positions,
      new Uint32Array(4).fill(WHITE),
      fill.indices,
      row(),
      0,
      0,
      new Float32Array(texels),
      texture,
    );

    return kernel.finish(out);
  };
  assert.ok(!attempt({ ...good, width: 0 }), "no width");
  assert.ok(!attempt({ ...good, height: 1.5 }), "a texel and a half");
  assert.ok(!attempt({ ...good, width: 3 }), "fewer pixels than its size");
  assert.ok(!attempt({ ...good, width: 32768, height: 1, pixels: null }), "past the widest");
  assert.ok(!attempt(good, 6), "texels for three of four vertices");
  assert.deepEqual(Array.from(out), [7]);
  assert.ok(attempt({ ...good, width: 32767, height: 1, pixels: null, fill: 0xff0000ff }));
  assert.deepEqual(Array.from(out), [BLUE]);
});

test("a texture of one colour is held as one texel, and reads as its size of that colour", () => {
  const kernel = new RasterKernel();
  const one: RasterTexture = {
    id: 1,
    generation: 1,
    version: 1,
    width: 4000,
    height: 4000,
    pixels: null,
    fill: 0x80402010,
  };
  assert.deepEqual(draw(kernel, target(1, 1), [textured(one, 0, 0, 1, 1)]), [0x80402010]);
  assert.equal(kernel.textureBytes, 4);
  assert.ok(kernel.capacity < 2 << 20, `${kernel.capacity} bytes for 16 million texels`);

  // As a texture of that colour's bytes reads, smoothed or not and wrapped any way, at its
  // edges and far past them, under vertices' colours.
  const small: RasterTexture = { ...one, id: 2, width: 3, height: 2 };
  const bytes = textureOf(3, 3, new Array(6).fill([0x40, 0x20, 0x10, 0x80]).flat());
  const texels = [-7.3, -2.2, 9.6, 0.4, 11.1, 5.7, -0.5, 1e6];
  const colors = Uint32Array.of(WHITE, 0x80ff8040, 0xff102030, 0xc0ffffff);
  for (const flags of [0, RASTER_REPEAT, RASTER_MIRROR]) {
    for (const smooth of [0, RASTER_SMOOTH]) {
      const read = (texture: RasterTexture) =>
        draw(kernel, target(5, 4, 2), [
          { ...textured(texture, 0, 0, 5, 4, flags | smooth, texels), colors },
        ]);
      assert.deepEqual(read(small), read(bytes), `flags ${flags | smooth}`);
    }
  }

  // Given bytes, or made of one colour again, under another version: its copy is made anew.
  const copies = kernel.textureCopies;
  const filled: RasterTexture = { ...bytes, id: 2, version: 2 };
  (filled.pixels as Uint8Array).fill(255);
  assert.deepEqual(draw(kernel, target(1, 1), [textured(filled, 0, 0, 1, 1)]), [WHITE]);
  assert.equal(kernel.textureBytes, 4 + 24 + 24);
  assert.deepEqual(
    draw(kernel, target(1, 1), [textured({ ...small, version: 3, fill: BLUE }, 0, 0, 1, 1)]),
    [BLUE],
  );
  assert.equal(kernel.textureBytes, 4 + 4 + 24);
  assert.equal(kernel.textureCopies, copies + 2);

  // Of another colour under the version it had, it is another texture too: a draw may not
  // name the two as one, so neither does a draw after another.
  const recoloured: RasterTexture = { ...small, version: 3, fill: RED };
  assert.deepEqual(draw(kernel, target(1, 1), [textured(recoloured, 0, 0, 1, 1)]), [RED]);
  assert.equal(kernel.textureCopies, copies + 3);
  assert.deepEqual(draw(kernel, target(1, 1), [textured({ ...recoloured }, 0, 0, 1, 1)]), [RED]);
  assert.equal(kernel.textureCopies, copies + 3);
  assert.equal(kernel.textureBytes, 4 + 4 + 24);
});

test("a draw that names one id as two textures is refused", () => {
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, RED_BLUE);
  const out = new Uint32Array(2).fill(7);
  const both = (other: RasterTexture) => {
    kernel.begin(target(2, 1));
    for (const each of [texture, other]) {
      const fill = textured(each, 0, 0, 2, 1);
      kernel.fill(
        fill.positions,
        new Uint32Array(4).fill(WHITE),
        fill.indices,
        row(),
        0,
        0,
        fill.texels as Float32Array,
        each,
      );
    }

    return kernel.finish(out);
  };
  assert.ok(!both({ ...texture, generation: 2 }), "two generations");
  assert.ok(!both({ ...texture, version: 2 }), "two versions");
  assert.ok(!both({ ...texture, width: 1, height: 2 }), "two sizes");
  assert.ok(!both({ ...texture, pixels: null }), "with pixels and with none");
  assert.deepEqual(Array.from(out), [7, 7]);

  // Another object that says the same is the same texture, and one of one colour by its colour.
  assert.ok(both({ ...texture }));
  assert.deepEqual(Array.from(out), [RED, BLUE]);
  const one: RasterTexture = { ...texture, id: 2, pixels: null, fill: BLUE };
  const two = (other: RasterTexture) => {
    kernel.begin(target(2, 1));
    for (const each of [one, other]) {
      const fill = textured(each, 0, 0, 2, 1);
      kernel.fill(
        fill.positions,
        new Uint32Array(4).fill(WHITE),
        fill.indices,
        row(),
        0,
        0,
        null,
        each,
      );
    }

    return kernel.finish(out);
  };
  assert.ok(two({ ...one }));
  assert.ok(!two({ ...one, fill: RED }), "two colours");
});

test("a draw the module refuses as invalid keeps the textures of draws before", () => {
  // Out of memory, a draw is run once more without the copies it names none of; a draw that
  // is no draw is not, and they stay.
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, RED_BLUE);
  assert.deepEqual(draw(kernel, target(2, 1), [textured(texture, 0, 0, 2, 1)]), [RED, BLUE]);
  const out = new Uint32Array(1).fill(7);
  const fill = rectangle(0, 0, 1, 1);
  for (const [into, flags] of [
    [target(1, 1), 2 ** 31],
    [target(1, 1, 3), 0],
  ] as const) {
    kernel.begin(into);
    kernel.fill(fill.positions, new Uint32Array(4).fill(WHITE), fill.indices, row(), 0, flags);
    assert.ok(!kernel.finish(out));
  }

  assert.deepEqual(Array.from(out), [7]);
  assert.ok(kernel.holdsTexture(1, 1, 1));
  assert.equal(kernel.textureBytes, 8);
});

test("a draw out of memory for the textures of draws before lets those go and is drawn", () => {
  // Two textures of 64 MiB each are more than an instance's 128: the second draw drops the
  // first's. Both of the same bytes here, which the instance copies in for each.
  const kernel = new RasterKernel();
  const pixels = new Uint8Array(64 << 20);
  new Uint32Array(pixels.buffer).fill(0xffff0000);
  const large = (id: number): RasterTexture => ({
    id,
    generation: 1,
    version: 1,
    width: 4096,
    height: 4096,
    pixels,
    fill: 0,
  });
  const first = large(1);
  const second = large(2);
  assert.deepEqual(draw(kernel, target(1, 1), [textured(first, 0, 0, 1, 1)]), [BLUE]);
  assert.equal(kernel.textureBytes, 64 << 20);
  assert.deepEqual(draw(kernel, target(1, 1), [textured(second, 0, 0, 1, 1)]), [BLUE]);
  assert.ok(kernel.holdsTexture(2, 1, 1) && !kernel.holdsTexture(1, 1, 1));
  assert.equal(kernel.textureBytes, 64 << 20);

  // Both in one draw are past what an instance holds: refused, and the next draw is drawn.
  const out = new Uint32Array(1);
  kernel.begin(target(1, 1));
  for (const texture of [first, second]) {
    const fill = textured(texture, 0, 0, 1, 1);
    kernel.fill(
      fill.positions,
      new Uint32Array(4).fill(WHITE),
      fill.indices,
      row(),
      0,
      0,
      fill.texels,
      texture,
    );
  }

  assert.ok(!kernel.finish(out));
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
});

/** A ramp whose texels name their entries, 256 by 1: entry i opaque, its red i. */
function entriesRamp(id: number): RasterTexture {
  const pixels = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) {
    pixels.set([i, 0, 0, 255], i * 4);
  }

  return { id, generation: 1, version: 1, width: 256, height: 1, pixels, fill: 0 };
}

/** The entries of an entriesRamp that opaque pixels read. */
const entriesOf = (pixels: number[]) => pixels.map((pixel) => (pixel >>> 16) & 0xff);

/** A row that reads its texture on `line`, or is a radial gradient's about `focal` (render's Rows). */
function gradientRow(line: number | null, focal: number | null = null, least = 0): Float32Array {
  const floats = row();
  floats[6] = line === null ? 0 : line + 0.5;
  floats[7] = focal === null ? 0 : focal + 2 + least * 4;

  return floats;
}

test("a row's line reads a texture on that line, and a ramp of its own on its one", () => {
  // Two rows of two texels, red and blue over blue and red: each row's line reads its own
  // across the fill, whatever the texels' second.
  const kernel = new RasterKernel();
  const texture = textureOf(1, 2, [...RED_BLUE, ...RED_BLUE.slice(4), ...RED_BLUE.slice(0, 4)]);
  const fill = textured(texture, 0, 0, 2, 2);
  const [r, b] = [RED, BLUE];
  assert.deepEqual(draw(kernel, target(2, 2), [fill]), [r, b, b, r]);
  assert.deepEqual(draw(kernel, target(2, 2), [{ ...fill, row: gradientRow(0) }]), [r, b, r, b]);
  assert.deepEqual(draw(kernel, target(2, 2), [{ ...fill, row: gradientRow(1) }]), [b, r, b, r]);

  // A linear gradient's ramp, a texture of 256 by 1 whichever line of the GPU's lines it is:
  // a texel cut to its entry, and past the ramp padded, reflected or repeated.
  const ramp = entriesRamp(2);
  const along = (flags: number, line: number | null, from: number, to: number) =>
    entriesOf(
      draw(kernel, target(4, 1), [
        {
          ...textured(ramp, 0, 0, 4, 1, flags, [from, 9, to, 9, to, 9, from, 9]),
          row: gradientRow(line),
        },
      ]),
    );
  for (const line of [null, 0, 7, 2047]) {
    assert.deepEqual(along(0, line, 10, 14), [10, 11, 12, 13]);
    assert.deepEqual(along(0, line, 252, 260), [253, 255, 255, 255]);
    assert.deepEqual(along(RASTER_MIRROR, line, 252, 260), [253, 255, 254, 252]);
    assert.deepEqual(along(RASTER_REPEAT, line, 252, 260), [253, 255, 1, 3]);
    assert.deepEqual(along(RASTER_REPEAT, line, -4, 4), [253, 255, 1, 3]);
  }
});

test("a radial gradient's fill reads its ramp at each sample's place about its focal point", () => {
  // Eight pixels across a circle of radius 16 about the first's left edge: a 32nd out and on,
  // entries 8, 24 and so on, each place's 256ths and a half cut.
  const kernel = new RasterKernel();
  const ramp = entriesRamp(1);
  const radial = (places: number[], focal: number, least = 0, flags = 0, line: number | null = 3) =>
    entriesOf(
      draw(kernel, target(8, 1), [
        {
          ...textured(ramp, 0, 0, 8, 1, RASTER_RADIAL | flags, places),
          row: gradientRow(line, focal, least),
        },
      ]),
    );
  const out = [0, 0, 0.5, 0, 0.5, 0, 0, 0];
  assert.deepEqual(radial(out, 0), [8, 24, 40, 56, 72, 88, 104, 120]);
  assert.deepEqual(radial(out, 0, 0, 0, null), [8, 24, 40, 56, 72, 88, 104, 120]);
  // No lower than the row's least entry, as a padded one centred reads no lower than 8.
  assert.deepEqual(radial(out, 0, 30), [30, 30, 40, 56, 72, 88, 104, 120]);
  // The place is the distance out, whichever way: a circle's entries down the other axis too.
  assert.deepEqual(radial([0, 0, 0, 0.5, 0, 0.5, 0, 0], 0), [8, 24, 40, 56, 72, 88, 104, 120]);

  // Past the circle, padded, reflected and repeated.
  const past = [0.75, 0, 2.75, 0, 2.75, 0, 0.75, 0];
  assert.deepEqual(radial(past, 0), [224, 255, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual(radial(past, 0, 0, RASTER_MIRROR), [224, 223, 159, 95, 31, 32, 96, 160]);
  assert.deepEqual(radial(past, 0, 0, RASTER_REPEAT), [224, 32, 96, 160, 224, 32, 96, 160]);

  // About a focal point half way along: entry 0 beside it, the circle 1.5 radii off one way and
  // half a radius the other.
  const across = [-1, 0, 1, 0, 1, 0, -1, 0];
  assert.deepEqual(radial(across, 0.5), [235, 192, 149, 107, 64, 21, 64, 192]);
  assert.deepEqual(radial(across, -0.5), [192, 64, 21, 64, 107, 149, 192, 235]);
  // The focal point itself is the last entry off the centre, the first on it.
  const focus = [0.5, 0, 0.5, 0, 0.5, 0, 0.5, 0];
  assert.deepEqual(radial(focus, 0.5), new Array(8).fill(255));
  assert.deepEqual(radial(new Array(8).fill(0), 0), new Array(8).fill(0));
  // Places so far out that their squares overflow a float are past the circle still.
  const far = [4e19, 1e19, 4e19, 1e19, 4e19, 1e19, 4e19, 1e19];
  assert.deepEqual(radial(far, 0.25), new Array(8).fill(255));

  // Without the flag, or with no focal point in the row, the texels are the ramp's own.
  const texels = [10, 0, 18, 0, 18, 0, 10, 0];
  const plain = [10, 11, 12, 13, 14, 15, 16, 17];
  const drawn = (flags: number, row: Float32Array) =>
    entriesOf(draw(kernel, target(8, 1), [{ ...textured(ramp, 0, 0, 8, 1, flags, texels), row }]));
  assert.deepEqual(drawn(0, gradientRow(3, 0)), plain);
  assert.deepEqual(drawn(RASTER_RADIAL, gradientRow(3)), plain);
  assert.deepEqual(drawn(RASTER_RADIAL, gradientRow(3, 0)), new Array(8).fill(255));
});

test("a fill's flags past the kernel's are refused, and rows and places of no numbers are drawn", () => {
  const kernel = new RasterKernel();
  const ramp = entriesRamp(1);
  const out = new Uint32Array(4).fill(7);
  const attempt = (flags: number, row: Float32Array, texels: number[]) => {
    const fill = textured(ramp, 0, 0, 4, 1, flags, texels);
    kernel.begin(target(4, 1));
    kernel.fill(
      fill.positions,
      new Uint32Array(4).fill(WHITE),
      fill.indices,
      row,
      0,
      flags,
      fill.texels ?? null,
      ramp,
    );

    return kernel.finish(out);
  };
  const texels = [0, 0, 1, 0, 1, 1, 0, 1];
  assert.ok(!attempt(2 ** 31, gradientRow(0, 0), texels), "a flag the kernel has none of");
  assert.ok(!attempt(RASTER_RADIAL | (2 ** 30), gradientRow(0, 0), texels));
  assert.deepEqual(Array.from(out), [7, 7, 7, 7]);

  // No number, or none finite, for a line, a focal point or a place: drawn, whatever it reads.
  for (const none of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 3e38]) {
    const row = gradientRow(0, 0);
    row[6] = none;
    row[7] = none;
    for (const flags of [RASTER_RADIAL, RASTER_RADIAL | RASTER_REPEAT, RASTER_SMOOTH, 0]) {
      assert.ok(attempt(flags, row, texels));
      assert.ok(attempt(flags, gradientRow(0, 0.5, 2), [none, 0, 1, none, 1, 1, 0, 1]));
    }
  }

  // A place that is no number reads the row's least entry; a texel that is none, the first.
  const none = new Array(8).fill(Number.NaN);
  assert.ok(attempt(RASTER_RADIAL, gradientRow(0, 0, 8), none));
  assert.deepEqual(entriesOf(Array.from(out)), [8, 8, 8, 8]);
  assert.ok(attempt(0, gradientRow(0), none));
  assert.deepEqual(entriesOf(Array.from(out)), [0, 0, 0, 0]);
});

/** What a draw with masks names in turn: a fill within `masks` of them, or a mask pushed or popped. */
type Step =
  | { fill: Drawn; masks: number }
  | { mask: Drawn; masks: number; push: boolean; flags?: number };

function drawMasked(kernel: RasterKernel, into: RasterTarget, steps: Step[]): number[] {
  const out = new Uint32Array(into.width * into.height);
  kernel.begin(into);
  for (const step of steps) {
    if ("mask" in step) {
      const { positions, indices } = step.mask;
      kernel.mask(positions, indices, row(), 0, step.flags ?? 0, step.masks, step.push);
      continue;
    }

    const fill = step.fill;
    kernel.fill(
      fill.positions,
      fill.colors ?? new Uint32Array(fill.positions.length / 2).fill(WHITE),
      fill.indices,
      fill.row ?? row(),
      0,
      fill.flags ?? 0,
      fill.texels ?? null,
      fill.texture ?? null,
      step.masks,
    );
  }

  assert.ok(kernel.finish(out));

  return Array.from(out);
}

const push = (mask: Drawn, masks = 0, flags = 0): Step => ({ mask, masks, push: true, flags });
const pop = (mask: Drawn, masks = 0, flags = 0): Step => ({ mask, masks, push: false, flags });
const within = (fill: Drawn, masks: number): Step => ({ fill, masks });
const HALF = new Uint32Array(4).fill(0x80ffffff);

test("a fill within a mask is drawn on the samples the mask covers, as a fill would cover them", () => {
  const kernel = new RasterKernel();
  // Edges through the samples' centres: the left and the top take theirs, as a fill's do.
  const mask = rectangle(0.5, 0.5, 2.5, 2.5);
  const whole = rectangle(0, 0, 4, 4);
  const drawn = drawMasked(kernel, target(4, 4), [push(mask), within(whole, 1), pop(mask)]);
  const o = WHITE;
  assert.deepEqual(drawn, [o, o, 0, 0, o, o, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  // The same samples a fill of the mask's triangles covers.
  assert.deepEqual(draw(kernel, target(4, 4), [mask]), drawn);

  // A mask draws nothing itself, on the clear colour or on what is there; one of no triangles
  // covers nothing, and what lies within it is not drawn.
  assert.deepEqual(
    drawMasked(kernel, target(2, 1, 1, 0x11223344), [push(whole), pop(whole)]),
    [0x11223344, 0x11223344],
  );
  const none = { positions: new Float32Array(0), indices: new Uint32Array(0) };
  assert.deepEqual(
    drawMasked(kernel, target(2, 1), [push(none), within(whole, 1), pop(none)]),
    [0, 0],
  );

  // A snapped mask's vertices lie on quarters of a pixel, a half to the even one, as a fill's.
  const snapped = rectangle(0.625, 0, 2, 1);
  const steps = (flags: number) => [
    push(snapped, 0, flags),
    within(whole, 1),
    pop(snapped, 0, flags),
  ];
  assert.deepEqual(drawMasked(kernel, target(2, 1), steps(0)), [0, WHITE]);
  assert.deepEqual(drawMasked(kernel, target(2, 1), steps(RASTER_SNAP)), [WHITE, WHITE]);
});

test("a mask's fills cover a sample once however they overlap, and popped leave none covered", () => {
  const kernel = new RasterKernel();
  const left = rectangle(0, 0, 2, 1);
  const right = rectangle(1, 0, 3, 1);
  const whole = { ...rectangle(0, 0, 3, 1), colors: HALF };
  // The middle sample is both rectangles': counted twice it would hold 2, which a fill within
  // the one mask would not reach, and popped once would stay 1, within the next mask too.
  const drawn = drawMasked(kernel, target(3, 1), [
    push(left),
    push(right),
    within(whole, 1),
    pop(left),
    pop(right),
    push(right),
    within(whole, 1),
    pop(right),
    // Within no mask again: everywhere.
    within(whole, 0),
  ]);
  assert.deepEqual(drawn, [0xc0c0c0c0, 0xe0e0e0e0, 0xe0e0e0e0]);
});

test("a mask within a mask covers where both do, and popped leaves the one before it", () => {
  const kernel = new RasterKernel();
  const outer = rectangle(0, 0, 3, 1);
  const inner = rectangle(2, 0, 4, 1);
  const fill = (color: number) => ({
    ...rectangle(0, 0, 4, 1),
    colors: new Uint32Array(4).fill(color),
  });
  const drawn = drawMasked(kernel, target(4, 1), [
    push(outer),
    within(fill(0xff0000ff), 1),
    push(inner, 1),
    // The third sample alone: the fourth is the inner one's, and not the outer's.
    within(fill(0xff00ff00), 2),
    pop(inner, 1),
    within(fill(0x80ff0000), 1),
    pop(outer),
  ]);
  assert.deepEqual(drawn, [0xff7f0080, 0xff7f0080, 0xff007f80, 0]);

  // A count is compared for equality, as the GPU's stencil is: a fill within the outer mask
  // alone leaves the third sample, which counts two, while the inner one is pushed.
  assert.deepEqual(
    drawMasked(kernel, target(4, 1), [push(outer), push(inner, 1), within(fill(0xff0000ff), 1)]),
    [RED, RED, 0, 0],
  );

  // At 2 and 4 samples a side a mask's edge is its samples': half of a pixel's, halved.
  const edge = rectangle(0, 0, 0.5, 1);
  for (const samples of [2, 4]) {
    assert.deepEqual(
      drawMasked(kernel, target(2, 1, samples), [push(edge), within(fill(WHITE), 1), pop(edge)]),
      [0x80808080, 0],
    );
  }
});

test("textured fills and fills of three colours are masked as fills of one", () => {
  const kernel = new RasterKernel();
  const mask = rectangle(1, 0, 3, 1);
  const texture = textureOf(1, 2, RED_BLUE);
  const bitmap = textured(texture, 0, 0, 4, 1, 0, [0, 0, 2, 0, 2, 1, 0, 1]);
  assert.deepEqual(drawMasked(kernel, target(4, 1), [push(mask), within(bitmap, 1), pop(mask)]), [
    0,
    RED,
    BLUE,
    0,
  ]);
  const shaded = {
    ...rectangle(0, 0, 4, 1),
    colors: Uint32Array.of(0xff000000, 0xff0000ff, 0xff0000ff, 0xff000000),
  };
  const all = draw(kernel, target(4, 1), [shaded]);
  assert.deepEqual(drawMasked(kernel, target(4, 1), [push(mask), within(shaded, 1), pop(mask)]), [
    0,
    all[1],
    all[2],
    0,
  ]);
});

test("a sample counts 254 masks before a mask and 255 about a fill, and what is no count is refused", () => {
  const kernel = new RasterKernel();
  const whole = rectangle(0, 0, 2, 1);
  const left = rectangle(0, 0, 1, 1);
  const steps: Step[] = [];
  for (let masks = 0; masks < 254; masks++) {
    steps.push(push(whole, masks));
  }

  // The 255th, of the left sample alone, and a fill within them all.
  steps.push(
    push(left, 254),
    within(whole, 255),
    pop(left, 254),
    within({ ...whole, colors: HALF }, 254),
  );
  assert.deepEqual(drawMasked(kernel, target(2, 1), steps), [0xffffffff, 0x80808080]);

  const out = new Uint32Array(2).fill(7);
  const colors = new Uint32Array(4).fill(WHITE);
  const refused = (name: (kernel: RasterKernel) => void, why: string) => {
    kernel.begin(target(2, 1));
    name(kernel);
    assert.ok(!kernel.finish(out), why);
  };
  for (const masks of [255, 256, -1, 0.5, Number.NaN]) {
    for (const pushed of [true, false]) {
      refused(
        (k) => k.mask(whole.positions, whole.indices, row(), 0, 0, masks, pushed),
        `a mask after ${masks}`,
      );
    }
  }

  for (const masks of [256, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    refused(
      (k) => k.fill(whole.positions, colors, whole.indices, row(), 0, 0, null, null, masks),
      `a fill within ${masks}`,
    );
  }

  refused((k) => k.mask(new Float32Array(7), whole.indices, row(), 0, 0, 0, true), "half a vertex");
  refused(
    (k) => k.mask(whole.positions, whole.indices, row(), 1, 0, 0, true),
    "a row past the rows",
  );
  refused(
    (k) => k.mask(whole.positions, whole.indices, row(), 0, 32, 0, true),
    "a flag that is none",
  );
  assert.deepEqual(Array.from(out), [7, 7]);
  assert.ok(kernel.held);

  // Vertices that are no numbers and indices past them cover nothing, and are no trap.
  const odd = {
    positions: Float32Array.of(0, 0, Number.NaN, 0, 2, 2, Infinity, 2),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 9, 2, 1),
  };
  assert.deepEqual(
    drawMasked(kernel, target(2, 1), [push(odd), within(whole, 1), pop(odd)]),
    [0, 0],
  );
});

test("masks hold through the bands of a target, each band's samples counted on their own", () => {
  // Taller than a band at 4 samples a side: a mask down the left half, a fill across.
  const kernel = new RasterKernel();
  const mask = rectangle(0, 0, 100, 300);
  const whole = rectangle(0, 0, 200, 300);
  const drawn = drawMasked(kernel, target(200, 300, 4), [push(mask), within(whole, 1), pop(mask)]);
  for (let y = 0; y < 300; y += 7) {
    assert.equal(drawn[y * 200 + 99], WHITE, `row ${y}`);
    assert.equal(drawn[y * 200 + 100], 0, `row ${y}`);
  }
});

// Render's blend modes, as raster.zig numbers them.
const DIFFERENCE = 6;
const ERASE = 11;

/** A blend of `mode` by GL's `gl`, onto a target or layer whose colour is there. */
function blendOf(gl: number, mode = 0, below = 0): RasterBlend {
  return { gl, mode, fresh: false, solid: false, below, rows: null, row: 0 };
}

interface Layered {
  /** The layer's rectangle; the whole target's where none is given. */
  rect?: RasterRect;
  fills: Drawn[];
  blend: RasterBlend;
  coarse?: number;
  /** A texture the layer begins holding, a texel over `block` samples a side. */
  held?: RasterTexture;
  block?: number;
}

/** A draw of `under`'s fills and then each of `layers`, each its fills in a layer composited. */
function drawLayers(kernel: RasterKernel, into: RasterTarget, under: Drawn[], layers: Layered[]) {
  const out = new Uint32Array(into.width * into.height);
  const plain = (fill: Drawn) =>
    kernel.fill(
      fill.positions,
      fill.colors ?? new Uint32Array(fill.positions.length / 2).fill(WHITE),
      fill.indices,
      fill.row ?? row(),
      0,
      fill.flags ?? 0,
    );
  kernel.begin(into);
  for (const fill of under) {
    plain(fill);
  }

  for (const layer of layers) {
    const rect = layer.rect ?? {
      x: 0,
      y: 0,
      width: into.width * into.samples,
      height: into.height * into.samples,
    };
    // The fill program's view and the stage's for a layer at the rectangle, as drawInto sets them.
    const w = rect.width;
    const h = rect.height;
    kernel.layer(
      rect,
      [
        (2 * into.samples) / w,
        (2 * into.samples) / h,
        -1 - (2 * rect.x) / w,
        -1 - (2 * rect.y) / h,
      ],
      [rect.x, rect.y, 1, 1 / into.samples],
      layer.held ?? null,
      layer.block ?? 1,
    );
    for (const fill of layer.fills) {
      plain(fill);
    }

    kernel.composite(layer.blend, 0, layer.coarse ?? 1);
  }

  return kernel.finish(out) ? Array.from(out) : null;
}

const colored = (fill: Drawn, color: number): Drawn => ({
  ...fill,
  colors: new Uint32Array(fill.positions.length / 2).fill(color),
});

test("a layer composited source over is its fills drawn on the target", () => {
  const kernel = new RasterKernel();
  const fills = [
    colored(rectangle(0, 0, 3, 1), 0x80ff0000),
    colored(rectangle(1, 0, 4, 1), 0x800000ff),
  ];
  const under = [colored(rectangle(0, 0, 4, 1), 0xff204060)];
  const layered = drawLayers(kernel, target(4, 1), under, [
    { fills, blend: blendOf(RASTER_GL_OVER) },
  ]);
  // Each layer pixel rounded to a byte first, as the GPU's layer texture holds it.
  const flat = drawLayers(kernel, target(4, 1), [...under, ...fills], []);
  assert.ok(layered && flat);
  assert.equal(layered[0], flat[0]);
  assert.equal(layered[3], flat[3]);
});

test("a layer is composited in its mode, and only over its rectangle", () => {
  // Grey over 0x336699: multiply by GL's blending, difference by the program's formula, erase.
  const kernel = new RasterKernel();
  // Vertex colours are RGBA, red in the low byte.
  const under = [colored(rectangle(0, 0, 4, 1), 0xff996633)];
  const grey = [colored(rectangle(0, 0, 4, 1), 0xff808080)];
  const rect = { x: 1, y: 0, width: 2, height: 1 };
  const composited = (blend: RasterBlend) =>
    drawLayers(kernel, target(4, 1), under, [{ rect, fills: grey, blend }]);
  assert.deepEqual(
    composited(blendOf(RASTER_GL_MULTIPLY, 2)),
    [0xff336699, 0xff1a334d, 0xff1a334d, 0xff336699],
  );
  assert.deepEqual(
    composited(blendOf(RASTER_GL_OFF, DIFFERENCE)),
    [0xff336699, 0xff4d1a19, 0xff4d1a19, 0xff336699],
  );
  assert.deepEqual(composited(blendOf(RASTER_GL_OFF, ERASE)), [0xff336699, 0, 0, 0xff336699]);
});

test("a layer halved to blocks is each block's mean composited", () => {
  // Of a pixel's 2 by 2 samples the left two white: 127.5, up to 128 once halved.
  const kernel = new RasterKernel();
  const strip = [rectangle(0, 0, 0.5, 1)];
  assert.deepEqual(
    drawLayers(
      kernel,
      target(1, 1, 2),
      [],
      [{ fills: strip, blend: blendOf(RASTER_GL_OVER), coarse: 2 }],
    ),
    [0x80808080],
  );
  // A block that does not divide the target's samples a side is refused.
  assert.equal(
    drawLayers(
      kernel,
      target(1, 1, 2),
      [],
      [{ fills: strip, blend: blendOf(RASTER_GL_OVER), coarse: 4 }],
    ),
    null,
  );
});

test("a layer begun holding a texture is its texels a block each, under its fills, composited", () => {
  const kernel = new RasterKernel();
  // Two by one texels, premultiplied RGBA: red at half alpha, then clear.
  const held: RasterTexture = {
    id: -1,
    generation: 0,
    version: 1,
    width: 2,
    height: 1,
    pixels: Uint8Array.of(128, 0, 0, 128, 0, 0, 0, 0),
    fill: 0,
  };
  const under = [colored(rectangle(0, 0, 3, 1), 0xff204060)];
  for (const n of [1, 2, 4]) {
    const rect = { x: n, y: 0, width: 2 * n, height: n };
    const drawn = drawLayers(kernel, target(3, 1, n), under, [
      { rect, fills: [], blend: blendOf(RASTER_GL_OVER), held, block: n, coarse: n },
    ]);
    // Half red over the blue-green: each channel halved, red's half added.
    assert.deepEqual(drawn, [0xff604020, 0xffb02010, 0xff604020], `at ${n}`);
    // Its fills drawn over it, as over a clear layer.
    const over = drawLayers(
      kernel,
      target(3, 1, n),
      [],
      [
        {
          rect,
          fills: [colored(rectangle(2, 0, 3, 1), 0xff00ff00)],
          blend: blendOf(RASTER_GL_OVER),
          held,
          block: n,
          coarse: n,
        },
      ],
    );
    assert.deepEqual(over, [0, 0x80800000, 0xff00ff00], `at ${n}`);
    // Not its rectangle's size in blocks, or of no pixels, it is refused.
    const refused = (texture: RasterTexture, block: number) =>
      drawLayers(
        kernel,
        target(3, 1, n),
        [],
        [{ rect, fills: [], blend: blendOf(RASTER_GL_OVER), held: texture, block, coarse: n }],
      );
    assert.equal(
      refused({ ...held, id: -2, width: 1, pixels: held.pixels?.subarray(0, 4) ?? null }, n),
      null,
    );
    assert.equal(refused({ ...held, id: -3, pixels: null }, n), null);
    assert.equal(refused(held, 3), null);
    kernel.dropTexture(-1);
  }
});

test("layers that do not balance, or lie off the samples, are refused or draw nothing", () => {
  const kernel = new RasterKernel();
  const out = new Uint32Array(2).fill(7);
  kernel.begin(target(2, 1));
  kernel.composite(blendOf(RASTER_GL_OVER));
  assert.equal(kernel.finish(out), false);
  assert.deepEqual(Array.from(out), [7, 7]);

  // A layer never composited draws nothing of itself, as on the GPU.
  kernel.begin(target(2, 1));
  kernel.layer({ x: 0, y: 0, width: 2, height: 1 }, [1, 2, -1, -1], [0, 0, 1, 1]);
  const fill = rectangle(0, 0, 2, 1);
  kernel.fill(fill.positions, new Uint32Array(4).fill(WHITE), fill.indices, row(), 0, 0);
  assert.equal(kernel.finish(out), true);
  assert.deepEqual(Array.from(out), [0, 0]);

  for (const rect of [
    { x: 0, y: 0, width: 0, height: 1 },
    { x: 0.5, y: 0, width: 1, height: 1 },
    { x: 0, y: 0, width: 40000, height: 1 },
  ]) {
    kernel.begin(target(2, 1));
    kernel.layer(rect, [1, 2, -1, -1], [0, 0, 1, 1]);
    kernel.composite(blendOf(RASTER_GL_OVER));
    assert.equal(kernel.finish(out), false, JSON.stringify(rect));
  }

  // A blend whose mode or GL blending is none the kernel has.
  kernel.begin(target(2, 1));
  kernel.layer({ x: 0, y: 0, width: 2, height: 1 }, [1, 2, -1, -1], [0, 0, 1, 1]);
  kernel.composite(blendOf(9));
  assert.equal(kernel.finish(out), false);
});

test("a draw alone too deep in layers for taller bands is drawn in shorter ones", () => {
  // 200 layers nested over 1024 by 1024 pixels hold 201 bands' samples: past the module's
  // memory in the bands of 256K samples a draw drawn alone takes, within it in bands of 64K.
  const side = 1024;
  const depth = 200;
  const kernel = new RasterKernel();
  const out = new Uint32Array(side * side);
  const whole = rectangle(0, 0, side, side);
  kernel.begin(target(side, side));
  for (let i = 0; i < depth; i++) {
    kernel.layer(
      { x: 0, y: 0, width: side, height: side },
      [2 / side, 2 / side, -1, -1],
      [0, 0, 1, 1],
    );
  }

  kernel.fill(whole.positions, new Uint32Array(4).fill(WHITE), whole.indices, row(), 0, 0);
  for (let i = 0; i < depth; i++) {
    kernel.composite(blendOf(RASTER_GL_OVER));
  }

  assert.ok(kernel.finish(out));
  assert.ok(out[0] === WHITE && out[side * side - 1] === WHITE);
});
