// A filtered object's output under its own mask (FilterLayers.keptOutput), frame after frame
// without a renderer: composited again while the mask clips what it clipped, wherever the two
// stand, and made anew whenever what the mask clips could differ. And the plan a draw takes
// (FilterLayers.filterPlan).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { Matrix } from "../../../../packages/format/dist/index.js";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import {
  CONTENT,
  Container,
  type DisplayObject,
  ShapeObject,
  TRANSFORM,
} from "../../../../packages/player/dist/display/display.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { StaleCache } from "../../../../packages/player/dist/display/shapeobject.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { playerNatives } from "../../../../packages/player/dist/playerglobal/index.js";
import { FilterLayers } from "../../../../packages/player/dist/scene/filter-layers.js";
import { planFilters } from "../../../../packages/player/dist/scene/filters.js";
import { Paints } from "../../../../packages/player/dist/scene/paints.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import {
  filteredRect,
  Geometries,
  Keeps,
  NO_WHOLE,
  type SceneList,
  Textures,
} from "../../../../packages/render/dist/index.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

const TARGET = { width: 800, height: 600, scale: 1, resolution: 1 };

const at = (tx: number, ty: number): Matrix => ({ a: 1, b: 0, c: 0, d: 1, tx, ty });

const tint = (aMul: number, rMul = 1) => ({
  rMul,
  gMul: 1,
  bMul: 1,
  aMul,
  rAdd: 0,
  gAdd: 0,
  bAdd: 0,
  aAdd: 0,
});

/** `o`'s 2D matrix on the stage, as the view places a mask (its toStageFlat). */
function onStage(o: DisplayObject): Matrix {
  let m = o.flatPlaced;
  for (let p = o.parent; p; p = p.parent) {
    const q = p.flatPlaced;
    m = {
      a: q.a * m.a + q.c * m.b,
      b: q.b * m.a + q.d * m.b,
      c: q.a * m.c + q.c * m.d,
      d: q.b * m.c + q.d * m.d,
      tx: q.a * m.tx + q.c * m.ty + q.tx,
      ty: q.b * m.tx + q.d * m.ty + q.ty,
    };
  }

  return m;
}

/** What a frame's walk leaves of the flags it read. */
function clean(o: DisplayObject): void {
  o.dirty = 0;
  if (o instanceof Container) {
    o.descendantsDirty = false;
    for (const child of o.children) {
      clean(child);
    }
  }
}

/** A script's move of `o` by x and y, as DisplayObject's x and y setters make it. */
function moveBy(o: DisplayObject, dx: number, dy: number): void {
  o.matrix = { ...o.matrix, tx: o.matrix.tx + dx, ty: o.matrix.ty + dy };
  o.invalidate(TRANSFORM, true);
}

/** Whole twips, as a script's positions are. */
const twips = (v: number) => Math.round(v * 20) / 20;

/**
 * `frame` to draw a frame of `item`, filtered, under its mask, the tree from `stage` walked:
 * whether the filters' output kept from before was composited again. `state.byAlpha` says
 * whether the mask clips by its alpha.
 */
function drawer(stage: DisplayObject, item: DisplayObject) {
  const textures = new Textures();
  const keeps = new Keeps();
  const layers = new FilterLayers(new Geometries(), textures, keeps, new Paints(textures));
  const plan = planFilters([{ ...filterDefaults("glow"), blurX: 8, blurY: 8 }], 1);
  assert.ok(plan);
  const places = new Float64Array(6);
  const scene = {
    areas: new Float64Array(4),
    layers: new Int32Array(4),
    parents: Int32Array.of(-1),
  } as unknown as SceneList;
  const state = { byAlpha: false };
  let frames = 0;
  const frame = (): boolean => {
    const m = onStage(item);
    places.set([m.a, m.b, m.c, m.d, m.tx, m.ty]);
    const mask = item.mask;
    const k = layers.keptOutput(
      item,
      plan,
      "",
      places,
      0,
      TARGET,
      frames,
      0,
      NO_WHOLE,
      mask,
      mask ? onStage(mask) : null,
      state.byAlpha,
    );
    // Composited again, it is drawn this frame, as the view tells the keeps.
    if (k.reused && k.handle) {
      keeps.use(k.handle.id);
    } else {
      scene.areas.set([m.tx - 30, m.ty - 30, m.tx + 30, m.ty + 30]);
      filteredRect(scene.areas, 0, 0, TARGET, scene.layers, 0);
      layers.ranLayer(k, 0);
      layers.noteKept(scene);
    }

    clean(stage);
    keeps.endFrame();
    frames++;
    return k.reused;
  };

  return { state, frame };
}

/**
 * A filtered sprite on the stage under a script's mask, a shape beside it, and `frame` to draw a
 * frame of them (drawer), made and then kept.
 */
function masked() {
  const stage = new Container();
  const holder = new Container();
  stage.addChildAt(holder, 0);
  const item = new Container();
  item.addChildAt(new ShapeObject(null), 0);
  item.setMatrix(at(100, 100));
  holder.addChildAt(item, 0);
  const mask = new ShapeObject(null);
  mask.setMatrix(at(100, 100));
  holder.addChildAt(mask, 1);
  item.setMask(mask);
  const { state, frame } = drawer(stage, item);
  assert.equal(frame(), false);
  assert.equal(frame(), true);
  return { stage, holder, item, mask, state, frame };
}

test("a mask moved with its filtered object, by itself or by a parent, keeps their output", () => {
  const { holder, item, mask, frame } = masked();
  for (let i = 1; i <= 4; i++) {
    moveBy(item, 3, -2);
    moveBy(mask, 3, -2);
    assert.equal(frame(), true, `moved together by script, frame ${i}`);
  }

  // As a timeline places them, and by fractions of a pixel, once off whole pixels: moved onto a
  // fraction the object's rectangle grows a pixel, which makes it anew, mask or not.
  item.setMatrix(at(140.5, 90.5));
  mask.setMatrix(at(140.5, 90.5));
  frame();
  for (const [x, y] of [
    [141.25, 90.75],
    [139.75, 91.25],
  ]) {
    item.setMatrix(at(x, y));
    mask.setMatrix(at(x, y));
    assert.equal(frame(), true, `placed together at ${x}, ${y}`);
  }

  for (let i = 1; i <= 3; i++) {
    moveBy(holder, -5, 4);
    assert.equal(frame(), true, `moved by their parent, frame ${i}`);
  }
});

test("a mask a fraction of a pixel off its object keeps their output as the two move together", () => {
  // Remade only where the object's rectangle changes size, as with the mask on its origin: the
  // offset on the stage, the mask's place less the object's, rounds otherwise from frame to frame.
  const remakes = (offset: number) => {
    const r = masked();
    let remade = 0;
    for (let f = 0; f < 120; f++) {
      const x = twips(300.5 + Math.cos(f * 0.15) * 10);
      const y = twips(200.25 + Math.sin(f * 0.2) * 6);
      r.item.matrix = { ...r.item.matrix, tx: x, ty: y };
      r.item.invalidate(TRANSFORM, true);
      r.mask.matrix = { ...r.mask.matrix, tx: twips(x + offset), ty: twips(y - offset) };
      r.mask.invalidate(TRANSFORM, true);
      remade += r.frame() ? 0 : 1;
    }

    return remade;
  };

  const onOrigin = remakes(0);
  assert.ok(onOrigin < 40, `${onOrigin} remakes on the origin`);
  for (const offset of [0.35, 10.35, -7.05]) {
    assert.equal(remakes(offset), onOrigin, `${offset} px off`);
  }
});

test("a mask that may clip otherwise makes the filtered output anew", () => {
  const changes: [string, (r: ReturnType<typeof masked>) => void][] = [
    ["moved alone", (r) => moveBy(r.mask, 2, 0)],
    ["moved alone by a twentieth of a pixel", (r) => moveBy(r.mask, 0, 0.05)],
    [
      "moved by less than the object",
      (r) => {
        moveBy(r.item, 4, 4);
        moveBy(r.mask, 4, 3.95);
      },
    ],
    ["placed elsewhere by a timeline", (r) => r.mask.setMatrix(at(101, 100))],
    ["scaled", (r) => r.mask.setScaleX(1.5)],
    ["turned", (r) => r.mask.setRotation(10)],
    [
      "turned with the object",
      (r) => {
        r.item.setRotation(10);
        r.mask.setRotation(10);
      },
    ],
    ["redrawn", (r) => r.mask.invalidate(CONTENT)],
    [
      "given another colour",
      (r) => {
        r.mask.colorTransform = tint(1, 0);
        r.mask.invalidate(TRANSFORM);
      },
    ],
    [
      "given another alpha, as an alpha mask",
      (r) => {
        r.state.byAlpha = true;
        r.frame();
        r.frame();
        r.mask.colorTransform = tint(0.5);
        r.mask.invalidate(TRANSFORM);
      },
    ],
    [
      "hidden",
      (r) => {
        r.mask.visible = false;
        r.mask.invalidate(TRANSFORM);
      },
    ],
    ["cached as a bitmap", (r) => r.mask.setCachedAsBitmap(true)],
    ["turned to clip by its alpha", (r) => (r.state.byAlpha = true)],
    [
      "turned back to clip by its shape",
      (r) => {
        r.state.byAlpha = true;
        r.frame();
        r.frame();
        r.state.byAlpha = false;
      },
    ],
    ["cleared", (r) => r.item.setMask(null)],
    ["replaced", (r) => r.item.setMask(new ShapeObject(null))],
    [
      "set where there was none",
      (r) => {
        const mask = r.mask;
        r.item.setMask(null);
        r.frame();
        r.frame();
        r.item.setMask(mask);
      },
    ],
    [
      "moved with the object out of 3D",
      (r) => {
        r.mask.enter3D();
        r.frame();
        r.frame();
        moveBy(r.item, 1, 0);
        r.mask.setMatrix(at(101, 100));
      },
    ],
    [
      "moved with the object, its bitmap cache gone stale",
      (r) => {
        // A cache Flash drew for other filters than it has now: drawn again however it moves.
        r.mask.stale = new StaleCache(null as never, r.mask);
        r.mask.filters = [{ ...filterDefaults("blur") }];
        moveBy(r.item, 2, 0);
        moveBy(r.mask, 2, 0);
      },
    ],
  ];
  for (const [name, change] of changes) {
    const r = masked();
    change(r);
    assert.equal(r.frame(), false, name);
    assert.equal(r.frame(), true, `${name}, then kept`);
  }
});

test("a 9-sliced alpha mask scaled as its parent is unscaled makes the output anew", () => {
  // The same on the stage, but a 9-slice follows the mask's own scale: at 1 it is not sliced.
  const r = masked();
  const scaler = new Container();
  r.holder.addChildAt(scaler, 2);
  scaler.setMatrix({ a: 0.5, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
  r.holder.removeChild(r.mask);
  scaler.addChildAt(r.mask, 0);
  r.mask.setMatrix({ a: 2, b: 0, c: 0, d: 1, tx: 200, ty: 100 });
  r.mask.scale9Grid = { xMin: -5, yMin: -5, xMax: 5, yMax: 5 };
  r.mask.setCachedAsBitmap(true);
  r.item.setCachedAsBitmap(true);
  r.state.byAlpha = true;
  r.frame();
  assert.equal(r.frame(), true);

  const before = onStage(r.mask);
  scaler.setMatrix(at(0, 0));
  r.mask.setScaleX(1);
  r.mask.setMatrix({ ...r.mask.matrix, tx: 100 });
  assert.deepEqual(onStage(r.mask), before);
  assert.equal(r.frame(), false);
  assert.equal(r.frame(), true);

  // Placed whole by a timeline, as one tag does both.
  scaler.setMatrix({ a: 0.5, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
  r.mask.setMatrix({ a: 2, b: 0, c: 0, d: 1, tx: 200, ty: 100 });
  assert.deepEqual(onStage(r.mask), before);
  assert.equal(r.frame(), false);
});

test("a change in what a mask holds makes the filtered output anew, moved with the object or not", () => {
  const rig = () => {
    const r = masked();
    const mask = new Container();
    const part = new ShapeObject(null);
    mask.addChildAt(part, 0);
    mask.setMatrix(at(100, 100));
    r.holder.addChildAt(mask, 2);
    r.item.setMask(mask);
    assert.equal(r.frame(), false);
    assert.equal(r.frame(), true);
    return { ...r, mask, part };
  };

  const changes: [string, (r: ReturnType<typeof rig>) => void][] = [
    ["a part moved", (r) => moveBy(r.part, 1, 0)],
    ["a part placed by a timeline", (r) => r.part.setMatrix(at(0, 1))],
    ["a part redrawn", (r) => r.part.invalidate(CONTENT)],
    ["a part added", (r) => r.mask.addChildAt(new ShapeObject(null), 1)],
    ["a part removed", (r) => r.mask.removeChild(r.part)],
    [
      "a part given another alpha",
      (r) => {
        r.part.colorTransform = tint(0.5);
        r.part.invalidate(TRANSFORM);
      },
    ],
  ];
  for (const [name, change] of changes) {
    for (const together of [false, true]) {
      const r = rig();
      if (together) {
        moveBy(r.item, 2, 2);
        moveBy(r.mask, 2, 2);
      }

      change(r);
      const label = `${name}${together ? ", moved with the object" : ""}`;
      assert.equal(r.frame(), false, label);
      assert.equal(r.frame(), true, `${label}, then kept`);
    }
  }

  // The whole mask moved with the object, nothing in it changed: kept.
  const r = rig();
  moveBy(r.item, 2, 2);
  moveBy(r.mask, 2, 2);
  assert.equal(r.frame(), true);
});

test("AS3's x and y setters move a mask with its object, its scaleX does not", () => {
  const s = new Scripting(codegen);
  const natives = playerNatives(s);
  const setter = (name: string) => natives[`flash.display::DisplayObject#set:${name}`](s.rt);
  const r = masked();
  const item = { $display: r.item };
  const mask = { $display: r.mask };
  for (let i = 1; i <= 3; i++) {
    setter("x").call(item, 100 + 3 * i);
    setter("y").call(item, 100 - 2 * i);
    setter("x").call(mask, 100 + 3 * i);
    setter("y").call(mask, 100 - 2 * i);
    assert.equal(r.frame(), true, `moved together, frame ${i}`);
  }

  setter("x").call(mask, 120);
  assert.equal(r.frame(), false, "moved alone");
  r.frame();
  setter("scaleX").call(mask, 2);
  assert.equal(r.frame(), false, "scaled");
});

/** An AVM1 SWF of `frames` frames, square clips `a` and `m` on its root, and `source` on frame 1. */
async function avm1Movie(source: string, frames: Uint8Array[][] = []): Promise<Player> {
  const square = w.shape({
    id: 1,
    bounds: [0, 400, 0, 400],
    fills: [0xff0000],
    paths: [
      {
        fill1: 1,
        commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [400, 400] }, { line: [0, 400] }],
      },
    ],
  });
  const swf = w.swf({
    version: 8,
    width: 800,
    height: 600,
    frameCount: 1 + frames.length,
    tags: [
      square,
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "a", matrix: { tx: 2000, ty: 2000 } }),
      w.place({ depth: 2, character: 2, name: "m", matrix: { tx: 2000, ty: 2000 } }),
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      ...frames.flatMap((tags) => [...tags, w.showFrame()]),
      w.end(),
    ],
  });
  const errors: unknown[] = [];
  const avm1 = new Avm1(codegen, { print: () => {}, onUncaught: (error) => errors.push(error) });
  const player = new Player(swf, null, avm1);
  await player.start();
  assert.deepEqual(errors, []);
  return player;
}

test("AVM1's _x and _y move a mask with its clip, as setMask set it", async () => {
  const player = await avm1Movie(
    `a.setMask(m); onEnterFrame = function () { a._x += 3; a._y -= 2; m._x += 3; m._y -= 2; };`,
  );
  const item = player.root.depths.get(1) as DisplayObject;
  assert.equal(item.mask, player.root.depths.get(2));
  const { frame } = drawer(player.root, item);
  frame();
  frame();
  for (let i = 1; i <= 4; i++) {
    const x = item.matrix.tx;
    player.tick();
    assert.equal(item.matrix.tx, x + 3);
    assert.equal(frame(), true, `moved together, frame ${i}`);
  }
});

test("a timeline's place that moves a mask and changes its colour or ratio makes the output anew", () => {
  const morph = w.morphShape({
    id: 3,
    startBounds: [0, 400, 0, 400],
    endBounds: [0, 800, 0, 800],
    fills: [{ start: 0xff00ff00, end: 0xff00ff00 }],
    start: [
      {
        fill1: 1,
        commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [400, 400] }, { line: [0, 400] }],
      },
    ],
    end: [[{ move: [0, 0] }, { line: [800, 0] }, { line: [800, 800] }, { line: [0, 800] }]],
  });
  const both = (tx: number, mask: object) => [
    w.place({ depth: 1, move: true, matrix: { tx, ty: 2000 } }),
    w.place({ depth: 2, move: true, matrix: { tx, ty: 2000 }, ...mask }),
  ];
  const tags = [
    w.fileAttributes(false),
    w.shape({
      id: 1,
      bounds: [0, 400, 0, 400],
      fills: [0xff0000],
      paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [0, 400] }] }],
    }),
    morph,
    w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
    w.place({ depth: 1, character: 2, matrix: { tx: 2000, ty: 2000 } }),
    w.place({ depth: 2, character: 3, matrix: { tx: 2000, ty: 2000 }, ratio: 0 }),
    w.showFrame(),
    ...both(2060, {}),
    w.showFrame(),
    ...both(2120, { colorTransform: { mult: [128, 256, 256, 256] } }),
    w.showFrame(),
    ...both(2180, {}),
    w.showFrame(),
    ...both(2240, { ratio: 30000 }),
    w.showFrame(),
    ...both(2300, {}),
    w.showFrame(),
    w.end(),
  ];
  const player = new Player(w.swf({ width: 800, height: 600, frameRate: 24, frameCount: 6, tags }));
  const item = player.root.depths.get(1) as DisplayObject;
  const mask = player.root.depths.get(2) as DisplayObject;
  item.setMask(mask);
  const { frame } = drawer(player.root, item);
  frame();
  frame();
  const kept: boolean[] = [];
  for (let i = 0; i < 5; i++) {
    player.tick();
    kept.push(frame());
  }

  assert.deepEqual(
    [item.matrix.tx, mask.matrix.tx, (mask as ShapeObject).ratio],
    [115, 115, 30000],
  );
  // Moved; moved and coloured; moved; moved and blended further; moved.
  assert.deepEqual(kept, [true, false, true, false, true]);
});

test("a draw plans the filters an object has now, the stage's plan only where it is theirs", () => {
  const textures = new Textures();
  const layers = new FilterLayers(new Geometries(), textures, new Keeps(), new Paints(textures));
  const o = new Container();
  o.filters = [{ ...filterDefaults("glow"), blurX: 4, blurY: 4, quality: 1 }];
  const stage = layers.filterPlan(o, null, 1, false);
  assert.ok(stage);

  // A draw at the bitmap's pixels on a stage shown as it is has the stage's units, and its plan:
  // of the same records, or of ones set again with the same values.
  assert.equal(layers.filterPlan(o, 1, 4, true), stage);
  o.filters = [{ ...filterDefaults("glow"), blurX: 4, blurY: 4, quality: 1 }];
  assert.equal(layers.filterPlan(o, 1, 4, true), stage);

  // Filters set since the stage's last frame are the draw's to plan: a wider glow pads further.
  o.filters = [{ ...filterDefaults("glow"), blurX: 40, blurY: 40, quality: 3 }];
  const wide = planFilters(o.filters, 1);
  assert.ok(wide);
  const drawn = layers.filterPlan(o, 1, 4, true);
  assert.ok(drawn);
  assert.notEqual(drawn, stage);
  assert.equal(drawn.padding, wide.padding);
  assert.ok(drawn.padding > stage.padding);

  // The stage's plan is left as it was, for the stage's next frame to find the change itself.
  o.filters = [{ ...filterDefaults("glow"), blurX: 4, blurY: 4, quality: 1 }];
  assert.equal(layers.filterPlan(o, 1, 4, true), stage);

  // A matrix after the glow maps the glow's rect, which the stage grows otherwise than a draw:
  // the draw plans its own.
  o.filters = [
    { ...filterDefaults("glow"), blurX: 4, blurY: 4, quality: 1 },
    filterDefaults("colorMatrix"),
  ];
  const boxed = layers.filterPlan(o, null, 1, false);
  assert.ok(boxed?.differsInDraws);
  const boxedDraw = layers.filterPlan(o, 1, 4, true);
  assert.ok(boxedDraw?.drawing);
  assert.notEqual(boxedDraw, boxed);
});
