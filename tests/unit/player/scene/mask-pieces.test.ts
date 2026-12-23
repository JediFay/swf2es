// Which way a mask's pieces wind (scene/mask-pieces.ts), as far as one look tells.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import {
  CUBIC,
  CURVE,
  LINE,
  MOVE,
  type Path,
} from "../../../../packages/player/dist/display/shapes.js";
import {
  CLOCKWISE,
  COUNTER,
  overlap,
  pieceOf,
  UNSURE,
} from "../../../../packages/player/dist/scene/mask-pieces.js";

const red = { type: "solid" as const, color: 0xffff0000 };

/** The piece of what `draw` fills. */
function drawn(draw: (d: Drawing) => void) {
  const d = new Drawing();
  d.beginFill(red);
  draw(d);
  return pieceOf(d.layers[0].fills[0].contours);
}

const polygon = (...points: number[]): Path => {
  const path = [MOVE, points[0], points[1]];
  for (let i = 2; i < points.length; i += 2) {
    path.push(LINE, points[i], points[i + 1]);
  }

  return path;
};

test("what Graphics draws in one call winds one way, at any place and size", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 500; i++) {
    const [x, y] = [random() * 4000 - 2000, random() * 4000 - 2000];
    const [w, h] = [0.5 + random() * 800, 0.5 + random() * 800];
    const round = random() * 100;
    const senses = [
      drawn((d) => d.drawRect(x, y, w, h)),
      drawn((d) => d.drawRoundRect(x, y, w, w, w, w)),
      drawn((d) => d.drawRoundRect(x, y, w, h, w, h)),
      drawn((d) => d.drawRoundRect(x, y, w, h, round, round)),
    ].map((piece) => piece.sense);
    assert.deepEqual(senses, [CLOCKWISE, CLOCKWISE, CLOCKWISE, CLOCKWISE], `${x} ${y} ${w} ${h}`);
    assert.equal(drawn((d) => d.drawRect(x, y, -w, h)).sense, COUNTER);
  }
});

test("a contour that turns both ways, crosses itself or goes back is not known to", () => {
  const sense = (...contours: Path[]) => pieceOf(contours).sense;
  assert.equal(sense(polygon(0, 0, 10, 0, 10, 10, 0, 10)), CLOCKWISE);
  assert.equal(sense(polygon(0, 0, 0, 10, 10, 10, 10, 0, 0, 0)), COUNTER);
  // Twice round, one way; and a triangle with a loop at each corner, turning as they do, which
  // winds the other way about its middle.
  assert.equal(sense(polygon(0, 0, 10, 0, 10, 10, 0, 10, 0, 0, 20, 0, 20, 20, 0, 20)), UNSURE);
  assert.equal(sense(polygon(10, 30, 30, 30, 26, 34, 12, 8, 22, 8, 6, 34)), UNSURE);
  // An L, a figure of eight, and a spike that goes back along itself.
  assert.equal(sense(polygon(0, 0, 20, 0, 20, 10, 10, 10, 10, 20, 0, 20)), UNSURE);
  assert.equal(sense(polygon(0, 0, 10, 10, 10, 0, 0, 10)), UNSURE);
  assert.equal(sense(polygon(0, 0, 10, 0, 10, 10, 20, 10, 10, 10, 0, 10)), UNSURE);
  // Curves by their control points: a round one, one that dents, and a cubic that loops.
  assert.equal(sense([MOVE, 0, 0, CURVE, 10, 0, 10, 10, CURVE, 0, 10, 0, 0]), CLOCKWISE);
  assert.equal(sense([MOVE, 0, 0, LINE, 10, 0, LINE, 10, 10, CURVE, 5, 5, 0, 10]), UNSURE);
  assert.equal(sense([MOVE, 0, 0, CUBIC, 20, 10, -10, 10, 10, 0]), UNSURE);
  // A line there and back covers nothing, nor does a place moved to.
  assert.equal(sense(polygon(0, 0, 10, 5), [MOVE, 3, 3]), null);
  assert.equal(sense([MOVE, 3, 3], polygon(0, 0, 10, 0, 10, 10)), CLOCKWISE);
  assert.equal(sense(polygon(0, 0, 10, Number.NaN, 10, 10)), null);
  assert.equal(sense(polygon(0, 0, 10, 0, 10, Infinity)), null);
  // A long sliver does cover something.
  assert.equal(sense(polygon(0, 0, 1000, 1, 2000, 0)), UNSURE);
  // Several contours, one way or both.
  const one = polygon(0, 0, 10, 0, 10, 10);
  assert.equal(sense(one, polygon(5, 0, 25, 0, 25, 10)), CLOCKWISE);
  assert.equal(sense(one, polygon(5, 0, 25, 10, 25, 0)), UNSURE);
});

test("a piece is kept while its contours stand, and looked at on from there as they grow", () => {
  const contours = [polygon(0, 0, 10, 0, 10, 10, 0, 10), polygon(20, 0, 30, 0, 30, 10)];
  const piece = pieceOf(contours);
  assert.equal(pieceOf(contours, piece), piece);
  assert.deepEqual([piece.x0, piece.y0, piece.x1, piece.y1], [0, 0, 30, 10]);

  contours.push(polygon(50, 50, 60, 50, 60, 60));
  const grown = pieceOf(contours, piece);
  assert.notEqual(grown, piece);
  assert.equal(grown.parts?.[0], piece.parts?.[0]);
  assert.deepEqual([grown.sense, grown.x1, grown.y1], [CLOCKWISE, 60, 60]);

  // The last contour drawn on is looked at again.
  contours[2].push(LINE, 55, 40);
  assert.deepEqual(pieceOf(contours, grown), pieceOf(contours));
  assert.equal(pieceOf(contours, grown).y0, 0);

  assert.equal(overlap(piece, pieceOf([polygon(30, 0, 40, 0, 40, 10)])), false);
  assert.equal(overlap(piece, pieceOf([polygon(29, 0, 40, 0, 40, 10)])), true);
});
