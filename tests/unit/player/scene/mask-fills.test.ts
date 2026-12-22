// What a drawing covers as a mask (scene/mask-fills.ts): its fills as one,
// non-zero, with the lines drawPath and drawTriangles draw. adl's pictures
// are the player's mask-windings case.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Tessellator } from "@swf2es/native/render";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";
import { resolveFills } from "../../../../packages/player/dist/scene/fills.js";
import { maskLayers } from "../../../../packages/player/dist/scene/mask-fills.js";

const red = { type: "solid" as const, color: 0xffff0000 };
const line = (width: number) => ({
  width: width * 20,
  color: 0xff000000,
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
const tess = new Tessellator();

/** A square's corners round from (`x`, `y`), clockwise on the screen or not. */
function square(x: number, y: number, size: number, clockwise: boolean): number[] {
  const [r, b] = [x + size, y + size];
  return clockwise ? [x, y, r, y, r, b, x, b, x, y] : [x, y, x, b, r, b, r, y, x, y];
}

function box(d: Drawing, x: number, y: number, size: number, clockwise: boolean): void {
  const c = square(x, y, size, clockwise);
  d.moveTo(c[0], c[1]);
  for (let i = 2; i < c.length; i += 2) {
    d.lineTo(c[i], c[i + 1]);
  }
}

const masked = (d: Drawing, a = 1, b = 0, c = 0, e = 1) =>
  maskLayers(d.layers, d.version, a, b, c, e, 1);

/** Whether the triangles a mask draws of `layers` cover the point. */
function covers(layers: ShapeLayer[], x: number, y: number): boolean {
  return layers.some((layer) =>
    resolveFills(layer, true, tess.tessellate).some((g) => {
      if (!g) {
        return false;
      }

      const { vertices, indices, indexOffset = 0 } = g;
      for (let i = 0; i < indices.length; i += 3) {
        const p = [0, 1, 2].map((k) => (indices[i + k] - indexOffset) * 2);
        const sides = [0, 1, 2].map((k) => {
          const [from, to] = [p[k], p[(k + 1) % 3]];
          const [dx, dy] = [vertices[to] - vertices[from], vertices[to + 1] - vertices[from + 1]];
          return dx * (y - vertices[from + 1]) - dy * (x - vertices[from]);
        });
        if (sides.every((s) => s > 0) || sides.every((s) => s < 0)) {
          return true;
        }
      }

      return false;
    }),
  );
}

test("a mask's fills wound opposite ways cancel where they overlap, across layers too", () => {
  for (const [clockwise, lined] of [
    [true, false],
    [false, false],
    [false, true],
  ]) {
    const d = new Drawing();
    d.beginFill(red);
    box(d, 0, 0, 30, true);
    d.endFill();
    if (lined) {
      d.lineStyle(line(2));
      d.moveTo(0, 0);
      d.lineTo(50, 0);
      d.lineStyle(null);
    }

    d.beginFill(red);
    box(d, 10, 10, 30, clockwise);
    d.endFill();
    const layers = masked(d);
    assert.equal(covers(layers, 5.1, 5), true);
    assert.equal(covers(layers, 35.1, 35), true);
    assert.equal(covers(layers, 20.1, 20), clockwise);
    // lineTo's line is left out.
    assert.equal(covers(layers, 45.1, 0.5), false);
  }

  // One fill alone is drawn as it is, its layer the one the stage's parts are kept by.
  const one = new Drawing();
  one.lineStyle(line(4));
  one.beginFill(red);
  box(one, 0, 0, 30, true);
  assert.equal(masked(one), one.layers);
});

test("drawPath's and drawTriangles' lines count, wound counter-clockwise on the screen", () => {
  const drawn = (clockwise: boolean) => {
    const d = new Drawing();
    d.lineStyle(line(4));
    d.beginFill(red);
    d.drawPath([1, 2, 2, 2, 2], square(0, 0, 30, clockwise), "evenOdd");
    return d;
  };
  // Outside the fill, over its edge, and in its middle.
  const at = (layers: ShapeLayer[]) => [-1, 1, 15].map((x) => covers(layers, x + 0.01, 15.03));
  assert.deepEqual(at(masked(drawn(true))), [true, false, true]);
  assert.deepEqual(at(masked(drawn(false))), [true, true, true]);
  // Mirrored, the fill turns the other way on the screen and the line does not.
  assert.deepEqual(at(masked(drawn(true), -1)), [true, true, true]);
  assert.deepEqual(at(masked(drawn(false), -1)), [true, false, true]);

  const triangles = new Drawing();
  triangles.lineStyle(line(4));
  triangles.drawTriangles([0, 0, 30, 0, 30, 30], null, null, 0);
  assert.equal(covers(masked(triangles), 15.03, 0.51), true);
  assert.equal(covers(masked(triangles), 25.03, 10.51), false);
});

test("a line in a mask is as wide as the transform makes it, a pixel at least", () => {
  const d = new Drawing();
  d.lineStyle({ ...line(4), noHScale: true, noVScale: true });
  d.drawPath([1, 2], [0, 0, 30, 0], "evenOdd");
  assert.equal(covers(masked(d), 15.03, 1.5), true);
  assert.equal(covers(masked(d, 4, 0, 0, 4), 15.03, 1.5), false);
  assert.equal(covers(masked(d, 4, 0, 0, 4), 15.03, 0.4), true);

  const hair = new Drawing();
  hair.lineStyle(line(0));
  hair.drawPath([1, 2], [0, 0, 30, 0], "evenOdd");
  assert.equal(covers(masked(hair, 0.1, 0, 0, 0.1), 15.03, 4.5), true);
  assert.equal(covers(masked(hair, 0.1, 0, 0, 0.1), 15.03, 5.5), false);
});

test("a mask's layers stay the same until its drawing changes, or its lines' transform", () => {
  const d = new Drawing();
  d.beginFill(red);
  box(d, 0, 0, 30, true);
  d.beginFill(red);
  box(d, 10, 10, 30, true);
  const layers = masked(d);
  assert.equal(masked(d, 2, 0, 0, 2), layers);
  d.lineTo(5, 5);
  assert.notEqual(masked(d), layers);

  const lined = new Drawing();
  lined.lineStyle(line(4));
  lined.drawPath([1, 2], [0, 0, 30, 0], "evenOdd");
  const through = masked(lined, 2, 0, 0, 2);
  assert.equal(masked(lined, 2, 0, 0, 2), through);
  assert.notEqual(masked(lined, 2, 0, 0, 3), through);
});

test("a line around a turned fill leaves its hole on every side", () => {
  // Taken back through the turn, its outline fell on the fill's lines but for the last bits, where
  // libtess2 filled two of the four sides.
  const d = new Drawing();
  d.lineStyle(line(6));
  d.beginFill(red);
  d.drawPath([1, 2, 2, 2, 2], square(-12, -12, 24, true), "evenOdd");
  for (let degrees = 0; degrees < 360; degrees += 7) {
    const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const layers = masked(d, cos, sin, -sin, cos);
    const sides = [
      [0.1, -10.5],
      [10.5, 0.1],
      [0.1, 10.5],
      [-10.5, 0.1],
    ].map(([x, y]) => covers(layers, x, y));
    assert.deepEqual(sides, [false, false, false, false], `${degrees} degrees`);
  }
});
