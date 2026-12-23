// BitmapData.draw's area (bitmap/draw.ts): the part of the bitmap the renderer is asked to draw
// a display object over, which is as far as the object and its filters reach.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import { Container, type DisplayObject } from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import type { Drawer } from "../../../../packages/player/dist/hosts.js";
import { filtersPadding, planFilters } from "../../../../packages/player/dist/scene/filters.js";

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** A sprite drawing a square of 20 from (x, y). */
function square(x: number, y: number): Container {
  const s = new Container();
  s.drawing = new Drawing();
  s.drawing.beginFill({ type: "solid", color: 0xff00aa00 });
  s.drawing.drawRect(x, y, 20, 20);
  s.drawing.endFill();
  return s;
}

/** The area `d` is drawn over in a bitmap of 200 by 200: x, y, width and height. */
function areaOf(d: DisplayObject): number[] {
  let area: number[] = [];
  const drawer: Drawer = {
    snapshot: () => {
      throw new Error("a plain draw is not read back");
    },
    drawInto: (_store, _o, _m, x, y, width, height) => {
      area = [x, y, width, height];
      return true;
    },
  };
  drawDisplayObject(
    drawer,
    new BitmapStore(200, 200, true, 0),
    d,
    IDENTITY,
    null,
    "normal",
    null,
    4,
  );
  return area;
}

test("an object is drawn over its bounds and a pixel more each way", () => {
  assert.deepEqual(areaOf(square(80, 90)), [79, 89, 22, 22]);
});

test("a filtered object is drawn as far as its filters pad it, in the bitmap's pixels", () => {
  const glow = { ...filterDefaults("glow"), blurX: 8, blurY: 8, quality: 2 };
  const pad = filtersPadding([glow], 1);
  assert.equal(pad, planFilters([glow], 1)?.padding);
  assert.equal(pad, 9);
  const s = square(80, 90);
  s.filters = [glow];
  assert.deepEqual(areaOf(s), [79 - pad, 89 - pad, 22 + 2 * pad, 22 + 2 * pad]);
});

test("filters in filtered objects reach past one another, the furthest of an object's children", () => {
  const glow = { ...filterDefaults("glow"), blurX: 8, blurY: 8, quality: 2 };
  const blur = { ...filterDefaults("blur"), blurX: 4, blurY: 4 };
  const far = filtersPadding([glow], 1);
  const near = filtersPadding([blur], 1);
  assert.ok(far > near && near > 0);
  const holder = new Container();
  const a = square(80, 90);
  a.filters = [blur];
  const b = square(80, 90);
  b.filters = [glow];
  holder.addChildAt(a, 0);
  holder.addChildAt(b, 1);
  assert.deepEqual(areaOf(holder), [79 - far, 89 - far, 22 + 2 * far, 22 + 2 * far]);
  holder.filters = [blur];
  const both = far + near;
  assert.deepEqual(areaOf(holder), [79 - both, 89 - both, 22 + 2 * both, 22 + 2 * both]);
});

test("a filter that draws nothing reaches nowhere, and a far one stops at the bitmap", () => {
  const s = square(80, 90);
  // A displacement with no map leaves the object be.
  s.filters = [filterDefaults("displacementMap")];
  assert.deepEqual(areaOf(s), [79, 89, 22, 22]);
  s.filters = [{ ...filterDefaults("dropShadow"), distance: 1e9 }];
  assert.deepEqual(areaOf(s), [0, 0, 200, 200]);
});

test("a draw in a blend mode is the drawer's where it takes it, erase and alpha unsmoothed", () => {
  const drawn: unknown[][] = [];
  let snapshots = 0;
  let takes = true;
  const drawer: Drawer = {
    snapshot: (_o, _m, width, height, samples) => {
      snapshots++;
      drawn.push(["snapshot", samples]);
      return new Uint32Array(width * height).fill(0xff00aa00);
    },
    drawInto: () => {
      throw new Error("not a plain draw");
    },
    drawBlended: (_store, _o, _m, x, y, width, height, samples, ct, blend) => {
      drawn.push([x, y, width, height, samples, ct?.aMul ?? null, blend]);
      return takes;
    },
  };
  const draw = (blend: string, aMul = 1, by = drawer) => {
    const store = new BitmapStore(200, 200, true, 0xff102030);
    const ct = { rMul: 1, gMul: 1, bMul: 1, aMul, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
    drawDisplayObject(by, store, square(80, 90), IDENTITY, ct, blend, null, 4);
    return store.version;
  };

  assert.equal(draw("add"), 0);
  assert.equal(draw("erase", 0.5), 0);
  assert.deepEqual(drawn, [
    [79, 89, 22, 22, 4, null, "add"],
    [79, 89, 22, 22, 1, 0.5, "erase"],
  ]);
  assert.equal(snapshots, 0);

  // Refused, or by a drawer that has none of it, it is a snapshot composited.
  takes = false;
  drawn.length = 0;
  assert.equal(draw("alpha"), 1);
  assert.deepEqual(drawn, [
    [79, 89, 22, 22, 1, null, "alpha"],
    ["snapshot", 1],
  ]);
  assert.equal(draw("add", 1, { snapshot: drawer.snapshot, drawInto: drawer.drawInto }), 1);
  assert.equal(snapshots, 2);
});
