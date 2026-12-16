// The renderer's CPU backend (@swf2es/render/cpu): what it supports of a
// frame's commands, and how it draws scene lists built by hand through the
// raster kernel, as the WebGL backend draws them into a BitmapData, a
// gradient's ramp built from its record as rampOf builds it, masks
// counted as its stencil counts them, and layers composited in each blend
// mode as its composite program and blending compose them. Its
// exactness against the GPU is the checking drawer's (?drawer=check), and
// the kernel's own against SwiftShader tests/player/raster-kernel.ts's.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BitmapKernel,
  RASTER_MIRROR,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  RasterKernel,
} from "@swf2es/native/render";
import { CpuBackend } from "../../../packages/render/dist/cpu/index.js";
import {
  ADD,
  ALPHA_MASK,
  BLUR,
  CLEAR,
  COMPOSITE,
  type ColorRow,
  Commands,
  DIFFERENCE,
  DISPLACEMENT,
  ERASE,
  FILTER,
  Filters,
  Geometries,
  type GeometryData,
  GLOW,
  HELD,
  KERNEL,
  Keeps,
  LAYER_POP,
  LAYER_PUSH,
  MASK_BEGIN,
  MASK_POP,
  MASK_USE,
  MESH,
  MIRROR,
  MULTIPLY,
  NORMAL,
  PLANE,
  plan,
  RADIAL_FILL,
  RAMP_BYTES,
  RAMP_COLORS,
  RAMP_COUNT,
  RAMP_LINEAR,
  RAMP_RATIOS,
  REPEAT,
  Rows,
  RUN,
  rampOf,
  SceneList,
  SHADED,
  SMOOTH,
  SNAP,
  STENCIL_POP,
  STENCIL_PUSH,
  TARGET_TEXEL,
  type Target,
  Textures,
} from "../../../packages/render/dist/index.js";

const WHITE = 0xffffffff;

/** A frame's lists, and a backend to draw them. */
function frame(options: ConstructorParameters<typeof CpuBackend>[0] = {}) {
  return {
    backend: new CpuBackend(options),
    geometries: new Geometries(),
    rows: new Rows(),
    scene: new SceneList(),
    commands: new Commands(),
    textures: new Textures(),
    filters: new Filters(),
    keeps: new Keeps(),
  };
}

type Frame = ReturnType<typeof frame>;

/** A rectangle as two triangles, which share its diagonal, of one straight RGBA colour. */
function rectangle(x0: number, y0: number, x1: number, y1: number, color = WHITE): GeometryData {
  return {
    positions: Float32Array.of(x0, y0, x1, y0, x1, y1, x0, y1),
    colors: new Uint32Array(4).fill(color),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
}

/** BitmapData.draw's target for a `width` by `height` bitmap at `n` samples (drawAlone's). */
function drawTarget(width: number, height: number, n = 1): Target {
  return {
    width: width * n,
    height: height * n,
    scale: n,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: n,
    filterPixel: n,
  };
}

/** The scene planned on `background` and drawn into a `width` by `height` bitmap at `n`. */
function draw(f: Frame, width: number, height: number, n = 1, background = 0, target?: Target) {
  plan(f.scene, background, f.commands);
  return Array.from(
    f.backend.snapshotArgb(
      f.commands,
      f.scene,
      f.rows,
      f.geometries,
      f.textures,
      f.filters,
      f.keeps,
      target ?? drawTarget(width, height, n),
      width,
      height,
      n,
    ),
  );
}

function supports(f: Frame): boolean {
  plan(f.scene, 0, f.commands);
  return f.backend.supports(f.commands, f.scene, f.rows, f.geometries, f.textures);
}

/** A fill of `data` drawn under a new row of `m` and `ct`, with `sampler`'s flags, of `texture`. */
function fill(
  f: Frame,
  data: GeometryData,
  m = [1, 0, 0, 1, 0, 0],
  ct: ColorRow | null = null,
  sampler = 0,
  texture = -1,
): number {
  const id = f.geometries.add(data).id;
  const row = f.rows.add(m[0], m[1], m[2], m[3], m[4], m[5], ct);
  f.scene.draw(id, row, NORMAL, texture, sampler);
  return id;
}

/** A rectangle that reads its texture at `texels`, its own places where none are given. */
function textured(x0: number, y0: number, x1: number, y1: number, texels?: number[]) {
  const data = rectangle(x0, y0, x1, y1);
  return { ...data, texels: texels ? Float32Array.from(texels) : data.positions };
}

const RED = 0xffff0000;
const BLUE = 0xff0000ff;
/** Two texels, red and blue: premultiplied RGBA bytes. */
const RED_BLUE = [255, 0, 0, 255, 0, 0, 255, 255];

function execute(f: Frame, target: Target, background = 0): void {
  plan(f.scene, background, f.commands);
  f.backend.execute(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    target,
  );
}

test("a stage frame is taken once and never left over after failure or resize", () => {
  const f = frame();
  const { backend } = f;
  const small = drawTarget(2, 1, 4);
  execute(f, small, RED);
  const first = backend.takeFrame();
  assert.deepEqual(first, Uint32Array.of(RED, RED));
  assert.equal(backend.takeFrame(), null);
  execute(f, small, BLUE);
  backend.resize(8, 4);
  assert.equal(backend.takeFrame(), null);

  execute(f, small, BLUE);
  // Within the limit on each side, but the result alone exceeds 128 MiB.
  execute(f, drawTarget(16384, 4096));
  assert.equal(backend.takeFrame(), null);
  assert.equal(backend.refused, 1);
  execute(f, small, BLUE);
  fill(f, rectangle(0, 0, 2, 1), undefined, null, SHADED);
  execute(f, small);
  assert.equal(backend.takeFrame(), null);
  assert.equal(backend.unsupported, 1);

  f.scene.reset();
  const layer = f.scene.layerBegin();
  f.scene.layerRect(layer, 0, 0, 4, 4);
  fill(f, rectangle(0, 0, 1, 1));
  f.scene.layerEnd(ERASE, -1);
  execute(f, small, RED);
  assert.deepEqual(backend.takeFrame(true), Uint32Array.of(0xff000000, RED));
  execute(f, small, RED);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(0, RED));
  backend.destroy();
  assert.deepEqual(first, Uint32Array.of(RED, RED));
});

test("a moved filter keeps its pixels beside new filters until removal, failure or release", () => {
  const f = frame();
  const { backend, keeps, scene } = f;
  const target = drawTarget(2, 1, 2);
  const filtered = (id: number, x: number, rgba: number) => {
    const layer = scene.layerBegin(0, id);
    scene.layerRect(layer, 2 * x, 0, 2, 2);
    fill(f, rectangle(x, 0, x + 1, 1, rgba));
    f.filters.add(BLUR, [0, 0, 1, 1]);
    scene.layerEnd(NORMAL, -1, f.filters.close());
  };
  const red = keeps.add();
  filtered(red.id, 0, 0xff0000ff);
  execute(f, target);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(RED, 0));
  scene.reset();
  f.filters.reset();
  const blue = keeps.add();
  filtered(blue.id, 0, 0xffff0000);
  scene.keptLayer(red.id, NORMAL, -1, 2, 0, 2, 2);
  execute(f, target);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(BLUE, RED));
  assert.equal(backend.filteredPixels, 2);

  // The number alone must never recover a removed output.
  keeps.remove(red.id);
  const recycled = keeps.add();
  assert.equal(recycled.id, red.id);
  scene.reset();
  scene.keptLayer(recycled.id, NORMAL, -1, 0, 0, 2, 2);
  execute(f, target);
  assert.equal(backend.takeFrame(), null);
  assert.equal(backend.unsupported, 1);
  assert.equal(keeps.alive(blue), false);

  scene.reset();
  const fresh = keeps.add();
  filtered(fresh.id, 0, 0xffff0000);
  execute(f, target);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(BLUE, 0));
  backend.release();
  assert.equal(keeps.alive(fresh), false);
  backend.destroy();
});

test("a snapshot cannot use a filtered layer kept by another view under the same id", () => {
  const f = frame();
  const { backend, keeps, scene } = f;
  const first = keeps.add();
  const layer = scene.layerBegin(0, first.id);
  scene.layerRect(layer, 0, 0, 1, 1);
  fill(f, rectangle(0, 0, 1, 1, 0xff0000ff));
  f.filters.add(BLUR, [0, 0, 1, 1]);
  scene.layerEnd(NORMAL, -1, f.filters.close());
  execute(f, drawTarget(1, 1));
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(RED));
  assert.ok(keeps.alive(first));

  // Change only the registry of kept outputs, leaving the textures alone.
  f.keeps = new Keeps();
  const next = f.keeps.add();
  assert.equal(next.id, first.id);
  scene.reset();
  scene.keptLayer(next.id, NORMAL, -1, 0, 0, 1, 1);
  assert.deepEqual(draw(f, 1, 1), [0]);
  assert.equal(backend.unsupported, 1);
  assert.equal(keeps.alive(first), false);
  assert.ok(f.keeps.alive(next));
  backend.destroy();
});

/** Draw the current scene into a plane and start the scene that will show it. */
function planeContent(f: Frame, keep: number, width = 2, height = 1, n = 4) {
  const { backend, scene, commands, rows, geometries, textures, filters, keeps } = f;
  const target = { ...drawTarget(width, height, n), filterPixel: 1, planeUnits: n };
  plan(scene, 0, commands);
  backend.drawPlane(
    keep,
    commands,
    scene,
    rows,
    geometries,
    textures,
    filters,
    keeps,
    target,
    width,
    height,
    n,
  );
  scene.reset();
  filters.reset();
}

function planeQuad(f: Frame, id: number, x = 0) {
  const quad = {
    ...textured(0, 0, 2, 1),
    colors: new Uint32Array(0),
    depths: new Float32Array(4).fill(1),
  };
  fill(f, quad, [1, 0, 0, 1, x, 0], null, PLANE, id);
}

test("planes read pixel centres, retain their content and replace it independently of texture ids", () => {
  const f = frame();
  const { backend, keeps, scene } = f;
  const keep = keeps.add(0);
  const t = f.textures.addFilled(2, 1, WHITE);
  assert.equal(keep.id, t.id);
  fill(f, rectangle(0, 0, 1, 1, 0xff0000ff));
  fill(f, rectangle(1, 0, 2, 1, 0xffff0000));
  planeContent(f, keep.id);
  planeQuad(f, keep.id);
  const target = drawTarget(3, 1, 4);
  execute(f, target);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(RED, BLUE, 0));
  const copies = backend.textureCopies;
  scene.reset();
  planeQuad(f, keep.id, 1);
  execute(f, target);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(0, RED, BLUE));
  assert.equal(backend.textureCopies, copies);

  scene.reset();
  fill(f, rectangle(0, 0, 2, 1, 0xffff0000));
  planeContent(f, keep.id);
  planeQuad(f, keep.id);
  const parent = keeps.add(0);
  planeContent(f, parent.id);
  planeQuad(f, parent.id);
  assert.deepEqual(draw(f, 2, 1, 2), [BLUE, BLUE]);
  assert.equal(backend.refused + backend.unsupported, 0);

  keeps.remove(parent.id);
  assert.equal(keeps.add().id, parent.id);
  execute(f, target);
  assert.equal(backend.takeFrame(), null);
  assert.equal(backend.unsupported, 1);
  assert.ok(!keeps.alive(keep));
  backend.destroy();
});

test("a missing or refused plane never shows stale or unrelated pixels", () => {
  const f = frame();
  const { backend, keeps } = f;
  const keep = keeps.add(0);
  fill(f, rectangle(0, 0, 2, 1));
  planeContent(f, keep.id);
  fill(f, rectangle(0, 0, 2, 1), undefined, null, SHADED);
  planeContent(f, keep.id);
  planeQuad(f, keep.id);
  assert.deepEqual(draw(f, 2, 1), [0, 0]);
  assert.equal(backend.unsupported, 1);

  f.scene.reset();
  planeContent(f, keep.id, 16384, 4096, 1);
  planeQuad(f, keep.id);
  const parent = keeps.add(0);
  planeContent(f, parent.id);
  planeQuad(f, parent.id);
  execute(f, drawTarget(2, 1));
  assert.equal(backend.takeFrame(), null);
  assert.equal(backend.refused, 1);
  assert.equal(backend.unsupported, 1);
  assert.ok(!keeps.alive(parent));

  f.scene.reset();
  const live = keeps.add(0);
  fill(f, rectangle(0, 0, 2, 1, 0xff0000ff));
  planeContent(f, live.id);
  planeQuad(f, live.id);
  assert.deepEqual(draw(f, 2, 1), [RED, RED]);
  assert.ok(keeps.alive(live));
  backend.release();
  assert.ok(!keeps.alive(live));
  backend.destroy();
});

test("a WebGL companion leaves projected bitmaps and pending texture uploads to their owner", () => {
  const f = frame({ drainsRegistries: false });
  const keep = f.keeps.add(0);
  const texture = f.textures.addFilled(2, 1, RED);
  assert.equal(texture.id, keep.id);
  fill(f, rectangle(0, 0, 2, 1));
  planeContent(f, keep.id);
  planeQuad(f, keep.id);
  assert.ok(!supports(f));
  assert.equal(f.backend.textureCopies, 0);
  assert.ok(f.textures.pending.length > 0);
  f.backend.destroy();
  assert.ok(f.keeps.alive(keep));
});

/** A two-pixel square with hard cutoffs. Half a pixel back cancels the grid's x offset. */
function glyphBox(alpha: number): GeometryData {
  const box = rectangle(0, 0, 4, 4);
  const vertices = new Float32Array(4 * 18);
  for (let i = 0; i < 4; i++) {
    const right = i === 1 || i === 2;
    const bottom = i >= 2;
    vertices.set(
      [
        0,
        0,
        -0.5,
        0,
        64,
        64,
        right ? 3 : 1,
        bottom ? 3 : 1,
        right ? 1 : -1,
        bottom ? 1 : -1,
        1,
        4,
        1,
        12,
        1,
        0,
        0,
        alpha,
      ],
      i * 18,
    );
  }

  return {
    ...box,
    colors: new Uint32Array(0),
    glyphs: { vertices, mode: new Float32Array(4), table: new Float32Array(48 * 4) },
  };
}

test("advanced text draws and masks only its ink, including after the outline store resets", () => {
  const segments = new Float32Array(5 * 4);
  segments.set([1, 1, 3, 1, 3, 1, 3, 3, 3, 3, 1, 3, 1, 3, 1, 1], 4);
  for (const asMask of [false, true]) {
    const f = frame();
    const box = glyphBox(asMask ? 0 : 1);
    const ink = asMask ? WHITE : RED;
    if (asMask) {
      const used = mask(f, (f) => fill(f, box));
      fill(f, rectangle(0, 0, 4, 4));
      popMask(f, used);
    } else {
      fill(f, box);
    }

    f.backend.uploadOutlines(segments, 5, 1);
    assert.ok(supports(f));
    for (const n of [1, 2, 4]) {
      const expected = new Array(16).fill(0);
      for (const i of [5, 6, 9, 10]) {
        expected[i] = ink;
      }

      assert.deepEqual(draw(f, 4, 4, n), expected);
    }

    // Same geometry, a new run at the same segment index. The original
    // vertex buffer keeps its indices even when the draw packs its input.
    assert.equal(box.glyphs?.vertices[10], 1);
    const narrow = segments.map((x, i) => (i % 2 === 0 && x === 3 ? 2 : x));
    f.backend.uploadOutlines(narrow, 5, 2);
    const expected = new Array(16).fill(0);
    expected[5] = expected[9] = ink;
    assert.deepEqual(draw(f, 4, 4, 4), expected);
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
    f.backend.destroy();
  }
});

test("bad glyph ranges and table indices refuse a draw without poisoning the next", () => {
  const f = frame();
  const box = glyphBox(1);
  const vertices = box.glyphs?.vertices as Float32Array;
  fill(f, box);
  f.backend.uploadOutlines(new Float32Array(20), 5, 1);
  for (const [index, bad] of [
    [10, 2],
    [11, Infinity],
    [5, NaN],
    [5, 64 + 48],
  ]) {
    const value = vertices[index];
    vertices[index] = bad;
    const before = f.backend.refused;
    draw(f, 4, 4);
    assert.equal(f.backend.refused, before + 1);
    vertices[index] = value;
    draw(f, 4, 4);
    assert.equal(f.backend.refused, before + 1);
  }
  f.backend.destroy();
});

/** A ramp's record (ramps.ts) of `stops`, each a ratio and straight red, green, blue and alpha. */
function recordOf(stops: number[][], linear = false): Uint8Array {
  const record = new Uint8Array(RAMP_BYTES);
  record[RAMP_COUNT] = stops.length;
  record[RAMP_LINEAR] = linear ? 1 : 0;
  stops.forEach(([ratio, ...color], i) => {
    record[RAMP_RATIOS + i] = ratio;
    record.set(color, RAMP_COLORS + i * 4);
  });

  return record;
}

/** The ramp `record` holds as a texture's bytes, premultiplied RGBA: rampOf's entries. */
function rampBytes(record: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(1024);
  rampOf(record, new Uint32Array(256)).forEach((entry, i) => {
    bytes.set([(entry >> 16) & 0xff, (entry >> 8) & 0xff, entry & 0xff, entry >>> 24], i * 4);
  });

  return bytes;
}

/** A ramp whose texels name their entries: entry i opaque, its red i. */
function entryBytes(): Uint8Array {
  const bytes = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) {
    bytes.set([i, 0, 0, 255], i * 4);
  }

  return bytes;
}

/** The entries of entryBytes that opaque pixels read. */
const entriesOf = (pixels: number[]) => pixels.map((pixel) => (pixel >>> 16) & 0xff);

interface Gradient {
  m?: number[];
  ct?: ColorRow | null;
  /** The spread: 0, REPEAT or MIRROR. */
  sampler?: number;
  /** A radial gradient's focal point and least entry; a linear one's has neither. */
  focal?: number;
  least?: number;
}

/**
 * A gradient's fill of `data`, as the player's view draws one: its texture
 * read on its line where it is one, and about its focal point where the
 * gradient is radial. The row's index.
 */
function gradient(f: Frame, data: GeometryData, texture: number, how: Gradient = {}): number {
  const id = f.geometries.add(data).id;
  const m = how.m ?? [1, 0, 0, 1, 0, 0];
  const row = f.rows.add(m[0], m[1], m[2], m[3], m[4], m[5], how.ct ?? null);
  const line = f.textures.lineOf(texture);
  if (line >= 0) {
    f.rows.line(row, line);
  }

  if (how.focal !== undefined) {
    f.rows.radial(row, how.focal, how.least ?? 0);
  }

  const radial = how.focal !== undefined ? RADIAL_FILL : 0;
  f.scene.draw(id, row, NORMAL, texture, (how.sampler ?? 0) | radial);
  return row;
}

test("matching texture ids and revisions in another registry are different uploads", () => {
  for (const drainsRegistries of [true, false]) {
    const backend = new CpuBackend({ drainsRegistries });
    const scene = (bytes: number[]) => {
      const f = frame();
      f.backend = backend;
      const rgba = Uint8Array.from(bytes);
      const id = f.textures.add(1, 1, rgba).id;
      if (!drainsRegistries) {
        const texture = f.textures.get(id);
        assert.ok(texture);
        texture.pixels = null;
        f.textures.provide(id, () => rgba);
      }
      fill(f, textured(0, 0, 1, 1), undefined, null, 0, id);
      const ramp = f.textures.addRamp(recordOf([[0, ...bytes]]));
      assert.ok(ramp);
      gradient(f, textured(1, 0, 2, 1), ramp.id);
      return f;
    };
    const red = scene(RED_BLUE.slice(0, 4));
    const blue = scene(RED_BLUE.slice(4));
    assert.deepEqual(draw(red, 2, 1), [RED, RED]);
    assert.deepEqual(draw(blue, 2, 1), [BLUE, BLUE]);
    const copies = backend.textureCopies;
    assert.deepEqual(draw(blue, 2, 1), [BLUE, BLUE]);
    assert.equal(backend.textureCopies, copies);
    assert.deepEqual(draw(red, 2, 1), [RED, RED]);
    assert.equal(backend.refused + backend.unsupported, 0);
    backend.destroy();
  }
});

test("reused geometry ids and mutable vertices always draw their current triangles", () => {
  const f = frame();
  const data = rectangle(0, 0, 1, 1);
  const positions = new Float32Array(4096);
  positions.set(data.positions);
  const colors = new Uint32Array(2048).fill(WHITE);
  const large = { ...data, positions, colors };
  const id = fill(f, large);
  assert.deepEqual(draw(f, 2, 1), [WHITE, 0]);

  // Even the same arrays can be given back with new content after removal.
  f.geometries.remove(id);
  positions.set(rectangle(1, 0, 2, 1).positions);
  assert.equal(f.geometries.add(large).id, id);
  assert.deepEqual(draw(f, 2, 1), [0, WHITE]);
  f.geometries.remove(id);
  assert.equal(f.geometries.add(large, true).id, id);
  assert.deepEqual(draw(f, 2, 1), [0, WHITE]);
  positions.set(data.positions);
  f.geometries.update(id);
  assert.deepEqual(draw(f, 2, 1), [WHITE, 0]);
});

test("it supports CLEAR and RUN of fills, snapped or not, of one colour or a texture's", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 2, 2));
  fill(f, rectangle(1, 1, 3, 3), [2, 0, 0, 2, 1, 1], null, SNAP);
  assert.ok(supports(f));

  // A texture's bytes or its one colour, read any way; how a fill of none would read one says
  // nothing, as on the GPU; and the stage's pixel is a texel as any other.
  const bytes = f.textures.add(2, 1, Uint8Array.from(RED_BLUE)).id;
  const filled = f.textures.addFilled(4, 4, 0xff00ff00).id;
  for (const sampler of [0, SMOOTH, REPEAT, MIRROR, SMOOTH | REPEAT | SNAP]) {
    fill(f, textured(0, 0, 2, 1), undefined, null, sampler, bytes);
    fill(f, textured(0, 0, 2, 1), undefined, null, sampler, filled);
    fill(f, rectangle(0, 0, 2, 1), undefined, null, sampler);
  }

  const onStage = new Array(8).fill(TARGET_TEXEL);
  fill(f, textured(0, 0, 2, 1, onStage), undefined, null, REPEAT, bytes);
  fill(f, textured(0, 0, 2, 1, onStage));
  assert.ok(supports(f));
  // A texture gone draws nothing on the GPU, nor here.
  f.textures.remove(bytes);
  assert.ok(supports(f));

  // A geometry gone draws nothing on the GPU, nor here; one whose arrays a GPU's copy let go
  // of draws there and cannot here.
  const gone = fill(f, rectangle(0, 0, 1, 1));
  f.geometries.remove(gone);
  assert.ok(supports(f));
  const released = fill(f, rectangle(0, 0, 1, 1));
  f.geometries.release(released);
  assert.ok(!supports(f));
});

test("a mesh uses only its own texture and a missing texture draws nothing", () => {
  const f = frame();
  const data = {
    ...textured(0, 0, 2, 1, [0, 0, 1, 0, 1, 1, 0, 1]),
    colors: new Uint32Array(0),
    depths: Float32Array.of(1, 4, 4, 1),
  };
  const texture = f.textures.add(2, 2, Uint8Array.from([...RED_BLUE, ...RED_BLUE]));
  fill(f, data, undefined, null, MESH, texture.id);
  fill(f, data, undefined, null, MESH);
  assert.ok(supports(f));
  assert.deepEqual(draw(f, 2, 1, 4), [RED, BLUE]);
  f.textures.remove(texture.id);
  assert.deepEqual(draw(f, 2, 1, 4), [0, 0]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);
});

test("it refuses every other command, flag and kind of fill", () => {
  const refused = (build: (f: Frame) => void, why: string) => {
    const f = frame();
    fill(f, rectangle(0, 0, 2, 2));
    build(f);
    assert.ok(!supports(f), why);
  };

  for (const sampler of [MESH, PLANE, SHADED]) {
    refused((f) => fill(f, rectangle(0, 0, 1, 1), undefined, null, sampler), `sampler ${sampler}`);
  }

  const mesh = { ...textured(0, 0, 1, 1), depths: new Float32Array(4) };
  refused((f) => fill(f, mesh, undefined, null, MESH | RADIAL_FILL), "a radial mesh");
  refused((f) => {
    fill(f, { ...mesh, depths: new Float32Array(3) }, undefined, null, MESH);
  }, "a missing depth");

  // Textures that are no bytes of their own: a host's image; a kernel's floats; and bytes for
  // fewer texels than its size, or a side past the kernel's.
  const texture = (add: (f: Frame) => number, why: string) =>
    refused((f) => fill(f, textured(0, 0, 1, 1), undefined, null, 0, add(f)), why);
  texture((f) => f.textures.addSource(2, 2, {}).id, "a host's image");
  texture((f) => f.textures.add(1, 1, new Float32Array(4)).id, "floats");
  texture((f) => f.textures.add(2, 2, new Uint8Array(12)).id, "bytes for three texels of four");
  texture((f) => f.textures.addFilled(32768, 1, 0).id, "a texture wider than the kernel reads");
  refused((f) => {
    const id = f.geometries.add(rectangle(0, 0, 1, 1)).id;
    f.scene.draw(id, f.rows.add(1, 0, 0, 1, 0, 0, null), ADD);
  }, "a run in another blend mode");
  refused((f) => fill(f, { ...rectangle(0, 0, 1, 1), depths: new Float32Array(4) }), "a mesh");
  refused((f) => {
    const glyphs = {
      vertices: new Float32Array(0),
      mode: new Float32Array(0),
      table: new Float32Array(0),
    };
    fill(f, { ...rectangle(0, 0, 1, 1), glyphs });
  }, "advanced text without outlines");
  refused((f) => {
    const layer = f.scene.layerBegin(-1, -1, 0, true);
    f.scene.layerRect(layer, 0, 0, 2, 2);
    fill(f, rectangle(0, 0, 2, 2));
    f.scene.layerEnd(KERNEL, -1);
  }, "a layer in a shader's blend");
  refused((f) => {
    const layer = f.scene.layerBegin(0);
    f.scene.layerRect(layer, 0, 0, 2, 2);
    fill(f, rectangle(0, 0, 2, 2));
    f.filters.add(BLUR, [4, 4, 1]);
    f.scene.layerEnd(NORMAL, -1, f.filters.close());
  }, "a filtered layer whose filters it does not run");
  refused((f) => f.scene.keptLayer(0, NORMAL, -1, 0, 0, 2, 2), "a kept output");
});

test("it refuses layers' commands no planner writes: a pop of no push, a CLEAR in a layer", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 2, 2));
  const params = f.commands.param8(0, 0, 2, 2, 0, 0, -1, -1);
  const supported = (ops: number[][]) => {
    f.commands.reset();
    for (const op of ops) {
      f.commands.push(op[0], op[1], op[2], op[3]);
    }

    return f.backend.supports(f.commands, f.scene, f.rows, f.geometries, f.textures);
  };
  assert.ok(
    supported([
      [LAYER_PUSH, params, 2, 0],
      [RUN, 0, 1, NORMAL],
      [LAYER_POP, DIFFERENCE, -1, -1],
    ]),
  );
  // A layer never popped draws nothing of itself, as on the GPU, which never composites it.
  assert.ok(
    supported([
      [LAYER_PUSH, params, 2, 0],
      [RUN, 0, 1, NORMAL],
    ]),
  );
  assert.ok(
    !supported([
      [RUN, 0, 1, NORMAL],
      [LAYER_POP, NORMAL, -1, -1],
    ]),
  );
  assert.ok(
    !supported([
      [LAYER_PUSH, params, 2, 0],
      [CLEAR, f.commands.param4(0, 0, 0, 0), 0, 0],
    ]),
  );
  assert.ok(!supported([[COMPOSITE, f.commands.param5(0, 0, 2, 2, 0), NORMAL, -1]]));
  // FILTER with no filters, and no filters given, nor outside a layer.
  assert.ok(
    !supported([
      [LAYER_PUSH, params, 1, 0],
      [FILTER, 0, 0, 0],
      [LAYER_POP, NORMAL, -1, -1],
    ]),
  );
  assert.ok(!supported([[FILTER, 0, 0, 0]]));
});

/** A layer over the whole of a `width` by `height` target holding `data`, ended in `mode`. */
function layered(
  f: Frame,
  data: GeometryData,
  mode: number,
  width: number,
  height: number,
  row = -1,
) {
  const layer = f.scene.layerBegin(-1, -1, undefined, true);
  f.scene.layerRect(layer, 0, 0, width, height);
  fill(f, data);
  f.scene.layerEnd(mode, row);
}

test("a layer is composited in its blend mode as the GPU's composite computes it", () => {
  // Grey over 0x336699: multiply, by GL's blending onto the opaque stage or by the program
  // onto one that is not, which reads the straight colour below; the program's difference; an
  // alpha mask's d × sa; an erase.
  const grey = rectangle(0, 0, 1, 1, 0xff808080);
  const cases: [number, number, number][] = [
    [MULTIPLY, 0xff336699, 0xff1a334d],
    [MULTIPLY, 0xfe336699, 0xff1a344d],
    [DIFFERENCE, 0xff336699, 0xff4d1a19],
    [ALPHA_MASK, 0xff336699, 0xff336699],
    [ERASE, 0xff336699, 0],
  ];
  for (const [mode, background, expected] of cases) {
    const f = frame();
    layered(f, grey, mode, 1, 1);
    assert.deepEqual(draw(f, 1, 1, 1, background), [expected], `mode ${mode}`);
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
  }

  // Under its colour transform, its alpha halved, on its straight colour.
  const f = frame();
  const row = f.rows.add(1, 0, 0, 1, 0, 0, {
    rMul: 1,
    gMul: 1,
    bMul: 1,
    aMul: 0.5,
    rAdd: 0,
    gAdd: 0,
    bAdd: 0,
    aAdd: 0,
  });
  layered(f, grey, NORMAL, 1, 1, row);
  assert.deepEqual(draw(f, 1, 1, 1, 0xff336699), [0xff5a738d]);
});

test("a layer of one flat fill in a mode the GPU draws straight is drawn so, within the layer", () => {
  // Add onto 0x204060 of half-alpha blue-ish: each channel its shade's own, not rounded first.
  const f = frame();
  const layer = f.scene.layerBegin();
  f.scene.layerRect(layer, 1, 0, 2, 1);
  fill(f, { ...rectangle(0, 0, 4, 1, 0x80ff8040), flat: true });
  f.scene.layerEnd(ADD, -1);
  assert.deepEqual(draw(f, 4, 1, 1, 0xff204060), [0xff204060, 0xff4080e0, 0xff4080e0, 0xff204060]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);
});

test("a filtered layer of no filters, held or not, is halved to the bitmap's pixels first", () => {
  // Half a pixel's samples white: difference over white, a sample at a time, is half black;
  // halved first, a white of half alpha, 1 − 128/255 of the white below.
  const halved = (filtered: boolean, held: boolean) => {
    const f = frame();
    const layer = f.scene.layerBegin(filtered ? 0 : -1, -1, undefined, !filtered);
    f.scene.layerRect(layer, 0, 0, 2, 2);
    fill(f, rectangle(0, 0, 0.5, 1));
    if (!held) {
      // A layer within it, which no held layer holds: halved by its FILTER instead.
      const inner = f.scene.layerBegin(-1, -1, undefined, true);
      f.scene.layerRect(inner, 0, 0, 2, 2);
      f.scene.layerEnd(NORMAL, -1);
    }

    f.scene.layerEnd(DIFFERENCE, -1, filtered ? f.filters.close() : -1);
    const pixels = draw(f, 1, 1, 2, WHITE);
    const ops = Array.from(
      f.commands.ops.filter((_, i) => i % 4 === 0 && i < f.commands.length * 4),
    );
    assert.equal(ops.includes(HELD), filtered && held);
    assert.equal(ops.includes(FILTER), filtered && !held);
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
    return pixels;
  };
  assert.deepEqual(halved(false, false), [0xff808080]);
  assert.deepEqual(halved(true, false), [0xff7f7f7f]);
  assert.deepEqual(halved(true, true), [0xff7f7f7f]);
  // Off the bitmap's pixels it is not drawn.
  const f = frame();
  const layer = f.scene.layerBegin(0);
  f.scene.layerRect(layer, 1, 0, 2, 2);
  fill(f, rectangle(0, 0, 0.5, 1));
  f.scene.layerEnd(DIFFERENCE, -1, f.filters.close());
  assert.deepEqual(draw(f, 2, 1, 2, WHITE), [0, 0]);
  assert.equal(f.backend.unsupported, 1);
});

test("the filtered outputs must fit together before any is drawn or a source read back", () => {
  for (const [width, height, samples, count] of [
    // The pair of filtered textures would need the entire arena.
    [4096, 4096, 1, 2],
    // The resolved texture would fit, but the raster target is too wide or tall.
    [32770, 2, 2, 1],
    [4, 32772, 4, 1],
  ] as const) {
    const f = frame({ drainsRegistries: false });
    const texture = f.textures.addFilled(1, 1, BLUE);
    const data = f.textures.get(texture.id);
    assert.ok(data);
    data.fill = null;
    f.textures.provide(texture.id, () => assert.fail("read back a source for an impossible draw"));
    for (let i = 0; i < count; i++) {
      const layer = f.scene.layerBegin(3);
      f.scene.layerRect(layer, 0, 0, width, height);
      fill(f, textured(0, 0, 1, 1), undefined, null, 0, texture.id);
      f.filters.add(BLUR, [2, 3, 2, 1]);
      f.scene.layerEnd(NORMAL, -1, f.filters.close());
    }

    assert.deepEqual(draw(f, 1, 1, samples), [0]);
    assert.equal(f.backend.refused, 1);
    assert.equal(f.backend.held, false);
    f.backend.destroy();
  }
});

test("the output of a filter is let go even on refusal or exception", () => {
  for (const held of [true, false]) {
    for (const result of ["success", "refusal", "exception"]) {
      const f = frame();
      const layer = f.scene.layerBegin(3);
      f.scene.layerRect(layer, 0, 0, 6, 6);
      fill(f, rectangle(0, 0, 6, 6));
      if (!held) {
        // Nest a blend to force FILTER in the outer draw instead of a held texture.
        const nested = f.scene.layerBegin(-1, -1, undefined, true);
        f.scene.layerRect(nested, 0, 0, 6, 6);
        fill(f, rectangle(0, 0, 6, 6));
        f.scene.layerEnd(NORMAL, -1);
      }

      f.filters.add(BLUR, [2, 2, 1, 1]);
      f.scene.layerEnd(NORMAL, -1, f.filters.close());
      if (result === "refusal") {
        // A malformed fill refuses the outer draw after making the filtered texture.
        fill(f, { ...rectangle(1, 1, 2, 2), colors: new Uint32Array(2) });
      }

      if (result === "exception") {
        // Fail the destination allocation after the layer has been named to the kernel.
        const original = globalThis.Uint32Array;
        try {
          globalThis.Uint32Array = new Proxy(original, {
            construct(target, args) {
              if (args[0] === 17 * 19) {
                throw new RangeError("test allocation");
              }
              return Reflect.construct(target, args);
            },
          });
          assert.throws(() => draw(f, 17, 19), /test allocation/);
        } finally {
          globalThis.Uint32Array = original;
        }
      } else {
        const pixels = draw(f, 6, 6);
        assert.equal(pixels[3 * 6 + 3], result === "success" ? WHITE : 0);
      }

      assert.equal(
        f.commands.ops.some((op, i) => i % 4 === 0 && i < f.commands.length * 4 && op === HELD),
        held,
      );
      assert.equal(f.backend.refused, result === "refusal" ? 1 : 0);
      assert.equal(f.backend.textureBytes, 0);
      const backend = f.backend as unknown as {
        outputs: { held: unknown[]; layers: Map<number, unknown>; filterAt: Map<number, number> };
        kernel: { named: Map<number, unknown>; textures: unknown[] };
      };
      assert.equal(backend.outputs.held.length, 0);
      assert.equal(backend.outputs.layers.size, 0);
      assert.equal(backend.outputs.filterAt.size, 0);
      assert.equal(backend.kernel.named.size, 0);
      assert.ok(backend.kernel.textures.every((texture) => !texture));
      f.backend.destroy();
    }
  }
});

test("filter inputs are reused without lending a kept texture's pixels to the next layer", () => {
  const f = frame();
  const { backend, scene, keeps } = f;
  const { outputs } = backend as unknown as {
    outputs: { filterInput: Uint32Array | null; kept: Map<number, { pixels: Uint8Array }> };
  };
  const layer = (w: number, colour: number, keep = -1) => {
    const at = scene.layerBegin(0, keep);
    scene.layerRect(at, 0, 0, w, 1);
    fill(f, rectangle(0, 0, w, 1, colour));
    if (keep < 0) {
      f.filters.add(BLUR, [0, 0, 1, 1]);
    } else {
      // A missing map leaves the chain's input as its output.
      f.filters.add(DISPLACEMENT, []);
    }

    scene.layerEnd(NORMAL, -1, f.filters.close());
  };

  const target = drawTarget(2, 1);
  layer(2, WHITE);
  execute(f, target);
  const input = outputs.filterInput;
  assert.ok(input);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(WHITE, WHITE));
  scene.reset();
  layer(2, WHITE);
  execute(f, target);
  assert.equal(outputs.filterInput, input);
  assert.deepEqual(backend.takeFrame(), Uint32Array.of(WHITE, WHITE));

  for (const w of [1, 2]) {
    const red = keeps.add();
    scene.reset();
    layer(w, 0xff0000ff, red.id);
    execute(f, target);
    assert.deepEqual(backend.takeFrame(), Uint32Array.of(RED, w === 2 ? RED : 0));
    const pixels = outputs.kept.get(red.id)?.pixels;
    assert.ok(pixels);
    assert.equal(pixels.buffer.byteLength, w * 4);
    assert.notEqual(pixels.buffer, outputs.filterInput?.buffer);

    scene.reset();
    layer(2, 0xffff0000);
    scene.keptLayer(red.id, NORMAL, -1, 2 - w, 0, w, 1);
    execute(f, target);
    assert.deepEqual(backend.takeFrame(), Uint32Array.of(w === 2 ? RED : BLUE, RED));
  }

  backend.release();
  assert.equal(outputs.filterInput, null);
  backend.destroy();
});

test("oversized filter inputs leave small scratch storage alone", () => {
  const f = frame();
  const { outputs } = f.backend as unknown as { outputs: { filterInput: Uint32Array | null } };
  const layer = (side: number) => {
    f.scene.reset();
    const at = f.scene.layerBegin(0);
    f.scene.layerRect(at, 0, 0, side, side);
    fill(f, rectangle(0, 0, side, side));
    f.filters.add(BLUR, [0, 0, 1, 1]);
    f.scene.layerEnd(NORMAL, -1, f.filters.close());
    assert.equal(draw(f, 1, 1)[0], WHITE);
    assert.deepEqual(f.backend.filteredRects, [0, 0, side, side]);
  };

  layer(8);
  const input = outputs.filterInput;
  assert.ok(input);
  layer(4);
  assert.equal(outputs.filterInput, input);
  layer(513);
  assert.equal(outputs.filterInput, input);
  f.backend.destroy();
  assert.equal(outputs.filterInput, null);
});

test("the filter instance can still be released as idle after losing the raster instance", () => {
  const f = frame();
  const layer = f.scene.layerBegin(3);
  f.scene.layerRect(layer, 0, 0, 6, 6);
  fill(f, rectangle(0, 0, 6, 6));
  f.filters.add(BLUR, [2, 2, 1, 1]);
  f.scene.layerEnd(NORMAL, -1, f.filters.close());
  assert.equal(draw(f, 6, 6)[21], WHITE);
  const state = f.backend as unknown as {
    kernel: RasterKernel;
    outputs: { bitmaps: BitmapKernel };
  };
  const filter = state.outputs.bitmaps;
  // The raster instance can be lost separately on a failed allocation.
  state.kernel.release();
  assert.ok(filter.capacity > 0);
  assert.ok(f.backend.held);
  f.backend.release();
  assert.equal(filter.capacity, 0);
  assert.equal(f.backend.held, false);
  f.backend.destroy();
});

test("the CPU-only backend leaves pixel ownership with the registry after a draw", () => {
  const f = frame();
  const source = Uint8Array.from(RED_BLUE);
  const id = f.textures.add(2, 1, source).id;
  fill(f, textured(0, 0, 2, 1), undefined, null, 0, id);
  assert.deepEqual(draw(f, 2, 1), [RED, BLUE]);
  assert.equal(f.textures.get(id)?.pixels, source);
  f.backend.release();
  assert.deepEqual(draw(f, 2, 1), [RED, BLUE]);
  f.textures.remove(id);
  f.backend.release();
  // No later draw need come to drain the registry's removed list.
  const { told } = f.backend as unknown as { told: { pixels: Uint8Array | null }[] };
  assert.ok(!told[id]?.pixels);
  f.backend.destroy();
});

test("overlapping filtered layers count only the pixels they cover in each draw", () => {
  const f = frame();
  let seed = 1207;
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  let total = 0;
  for (let step = 0; step < 60; step++) {
    f.scene.reset();
    f.rows.reset();
    f.filters.reset();
    const width = 8 + pick(55);
    const height = 8 + pick(55);
    const covered = new Uint8Array(width * height);
    const n = 1 << (step % 3);
    const count = step % 12;
    for (let i = 0; i < count; i++) {
      const x = pick(width + 16) - 8;
      const y = pick(height + 16) - 8;
      const w = 3 + pick(24);
      const h = 3 + pick(24);
      const layer = f.scene.layerBegin(3);
      f.scene.layerRect(layer, x * n, y * n, w * n, h * n);
      fill(f, rectangle(x, y, x + w, y + h));
      f.filters.add(BLUR, [2, 2, 1, 1]);
      f.scene.layerEnd(NORMAL, -1, f.filters.close());
      for (let j = Math.max(0, y); j < Math.min(y + h, height); j++) {
        for (let k = Math.max(0, x); k < Math.min(x + w, width); k++) {
          covered[j * width + k] = 1;
        }
      }
    }

    draw(f, width, height, n);
    total += covered.reduce((sum, p) => sum + p, 0);
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
    assert.equal(f.backend.filteredRects.length, 4 * count);
    assert.equal(f.backend.filteredPixels, total, `draw ${step}`);
    if (step === 29) {
      f.backend.release();
    }
  }

  f.backend.destroy();
});

test("a filtered layer's chain runs at the bitmap's pixels as applyFilter's kernels run it, held or not", () => {
  const kernel = new BitmapKernel();
  const shadow = {
    kind: "dropShadow" as const,
    inner: false,
    knockout: false,
    hideObject: false,
    type: "",
    invert: false,
    quality: 1,
    blurX: 3,
    blurY: 3,
    strength: 1.5,
    alpha: 0.75,
    highlightAlpha: 0,
    shadowAlpha: 0,
    color: 0xff0000,
    highlightColor: 0,
    shadowColor: 0,
    table: null,
  };
  for (const held of [true, false]) {
    for (const n of [1, 2, 4]) {
      // A layer of 10 by 8 pixels, its object off whole pixels, so that its halving shows.
      const drawn = (filtered: boolean) => {
        const f = frame();
        const layer = f.scene.layerBegin(3);
        f.scene.layerRect(layer, n, 0, 10 * n, 8 * n);
        fill(f, rectangle(3.25, 2.5, 7.75, 5, 0xff2060a0));
        if (!held) {
          const inner = f.scene.layerBegin(-1, -1, undefined, true);
          f.scene.layerRect(inner, n, 0, 10 * n, 8 * n);
          fill(f, rectangle(5, 4, 6.5, 7, 0x80ffffff));
          f.scene.layerEnd(NORMAL, -1);
        }

        if (filtered) {
          f.filters.add(BLUR, [2, 3, 2, 1]);
          f.filters.add(GLOW, [3, 3, 1, 1, 1, 0, 0, 0.75, 1.5, 2, -1, 0, 0, 0]);
        }

        f.scene.layerEnd(NORMAL, -1, f.filters.close());
        const pixels = draw(f, 12, 8, n, 0);
        const ops = Array.from(
          f.commands.ops.filter((_, i) => i % 4 === 0 && i < f.commands.length * 4),
        );
        assert.equal(ops.includes(HELD), held, `held ${held} at ${n}`);
        assert.equal(f.backend.unsupported + f.backend.refused, 0, `held ${held} at ${n}`);
        assert.equal(f.backend.filteredPixels, filtered ? 10 * 8 : 0);
        return Uint32Array.from(pixels);
      };
      // Over a clear bitmap the layer drawn back is the bitmap, as its own output resolves.
      const plain = drawn(false);
      const layer = new Uint32Array(10 * 8);
      for (let y = 0; y < 8; y++) {
        layer.set(plain.subarray(y * 12 + 1, y * 12 + 11), y * 10);
      }

      const source = { width: 10, height: 8, transparent: true, pixels: layer };
      const whole = { x: 0, y: 0, width: 10, height: 8 };
      const blurred = kernel.blur(source, whole, 2, 3, 2) as Uint32Array;
      const filtered = kernel.layer({ ...source, pixels: blurred }, whole, shadow, [[-2, 1]]);
      const expected = new Uint32Array(12 * 8);
      for (let y = 0; y < 8; y++) {
        expected.set((filtered as Uint32Array).subarray(y * 10, y * 10 + 10), y * 12 + 1);
      }

      assert.deepEqual(drawn(true), expected, `held ${held} at ${n}`);
    }
  }
});

test("a filtered layer's chain it runs only at the bitmap's pixels, and a unit a pixel", () => {
  const unsupported = (target: Target, values = [2, 2, 1, 1]) => {
    const f = frame();
    const layer = f.scene.layerBegin(2);
    f.scene.layerRect(layer, 0, 0, target.width, target.height);
    fill(f, rectangle(1, 1, 2, 2));
    f.filters.add(BLUR, values);
    f.scene.layerEnd(NORMAL, -1, f.filters.close());
    draw(f, 4, 4, target.pixel, 0, target);
    return f.backend.unsupported;
  };
  assert.equal(unsupported(drawTarget(4, 4, 2)), 0);
  assert.equal(unsupported(drawTarget(4, 4, 2), [2, 2, 1, 2]), 1);
  assert.equal(unsupported({ ...drawTarget(4, 4, 2), scale: 4 }), 1);
  assert.equal(unsupported({ ...drawTarget(4, 4, 2), filterPixel: 1 }), 1);
});

test("a layer's masks count from none, and its composite is kept to the masks below it", () => {
  const f = frame();
  /** A mask of `data` begun: its draw's entry. */
  const mask = (data: GeometryData) => {
    f.scene.marker(MASK_BEGIN);
    const first = f.scene.length;
    fill(f, data);
    f.scene.marker(MASK_USE, first, 1);
    return first;
  };
  const outer = mask(rectangle(0, 0, 3, 1));
  const layer = f.scene.layerBegin(-1, -1, undefined, true);
  f.scene.layerRect(layer, 0, 0, 4, 1);
  const inner = mask(rectangle(1, 0, 4, 1));
  fill(f, rectangle(0, 0, 4, 1, 0xff0000ff));
  f.scene.marker(MASK_POP, inner, 1);
  f.scene.layerEnd(NORMAL, -1);
  f.scene.marker(MASK_POP, outer, 1);
  assert.deepEqual(draw(f, 4, 1), [0, RED, RED, 0]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);
});

test("a fill is drawn under its row's transform, on the GPU's sample grid", () => {
  // Edges through the samples' centres: those on a left or a top edge are covered, on a right
  // or a bottom edge not, and the diagonal's once.
  const f = frame();
  fill(f, rectangle(0.5, 0.5, 2.5, 2.5));
  const o = WHITE;
  assert.deepEqual(draw(f, 4, 4), [
    ...[o, o, 0, 0],
    ...[o, o, 0, 0],
    ...[0, 0, 0, 0],
    ...[0, 0, 0, 0],
  ]);

  // Its row moves it a pixel right and down, then scales it by half across.
  const moved = frame();
  fill(moved, rectangle(0.5, 0.5, 2.5, 2.5), [1, 0, 0, 1, 1, 1]);
  assert.deepEqual(draw(moved, 4, 4), [
    ...[0, 0, 0, 0],
    ...[0, o, o, 0],
    ...[0, o, o, 0],
    ...[0, 0, 0, 0],
  ]);
  const narrow = frame();
  fill(narrow, rectangle(0, 0, 4, 1), [0.5, 0, 0, 1, 0, 0]);
  assert.deepEqual(draw(narrow, 4, 1), [o, o, 0, 0]);
});

test("a draw at 2 or 4 samples a side is its samples halved, and SNAP rounds to quarters", () => {
  // A pixel's left 0.3, as drawAlone's target puts the stage n samples a pixel.
  const strip = (n: number) => {
    const f = frame();
    fill(f, rectangle(0, 0, 0.3, 1));
    return draw(f, 1, 1, n);
  };
  assert.deepEqual(strip(1), [0]);
  assert.deepEqual(strip(2), [0x80808080]);
  assert.deepEqual(strip(4), [0x40404040]);

  // 0.625 is two and a half quarters, snapped to two, the even one: the first pixel's centre.
  const snapped = (sampler: number) => {
    const f = frame();
    fill(f, rectangle(0.625, 0, 2, 1), undefined, null, sampler);
    return draw(f, 2, 1);
  };
  assert.deepEqual(snapped(0), [0, WHITE]);
  assert.deepEqual(snapped(SNAP), [WHITE, WHITE]);
});

test("a row's colour transform is taken through, and fills are drawn source over in order", () => {
  // Red 200, green 100, blue 50, opaque, at half alpha: 127.5 is 128, ties to even.
  const f = frame();
  const half = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  fill(f, rectangle(0, 0, 1, 1, 0xff3264c8), undefined, half);
  // Red 255 over it at an offset of -255 in blue, nothing else changed.
  const blue = { rMul: 1, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 255, aAdd: 0 };
  fill(f, rectangle(1, 0, 2, 1, 0xff0000ff), undefined, blue);
  assert.deepEqual(draw(f, 2, 1), [0x80643219, 0xffff00ff]);

  // Red 78 at alpha 128 over opaque red 1: 39.15 and 0.50, 40 together, where a rounded
  // source, 39, over it would stay 39.
  const over = frame();
  fill(over, rectangle(0, 0, 1, 1, 0xff000001));
  fill(over, rectangle(0, 0, 2, 1, 0x8000004e));
  assert.deepEqual(draw(over, 2, 1), [0xff280000, 0x80270000]);
});

test("CLEAR clears to its premultiplied colour, and what was drawn before it goes", () => {
  // Opaque red at half alpha: 128 red and alpha.
  const f = frame();
  assert.deepEqual(draw(f, 2, 1, 1, 0x80ff0000), [0x80800000, 0x80800000]);

  fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 2, 1, 1, 0xff00ff00), [WHITE, 0xff00ff00]);
  // A CLEAR after the run: the fill is gone.
  f.commands.push(CLEAR, f.commands.param4(0, 0, 1, 1));
  const drawn = f.backend.snapshotArgb(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(2, 1),
    2,
    1,
    1,
  );
  assert.deepEqual(Array.from(drawn), [0xff0000ff, 0xff0000ff]);
});

test("it draws what the kernel draws given the WebGL backend's view, rows and flags", () => {
  // Random fills under random rows, colour transforms and snapping, at each grid, on a target
  // whose origin is moved, every other one a stage shown twice as large (drawAlone's zoom: its
  // scale twice its pixel, which a snapped fill's quarters are of): each the kernel's own draw
  // with the view and unit drawInto sets.
  let seed = 7;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const kernel = new RasterKernel();
  for (let k = 0; k < 60; k++) {
    const f = frame();
    const n = 1 << (k % 3);
    const width = 3 + Math.floor(rand() * 20);
    const height = 3 + Math.floor(rand() * 20);
    const named: { data: GeometryData; row: number; snap: boolean }[] = [];
    for (let i = 0; i < 3; i++) {
      const positions = new Float32Array(12);
      for (let p = 0; p < positions.length; p++) {
        positions[p] = rand() * (p & 1 ? height : width) * 1.4 - 2;
      }

      const colors = new Uint32Array(6);
      for (let c = 0; c < colors.length; c++) {
        colors[c] = (Math.floor(rand() * 2 ** 32) | 0x40000000) >>> 0;
      }

      const data = { positions, colors, indices: Uint32Array.of(0, 1, 2, 3, 4, 5) };
      const turn = rand() * Math.PI;
      const m = [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), rand(), rand()];
      const ct =
        rand() < 0.5
          ? null
          : {
              rMul: rand() * 2,
              gMul: rand(),
              bMul: 1,
              aMul: rand(),
              rAdd: Math.round(rand() * 100 - 50),
              gAdd: 0,
              bAdd: 20,
              aAdd: Math.round(rand() * 40 - 20),
            };
      const snap = rand() < (k & 1 ? 0.7 : 0.3);
      fill(f, data, m, ct, snap ? SNAP : 0);
      named.push({ data, row: f.rows.count - 1, snap });
    }

    const zoom = k & 1 ? 2 : 1;
    const target = {
      ...drawTarget(width, height, n),
      scale: n * zoom,
      x: rand() * 4 - 2,
      y: rand() * 4 - 2,
    };
    const drawn = draw(f, width, height, n, 0, target);

    const view = [
      (2 * target.scale) / target.width,
      (2 * target.scale) / target.height,
      -1 + (2 * target.x) / target.width,
      -1 + (2 * target.y) / target.height,
    ];
    const own = new Uint32Array(width * height);
    kernel.begin({ width, height, samples: n, view, unit: zoom, clear: 0 });
    for (const { data, row, snap } of named) {
      kernel.fill(
        data.positions,
        data.colors,
        data.indices,
        f.rows.data,
        row,
        snap ? RASTER_SNAP : 0,
      );
    }

    assert.ok(kernel.finish(own));
    assert.deepEqual(drawn, Array.from(own), `case ${k}`);
  }
});

test("snapshot gives the same pixels as RGBA bytes", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 1, 1, 0x80c06020));
  fill(f, rectangle(1, 0, 2, 1));
  const words = draw(f, 2, 1);
  const bytes = f.backend.snapshot(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(2, 1),
    2,
    1,
    1,
  );
  const rgba = words.flatMap((p) => [(p >>> 16) & 255, (p >>> 8) & 255, p & 255, p >>> 24]);
  assert.deepEqual(Array.from(bytes), rgba);
  assert.notEqual(words[0], 0);
});

test("what it does not support, or the kernel cannot take, is drawn as nothing", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 2, 1));
  fill(f, rectangle(0, 0, 2, 1), undefined, null, MESH);
  assert.deepEqual(draw(f, 2, 1), [0, 0]);
  assert.equal(f.backend.unsupported, 1);
  assert.equal(f.backend.refused, 0);

  // Three samples a side, which no grid has.
  const odd = frame();
  fill(odd, rectangle(0, 0, 2, 1));
  assert.deepEqual(draw(odd, 2, 1, 3, 0xff00ff00), [0, 0]);
  assert.equal(odd.backend.refused, 1);
  assert.equal(odd.backend.unsupported, 0);
  assert.deepEqual(draw(odd, 2, 1, 2), [WHITE, WHITE]);
  assert.deepEqual(draw(odd, 0, 4), []);
});

test("each draw and frame takes what the registries added and removed", () => {
  const f = frame();
  const id = fill(f, rectangle(0, 0, 1, 1));
  f.textures.add(1, 1, new Uint8Array(4));
  f.keeps.remove(f.keeps.add().id);
  f.geometries.markFlat(id);
  draw(f, 1, 1);
  for (const list of [
    f.geometries.added,
    f.geometries.flattened,
    f.textures.pending,
    f.keeps.removed,
  ]) {
    assert.deepEqual(list, []);
  }

  // The arrays stay the registry's, as no copy was made of them.
  assert.ok(f.geometries.get(id));
  f.geometries.remove(id);
  f.backend.execute(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(1, 1),
  );
  assert.deepEqual(f.geometries.removed, []);
});

test("a run leaves out its entries that are no draw, and draws whose geometry is gone", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 1, 1));
  f.scene.marker(MASK_BEGIN);
  f.geometries.remove(fill(f, rectangle(0, 0, 3, 1)));
  fill(f, rectangle(2, 0, 3, 1));
  f.commands.push(CLEAR, f.commands.param4(0, 0, 0, 0));
  f.commands.push(RUN, 0, f.scene.length, NORMAL);
  assert.ok(f.backend.supports(f.commands, f.scene, f.rows, f.geometries, f.textures));
  const drawn = f.backend.snapshotArgb(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(3, 1),
    3,
    1,
    1,
  );
  assert.deepEqual(Array.from(drawn), [WHITE, 0, WHITE]);
});

test("its texture limit may be a GPU's, and another backend may take the registries' lists", () => {
  const f = frame({ textureLimit: 8192, drainsRegistries: false });
  assert.equal(f.backend.textureLimit, 8192);
  for (const textureLimit of [0, 1.5, 32769]) {
    assert.throws(() => new CpuBackend({ textureLimit }), RangeError);
  }

  const id = fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.deepEqual(f.geometries.added, [id]);

  // GPU uploads and removals must survive a CPU draw. The version
  // follows changes even when the GPU has taken the lists already.
  f.textures.share((id) => f.backend.dropTexture(id));
  const texture = f.textures.add(1, 1, Uint8Array.of(0, 0, 255, 255)).id;
  fill(f, textured(0, 0, 1, 1), undefined, null, 0, texture);
  assert.ok(supports(f));
  assert.deepEqual(draw(f, 1, 1), [BLUE]);
  assert.deepEqual(f.textures.pending, [texture]);
  const data = f.textures.get(texture);
  assert.ok(data);
  data.pixels = null;
  f.textures.pending.length = 0;
  assert.ok(!supports(f), "uploaded without a source");
  let pixel = RED;
  f.textures.provide(texture, () => pixel);
  f.textures.written(texture);
  assert.deepEqual(draw(f, 1, 1), [RED]);
  assert.equal(data.pixels, null);
  assert.equal(data.fill, null);
  pixel = BLUE;
  f.textures.written(texture);
  assert.deepEqual(draw(f, 1, 1), [BLUE]);
  f.textures.set(texture, 1, 1, Uint8Array.of(255, 0, 0, 255));
  assert.deepEqual(draw(f, 1, 1), [RED]);
  assert.deepEqual(f.textures.pending, [texture]);
  f.textures.remove(texture);
  assert.equal(f.backend.textureBytes, 0);
  assert.ok(supports(f));
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.deepEqual(f.textures.removed, [texture]);
});

test("a cached source lost after the probe refuses the draw instead of filling with zero", () => {
  const f = frame({ drainsRegistries: false });
  const image = f.textures.add(1, 1, Uint8Array.of(255, 0, 0, 255));
  const data = f.textures.get(image.id);
  assert.ok(data);
  let available = false;
  f.textures.provide(image.id, () => (available ? Uint8Array.of(255, 0, 0, 255) : null));
  fill(f, textured(0, 0, 1, 1), undefined, null, 0, image.id);
  assert.deepEqual(draw(f, 2, 1), [RED, 0]);
  data.pixels = null;

  // Drop the instance between planning and the fills, as can happen
  // when a filtered layer needs a much smaller instance first.
  const other = f.textures.addFilled(1, 1, BLUE);
  const second = f.textures.get(other.id);
  assert.ok(second);
  second.fill = null;
  f.textures.provide(other.id, () => {
    f.backend.release();
    return BLUE;
  });
  fill(f, textured(1, 0, 2, 1), undefined, null, 0, other.id);
  assert.deepEqual(draw(f, 2, 1), [0, 0]);
  assert.equal(f.backend.refused, 1);
  available = true;
  assert.deepEqual(draw(f, 2, 1), [RED, BLUE]);
});

test("support checks and unsupported draws never acquire an earlier GPU texture", () => {
  const f = frame({ drainsRegistries: false });
  const image = f.textures.addFilled(1, 1, BLUE);
  const texture = f.textures.get(image.id);
  assert.ok(texture);
  texture.fill = null;
  let reads = 0;
  f.textures.provide(image.id, () => {
    reads++;
    return BLUE;
  });
  fill(f, textured(0, 0, 1, 1), undefined, null, 0, image.id);
  assert.ok(supports(f));
  assert.equal(reads, 0);
  fill(f, { ...rectangle(0, 0, 1, 1), depths: new Float32Array(4) });
  assert.ok(!supports(f));
  assert.deepEqual(draw(f, 1, 1), [0]);
  assert.equal(f.backend.unsupported, 1);
  assert.equal(reads, 0);
  f.scene.truncate(1);
  const large = f.textures.addFilled(32768, 1, RED);
  const later = f.textures.get(large.id);
  assert.ok(later);
  later.fill = null;
  f.textures.provide(large.id, () => RED);
  fill(f, textured(0, 0, 1, 1), undefined, null, 0, large.id);
  assert.ok(!supports(f), "the dimensions alone rule out this texture");
  assert.deepEqual(draw(f, 1, 1), [0]);
  assert.equal(reads, 0);
  f.scene.truncate(1);
  assert.deepEqual(draw(f, 1, 1), [BLUE]);
  assert.equal(reads, 1);
  f.textures.provide(image.id, () => new Uint8Array(3));
  assert.deepEqual(draw(f, 1, 1), [0], "invalid recovered bytes refused");
  assert.equal(f.backend.unsupported, 3);
});

test("CPU snapshots bound the lists for a hidden stage while preserving each change", () => {
  const f = frame({ drainsRegistries: false });
  const image = f.textures.addFilled(1, 1, BLUE);
  const removed = f.geometries.add(rectangle(0, 0, 1, 1));
  for (let i = 0; i < 1024; i++) {
    f.scene.reset();
    f.rows.reset();
    f.geometries.remove(removed.id);
    const id = fill(f, textured(0, 0, 1, 1), undefined, null, 0, image.id);
    assert.equal(id, removed.id);
    f.textures.set(image.id, 1, 1, Uint8Array.of(i & 255, 0, 0, 255));
    assert.deepEqual(draw(f, 1, 1), [(0xff000000 | ((i & 255) << 16)) >>> 0]);
  }
  for (const list of [f.textures.pending, f.geometries.added, f.geometries.removed]) {
    assert.ok(list.length > 0 && list.length <= 256, `list length ${list.length}`);
    assert.ok(list.every((id) => id === 0));
  }
});

test("its kernel's instance is made by a draw and let go of by release, for the next to make again", () => {
  const f = frame();
  assert.equal(f.backend.held, false);
  fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.equal(f.backend.held, true);
  f.backend.release();
  assert.equal(f.backend.held, false);
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.equal(f.backend.held, true);
  f.backend.destroy();
  assert.equal(f.backend.held, false);
});

test("it is never lost nor stale, and holds no textures", () => {
  const f = frame();
  const backend = f.backend;
  assert.equal(backend.lost, false);
  assert.equal(backend.stale, false);
  assert.equal(backend.resume(), true);
  assert.equal(backend.textureLimit, 32768);
  backend.resize(640, 480);
  assert.deepEqual([backend.targetWidth, backend.targetHeight], [640, 480]);
  let restored = false;
  backend.onRestore(() => {
    restored = true;
  });
  backend.restore(f.geometries);
  assert.equal(restored, false);

  const texture = f.textures.add(1, 1, new Uint8Array(4)).id;
  assert.equal(backend.readTexture(texture, 1, 1), null);
  assert.equal(backend.fillTexture(f.textures, texture, 0, 0, 1, 1, 0), false);
  assert.equal(backend.copyTexture(f.textures, texture, 0, 0, 1, 1, texture, 0, 0), false);
  plan(f.scene, 0, f.commands);
  const into = backend.drawIntoTexture(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(1, 1),
    1,
    1,
    1,
    texture,
    0,
    0,
    false,
  );
  assert.equal(into, false);
  backend.destroy();
});

test("a textured fill is drawn from its texture's bytes or its one colour, read as its flags say", () => {
  const f = frame();
  const texture = f.textures.add(2, 1, Uint8Array.from(RED_BLUE)).id;
  const [r, b] = [RED, BLUE];
  // Six pixels over texels -2 to 4 of the two.
  const over = [-2, 0, 4, 0, 4, 1, -2, 1];
  const drawn = (sampler: number) => {
    f.scene.reset();
    fill(f, textured(0, 0, 6, 1, over), undefined, null, sampler, texture);
    return draw(f, 6, 1);
  };
  assert.deepEqual(drawn(0), [r, r, r, b, b, b]);
  assert.deepEqual(drawn(REPEAT), [r, b, r, b, r, b]);
  assert.deepEqual(drawn(MIRROR), [b, r, r, b, b, r]);
  assert.deepEqual(drawn(REPEAT | MIRROR), [r, b, r, b, r, b]);
  assert.deepEqual(drawn(SMOOTH | REPEAT), [r, b, r, b, r, b]);

  // Smoothed, a pixel between two texels' centres is both: a quarter from the first's and a
  // quarter from the second's here, under a row that draws the quad twice as large.
  f.scene.reset();
  fill(
    f,
    textured(0, 0, 1, 0.5, [0.5, 0, 1.5, 0, 1.5, 1, 0.5, 1]),
    [2, 0, 0, 2, 0, 0],
    null,
    SMOOTH,
    texture,
  );
  assert.deepEqual(draw(f, 2, 1), [0xffbf0040, 0xff4000bf]);

  // A texture of one colour, as a BitmapData is made, through the row's colour transform:
  // half its alpha.
  f.scene.reset();
  const filled = f.textures.addFilled(3, 3, 0xff204060).id;
  const half = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  fill(f, textured(0, 0, 1, 1), undefined, half, 0, filled);
  assert.deepEqual(draw(f, 1, 1), [0x80102030]);
  assert.equal(f.backend.unsupported, 0);
  assert.equal(f.backend.refused, 0);

  // The entries that name a texture gone are left out, as the GPU leaves them out, the rest drawn.
  f.scene.reset();
  fill(f, rectangle(0, 0, 1, 1));
  fill(f, textured(0, 0, 2, 1), undefined, null, 0, texture);
  f.textures.remove(texture);
  assert.deepEqual(draw(f, 2, 1), [WHITE, 0]);
  assert.equal(f.backend.unsupported, 0);
});

test("a fill that samples the stage's pixel reads its texture by the target's place on the stage", () => {
  // A checker of two by two, repeated: a texel a stage pixel wherever the fill itself lies, on
  // a target of the stage's pixels, of two samples a pixel, shown twice as large, and moved.
  const f = frame();
  const texture = f.textures.add(
    2,
    2,
    Uint8Array.from([...RED_BLUE, ...RED_BLUE.slice(4), ...RED_BLUE.slice(0, 4)]),
  ).id;
  const onStage = new Array(8).fill(TARGET_TEXEL);
  fill(f, textured(0, 0, 4, 2, onStage), undefined, null, REPEAT, texture);
  const [r, b] = [RED, BLUE];
  assert.deepEqual(draw(f, 4, 2), [r, b, r, b, b, r, b, r]);
  assert.deepEqual(draw(f, 4, 2, 2), [r, b, r, b, b, r, b, r]);
  const zoomed = { ...drawTarget(4, 2), scale: 2 };
  f.scene.reset();
  fill(f, textured(0, 0, 2, 1, onStage), undefined, null, REPEAT, texture);
  assert.deepEqual(draw(f, 4, 2, 1, 0, zoomed), [r, r, b, b, r, r, b, b]);
  // The stage's origin a pixel right of the target's: what was its first column is its second.
  f.scene.reset();
  fill(f, textured(-1, 0, 3, 2, onStage), undefined, null, REPEAT, texture);
  assert.deepEqual(draw(f, 4, 2, 1, 0, { ...drawTarget(4, 2), x: 1 }), [b, r, b, r, r, b, r, b]);
});

test("the kernel's copy of a texture is made again only for pixels set since, and let go of with it", () => {
  const f = frame();
  const backend = f.backend;
  const pixels = Uint8Array.from(RED_BLUE);
  const texture = f.textures.add(2, 1, pixels).id;
  fill(f, textured(0, 0, 2, 1), undefined, null, 0, texture);
  assert.deepEqual(draw(f, 2, 1), [RED, BLUE]);
  assert.equal(backend.textureCopies, 1);
  assert.equal(backend.textureBytes, 8);
  // The pixels stay the registry's, which a GPU would let go of once uploaded: the kernel's
  // copy is made of them again whenever its instance went.
  assert.equal(f.textures.get(texture)?.pixels, pixels);
  assert.deepEqual(f.textures.pending, []);

  // Drawn again and again, no copy more.
  for (let k = 0; k < 3; k++) {
    assert.deepEqual(draw(f, 2, 1), [RED, BLUE]);
  }

  assert.equal(backend.textureCopies, 1);

  // Set again, the same bytes changed in place or others: copied in once more each time.
  pixels.set([0, 255, 0, 255]);
  f.textures.set(texture, 2, 1, pixels);
  assert.deepEqual(draw(f, 2, 1), [0xff00ff00, BLUE]);
  assert.equal(backend.textureCopies, 2);
  f.textures.set(texture, 1, 1, Uint8Array.of(0, 0, 255, 255));
  assert.deepEqual(draw(f, 2, 1), [BLUE, BLUE]);
  assert.equal(backend.textureCopies, 3);
  assert.equal(backend.textureBytes, 4);
  assert.deepEqual(draw(f, 2, 1), [BLUE, BLUE]);
  assert.equal(backend.textureCopies, 3);

  // The instance let go of, the next draw copies in what it names from the registry.
  backend.release();
  assert.equal(backend.textureBytes, 0);
  assert.deepEqual(draw(f, 2, 1), [BLUE, BLUE]);
  assert.equal(backend.textureCopies, 4);

  // Removed, its copy goes at the next draw or frame; the id given to another texture, that
  // one's pixels are read, not the copy of the one before.
  f.textures.remove(texture);
  const next = f.textures.add(1, 1, Uint8Array.of(255, 0, 0, 255)).id;
  assert.equal(next, texture);
  assert.deepEqual(draw(f, 2, 1), [RED, RED]);
  assert.equal(backend.textureCopies, 5);
  f.textures.remove(next);
  f.backend.execute(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(1, 1),
  );
  assert.equal(backend.textureBytes, 0);
  assert.deepEqual(f.textures.removed, []);
  assert.deepEqual(draw(f, 2, 1), [0, 0]);
});

test("textured fills are drawn as the kernel draws them given the texels, flags and stage", () => {
  // Random textured quads among untextured ones, read every way, some at the stage's pixel,
  // on targets moved and zoomed: each the kernel's own draw with the view, unit and stage
  // drawInto sets, and the flags the scene's are there.
  let seed = 11;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const kernel = new RasterKernel();
  let covered = 0;
  for (let k = 0; k < 60; k++) {
    const f = frame();
    const n = 1 << (k % 3);
    const width = 3 + Math.floor(rand() * 20);
    const height = 3 + Math.floor(rand() * 20);
    const zoom = k & 1 ? 2 : 1;
    const target = {
      ...drawTarget(width, height, n),
      scale: n * zoom,
      x: Math.round(rand() * 4 - 2),
      y: Math.round(rand() * 4 - 2),
    };
    const view = [
      (2 * target.scale) / target.width,
      (2 * target.scale) / target.height,
      -1 + (2 * target.x) / target.width,
      -1 + (2 * target.y) / target.height,
    ];
    kernel.begin({
      width,
      height,
      samples: n,
      view,
      unit: zoom,
      clear: 0,
      stage: [-target.x, -target.y, 1, 1 / target.scale],
    });
    for (let i = 0; i < 3; i++) {
      const tw = 1 + Math.floor(rand() * 5);
      const th = 1 + Math.floor(rand() * 5);
      const bytes = new Uint8Array(tw * th * 4);
      for (let t = 0; t < bytes.length; t += 4) {
        const alpha = rand() < 0.2 ? 0 : 64 + Math.floor(rand() * 192);
        bytes.set([rand() * alpha, rand() * alpha, rand() * alpha, alpha], t);
      }

      const data = textured(rand() * 4 - 2, rand() * 4 - 2, width * rand(), height * rand());
      data.texels = Float32Array.from(
        data.positions,
        (_, p) => (rand() * 3 - 1) * (p & 1 ? th : tw),
      );
      if (rand() < 0.3) {
        data.texels.fill(TARGET_TEXEL);
      }

      const turn = rand() * 0.5;
      const m = [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), rand(), rand()];
      const sampler =
        (rand() < 0.5 ? SMOOTH : 0) | [0, REPEAT, MIRROR][i] | (rand() < 0.3 ? SNAP : 0);
      const untextured = rand() < 0.2;
      const id = untextured ? -1 : f.textures.add(tw, th, bytes).id;
      fill(f, data, m, null, sampler, id);
      kernel.fill(
        data.positions,
        data.colors,
        data.indices,
        f.rows.data,
        f.rows.count - 1,
        (sampler & SNAP ? RASTER_SNAP : 0) |
          (untextured
            ? 0
            : (sampler & SMOOTH ? RASTER_SMOOTH : 0) | [0, RASTER_REPEAT, RASTER_MIRROR][i]),
        untextured ? null : data.texels,
        untextured
          ? null
          : {
              id,
              generation: 1,
              version: k * 3 + i,
              width: tw,
              height: th,
              pixels: bytes,
              fill: 0,
            },
      );
    }

    const drawn = draw(f, width, height, n, 0, target);
    const own = new Uint32Array(width * height);
    assert.ok(kernel.finish(own));
    assert.deepEqual(drawn, Array.from(own), `case ${k}`);
    covered += own.reduce((count, pixel) => count + (pixel !== 0 ? 1 : 0), 0);
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
  }

  assert.ok(covered > 2000, `${covered} pixels drawn`);
});

test("a linear gradient's fill reads its ramp, built from its record as rampOf builds it", () => {
  // Three opaque stops, in RGB and spanned in linear light: 256 pixels a texel each are the
  // ramp's entries, whichever line of the lines' texture the GPU would keep it on.
  const stops = [
    [0, 255, 0, 0, 255],
    [100, 0, 255, 0, 255],
    [255, 10, 20, 255, 255],
  ];
  const over = [0, 0, 256, 0, 256, 1, 0, 1];
  for (const linear of [false, true]) {
    const f = frame();
    f.textures.addLine(new Uint8Array(1024));
    const record = recordOf(stops, linear);
    const ramp = f.textures.addRamp(record)?.id ?? -1;
    assert.equal(f.textures.lineOf(ramp), 1);
    gradient(f, textured(0, 0, 256, 1, over), ramp);
    assert.ok(supports(f));
    assert.deepEqual(draw(f, 256, 1), Array.from(rampOf(record, new Uint32Array(256))));
    assert.equal(f.backend.unsupported + f.backend.refused, 0);
    // The record stays the registry's, as a texture's pixels do.
    assert.equal(f.textures.get(ramp)?.pixels, record);
  }

  // Stops of every alpha, going back, of no width and past the ramp's end, padded, repeated and
  // reflected, under a colour transform, at 1 and 2 samples a side: each draw that of a texture
  // of its own holding rampOf's entries.
  let seed = 5;
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  let drawn = 0;
  for (let k = 0; k < 40; k++) {
    const count = 1 + rand(16);
    let ratio = 0;
    const record = recordOf(
      Array.from({ length: count }, () => {
        ratio = Math.max(0, Math.min(255, ratio + rand(80) - 10));
        return [ratio, rand(256), rand(256), rand(256), k & 1 ? 255 : rand(256)];
      }),
      k % 3 === 0,
    );
    const how: Gradient = {
      sampler: [0, REPEAT, MIRROR][k % 3],
      m: [1.5, 0.25, -0.25, 1.5, 1, 1],
      ct:
        k & 2
          ? { rMul: 0.5, gMul: 1, bMul: 1, aMul: 0.75, rAdd: 0.1, gAdd: 0, bAdd: 0, aAdd: 0 }
          : null,
    };
    const from = rand(600) - 300;
    const data = textured(0, 0, 12, 4, [
      from,
      0,
      from + 200 + rand(600),
      0,
      from + 300,
      1,
      from,
      1,
    ]);
    const [a, b] = [frame(), frame()];
    gradient(a, data, a.textures.addRamp(record)?.id ?? -1, how);
    gradient(b, data, b.textures.add(256, 1, rampBytes(record)).id, how);
    const n = 1 + (k & 1);
    const pixels = draw(a, 20, 8, n);
    assert.deepEqual(pixels, draw(b, 20, 8, n), `ramp ${k}`);
    assert.equal(a.backend.unsupported + a.backend.refused, 0);
    drawn += pixels.filter((pixel) => pixel !== 0).length;
  }

  assert.ok(drawn > 2000, `${drawn} pixels drawn`);
});

test("a radial gradient's fill reads its ramp at each sample's place, no lower than its row's least entry", () => {
  // Eight pixels out from the centre of a circle of radius 16: entry 256 times each place and
  // a half, cut, on whichever line the ramp is.
  const f = frame();
  f.textures.addLine(new Uint8Array(1024));
  const ramp = f.textures.addLine(entryBytes())?.id ?? -1;
  const out = [0, 0, 0.5, 0, 0.5, 0, 0, 0];
  const radial = (how: Gradient, texels = out) => {
    f.scene.reset();
    gradient(f, textured(0, 0, 8, 1, texels), ramp, how);
    assert.ok(supports(f));
    return entriesOf(draw(f, 8, 1));
  };
  assert.deepEqual(radial({ focal: 0 }), [8, 24, 40, 56, 72, 88, 104, 120]);
  assert.deepEqual(radial({ focal: 0, least: 30 }), [30, 30, 40, 56, 72, 88, 104, 120]);
  const past = [0.75, 0, 2.75, 0, 2.75, 0, 0.75, 0];
  assert.deepEqual(radial({ focal: 0 }, past), [224, 255, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual(
    radial({ focal: 0, sampler: MIRROR }, past),
    [224, 223, 159, 95, 31, 32, 96, 160],
  );
  assert.deepEqual(
    radial({ focal: 0, sampler: REPEAT }, past),
    [224, 32, 96, 160, 224, 32, 96, 160],
  );
  const across = [-1, 0, 1, 0, 1, 0, -1, 0];
  assert.deepEqual(radial({ focal: 0.5 }, across), [235, 192, 149, 107, 64, 21, 64, 192]);
  assert.deepEqual(radial({ focal: -0.5 }, across), [192, 64, 21, 64, 107, 149, 192, 235]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);

  // A ramp that found no line, a texture of its own: the same entries, with no line in its row.
  const own = f.textures.add(256, 1, entryBytes()).id;
  f.scene.reset();
  const row = gradient(f, textured(0, 0, 8, 1, out), own, { focal: 0 });
  assert.equal(f.rows.data[row * 16 + 6], 0);
  assert.deepEqual(entriesOf(draw(f, 8, 1)), [8, 24, 40, 56, 72, 88, 104, 120]);

  // It is the kernel's radial fill, given the row: the same draw by hand.
  const kernel = new RasterKernel();
  kernel.begin({ width: 8, height: 1, samples: 1, view: [0.25, 2, -1, -1], unit: 1, clear: 0 });
  const data = textured(0, 0, 8, 1, across);
  f.scene.reset();
  const at = gradient(f, data, ramp, { focal: 0.25, least: 3, sampler: MIRROR });
  kernel.fill(
    data.positions,
    data.colors,
    data.indices,
    f.rows.data,
    at,
    RASTER_RADIAL | RASTER_MIRROR,
    data.texels,
    { id: 1, generation: 1, version: 1, width: 256, height: 1, pixels: entryBytes(), fill: 0 },
  );
  const byHand = new Uint32Array(8);
  assert.ok(kernel.finish(byHand));
  assert.deepEqual(draw(f, 8, 1), Array.from(byHand));
});

test("a ramp is built again only for a record set since, and let go of with its texture", () => {
  const f = frame();
  const backend = f.backend;
  const red = recordOf([[0, 255, 0, 0, 255]]);
  const blue = recordOf([[0, 0, 0, 255, 255]]);
  const ramp = f.textures.addRamp(red)?.id ?? -1;
  gradient(f, textured(0, 0, 2, 1), ramp);
  assert.deepEqual(draw(f, 2, 1), [RED, RED]);
  assert.equal(backend.textureCopies, 1);
  assert.equal(backend.textureBytes, 1024);
  for (let k = 0; k < 3; k++) {
    assert.deepEqual(draw(f, 2, 1), [RED, RED]);
  }

  assert.equal(backend.textureCopies, 1);

  // Refilled from another record, as a gradient's is for another colour transform taken into
  // its stops, or the same bytes changed in place: built and copied once more each time.
  f.textures.refill(ramp, 256, 1, blue);
  assert.deepEqual(draw(f, 2, 1), [BLUE, BLUE]);
  assert.equal(backend.textureCopies, 2);
  blue.set([0, 255, 0, 255], RAMP_COLORS);
  assert.deepEqual(draw(f, 2, 1), [BLUE, BLUE], "not set, not built again");
  f.textures.refill(ramp, 256, 1, blue);
  assert.deepEqual(draw(f, 2, 1), [0xff00ff00, 0xff00ff00]);
  assert.equal(backend.textureCopies, 3);

  // The instance let go of, the ramp is built for the next from the record the registry holds.
  backend.release();
  assert.deepEqual(draw(f, 2, 1), [0xff00ff00, 0xff00ff00]);
  assert.equal(backend.textureCopies, 4);

  // Removed, and its id and line another ramp's: that one's record is built, not the ramp before.
  f.textures.remove(ramp);
  const next = f.textures.addRamp(red)?.id ?? -1;
  assert.equal(next, ramp);
  assert.deepEqual(draw(f, 2, 1), [RED, RED]);
  assert.equal(backend.textureCopies, 5);
  assert.equal(backend.textureBytes, 1024);
});

test("it refuses a gradient's fill it would not read as the GPU reads the lines' texture", () => {
  const supported = (build: (f: Frame) => void) => {
    const f = frame();
    f.textures.addLine(entryBytes());
    build(f);
    return supports(f);
  };
  const line = (f: Frame) => f.textures.addLine(entryBytes())?.id ?? -1;
  const quad = () => textured(0, 0, 2, 1);
  assert.ok(supported((f) => gradient(f, quad(), line(f))));
  assert.ok(supported((f) => gradient(f, quad(), line(f), { focal: 0.5, sampler: REPEAT })));
  assert.ok(
    supported((f) =>
      gradient(f, quad(), f.textures.addRamp(recordOf([[0, 1, 2, 3, 4]]))?.id ?? -1),
    ),
  );

  // A record of no stops or more than a ramp has, or shorter than a record: what the GPU's
  // builder makes of those is its own.
  for (const count of [0, 17, 255]) {
    const record = recordOf([[0, 1, 2, 3, 4]]);
    record[RAMP_COUNT] = count;
    assert.ok(
      !supported((f) => gradient(f, quad(), f.textures.addRamp(record)?.id ?? -1)),
      `${count} stops`,
    );
  }

  assert.ok(
    !supported((f) =>
      gradient(f, quad(), f.textures.addRamp(new Uint8Array(64).fill(1))?.id ?? -1),
    ),
    "half a record",
  );

  // A line read on no line or another's, where the GPU reads the lines' texture's other rows.
  assert.ok(!supported((f) => fill(f, quad(), undefined, null, 0, line(f))), "no line in its row");
  assert.ok(
    !supported((f) => {
      const row = gradient(f, quad(), line(f));
      f.rows.line(row, 0);
    }),
    "another's line",
  );
  // Smoothed, it would be mixed with the lines beside it.
  assert.ok(!supported((f) => gradient(f, quad(), line(f), { sampler: SMOOTH })), "smoothed");
  // At the stage's pixel the GPU reads the lines' texture as the stage's.
  const onStage = new Array(8).fill(TARGET_TEXEL);
  assert.ok(!supported((f) => gradient(f, textured(0, 0, 2, 1, onStage), line(f))), "on the stage");
  // A line set to another size is no line of 256 texels.
  assert.ok(
    !supported((f) => {
      const id = line(f);
      f.textures.set(id, 2, 1, Uint8Array.from(RED_BLUE));
      gradient(f, quad(), id);
    }),
    "a line of two texels",
  );

  // A row with a focal point whose entry is no radial gradient's: the run's other entries say
  // which program draws it. A texture of its own is refused so too.
  const stray = (f: Frame, texture: number) => {
    const row = gradient(f, quad(), texture);
    f.rows.radial(row, 0.5);
  };
  assert.ok(!supported((f) => stray(f, line(f))), "a focal point without the flag");
  assert.ok(!supported((f) => stray(f, f.textures.add(2, 1, Uint8Array.from(RED_BLUE)).id)));
  // A row's seventh float below a radial gradient's least: its fill reads its texels' own line.
  assert.ok(
    !supported((f) => {
      const row = gradient(f, quad(), line(f), { focal: 0 });
      f.rows.data[row * 16 + 7] = 0.5;
    }),
    "half a focal point",
  );

  // An untextured fill's row and flags say nothing, as on the GPU.
  assert.ok(
    supported((f) => {
      fill(f, rectangle(0, 0, 1, 1), undefined, null, RADIAL_FILL);
      f.rows.radial(f.rows.count - 1, 0.5, 8);
      f.rows.line(f.rows.count - 1, 7);
    }),
  );
});

/** A mask of `draws`, begun and used as the view's Masks begin and use one: what `popMask` takes. */
function mask(f: Frame, draws: (f: Frame) => void): [first: number, count: number] {
  f.scene.marker(MASK_BEGIN);
  const first = f.scene.length;
  draws(f);
  const count = f.scene.length - first;
  f.scene.marker(MASK_USE, first, count);
  return [first, count];
}

function popMask(f: Frame, [first, count]: [number, number]): void {
  f.scene.marker(MASK_POP, first, count);
}

/** The commands as they are, not planned, drawn into a `width` by `height` bitmap. */
function drawCommands(f: Frame, width: number, height: number): number[] {
  return Array.from(
    f.backend.snapshotArgb(
      f.commands,
      f.scene,
      f.rows,
      f.geometries,
      f.textures,
      f.filters,
      f.keeps,
      drawTarget(width, height),
      width,
      height,
      1,
    ),
  );
}

test("it supports masks of fills and meshes and requires outlines for advanced text", () => {
  const f = frame();
  const bytes = f.textures.add(2, 1, Uint8Array.from(RED_BLUE)).id;
  const source = f.textures.addSource(2, 2, {}).id;
  const used = mask(f, (f) => {
    fill(f, rectangle(0, 0, 2, 2));
    // What a run of them would be refused for says nothing in a mask, which reads no paint: a
    // host's image, another program's flags, a mesh's depths in place of its colours.
    fill(f, textured(0, 0, 2, 1), undefined, null, SMOOTH | REPEAT, bytes);
    fill(f, textured(0, 0, 2, 1), undefined, null, 0, source);
    for (const sampler of [MESH, PLANE, SHADED, RADIAL_FILL]) {
      fill(f, rectangle(0, 0, 1, 1), undefined, null, sampler);
    }

    fill(f, {
      positions: Float32Array.of(0, 0, 2, 0, 0, 2),
      colors: new Uint32Array(0),
      texels: new Float32Array(6),
      depths: new Float32Array(3).fill(1),
      indices: Uint32Array.of(0, 1, 2),
    });
    // A geometry gone draws nothing on the GPU, in a mask as in a run.
    f.geometries.remove(fill(f, rectangle(0, 0, 1, 1)));
  });
  fill(f, rectangle(0, 0, 2, 2));
  const inner = mask(f, (f) => fill(f, rectangle(0, 0, 1, 1), undefined, null, SNAP));
  fill(f, rectangle(0, 0, 2, 2));
  popMask(f, inner);
  popMask(f, used);
  fill(f, rectangle(0, 0, 2, 2));
  assert.ok(supports(f));

  const refused = (draws: (f: Frame) => void, why: string) => {
    const f = frame();
    const used = mask(f, draws);
    fill(f, rectangle(0, 0, 2, 2));
    popMask(f, used);
    assert.ok(!supports(f), why);
  };
  refused((f) => {
    const glyphs = {
      vertices: new Float32Array(0),
      mode: new Float32Array(0),
      table: new Float32Array(0),
    };
    fill(f, { ...rectangle(0, 0, 1, 1), glyphs });
  }, "a mask of advanced text without outlines");
  refused(
    (f) => f.geometries.release(fill(f, rectangle(0, 0, 1, 1))),
    "a mask whose arrays a GPU's copy let go of",
  );
  // What a mask masks is a run as any other.
  const g = frame();
  const outer = mask(g, (g) => fill(g, rectangle(0, 0, 1, 1)));
  fill(g, rectangle(0, 0, 1, 1), undefined, null, MESH);
  popMask(g, outer);
  assert.ok(!supports(g), "a mesh within a mask");

  // A mask never popped is drawn as far as it goes; a pop with no push before it is no planner's.
  const h = frame();
  fill(h, rectangle(0, 0, 2, 2));
  const commandsOf = (...ops: number[]) => {
    h.commands.reset();
    h.commands.push(CLEAR, h.commands.param4(0, 0, 0, 0));
    for (const op of ops) {
      h.commands.push(op, 0, 1, NORMAL);
    }

    return h.backend.supports(h.commands, h.scene, h.rows, h.geometries, h.textures);
  };
  assert.ok(commandsOf(STENCIL_PUSH, RUN));
  assert.ok(commandsOf(STENCIL_PUSH, STENCIL_PUSH, RUN, STENCIL_POP));
  assert.ok(!commandsOf(STENCIL_POP, RUN), "a pop before any push");
  assert.ok(!commandsOf(STENCIL_PUSH, STENCIL_POP, STENCIL_POP, STENCIL_PUSH), "a pop too many");
});

test("a mask keeps what is drawn within it to the samples its draws cover, once however they overlap", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 4, 1, 0xff0000ff));
  // Two draws that share the second sample, their edges through the samples' centres.
  const used = mask(f, (f) => {
    fill(f, rectangle(0.5, 0, 1.6, 1));
    fill(f, rectangle(1.5, 0, 2.5, 1), undefined, null, 0, 99);
  });
  fill(f, rectangle(0, 0, 4, 1, 0x80ffffff));
  popMask(f, used);
  // After it, everywhere again.
  fill(f, rectangle(3, 0, 4, 1, 0xff00ff00));
  assert.deepEqual(draw(f, 4, 1), [0xffff8080, 0xffff8080, RED, 0xff00ff00]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);

  // At 2 samples a side a mask's edge is its samples'.
  const g = frame();
  const half = mask(g, (g) => fill(g, rectangle(0, 0, 0.5, 1)));
  fill(g, rectangle(0, 0, 2, 1));
  popMask(g, half);
  assert.deepEqual(draw(g, 2, 1, 2), [0x80808080, 0]);
});

test("a scroll rectangle is the unit quad under a row, and masks within it cover where both do", () => {
  const f = frame();
  const unit = rectangle(0, 0, 1, 1);
  // The view's rectMask: the quad scaled to the rectangle and moved to its place.
  const scroll = mask(f, (f) => fill(f, unit, [3, 0, 0, 2, 1, 0]));
  fill(f, rectangle(0, 0, 5, 2, 0xff0000ff));
  const inner = mask(f, (f) => fill(f, unit, [2, 0, 0, 1, 3, 0]));
  // The fourth pixel's upper half alone: the inner one's fifth is not the scroll's.
  fill(f, rectangle(0, 0, 5, 2, 0xff00ff00));
  popMask(f, inner);
  fill(f, rectangle(0, 1, 5, 2, 0x80ff0000));
  popMask(f, scroll);
  const green = 0xff00ff00;
  const violet = 0xff7f0080;
  assert.deepEqual(draw(f, 5, 2), [0, RED, RED, green, 0, 0, violet, violet, violet, 0]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);

  // A mask of nothing, or of draws wholly past the target, leaves nothing drawn within it.
  for (const draws of [() => {}, (g: Frame) => fill(g, rectangle(9, 9, 12, 12))]) {
    const g = frame();
    const none = mask(g, draws);
    fill(g, rectangle(0, 0, 2, 1));
    popMask(g, none);
    fill(g, rectangle(1, 0, 2, 1));
    assert.deepEqual(draw(g, 2, 1), [0, WHITE]);
  }
});

test("masks past the 255 a sample counts are left out, and their pops with them", () => {
  const f = frame();
  const whole = rectangle(0, 0, 3, 1);
  const used: [number, number][] = [];
  for (let k = 0; k < 254; k++) {
    used.push(mask(f, (f) => fill(f, whole)));
  }

  // The 255th masks, of the first two pixels; the 256th and 257th, each narrower, do not.
  used.push(mask(f, (f) => fill(f, rectangle(0, 0, 2, 1))));
  used.push(mask(f, (f) => fill(f, rectangle(0, 0, 1, 1))));
  used.push(mask(f, () => {}));
  fill(f, rectangle(0, 0, 3, 1, 0xff0000ff));
  popMask(f, used.pop() as [number, number]);
  popMask(f, used.pop() as [number, number]);
  // Still within 255: the pops left out popped nothing.
  fill(f, rectangle(1, 0, 3, 1, 0xff00ff00));
  popMask(f, used.pop() as [number, number]);
  fill(f, rectangle(2, 0, 3, 1, 0x80ff0000));
  while (used.length > 0) {
    popMask(f, used.pop() as [number, number]);
  }

  assert.deepEqual(draw(f, 3, 1), [RED, 0xff00ff00, 0x80000080]);
  assert.equal(f.backend.unsupported + f.backend.refused, 0);
});

test("CLEAR clears the masks' counts with the target, and leaves the masks pushed", () => {
  // The GPU's clear takes the stencil with the colour, and its count of masks pushed stays:
  // what is drawn after it within them finds no sample they cover, till they are popped.
  const f = frame();
  fill(f, rectangle(0, 0, 2, 1));
  f.commands.push(CLEAR, f.commands.param4(0, 0, 0, 0));
  f.commands.push(STENCIL_PUSH, 0, 1);
  f.commands.push(RUN, 0, 1, NORMAL);
  f.commands.push(CLEAR, f.commands.param4(0, 0, 1, 1));
  f.commands.push(RUN, 0, 1, NORMAL);
  f.commands.push(STENCIL_POP, 0, 1);
  assert.ok(f.backend.supports(f.commands, f.scene, f.rows, f.geometries, f.textures));
  assert.deepEqual(drawCommands(f, 2, 1), [BLUE, BLUE]);
  f.commands.push(RUN, 0, 1, NORMAL);
  assert.deepEqual(drawCommands(f, 2, 1), [WHITE, WHITE]);

  // A mask popped by other draws than pushed it leaves its count where those do not cover.
  const g = frame();
  fill(g, rectangle(0, 0, 2, 1));
  fill(g, rectangle(0, 0, 1, 1));
  g.commands.push(CLEAR, g.commands.param4(0, 0, 0, 0));
  g.commands.push(STENCIL_PUSH, 0, 1);
  g.commands.push(STENCIL_POP, 1, 1);
  // Within no mask: everywhere, whatever the samples count.
  g.commands.push(RUN, 1, 1, NORMAL);
  // Pushed again where no mask is counted, the first pixel alone; the second holds the count
  // the pop left, which is not one mask's more.
  g.commands.push(STENCIL_PUSH, 0, 1);
  g.commands.push(RUN, 0, 1, NORMAL);
  assert.deepEqual(drawCommands(g, 2, 1), [WHITE, WHITE]);
});
