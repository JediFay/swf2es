// What a drawing covers as a mask (scene/mask-fills.ts): its fills as one,
// non-zero, with the lines drawPath and drawTriangles draw, however few of
// them are filled together. adl's pictures are the player's mask-windings
// case.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Tessellator } from "@swf2es/native/render";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import {
  LINE,
  type Path,
  type ShapeLayer,
} from "../../../../packages/player/dist/display/shapes.js";
import { resolveFills } from "../../../../packages/player/dist/scene/fills.js";
import { KeptParts } from "../../../../packages/player/dist/scene/kept-parts.js";
import { LineCache } from "../../../../packages/player/dist/scene/lines.js";
import { maskLayers } from "../../../../packages/player/dist/scene/mask-fills.js";
import { Parts } from "../../../../packages/player/dist/scene/parts.js";
import { Geometries } from "../../../../packages/render/dist/index.js";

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

/** A fill of a circle, which drawRoundRect draws clockwise. */
function circle(d: Drawing, x: number, y: number, radius: number): void {
  d.beginFill(red);
  d.drawRoundRect(x - radius, y - radius, 2 * radius, 2 * radius, 2 * radius, 2 * radius);
  d.endFill();
}

/** A fill of a square, wound either way. */
function filled(d: Drawing, x: number, y: number, size: number, clockwise: boolean): void {
  d.beginFill(red);
  box(d, x, y, size, clockwise);
  d.endFill();
}

/** Numbers from 0 up to 1, the same every time. */
function numbers(): () => number {
  let seed = 7;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

const masked = (d: Drawing, a = 1, b = 0, c = 0, e = 1) =>
  maskLayers(d.layers, d.version, a, b, c, e, 1);

/** How many contours that hold something each fill of each layer has. */
const shape = (layers: ShapeLayer[]) =>
  layers.map((layer) => layer.fills.map((f) => f.contours.filter((c) => c.length > 3).length));

/** How often `contours`, their curves as 8 lines each, go round the point. */
function winding(contours: Path[], x: number, y: number): number {
  let sum = 0;
  for (const path of contours) {
    let [px, py] = [path[1], path[2]];
    const to = (qx: number, qy: number) => {
      const side = (qx - px) * (y - py) - (qy - py) * (x - px);
      sum += py <= y && qy > y && side > 0 ? 1 : py > y && qy <= y && side < 0 ? -1 : 0;
      [px, py] = [qx, qy];
    };
    for (let i = 3; i < path.length; ) {
      if (path[i] === LINE) {
        to(path[i + 1], path[i + 2]);
        i += 3;
        continue;
      }

      const [, cx, cy, ex, ey] = path.slice(i, i + 5);
      const [sx, sy] = [px, py];
      for (let k = 1; k <= 8; k++) {
        const [t, u] = [k / 8, 1 - k / 8];
        to(u * u * sx + 2 * u * t * cx + t * t * ex, u * u * sy + 2 * u * t * cy + t * t * ey);
      }

      i += 5;
    }

    to(path[1], path[2]);
  }

  return sum;
}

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

test("only fills that may cancel are filled together, the others left in their layers", () => {
  // Wound one way, however they overlap: the drawing's own layers, each with its own version.
  const same = new Drawing();
  for (let i = 0; i < 300; i++) {
    circle(same, 100 + (i % 20) * 5, 100 + i, 20);
  }

  assert.equal(same.layers.length, 2);
  assert.equal(masked(same), same.layers);
  assert.equal(masked(same, -1), same.layers);

  // Of those wound both ways, two that overlap; a side they share is no overlap.
  const d = new Drawing();
  filled(d, 0, 0, 30, true);
  filled(d, 100, 0, 30, true);
  filled(d, 130, 0, 30, false);
  filled(d, 10, 10, 30, false);
  const layers = masked(d);
  assert.deepEqual(shape(layers), [[1, 1], [2]]);
  assert.equal(layers[0].fills[0].contours, d.layers[0].fills[1].contours);

  // One that joins two groups makes them one, without what is wound as it is and touches no other.
  filled(d, 200, 0, 30, true);
  filled(d, 210, 10, 30, false);
  assert.equal(masked(d).length, 3);
  filled(d, 20, 20, 200, false);
  assert.deepEqual(shape(masked(d)), [[1], [6]]);
});

test("a mask covers what the winding of all its fills does, of whatever they are", () => {
  const random = numbers();
  for (let run = 0; run < 60; run++) {
    const d = new Drawing();
    const count = 2 + Math.floor(random() * 14);
    for (let i = 0; i < count; i++) {
      const [x, y] = [Math.floor(random() * 100), Math.floor(random() * 100)];
      const size = 5 + Math.floor(random() * 50);
      switch (Math.floor(random() * 5)) {
        case 0:
          circle(d, x, y, size / 2);
          break;
        case 1:
          filled(d, x, y, size, random() < 0.5);
          break;
        case 2:
          // A ring, its hole wound the other way.
          d.beginFill(red);
          box(d, x, y, size, true);
          box(d, x + 2, y + 2, size - 4, false);
          d.endFill();
          break;
        case 3: {
          // Loops at three corners, wound one way, about a middle it winds the other way.
          const way = random() < 0.5 ? 1 : -1;
          const [r, s] = [size / 3, size / 5];
          d.beginFill(red);
          d.moveTo(x + r + s, y);
          for (let k = 1; k <= 24; k++) {
            const angle = (k * Math.PI) / 12;
            d.lineTo(
              x + r * Math.cos(angle) + s * Math.cos(2 * angle),
              y + way * (s * Math.sin(2 * angle) - r * Math.sin(angle)),
            );
          }

          d.endFill();
          break;
        }
        default: {
          // Any four points, which may cross themselves.
          d.beginFill(red);
          d.moveTo(x, y);
          for (let k = 0; k < 3; k++) {
            d.lineTo(x + Math.floor(random() * size), y + Math.floor(random() * size));
          }

          d.lineTo(x, y);
          d.endFill();
        }
      }
    }

    const all = d.layers.flatMap((layer) => layer.fills.flatMap((fill) => fill.contours));
    const fills = masked(d).flatMap((layer) => layer.fills);
    for (let i = 0; i < 400; i++) {
      const [x, y] = [random() * 150, random() * 150];
      const covered = fills.some((fill) => winding(fill.contours, x, y) !== 0);
      assert.equal(covered, winding(all, x, y) !== 0, `run ${run} at ${x}, ${y}`);
    }
  }
});

test("a mask grown by a fill tessellates that one's layer again, not the thousands before", () => {
  const tessellator = new Tessellator();
  const geometries = new Geometries();
  let tessellated = 0;
  const counting = {
    layer: (...args: Parameters<typeof tessellator.tessellate.layer>) => {
      tessellated += args[0].length;
      return tessellator.tessellate.layer(...args);
    },
    lines: tessellator.tessellate.lines,
  };
  const never = new KeptParts({ slowMs: Number.POSITIVE_INFINITY });
  const parts = new Parts(geometries, counting, new LineCache(geometries, counting), never);
  // As the mask's walk draws it (scene/masks.ts).
  const drawn = (d: Drawing) => {
    tessellated = 0;
    for (const layer of masked(d)) {
      parts.partsOf(layer, true);
    }

    return tessellated;
  };

  const random = numbers();
  const d = new Drawing();
  for (let i = 0; i < 2000; i++) {
    circle(d, random() * 600, random() * 400, 20);
  }

  assert.equal(drawn(d), 2000);
  assert.equal(drawn(d), 0);
  circle(d, 300, 200, 20);
  assert.equal(drawn(d), 2001 % 256);

  // And among those far away, one that cancels some of them makes one fill of these alone.
  const mixed = new Drawing();
  for (let i = 0; i < 1000; i++) {
    filled(mixed, (i % 40) * 30, Math.floor(i / 40) * 30, 20, true);
  }

  assert.equal(drawn(mixed), 1000);
  filled(mixed, 0, 0, 40, false);
  // The first layer without the four it covers, the last, and those five as one.
  assert.equal(drawn(mixed), 252 + 1 + (1000 - 3 * 256) - 1 + 1);
  filled(mixed, 5000, 0, 40, false);
  assert.equal(drawn(mixed), 1000 - 3 * 256 + 1);
});

test("past what is quick to fill together, each of a mask's fills covers on its own", () => {
  const d = new Drawing();
  filled(d, 1000, 0, 30, true);
  filled(d, 1010, 10, 30, false);
  for (let i = 0; i < 400; i++) {
    filled(d, i % 20, Math.floor(i / 20), 100, i % 2 === 0);
  }

  // The two apart from the others still cancel.
  const layers = masked(d);
  assert.equal(covers(layers, 1020.1, 20), false);
  assert.equal(covers(layers, 50.1, 50), true);
  assert.deepEqual(
    layers.map((layer) => layer.fills.length),
    [254, 146, 1],
  );
});
