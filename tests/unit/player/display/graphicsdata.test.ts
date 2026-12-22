// readGraphicsData's reading of a drawing on its own: a line's outline with
// adl's numbers (the player's read-graphics-data case has the rest), and its
// strokes with Flash Player 32's (playerglobal/flash/display/Graphics.test.ts
// has the rest).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import {
  type GraphicsDatum,
  graphicsData,
  storedColor,
} from "../../../../packages/player/dist/display/graphicsdata.js";

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function read(d: Drawing, air = false, m = IDENTITY): GraphicsDatum[] {
  const out: GraphicsDatum[] = [];
  graphicsData(d.layers, m, new WeakSet(), air, out);
  return out;
}

const line = (width: number) => ({
  width,
  color: 0xff808080,
  startCap: 0,
  endCap: 0,
  join: 0,
  miterLimit: 3,
  noHScale: false,
  noVScale: false,
  pixelHinting: false,
  noClose: false,
  fill: null,
});

test("a colour comes back through Flash's premultiplied store", () => {
  assert.deepEqual(storedColor(0xff123456), { color: 0x123456, alpha: 1 });
  assert.deepEqual(storedColor(0x3f123456), { color: 0x103555, alpha: 63 / 255 });
  assert.deepEqual(storedColor(0x19123456), { color: 0x0a3352, alpha: 25 / 255 });
  assert.deepEqual(storedColor(0x00ffffff), { color: 0, alpha: 0 });
});

test("a fill reads back as its fill, a path in twips and an end, its open contour closed", () => {
  const d = new Drawing();
  d.beginFill({ type: "solid", color: 0xffff0000 });
  d.moveTo(1.33, 2.66);
  d.lineTo(10, 2.66);
  d.lineTo(10, 10);
  assert.deepEqual(read(d), [
    { type: "solid", color: 0xff0000, alpha: 1 },
    {
      type: "path",
      winding: "evenOdd",
      commands: [1, 2, 2, 2],
      data: [1.35, 2.65, 10, 2.65, 10, 10, 1.35, 2.65],
    },
    { type: "end" },
  ]);
});

test("a cubic comes back as quadratics, more of them the further it strays from one", () => {
  const pieces = (size: number) => {
    const d = new Drawing();
    d.beginFill({ type: "solid", color: 0xff000000 });
    d.cubicCurveTo(size / 4, size, (size * 3) / 4, -size / 2, size, 0);
    const path = read(d)[1];
    return path.type === "path" ? path.commands.filter((c) => c === 3).length : 0;
  };

  // adl's counts for these sizes.
  assert.deepEqual([1, 4, 6, 50, 400].map(pieces), [2, 2, 4, 8, 16]);
});

test("in AIR a line reads back as the outline of its stroke, a nonZero fill of its colour", () => {
  const d = new Drawing();
  d.lineStyle(line(200));
  d.moveTo(0, 0);
  d.lineTo(100, 0);
  const [fill, path] = read(d, true);
  assert.deepEqual(fill, { type: "solid", color: 0x808080, alpha: 1 });
  assert.deepEqual(path, {
    type: "path",
    winding: "nonZero",
    commands: [1, 2, 3, 3, 3, 3, 2, 3, 3, 3, 3],
    data: [
      100, -5, 0, -5, -2.05, -5, -3.55, -3.55, -5, -2.05, -5, 0, -5, 2.05, -3.55, 3.5, -2.05, 5, 0,
      5, 100, 5, 102.05, 5, 103.5, 3.5, 105, 2.05, 105, 0, 105, -2.05, 103.5, -3.55, 102.05, -5,
      100, -5,
    ],
  });

  // A hairline is a sliver a twip across.
  const h = new Drawing();
  h.lineStyle(line(0));
  h.moveTo(10, 10);
  h.lineTo(13, 50);
  assert.deepEqual(read(h, true)[1], {
    type: "path",
    winding: "nonZero",
    commands: [1, 2, 2, 2, 2],
    data: [13.05, 50, 10.05, 10, 10, 10, 13, 50, 13.05, 50],
  });

  // Seen through a scale, as wide as its scale mode makes it.
  const across = (noHScale: boolean, noVScale: boolean) => {
    const s = new Drawing();
    s.lineStyle({ ...line(400), startCap: 1, endCap: 1, noHScale, noVScale });
    s.lineTo(100, 0);
    const [, outline] = read(s, true, { ...IDENTITY, a: 2 });
    return outline.type === "path" ? outline.data : [];
  };
  const sides = (h: number) => [200, -h, 0, -h, 0, h, 200, h, 200, -h];
  assert.deepEqual(across(false, false), sides(15.8));
  assert.deepEqual(across(false, true), sides(20));
  assert.deepEqual(across(true, false), sides(10));
  assert.deepEqual(across(true, true), sides(2));
});

test("in Flash Player a line reads back as a stroke, its path and the stroke's end", () => {
  const d = new Drawing();
  d.lineStyle({ ...line(70), startCap: 2, join: 2, noHScale: true, noVScale: true });
  d.moveTo(0, 0);
  d.lineTo(100, 0);
  d.curveTo(110, 0, 110, 10);
  assert.deepEqual(read(d), [
    { type: "stroke", width: 4, fill: { type: "solid", color: 0x808080, alpha: 1 } },
    {
      type: "path",
      winding: "nonZero",
      commands: [1, 2, 3],
      data: [0, 0, 100, 0, 110, 0, 110, 10],
    },
    { type: "stroke", width: Number.NaN, fill: null },
  ]);

  // Its width whole pixels, a hairline a fifth of one, and through a scale as that widens it.
  const width = (twips: number, m = IDENTITY) => {
    const l = new Drawing();
    l.lineStyle(line(twips));
    l.lineTo(100, 0);
    const [stroke] = read(l, false, m);
    return stroke.type === "stroke" ? stroke.width : null;
  };
  assert.deepEqual(
    [0, 10, 15, 30, 50, 5100].map((w) => width(w)),
    [0.2, 0.2, 1, 2, 2, 255],
  );
  assert.equal(width(40, { ...IDENTITY, a: 3, d: 3 }), 6);
  assert.equal(width(60, { ...IDENTITY, a: 2 }), 4.75);

  // A first loop goes from its second point round to it again, whatever comes after.
  const l = new Drawing();
  l.lineStyle(line(20));
  l.drawRect(0, 0, 9, 9);
  l.moveTo(0, 0);
  l.lineTo(-5, 0);
  assert.deepEqual(read(l)[1], {
    type: "path",
    winding: "nonZero",
    commands: [1, 2, 2, 2, 2],
    data: [9, 0, 9, 9, 0, 9, 0, 0, 9, 0],
  });
});
