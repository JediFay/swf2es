import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALPHA,
  ALPHA_MASK,
  BELOW_CLEARED,
  BELOW_INVERTED,
  BELOW_SUBTRACTED,
  BLUR,
  CLEAR,
  COLOR_MATRIX,
  COMPOSITE,
  Commands,
  DIFFERENCE,
  ERASE,
  FILTER,
  Filters,
  filteredRect,
  Geometries,
  HELD,
  HOLD_POP,
  HOLD_PUSH,
  IDLE_FRAMES,
  INVERT,
  KEEP_IDLE_FRAMES,
  KERNEL,
  Keeps,
  LAYER_END,
  LAYER_FILTERED,
  LAYER_POP,
  LAYER_PUSH,
  LAYER_SOLID,
  MASK_BEGIN,
  MASK_POP,
  MASK_USE,
  MULTIPLY,
  measureLayers,
  modeWithBelow,
  NO_WHOLE,
  NORMAL,
  operandBelow,
  operandMode,
  operandSolid,
  plan,
  RELEASE_FRAMES,
  ROW_FLOATS,
  Rows,
  RUN,
  SCREEN,
  SceneList,
  STENCIL_POP,
  STENCIL_PUSH,
  SUBTRACT,
  Textures,
  WHOLE_ALIASED,
  WHOLE_SMOOTH,
  wholeBitmap,
} from "../../../packages/render/dist/index.js";

/** The commands as [op, a, b, c] tuples. */
const ops = (commands: Commands) =>
  Array.from({ length: commands.length }, (_, k) =>
    Array.from(commands.ops.subarray(k * 4, k * 4 + 4)),
  );

test("a frame clears to the background, premultiplied, then runs each blend mode's stretch", () => {
  const scene = new SceneList();
  scene.draw(0, 0, 0);
  scene.draw(1, 0, 0);
  scene.draw(2, 1, 3);
  scene.draw(3, 2, 0);
  const commands = new Commands();
  plan(scene, 0x80ff0000, commands);
  assert.deepEqual(ops(commands), [
    [CLEAR, 0, 0, 0],
    [RUN, 0, 2, 0],
    [RUN, 2, 1, 3],
    [RUN, 3, 1, 0],
  ]);
  const half = 0x80 / 255;
  assert.deepEqual(Array.from(commands.params.subarray(0, 4)), [half, 0, 0, half].map(Math.fround));
});

test("an empty list only clears, and planning again starts afresh", () => {
  const scene = new SceneList();
  const commands = new Commands();
  scene.draw(0, 0, 0);
  plan(scene, 0xffffffff, commands);
  scene.reset();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands), [[CLEAR, 0, 0, 0]]);
});

test("the scene list grows past its first arrays", () => {
  const scene = new SceneList();
  for (let i = 0; i < 5000; i++) {
    scene.draw(i, i, 0);
  }

  assert.equal(scene.length, 5000);
  assert.equal(scene.geometry[4999], 4999);
});

test("a row holds the transform, and the colour transform's offsets over 255", () => {
  const rows = new Rows();
  const plain = rows.add(1, 0, 0, 1, 5, 6, null);
  const tinted = rows.add(2, 0, 0, 2, 0, 0, {
    rMul: 0.5,
    gMul: 1,
    bMul: 1,
    aMul: 0.25,
    rAdd: 255,
    gAdd: 0,
    bAdd: -255,
    aAdd: 0,
  });
  assert.deepEqual([plain, tinted], [0, 1]);
  const at = (row: number) =>
    Array.from(rows.data.subarray(row * ROW_FLOATS, (row + 1) * ROW_FLOATS));
  assert.deepEqual(at(0), [1, 0, 0, 1, 5, 6, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0]);
  assert.deepEqual(at(1), [2, 0, 0, 2, 0, 0, 0, 0, 0.5, 1, 1, 0.25, 1, 0, -1, 0]);
});

test("rows grow past a texture line and start again from the first", () => {
  const rows = new Rows();
  for (let i = 0; i < 1000; i++) {
    rows.add(1, 0, 0, 1, i, 0, null);
  }

  assert.equal(rows.data[999 * ROW_FLOATS + 4], 999);
  rows.reset();
  assert.equal(rows.add(1, 0, 0, 1, 0, 0, null), 0);
});

const triangle = () => ({
  positions: Float32Array.of(0, 0, 1, 0, 0, 1),
  colors: Uint32Array.of(0xff0000ff, 0xff0000ff, 0xff0000ff),
  indices: Uint32Array.of(0, 1, 2),
});

test("a geometry undrawn too long is let go of, and its handle says so", () => {
  const geometries = new Geometries();
  const kept = geometries.add(triangle());
  const idle = geometries.add(triangle());
  assert.deepEqual(geometries.added, [kept.id, idle.id]);
  for (let i = 0; i <= IDLE_FRAMES + 1; i++) {
    geometries.use(kept.id);
    geometries.endFrame();
  }

  assert.ok(geometries.alive(kept));
  assert.ok(!geometries.alive(idle));
  assert.deepEqual(geometries.removed, [idle.id]);
  assert.ok(geometries.holds(kept.id) && !geometries.holds(idle.id));
});

test("a CPU draw holds geometry through a GPU upload, until idle or replaced", () => {
  const gs = new Geometries();
  const data = triangle();
  const { id } = gs.add(data);
  gs.hold(id);
  for (let i = 0; i < RELEASE_FRAMES; i++) {
    assert.equal(gs.release(id), false);
    assert.equal(gs.get(id), data);
    gs.endFrame();
  }
  gs.hold(id);
  assert.equal(gs.release(id), false);
  for (let i = 0; i < RELEASE_FRAMES; i++) {
    gs.use(id);
    gs.endFrame();
  }
  assert.equal(gs.release(id), true);
  assert.ok(gs.released(id));
  assert.ok(gs.rebuild(id));
  assert.equal(gs.add(triangle()).id, id);
  gs.hold(id);
  gs.remove(id);
  assert.equal(gs.add(triangle()).id, id);
  gs.release(id);
  assert.ok(gs.released(id), "a new generation inherited the hold");
  const kept = gs.add(triangle(), true);
  gs.hold(kept.id);
  gs.release(kept.id);
  assert.ok(gs.get(kept.id));
});

test("a geometry's arrays are let go of once the backend copied them, unless added to be kept", () => {
  const geometries = new Geometries();
  const shape = triangle();
  const quad = triangle();
  const released = geometries.add(shape);
  const kept = geometries.add(quad, true);
  geometries.release(released.id);
  geometries.release(kept.id);
  assert.equal(geometries.get(released.id), null);
  assert.ok(geometries.released(released.id) && geometries.alive(released));
  assert.equal(geometries.get(kept.id), quad);
  assert.ok(!geometries.released(kept.id));
  // Its box and flatness stay, which the frame's bounds and blends read.
  assert.deepEqual(
    Array.from(geometries.box.subarray(released.id * 4, released.id * 4 + 4)),
    Array.from(geometries.box.subarray(kept.id * 4, kept.id * 4 + 4)),
  );
  geometries.markFlat(released.id);
  assert.ok(geometries.flat(released.id));
  assert.deepEqual(geometries.flattened, [released.id]);
  // Changed in place: only the kept one, whose owner holds what changed.
  geometries.update(released.id);
  geometries.update(kept.id);
  assert.deepEqual(geometries.updated, [kept.id]);
});

test("any reader rebuilds a geometry whose arrays were let go of: removed, for its owner to add again", () => {
  const geometries = new Geometries();
  const released = geometries.add(triangle());
  const kept = geometries.add(triangle(), true);
  const waiting = geometries.add(triangle());
  geometries.release(released.id);
  geometries.release(kept.id);
  const version = geometries.removalVersion;
  assert.equal(geometries.rebuild(released.id), true);
  assert.ok(!geometries.alive(released));
  assert.ok(geometries.removalVersion > version);
  // Arrays held, or nothing held: nothing to rebuild.
  assert.equal(geometries.rebuild(kept.id), false);
  assert.equal(geometries.rebuild(waiting.id), false);
  assert.equal(geometries.rebuild(released.id), false);
  assert.ok(geometries.alive(kept) && geometries.alive(waiting));
});

test("a geometry nothing copied to a GPU keeps its arrays, as in a view without one", () => {
  const geometries = new Geometries();
  const data = triangle();
  const handle = geometries.add(data);
  for (let i = 0; i < 10; i++) {
    geometries.use(handle.id);
    geometries.endFrame();
  }

  assert.equal(geometries.get(handle.id), data);
  assert.ok(!geometries.released(handle.id));
});

test("a lost context takes the geometries whose arrays were let go of, and adds those kept again", () => {
  const geometries = new Geometries();
  const released = geometries.add(triangle());
  const kept = geometries.add(triangle(), true);
  const waiting = geometries.add(triangle());
  geometries.release(released.id);
  geometries.release(kept.id);
  geometries.added.length = 0;
  const version = geometries.removalVersion;
  geometries.lost();
  assert.ok(!geometries.alive(released));
  assert.ok(geometries.alive(kept) && geometries.alive(waiting));
  assert.ok(geometries.removalVersion > version);
  assert.deepEqual(geometries.added, [kept.id, waiting.id]);
  assert.deepEqual(geometries.removed, []);
});

test("a reused id is a new generation, which an old handle does not name", () => {
  const geometries = new Geometries();
  const first = geometries.add(triangle());
  geometries.remove(first.id);
  const second = geometries.add(triangle());
  assert.equal(second.id, first.id);
  assert.ok(!geometries.alive(first));
  assert.ok(geometries.alive(second));
});

test("a texture's pixels wait for the backend once set, and a lost context lets every texture go", () => {
  const textures = new Textures();
  const a = textures.add(1, 1, Uint8Array.of(255, 0, 0, 255));
  const b = textures.add(2, 1, new Uint8Array(8));
  assert.deepEqual(textures.pending, [a.id, b.id]);
  textures.pending.length = 0;
  textures.set(a.id, 2, 2, new Uint8Array(16));
  assert.deepEqual(textures.pending, [a.id]);
  assert.equal(textures.get(a.id)?.width, 2);
  textures.lost();
  assert.ok(!textures.alive(a) && !textures.alive(b));
  assert.deepEqual(textures.removed, [a.id, b.id]);
});

test("an entry names its texture and sampler, none by default", () => {
  const scene = new SceneList();
  scene.draw(0, 0, 0);
  scene.draw(1, 0, 0, 7, 3);
  assert.deepEqual([scene.texture[0], scene.sampler[0]], [-1, 0]);
  assert.deepEqual([scene.texture[1], scene.sampler[1]], [7, 3]);
});

test("a mask's own draws go to the stencil, and what it masks runs between its push and pop", () => {
  const scene = new SceneList();
  scene.draw(0, 0, 0);
  scene.marker(MASK_BEGIN);
  scene.draw(1, 1, 0);
  scene.draw(2, 1, 0);
  scene.marker(MASK_USE, 2, 2);
  scene.draw(3, 2, 0);
  scene.draw(4, 2, 0);
  scene.marker(MASK_POP, 2, 2);
  scene.draw(5, 3, 0);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [
    [RUN, 0, 1, 0],
    [STENCIL_PUSH, 2, 2, 0],
    [RUN, 5, 2, 0],
    [STENCIL_POP, 2, 2, 0],
    [RUN, 8, 1, 0],
  ]);
});

test("masks nest, each popped where its marker says", () => {
  const scene = new SceneList();
  scene.marker(MASK_BEGIN);
  scene.draw(0, 0, 0);
  scene.marker(MASK_USE, 1, 1);
  scene.marker(MASK_BEGIN);
  scene.draw(1, 1, 0);
  scene.marker(MASK_USE, 4, 1);
  scene.draw(2, 2, 0);
  scene.marker(MASK_POP, 4, 1);
  scene.marker(MASK_POP, 1, 1);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [
    [STENCIL_PUSH, 1, 1, 0],
    [STENCIL_PUSH, 4, 1, 0],
    [RUN, 6, 1, 0],
    [STENCIL_POP, 4, 1, 0],
    [STENCIL_POP, 1, 1, 0],
  ]);
});

test("a layer's draws run inside its push, and it composites in its mode and colour at its pop", () => {
  const scene = new SceneList();
  scene.draw(0, 0, 0);
  scene.layerBegin();
  scene.draw(1, 1, 0);
  scene.draw(2, 1, 0);
  scene.layerRect(0, 10, 20, 30, 40);
  scene.marker(LAYER_END, MULTIPLY, 7);
  scene.draw(3, 2, 0);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [
    [RUN, 0, 1, 0],
    [LAYER_PUSH, 4, 0, 0],
    [RUN, 2, 2, 0],
    [LAYER_POP, MULTIPLY, 7, -1],
    [RUN, 5, 1, 0],
  ]);
  // The rectangle after the background's four, as the push names them.
  assert.deepEqual(Array.from(commands.params.subarray(4, 8)), [10, 20, 30, 40]);
});

test("a grouped layer's push says so, for the backend never to draw it straight", () => {
  const scene = new SceneList();
  for (const grouped of [false, true]) {
    const layer = scene.layerBegin(-1, -1, undefined, grouped);
    scene.draw(1, 1, 0);
    scene.layerRect(layer, 10, 20, 30, 40);
    scene.marker(LAYER_END, MULTIPLY, -1);
  }

  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  const pushes = ops(commands).filter(([op]) => op === LAYER_PUSH);
  assert.deepEqual(
    pushes.map((push) => push[2]),
    [0, 2],
  );
});

test("a layer drawn for its blend mode alone says so at its push, for its clear pixels to blend as adl's", () => {
  const scene = new SceneList();
  for (const fresh of [false, true]) {
    const layer = scene.layerBegin(-1, -1, undefined, false, fresh);
    scene.draw(1, 1, 0);
    scene.layerRect(layer, 10, 20, 30, 40);
    scene.marker(LAYER_END, MULTIPLY, -1);
  }

  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  const pushes = ops(commands).filter(([op]) => op === LAYER_PUSH);
  assert.deepEqual(
    pushes.map((push) => push[3]),
    [0, 1],
  );
});

test("a layer of no size is left out, all in it, layers inside it too", () => {
  const scene = new SceneList();
  scene.layerBegin();
  scene.draw(0, 0, 0);
  scene.layerBegin();
  scene.draw(1, 0, 0);
  scene.marker(LAYER_END, MULTIPLY, -1);
  scene.marker(LAYER_END, MULTIPLY, -1);
  scene.draw(2, 0, 0);
  scene.layerRect(1, 0, 0, 10, 10);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [[RUN, 6, 1, 0]]);
});

test("a kept output composited again in a fresh layer carries the hint of what is under it", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const at = rows.add(1, 0, 0, 1, 0, 0, null);
  const left = spanning(geometries, 4, 4, 24, 36);
  const target = { width: 200, height: 200, scale: 1, resolution: 1 };
  /** The COMPOSITE's mode operand and the kept layer's below, the output at `x` in `mode`. */
  const composited = (mode: number, x: number): [number, number] => {
    const scene = new SceneList();
    scene.layerBegin(-1, -1, undefined, false, true);
    scene.layerBegin();
    scene.draw(left, at, 0);
    scene.marker(LAYER_END, INVERT, -1);
    const kept = scene.layerCount;
    scene.keptLayer(0, mode, -1, x, 4, 20, 32);
    scene.marker(LAYER_END, NORMAL, -1);
    measureLayers(scene, rows, geometries, target);
    const commands = new Commands();
    plan(scene, 0xffffffff, commands);
    const composite = ops(commands).find(([op]) => op === COMPOSITE);
    assert.ok(composite);
    return [composite[2], scene.below[kept]];
  };

  const [over, overBelow] = composited(NORMAL, 14);
  assert.equal(overBelow, BELOW_INVERTED);
  assert.equal(operandMode(over), NORMAL);
  assert.equal(operandBelow(over), BELOW_INVERTED);
  const [screen] = composited(SCREEN, 14);
  assert.equal(operandMode(screen), SCREEN);
  assert.equal(operandBelow(screen), BELOW_INVERTED);
  // Apart from the invert, the operand is the mode alone.
  assert.deepEqual(composited(MULTIPLY, 40), [MULTIPLY, 0]);
});

test("a held layer composited in a fresh layer carries the hint of what is under it", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const at = rows.add(1, 0, 0, 1, 0, 0, null);
  const left = spanning(geometries, 4, 4, 24, 36);
  const right = spanning(geometries, 14, 4, 34, 36);
  const far = spanning(geometries, 60, 4, 80, 36);
  const target = { width: 200, height: 200, scale: 1, resolution: 1 };
  /** The HELD's mode operand and the held layer's below, its draw `geometry` in `mode`. */
  const composited = (mode: number, geometry: number): [number, number] => {
    const scene = new SceneList();
    scene.layerBegin(-1, -1, undefined, false, true);
    scene.layerBegin();
    scene.draw(left, at, 0);
    scene.marker(LAYER_END, INVERT, -1);
    const held = scene.layerBegin(2);
    scene.draw(geometry, at, 0);
    scene.layerEnd(mode, 2, 0);
    scene.marker(LAYER_END, NORMAL, -1);
    measureLayers(scene, rows, geometries, target);
    const commands = new Commands();
    plan(scene, 0xffffffff, commands);
    const composite = ops(commands).find(([op]) => op === HELD);
    assert.ok(composite);
    return [composite[2], scene.below[held]];
  };

  const [over, overBelow] = composited(NORMAL, right);
  assert.equal(overBelow, BELOW_INVERTED);
  assert.equal(operandMode(over), NORMAL);
  assert.equal(operandBelow(over), BELOW_INVERTED);
  assert.deepEqual(composited(SCREEN, far), [SCREEN, 0]);
});

test("an erase or alpha layer composited onto the target itself clears it, one inside another not", () => {
  const commands = new Commands();
  const planned = (outer: number, inner: number, kept: number) => {
    const scene = new SceneList();
    scene.layerBegin();
    scene.layerBegin();
    scene.draw(0, 0, 0);
    scene.layerEnd(inner, -1);
    scene.layerEnd(outer, -1);
    scene.keptLayer(0, kept, -1, 0, 0, 10, 10);
    for (let layer = 0; layer < 2; layer++) {
      scene.layerRect(layer, 0, 0, 10, 10);
    }

    plan(scene, 0xffffffff, commands);
    return commands.clearsTarget;
  };

  assert.equal(planned(ERASE, NORMAL, NORMAL), true);
  assert.equal(planned(NORMAL, ALPHA, NORMAL), false);
  assert.equal(planned(NORMAL, ERASE, ALPHA), true);
  // Planning again starts afresh.
  assert.equal(planned(MULTIPLY, NORMAL, NORMAL), false);
});

test("the stage stays opaque on an opaque background unless erased, alphaed or shaded onto", () => {
  const commands = new Commands();
  const planned = (background: number, outer: number, inner: number) => {
    const scene = new SceneList();
    scene.layerBegin();
    scene.layerBegin();
    scene.draw(0, 0, 0);
    scene.layerEnd(inner, -1);
    scene.layerEnd(outer, -1);
    for (let layer = 0; layer < 2; layer++) {
      scene.layerRect(layer, 0, 0, 10, 10);
    }

    plan(scene, background, commands);
    return commands.opaqueStage;
  };

  assert.equal(planned(0xffffffff, MULTIPLY, NORMAL), true);
  // Inside a layer, an erase leaves the layer clear, not the stage.
  assert.equal(planned(0xffffffff, NORMAL, ERASE), true);
  assert.equal(planned(0xffffffff, ERASE, NORMAL), false);
  assert.equal(planned(0xffffffff, ALPHA, NORMAL), false);
  assert.equal(planned(0xffffffff, KERNEL, NORMAL), false);
  assert.equal(planned(0x80ffffff, MULTIPLY, NORMAL), false);
  assert.equal(planned(0, NORMAL, NORMAL), false);
});

test("a geometry changed in place is measured again and noted for the backend, a removed one not", () => {
  const geometries = new Geometries();
  const data = {
    positions: new Float32Array([0, 0, 10, 0, 10, 10]),
    colors: new Uint32Array(3),
    indices: new Uint32Array([0, 1, 2]),
  };
  const { id } = geometries.add(data, true);
  geometries.added.length = 0;
  data.positions.set([5, 5, 20, 5, 20, 30]);
  geometries.update(id);
  assert.deepEqual(Array.from(geometries.box.subarray(id * 4, id * 4 + 4)), [5, 5, 20, 30]);
  assert.deepEqual(geometries.updated, [id]);
  geometries.remove(id);
  geometries.update(id);
  assert.deepEqual(geometries.updated, [id]);
});

/** A geometry of one triangle with the corners (x0, y0) and (x1, y1). */
const spanning = (
  geometries: InstanceType<typeof Geometries>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) =>
  geometries.add({
    positions: new Float32Array([x0, y0, x1, y0, x1, y1]),
    colors: new Uint32Array(3),
    indices: new Uint32Array([0, 1, 2]),
  }).id;

test("a layer covers its draws as their rows place them, out to whole pixels and one more", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const scene = new SceneList();
  const small = spanning(geometries, 0, 0, 10, 10);
  // Scaled twice and moved; then turned a quarter, which takes the box's other corners.
  const moved = rows.add(2, 0, 0, 2, 20.5, 30, null);
  const turned = rows.add(0, 1, -1, 0, 100, 100, null);
  scene.layerBegin();
  scene.draw(small, moved, 0);
  scene.marker(LAYER_END, MULTIPLY, -1);
  scene.layerBegin();
  scene.draw(small, turned, 0);
  scene.marker(LAYER_END, MULTIPLY, -1);
  measureLayers(scene, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(Array.from(scene.layers.subarray(0, 8)), [19, 29, 23, 22, 89, 99, 12, 12]);
  // At twice the pixels a stage pixel, cut to the target.
  measureLayers(scene, rows, geometries, { width: 100, height: 100, scale: 2, resolution: 1 });
  assert.deepEqual(Array.from(scene.layers.subarray(0, 4)), [40, 59, 42, 41]);
});

test("a blend in a fresh layer reads what one object alone drew under it as that object's mode left it", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const at = rows.add(1, 0, 0, 1, 0, 0, null);
  const left = spanning(geometries, 4, 4, 24, 36);
  const right = spanning(geometries, 14, 4, 34, 36);
  const far = spanning(geometries, 40, 4, 60, 36);
  const across = spanning(geometries, 4, 4, 60, 18);
  const target = { width: 200, height: 200, scale: 1, resolution: 1 };
  /** The below of each child of a fresh layer, drawn in the modes given, a plain draw for -1. */
  const belows = (children: [number, number][], fresh = true): number[] => {
    const scene = new SceneList();
    scene.layerBegin(-1, -1, undefined, false, fresh);
    const layers: number[] = [];
    for (const [mode, geometry] of children) {
      if (mode < 0) {
        scene.draw(geometry, at, 0);
        continue;
      }

      layers.push(scene.layerBegin());
      scene.draw(geometry, at, 0);
      scene.marker(LAYER_END, mode, -1);
    }

    scene.marker(LAYER_END, NORMAL, -1);
    measureLayers(scene, rows, geometries, target);
    const commands = new Commands();
    plan(scene, 0xffffffff, commands);
    const pushes = ops(commands).filter(([op]) => op === LAYER_PUSH);
    // Carried on each push above its fresh bit.
    assert.deepEqual(
      pushes.slice(1).map((push) => push[3] >> 1),
      layers.map((layer) => scene.below[layer]),
    );
    return layers.map((layer) => scene.below[layer]);
  };

  assert.deepEqual(
    belows([
      [INVERT, left],
      [INVERT, right],
    ]),
    [0, BELOW_INVERTED],
  );
  assert.deepEqual(
    belows([
      [SUBTRACT, left],
      [DIFFERENCE, right],
    ]),
    [0, BELOW_SUBTRACTED],
  );
  assert.deepEqual(
    belows([
      [ERASE, left],
      [INVERT, right],
    ]),
    [0, BELOW_CLEARED],
  );
  assert.deepEqual(
    belows([
      [ALPHA, left],
      [NORMAL, right],
    ]),
    [0, BELOW_CLEARED],
  );
  // Under the last, two that do not meet, each alone on its pixels.
  assert.deepEqual(
    belows([
      [INVERT, left],
      [INVERT, far],
      [INVERT, across],
    ]),
    [0, 0, BELOW_INVERTED],
  );
  // As it is stored: under objects that meet, of modes that differ, or a plain draw; or apart.
  assert.deepEqual(
    belows([
      [INVERT, left],
      [INVERT, right],
      [INVERT, across],
    ]),
    [0, BELOW_INVERTED, 0],
  );
  assert.deepEqual(
    belows([
      [INVERT, left],
      [SUBTRACT, far],
      [INVERT, across],
    ]),
    [0, 0, 0],
  );
  assert.deepEqual(
    belows([
      [-1, left],
      [INVERT, right],
    ]),
    [0],
  );
  assert.deepEqual(
    belows([
      [MULTIPLY, left],
      [INVERT, right],
    ]),
    [0, 0],
  );
  assert.deepEqual(
    belows([
      [INVERT, left],
      [INVERT, far],
    ]),
    [0, 0],
  );
  // Only in a fresh layer.
  assert.deepEqual(
    belows(
      [
        [INVERT, left],
        [INVERT, right],
      ],
      false,
    ),
    [0, 0],
  );
});

test("a mask cuts what it clips in a layer to its own draws, which the layer does not cover", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const scene = new SceneList();
  const big = spanning(geometries, 0, 0, 100, 100);
  const small = spanning(geometries, 40, 40, 50, 50);
  const row = rows.add(1, 0, 0, 1, 0, 0, null);
  scene.layerBegin();
  scene.marker(MASK_BEGIN);
  scene.draw(small, row, 0);
  scene.marker(MASK_USE, 2, 1);
  // A layer inside a layer: the outer one covers the inner one's rectangle.
  scene.layerBegin();
  scene.draw(big, row, 0);
  scene.marker(LAYER_END, MULTIPLY, -1);
  scene.marker(MASK_POP, 2, 1);
  scene.marker(LAYER_END, MULTIPLY, -1);
  measureLayers(scene, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(Array.from(scene.layers.subarray(0, 8)), [39, 39, 12, 12, 0, 0, 101, 101]);
});

test("an alpha mask's layer cuts the layer it ends to its own rectangle, an empty one to nothing", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const scene = new SceneList();
  const big = spanning(geometries, 0, 0, 100, 100);
  const small = spanning(geometries, 40, 40, 50, 50);
  const row = rows.add(1, 0, 0, 1, 0, 0, null);
  scene.layerBegin();
  scene.draw(big, row, 0);
  scene.layerBegin();
  scene.draw(small, row, 0);
  scene.marker(LAYER_END, ALPHA_MASK, -1);
  scene.marker(LAYER_END, NORMAL, -1);
  // A mask that draws nothing.
  scene.layerBegin();
  scene.draw(big, row, 0);
  scene.layerBegin();
  scene.marker(LAYER_END, ALPHA_MASK, -1);
  scene.marker(LAYER_END, NORMAL, -1);
  measureLayers(scene, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(
    Array.from(scene.layers.subarray(0, 16)),
    [39, 39, 12, 12, 39, 39, 12, 12, 0, 0, 0, 0, 0, 0, 0, 0],
  );
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [
    [LAYER_PUSH, 4, 0, 0],
    [RUN, 1, 1, 0],
    [LAYER_PUSH, 12, 0, 0],
    [RUN, 3, 1, 0],
    [LAYER_POP, ALPHA_MASK, -1, -1],
    [LAYER_POP, NORMAL, -1, -1],
  ]);
});

test("a filter list closes its filters into chains, each one's values after the last's", () => {
  const filters = new Filters();
  filters.add(BLUR, [4, 4, 1, 1]);
  filters.add(COLOR_MATRIX, new Float32Array(20).fill(0.5), 3);
  assert.equal(filters.close(), 0);
  filters.add(BLUR, [2, 2, 3, 1]);
  assert.equal(filters.close(), 1);
  assert.deepEqual(Array.from(filters.chains.subarray(0, 3)), [0, 2, 3]);
  assert.deepEqual(Array.from(filters.start.subarray(0, 4)), [0, 4, 24, 28]);
  assert.deepEqual(Array.from(filters.texture.subarray(0, 3)), [-1, 3, -1]);
  assert.deepEqual(Array.from(filters.values.subarray(24, 28)), [2, 2, 3, 1]);
  // Past its first arrays, and from the first again once reset.
  for (let i = 0; i < 100; i++) {
    filters.add(BLUR, new Float32Array(20).fill(i));
    filters.close();
  }

  assert.equal(filters.values[filters.start[102]], 99);
  filters.reset();
  filters.add(BLUR, [1, 1, 1, 1]);
  assert.equal(filters.close(), 0);
  assert.deepEqual(Array.from(filters.start.subarray(0, 2)), [0, 4]);
});

test("a filtered layer of draws alone is held: drawn before the stage, composited where it stands", () => {
  const scene = new SceneList();
  scene.draw(0, 0, 0);
  scene.layerBegin(3);
  scene.draw(0, 0, 0);
  scene.layerEnd(NORMAL, 2, 0);
  scene.layerRect(0, 1, 2, 3, 4);
  scene.draw(0, 0, 0);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands), [
    [HOLD_PUSH, 0, 0, 0],
    [RUN, 2, 1, 0],
    [HOLD_POP, 0, 0, 0],
    [CLEAR, 8, 0, 0],
    [RUN, 0, 1, 0],
    [HELD, 0, NORMAL, 2],
    [RUN, 4, 1, 0],
  ]);
  assert.deepEqual(Array.from(commands.params.subarray(0, 4)), [1, 2, 3, 4]);
});

test("a filtered layer in a layer of no size is left out with it, not held", () => {
  const scene = new SceneList();
  scene.layerBegin();
  scene.layerBegin(3);
  scene.draw(0, 0, 0);
  scene.layerEnd(NORMAL, -1, 0);
  scene.layerEnd(NORMAL, -1);
  scene.layerRect(0, 1, 2, 0, 0);
  scene.layerRect(1, 1, 2, 3, 4);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands), [[CLEAR, 0, 0, 0]]);
});

test("held layers in a held layer are drawn a level before it; a kept one is drawn in its place", () => {
  const scene = new SceneList();
  scene.layerBegin(3);
  scene.layerBegin(3);
  scene.draw(0, 0, 0);
  scene.layerEnd(NORMAL, -1, 1);
  scene.layerEnd(NORMAL, -1, 0);
  scene.layerBegin(3, 7);
  scene.draw(0, 0, 0);
  scene.layerEnd(NORMAL, -1, 2);
  for (let layer = 0; layer < 3; layer++) {
    scene.layerRect(layer, 1, 2, 3, 4);
  }

  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands), [
    [HOLD_PUSH, 0, 0, 0],
    [RUN, 2, 1, 0],
    [HOLD_POP, 1, 0, 0],
    [HOLD_PUSH, 8, 1, 1],
    [HELD, 0, NORMAL, -1],
    [HOLD_POP, 0, 1, 0],
    [CLEAR, 16, 0, 0],
    [HELD, 1, NORMAL, -1],
    [LAYER_PUSH, 20, 1, 0],
    [RUN, 6, 1, 0],
    [FILTER, 2, 0, 0],
    [LAYER_POP, NORMAL, -1, 7],
  ]);
});

test("a held layer erased into a held layer clears the layer's page, not the stage", () => {
  const scene = new SceneList();
  scene.layerBegin(3);
  scene.layerBegin(3);
  scene.draw(0, 0, 0);
  scene.layerEnd(ERASE, -1, 1);
  scene.layerEnd(NORMAL, -1, 0);
  scene.layerRect(0, 1, 2, 3, 4);
  scene.layerRect(1, 1, 2, 3, 4);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.equal(commands.clearsTarget, false);
  assert.deepEqual(ops(commands)[4], [HELD, 0, ERASE, -1]);
});

test("a filtered layer with a layer in it that is not held is drawn in its place", () => {
  const scene = new SceneList();
  scene.layerBegin(3);
  scene.layerBegin();
  scene.draw(0, 0, 0);
  scene.layerEnd(MULTIPLY, -1);
  scene.layerEnd(NORMAL, -1, 0);
  scene.layerRect(0, 1, 2, 3, 4);
  scene.layerRect(1, 1, 2, 3, 4);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands), [
    [CLEAR, 0, 0, 0],
    [LAYER_PUSH, 4, 1, 0],
    [LAYER_PUSH, 12, 0, 0],
    [RUN, 2, 1, 0],
    [LAYER_POP, MULTIPLY, -1, -1],
    [FILTER, 0, 0, 0],
    [LAYER_POP, NORMAL, -1, -1],
  ]);
});

test("a filtered layer is measured as PixiJS's filter system measures it, padded past the target", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const scene = new SceneList();
  const row = rows.add(1, 0, 0, 1, 0, 0, null);
  const inside = spanning(geometries, 10.5, 20.2, 30, 40.7);
  const off = spanning(geometries, 210, 0, 220, 10);
  scene.layerBegin(3);
  scene.draw(inside, row, 0);
  scene.layerEnd(NORMAL, -1, -1);
  // Off the target to its right: cut to its edge it turns inside out, which a padding of 3 does
  // not mend, and one of 10 does.
  scene.layerBegin(3);
  scene.draw(off, row, 0);
  scene.layerEnd(NORMAL, -1, -1);
  scene.layerBegin(10);
  scene.draw(off, row, 0);
  scene.layerEnd(NORMAL, -1, -1);
  // Nothing drawn, nothing filtered.
  scene.layerBegin(5);
  scene.layerEnd(NORMAL, -1, -1);
  measureLayers(scene, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(
    Array.from(scene.layers.subarray(0, 16)),
    [7, 17, 26, 27, 0, 0, 0, 0, 200, -10, 10, 30, 0, 0, 0, 0],
  );
  // At twice the pixels a unit, the padding is twice as many of them.
  measureLayers(scene, rows, geometries, { width: 400, height: 400, scale: 2, resolution: 2 });
  assert.deepEqual(Array.from(scene.layers.subarray(0, 4)), [15, 34, 51, 54]);
});

test("a layer keeps its output as its kept output, which a later frame composites again", () => {
  const scene = new SceneList();
  scene.layerBegin(0, 5);
  scene.draw(0, 0, 0);
  scene.layerEnd(NORMAL, -1, -1);
  scene.layerRect(0, 1, 2, 3, 4);
  // Composited again in its mode and colour, unless its rectangle shows nothing.
  scene.keptLayer(5, MULTIPLY, 3, 10, 20, 30, 40);
  scene.keptLayer(6, NORMAL, -1, 10, 20, 0, 40);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  assert.deepEqual(ops(commands).slice(1), [
    [LAYER_PUSH, 4, 1, 0],
    [RUN, 1, 1, 0],
    [LAYER_POP, NORMAL, -1, 5],
    [COMPOSITE, 12, MULTIPLY, 3],
  ]);
  assert.deepEqual(Array.from(commands.params.subarray(12, 17)), [10, 20, 30, 40, 5]);
  // A kept output counts toward the layer it is in.
  const geometries = new Geometries();
  const rows = new Rows();
  const outer = new SceneList();
  outer.layerBegin();
  outer.keptLayer(0, NORMAL, -1, 10, 20, 30, 40);
  outer.layerEnd(MULTIPLY, -1);
  measureLayers(outer, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(Array.from(outer.layers.subarray(0, 4)), [9, 19, 32, 42]);
});

test("an operation's floats are all kept, wherever they grow the store", () => {
  // The store starts at 64 floats: each count written at each length before and past that.
  const writes = [
    (c: Commands, v: number) => c.param4(v, v + 1, v + 2, v + 3),
    (c: Commands, v: number) => c.param5(v, v + 1, v + 2, v + 3, v + 4),
    (c: Commands, v: number) => c.param8(v, v + 1, v + 2, v + 3, v + 4, v + 5, v + 6, v + 7),
  ];
  const counts = [4, 5, 8];
  for (let before = 0; before <= 64; before++) {
    const fives = [0, 1, 2, 3].find((n) => before >= 5 * n && (before - 5 * n) % 4 === 0);
    if (fives === undefined) {
      continue;
    }

    for (let w = 0; w < writes.length; w++) {
      const commands = new Commands();
      const expected: number[] = [];
      const write = (k: number) => {
        const at = writes[k](commands, expected.length + 1);
        assert.equal(at, expected.length);
        for (let n = 0; n < counts[k]; n++) {
          expected.push(at + 1 + n);
        }
      };
      for (let n = 0; n < fives; n++) {
        write(1);
      }

      while (expected.length < before) {
        write(0);
      }

      write(w);
      assert.deepEqual(
        Array.from(commands.params.subarray(0, commands.paramLength)),
        expected,
        `${counts[w]} floats after ${before}`,
      );
    }
  }
});

test("a kept output composited where its floats grow the store names it", () => {
  // The clear's four floats and seven layers' eight fill the first store but for four.
  const scene = new SceneList();
  for (let k = 0; k < 7; k++) {
    const layer = scene.layerBegin();
    scene.draw(0, 0, 0);
    scene.layerEnd(NORMAL, -1, -1);
    scene.layerRect(layer, 1, 2, 3, 4);
  }

  scene.keptLayer(5, MULTIPLY, -1, 10, 20, 30, 40);
  const commands = new Commands();
  plan(scene, 0xffffffff, commands);
  const composite = ops(commands).find(([op]) => op === COMPOSITE);
  assert.deepEqual(composite, [COMPOSITE, 60, MULTIPLY, -1]);
  assert.deepEqual(Array.from(commands.params.subarray(60, 65)), [10, 20, 30, 40, 5]);
});

test("layers and masks nested past the first stacks' room are measured all the same", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const row = rows.add(1, 0, 0, 1, 0, 0, null);
  const depth = 20;
  // Each layer one more around the last: its draw's pixels, and one more each side.
  const layers = new SceneList();
  for (let k = 0; k < depth; k++) {
    layers.layerBegin();
  }

  layers.draw(spanning(geometries, 40, 40, 50, 50), row, 0);
  for (let k = 0; k < depth; k++) {
    layers.marker(LAYER_END, MULTIPLY, -1);
  }

  measureLayers(layers, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  for (let k = 0; k < depth; k++) {
    const out = depth - 1 - k;
    assert.deepEqual(
      Array.from(layers.layers.subarray(k * 4, k * 4 + 4)),
      [39 - out, 39 - out, 12 + 2 * out, 12 + 2 * out],
      `layer ${k}`,
    );
  }

  // Masks inside masks clip to what they all cover: the outermost cuts the top, the innermost
  // the bottom, and those between nothing.
  const masks = new SceneList();
  masks.layerBegin();
  for (let k = 0; k < depth; k++) {
    masks.marker(MASK_BEGIN);
    const top = k === 0 ? 30 : 0;
    const bottom = k === depth - 1 ? 70 : 100;
    masks.draw(spanning(geometries, 0, top, 100, bottom), row, 0);
    masks.marker(MASK_USE, 2, 1);
  }

  masks.draw(spanning(geometries, 0, 0, 100, 100), row, 0);
  for (let k = 0; k < depth; k++) {
    masks.marker(MASK_POP, 2, 1);
  }

  masks.marker(LAYER_END, MULTIPLY, -1);
  measureLayers(masks, rows, geometries, { width: 200, height: 200, scale: 1, resolution: 1 });
  assert.deepEqual(Array.from(masks.layers.subarray(0, 4)), [0, 29, 101, 42]);
});

test("a kept output goes once undrawn long enough, and a lost context takes them all", () => {
  const keeps = new Keeps();
  const used = keeps.add();
  const idle = keeps.add();
  for (let frame = 0; frame <= KEEP_IDLE_FRAMES + 1; frame++) {
    keeps.use(used.id);
    keeps.endFrame();
  }

  assert.ok(keeps.alive(used));
  assert.ok(!keeps.alive(idle));
  assert.deepEqual(keeps.removed, [idle.id]);
  const again = keeps.add();
  assert.equal(again.id, idle.id);
  assert.ok(!keeps.alive(idle));
  keeps.lost();
  assert.ok(!keeps.alive(used) && !keeps.alive(again));
});

test("each layer knows the layer it is in, a kept output too", () => {
  const scene = new SceneList();
  scene.layerBegin();
  scene.layerBegin(0, 1);
  scene.layerEnd(NORMAL, -1);
  scene.keptLayer(2, NORMAL, -1, 0, 0, 1, 1);
  scene.layerEnd(MULTIPLY, -1);
  scene.layerBegin();
  scene.layerEnd(MULTIPLY, -1);
  assert.deepEqual(Array.from(scene.parents.subarray(0, 4)), [-1, 0, 0, -1]);
  scene.reset();
  scene.layerBegin();
  assert.equal(scene.parents[0], -1);
});

test("a whole layer covers Flash's bitmap of its object in stage pixels, kept uncut beside it", () => {
  const out = new Int32Array(4);
  const objects = new Float64Array(4);
  // A stage shown at 3 times its size, 2 texels a screen pixel: 6 target pixels a stage pixel.
  const target = { width: 600, height: 600, scale: 6, resolution: 2 };
  // From -2.25 to 10.4 stage pixels across, 1.5 to 4 down: antialiased, -3 to 11 and 1 to 5.
  const area = Float64Array.of(-2.25 * 6, 1.5 * 6, 10.4 * 6, 4 * 6);
  filteredRect(area, 0, 1, target, out, 0, WHOLE_SMOOTH, objects);
  assert.deepEqual([...objects], [-18, 6, 84, 24]);
  // Cut to the target, then padded a unit each way.
  assert.deepEqual([...out], [-2, 4, 70, 28]);
  // Aliased, the pixels whose centres it covers: -2 to 10 and 1 to 4.
  filteredRect(area, 0, 0, target, out, 0, WHOLE_ALIASED, objects);
  assert.deepEqual([...objects], [-12, 6, 72, 18]);
  assert.deepEqual(wholeBitmap(0.5, 0.5, 2, 2, WHOLE_SMOOTH), [0, 0, 3, 3]);
});

test("a solid layer starts on the stage pixel its object starts on, as wide as it rounded up", () => {
  const out = new Int32Array(4);
  // 4 samples a stage pixel each way, as a capture draws.
  const target = { width: 400, height: 400, scale: 4, resolution: 4 };
  // From 15.3 to 25.3 stage pixels across, 15.6 to 25.6 down, padded 3: 12 to 28 and 12 to 28,
  // where a layer not solid runs out to the samples the edges lie on, 12.25 to 28.5 and 12.5 to
  // 28.75.
  const area = Float64Array.of(15.3 * 4, 15.6 * 4, 25.3 * 4, 25.6 * 4);
  filteredRect(area, 0, 3, target, out, 0, NO_WHOLE, null, true);
  assert.deepEqual([...out], [48, 48, 64, 64]);
  filteredRect(area, 0, 3, target, out, 0);
  assert.deepEqual([...out], [49, 50, 65, 65]);
  // On whole pixels, as not solid.
  filteredRect(Float64Array.of(40, 40, 80, 80), 0, 3, target, out, 0, NO_WHOLE, null, true);
  assert.deepEqual([...out], [28, 28, 64, 64]);
  // 10.9 wide from 15, 10.5 high from 15.75: 11 pixels from 15, 11 from 15, padded 3: 12 to 29.
  filteredRect(Float64Array.of(60, 63, 103.6, 105), 0, 3, target, out, 0, NO_WHOLE, null, true);
  assert.deepEqual([...out], [48, 48, 68, 68]);
});

test("a draw's filtered layer covers whole pixels of the bitmap, padded in them", () => {
  const out = new Int32Array(4);
  const objects = new Float64Array(4);
  // A draw at 4 samples a pixel each way, its filters run at the bitmap's pixels.
  const target = { width: 400, height: 400, scale: 4, resolution: 1, filterPixel: 4 };
  // From 15.3 to 25.3 pixels across, 15.6 to 25.6 down, padded 3 pixels: solid, 12 to 28 each
  // way, as a stage of 4 texels a pixel has it.
  const area = Float64Array.of(15.3 * 4, 15.6 * 4, 25.3 * 4, 25.6 * 4);
  filteredRect(area, 0, 3, target, out, 0, NO_WHOLE, null, true);
  assert.deepEqual([...out], [48, 48, 64, 64]);
  // Not solid, out to the pixels its edges lie in, 15 to 26, where such a stage's layer runs
  // out to the samples: every side a multiple of 4, for the layer to halve to the pixels whole.
  filteredRect(area, 0, 3, target, out, 0);
  assert.deepEqual([...out], [48, 48, 68, 68]);
  // Cut to the target before it is padded, past which the padding may reach.
  filteredRect(Float64Array.of(-9, 2, 30, 30), 0, 2, target, out, 0);
  assert.deepEqual([...out], [-8, -8, 48, 48]);
  // A whole layer's object in the target's pixels, as its rectangle is.
  filteredRect(area, 0, 1, target, out, 0, WHOLE_SMOOTH, objects);
  assert.deepEqual([...objects], [60, 60, 44, 44]);
  assert.deepEqual([...out], [56, 56, 52, 52]);
  // Nothing drawn in it: no rectangle, and its object left as it was.
  filteredRect(Float64Array.of(8, 8, 8, 8), 0, 3, target, out, 0, WHOLE_SMOOTH, objects);
  assert.deepEqual([...out], [0, 0, 0, 0]);
  assert.deepEqual([...objects], [60, 60, 44, 44]);
});

test("a solid layer says so on its push, a kept or held one in its mode operand", () => {
  const geometries = new Geometries();
  const rows = new Rows();
  const at = rows.add(1, 0, 0, 1, 0, 0, null);
  const square = spanning(geometries, 4, 4, 24, 24);
  const target = { width: 200, height: 200, scale: 1, resolution: 1 };
  /**
   * The ops of a frame of filtered layers padded 2, solid or not, in alpha
   * mode: one being kept, drawn in place, one held, and a kept output.
   */
  const planned = (solid: boolean): number[][] => {
    const scene = new SceneList();
    for (const keep of [1, -1]) {
      const layer = scene.layerBegin(0, keep);
      scene.draw(square, at, 0);
      scene.padLayer(layer, 2, solid);
      scene.layerEnd(ALPHA, -1, 0);
    }

    scene.keptLayer(0, ALPHA, -1, 40, 4, 20, 20, solid);
    measureLayers(scene, rows, geometries, target);
    const commands = new Commands();
    plan(scene, 0xffffffff, commands);
    return ops(commands);
  };

  for (const solid of [false, true]) {
    const planOps = planned(solid);
    const push = planOps.find(([op]) => op === LAYER_PUSH);
    assert.ok(push);
    assert.equal(push[2], LAYER_FILTERED | (solid ? LAYER_SOLID : 0));
    for (const operation of [HELD, COMPOSITE]) {
      const composite = planOps.find(([op]) => op === operation);
      assert.ok(composite);
      assert.equal(operandMode(composite[2]), ALPHA);
      assert.equal(operandSolid(composite[2]), solid);
      assert.equal(operandBelow(composite[2]), 0);
    }
  }

  assert.equal(operandBelow(modeWithBelow(NORMAL, BELOW_INVERTED, true)), BELOW_INVERTED);
  assert.equal(operandMode(modeWithBelow(SCREEN, BELOW_INVERTED, true)), SCREEN);
});
