// A fill of many contours as what is kept of it is drawn (scene/grown-fills.ts): the points its
// rule fills, found from the contours alone, and no more tessellated than what was drawn into it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Tessellator } from "../../../../packages/native/dist/render/index.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import {
  CURVE,
  type Path,
  pointsOf,
  type ShapeLayer,
} from "../../../../packages/player/dist/display/shapes.js";
import type { FillTessellator } from "../../../../packages/player/dist/scene/fills.js";
import { LineCache } from "../../../../packages/player/dist/scene/lines.js";
import { Parts } from "../../../../packages/player/dist/scene/parts.js";
import { Geometries } from "../../../../packages/render/dist/index.js";
import { numbers } from "../display/random-drawing.ts";

const RED = { type: "solid" as const, color: 0xffff0000 };

/** `path`'s corners, its curves in chords fine enough for points off its edges. */
function corners(path: Path): number[] {
  const out: number[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < path.length; ) {
    const end = i + 1 + 2 * pointsOf(path[i]);
    if (path[i] === CURVE) {
      for (let k = 1; k < 32; k++) {
        const t = k / 32;
        const [p, q, r] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
        out.push(p * x + q * path[i + 1] + r * path[i + 3]);
        out.push(p * y + q * path[i + 2] + r * path[i + 4]);
      }
    }

    x = path[end - 2];
    y = path[end - 1];
    out.push(x, y);
    i = end;
  }

  return out;
}

/** How often `contours` wind about a point, or null within a tenth of a pixel of an edge. */
function winding(contours: number[][], px: number, py: number): number | null {
  let n = 0;
  for (const p of contours) {
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const dx = p[i] - p[j];
      const dy = p[i + 1] - p[j + 1];
      const along = ((px - p[j]) * dx + (py - p[j + 1]) * dy) / (dx * dx + dy * dy || 1);
      const at = Math.max(0, Math.min(1, along));
      if (Math.hypot(p[j] + at * dx - px, p[j + 1] + at * dy - py) < 0.1) {
        return null;
      }

      const cross = dx * (py - p[j + 1]) - dy * (px - p[j]);
      if (p[j + 1] <= py && p[i + 1] > py && cross > 0) {
        n++;
      } else if (p[j + 1] > py && p[i + 1] <= py && cross < 0) {
        n--;
      }
    }
  }

  return n;
}

/** A view's parts, and the contours its tessellator was given since last asked. */
function view() {
  const tessellator = new Tessellator();
  const { tessellate } = tessellator;
  let given = 0;
  const counting: FillTessellator = {
    layer: (fills, nonZero, borrowed) => {
      given += fills.reduce((n, contours) => n + contours.length, 0);
      return tessellate.layer(fills, nonZero, borrowed);
    },
    lines: tessellate.lines,
  };
  const geometries = new Geometries();
  const parts = new Parts(geometries, counting, new LineCache(geometries, counting));
  return {
    dispose: () => tessellator.dispose(),
    geometries,
    parts,
    given: () => {
      const n = given;
      given = 0;
      return n;
    },
    /** How many triangles of `layer`'s parts, as a mask or not, cover a point. */
    covering: (layer: ShapeLayer, masking: boolean) => {
      const made = parts.partsOf(layer, masking).map(({ handle }) => {
        const data = geometries.get(handle.id);
        assert.ok(data);
        return data;
      });
      return (x: number, y: number) => {
        let n = 0;
        for (const { positions: v, indices } of made) {
          for (let k = 0; k < indices.length; k += 3) {
            const [a, b, c] = [indices[k] * 2, indices[k + 1] * 2, indices[k + 2] * 2];
            const side = (p: number, q: number) =>
              (v[q] - v[p]) * (y - v[p + 1]) - (v[q + 1] - v[p + 1]) * (x - v[p]);
            const [s, t, u] = [side(a, b), side(b, c), side(c, a)];
            n += (s > 0 && t > 0 && u > 0) || (s < 0 && t < 0 && u < 0) ? 1 : 0;
          }
        }

        return n;
      };
    },
  };
}

/**
 * A contour of a random kind: a circle or a rectangle, either way round, one that crosses itself,
 * or one with loops, turning one way all round and winding the other way about its middle.
 */
function randomContour(d: Drawing, random: () => number, across: number): void {
  const x = random() * across;
  const y = random() * across;
  const size = 3 + random() * 12;
  switch (Math.floor(random() * 5)) {
    case 0:
      d.drawRoundRect(x, y, size, size, size, size);
      break;
    case 1:
      d.drawRect(x, y, size, size);
      break;
    case 2:
      d.drawRect(x + size, y, -size, size);
      break;
    case 3:
      d.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        d.lineTo(x + random() * size, y + random() * size);
      }

      break;
    default: {
      const way = random() < 0.5 ? 1 : -1;
      for (let k = 0; k <= 24; k++) {
        const angle = (k * Math.PI) / 12;
        const px = x + 1.5 * size * Math.cos(angle) + size * Math.cos(2 * angle);
        const py = y + way * (size * Math.sin(2 * angle) - 1.5 * size * Math.sin(angle));
        if (k === 0) {
          d.moveTo(px, py);
        } else {
          d.lineTo(px, py);
        }
      }
    }
  }
}

test("a fill drawn into from frame to frame covers what its rule fills, once on the stage", () => {
  const { dispose, geometries, parts, covering } = view();
  try {
    for (let seed = 1; seed <= 12; seed++) {
      const random = numbers(seed);
      const masking = seed % 2 === 0;
      // From contours well apart to many over each other.
      const across = 60 + 40 * (seed % 6);
      const d = new Drawing();
      if (seed % 3 === 0) {
        d.beginFill(RED);
        d.drawRect(0, 0, 10, 10);
      }

      d.beginFill(RED);
      for (let frame = 0; frame < 60; frame++) {
        // On from the last contour as it stood drawn, and then only that at times.
        const on = frame > 0 && random() < 0.1;
        if (on) {
          d.lineTo(random() * across, random() * across);
        }

        for (let k = frame === 0 ? 20 : random() * (on ? 1 : 4); k >= 1; k--) {
          randomContour(d, random, across);
        }

        const [layer] = d.layers;
        const covers = covering(layer, masking);
        geometries.endFrame();
        parts.endFrame();
        if (!on && frame % 10 !== 9) {
          continue;
        }

        const fills = layer.fills.map((fill) => fill.contours.map(corners));
        for (let k = 0; k < 40; k++) {
          const x = random() * across;
          const y = random() * across;
          const around = fills.map((contours) => winding(contours, x, y));
          if (around.includes(null)) {
            continue;
          }

          const where = `seed ${seed}, frame ${frame}, ${x} ${y}`;
          if (masking) {
            assert.equal(
              covers(x, y) > 0,
              around.some((n) => n !== 0),
              where,
            );
          } else {
            assert.equal(covers(x, y), around.filter((n) => (n as number) % 2 !== 0).length, where);
          }
        }
      }
    }
  } finally {
    dispose();
  }
});

test("a contour more in a fill of many tessellates a few of them, whether it touches others or not", () => {
  const { dispose, parts, given } = view();
  try {
    for (const masking of [false, true]) {
      const d = new Drawing();
      d.beginFill(RED);
      for (let i = 0; i < 1000; i++) {
        d.drawRoundRect((i % 40) * 20, Math.floor(i / 40) * 20, 16, 16, 16, 16);
      }

      parts.partsOf(d.layers[0], masking);
      d.drawRect(900, 0, 10, 10);
      const first = parts.partsOf(d.layers[0], masking).map((part) => part.handle);
      // Kept apart once it grew, and then no more than those drawn with it.
      given();
      d.drawRect(920, 0, 10, 10);
      const next = parts.partsOf(d.layers[0], masking).map((part) => part.handle);
      assert.ok(given() <= 32);
      assert.equal(next.filter((handle) => !first.includes(handle)).length, 1);

      // Over four circles, in two layers on the stage; a mask's wind its way, and cancel nothing.
      d.drawRect(10, 10, 20, 20);
      parts.partsOf(d.layers[0], masking);
      assert.ok(given() <= 3 * 32);
      // The last contour drawn on is not known by its length alone: all of it again, once.
      d.lineTo(5, 5);
      parts.partsOf(d.layers[0], masking);
      assert.ok(given() >= 1003);
    }
  } finally {
    dispose();
  }
});

test("as a mask, circles brushed over each other in one fill are tessellated one by one", () => {
  const tessellator = new Tessellator();
  const { tessellate } = tessellator;
  const most: number[] = [];
  const geometries = new Geometries();
  const looking: FillTessellator = {
    layer: (fills, nonZero, borrowed) => {
      most.push(Math.max(...fills.map((contours) => contours.length)));
      return tessellate.layer(fills, nonZero, borrowed);
    },
    lines: tessellate.lines,
  };
  const parts = new Parts(geometries, looking, new LineCache(geometries, looking));
  try {
    const d = new Drawing();
    d.beginFill(RED);
    for (let i = 0; i < 500; i++) {
      d.drawRoundRect(50 + 20 * Math.sin(i), 50 + 20 * Math.cos(i * 1.3), 30, 30, 30, 30);
    }

    parts.partsOf(d.layers[0], true);
    assert.deepEqual(most, [1]);
    // One wound the other way cancels with those it is over, which are filled with it.
    d.drawRect(70, 50, -10, 10);
    parts.partsOf(d.layers[0], true);
    assert.ok(Math.max(...most) > 1);
  } finally {
    tessellator.dispose();
  }
});
