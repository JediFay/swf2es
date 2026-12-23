// Gradients whose matrices collapse the plane as Flash draws them through an
// object's transform (the script-collapsed-gradients case holds the pixels).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collapsesGradient,
  settleGradients,
} from "../../../../packages/player/dist/display/collapsed-gradients.js";
import { invert } from "../../../../packages/player/dist/display/geometry.js";
import type { GradientFill, ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";

const A = 1 / 32;
const HALF = Math.SQRT1_2;

function gradient(m: number[], more: Partial<GradientFill> = {}): GradientFill {
  return {
    type: "gradient",
    radial: false,
    focal: 0,
    stops: [
      { ratio: 0, color: 0xffff0000 },
      { ratio: 255, color: 0xff0000ff },
    ],
    spread: 0,
    linearRgb: false,
    matrix: { a: m[0], b: m[1], c: m[2], d: m[3], tx: 5, ty: 7 },
    ...more,
  };
}

const layersOf = (fill: GradientFill): ShapeLayer[] => [
  { fills: [{ fill, contours: [], winding: "evenOdd" }], strokes: [] },
];

/** `fill` as it draws through (a b c d). */
function through(fill: GradientFill, [a, b, c, d]: number[]): GradientFill {
  const [layer] = settleGradients(layersOf(fill), a, b, c, d, 0);
  return layer.fills[0].fill as GradientFill;
}

const UPRIGHT = [1, 0, 0, 1];
const QUARTER = [6e-17, 1, -1, 6e-17];
const EIGHTH = [HALF, HALF, -HALF, HALF];

test("a linear gradient keeps its ramp along the target's x where the product leaves one", () => {
  const flat = gradient([A, 0, 0, 0]);
  assert.ok(collapsesGradient(flat));
  assert.ok(!collapsesGradient(gradient([A, 0, 0, A])));

  // Upright, x alone, from the square's centre; scaled, the same in the shape's own space.
  for (const t of [UPRIGHT, [2, 0, 0, 3], [-1, 0, 0, 1]]) {
    const back = invert(through(flat, t).matrix);
    assert.ok(back);
    assert.equal(back.a * 9 + back.c * 100 + back.tx, 4 / A);
    assert.equal(back.a * 9 + back.c * -4 + back.tx, 4 / A);
  }

  // An eighth of a turn: along x + y of the target, which is x of the shape turned.
  const back = invert(through(flat, EIGHTH).matrix);
  assert.ok(back);
  const u = (x: number, y: number) => back.a * x + back.c * y + back.tx;
  assert.ok(Math.abs(u(5 + 3, 7 + 3) - u(5, 7)) < 1e-3);
  assert.ok(Math.abs(u(5 + 3, 7 - 3) - 6 / A) < 1e-3);
});

test("a linear gradient with no scale along x left, or with b and c both, is as its shape has it", () => {
  for (const [m, t] of [
    [[A, 0, 0, 0], QUARTER],
    [[0, 0, 0, A], UPRIGHT],
    [[0, 0, 0, 0], UPRIGHT],
    [[A, A, 0, 0], EIGHTH],
    [[A, 0, A, 0], EIGHTH],
    // A box of no height a quarter turned, whose a is the cosine Math.PI / 2 has.
    [[A * 6e-17, 0, -A, 0], UPRIGHT],
  ]) {
    const fill = gradient(m);
    assert.equal(through(fill, t), fill, `${m} through ${t}`);
  }
});

test("a padded radial gradient about its centre is its last stop where b and c are 0", () => {
  const radial = (m: number[], more: Partial<GradientFill> = {}) =>
    gradient(m, { radial: true, ...more });
  for (const [m, t] of [
    [[A, 0, 0, 0], UPRIGHT],
    [
      [0, 0, 0, A],
      [2, 0, 0, 1],
    ],
    [[0, 0, 0, 0], EIGHTH],
    [[0, A, 0, 0], QUARTER],
  ]) {
    assert.deepEqual(through(radial(m), t).stops, [{ ratio: 255, color: 0xff0000ff }]);
  }

  for (const [fill, t] of [
    [radial([A, 0, 0, 0]), QUARTER],
    [radial([A, 0, 0, 0]), EIGHTH],
    [radial([A, 0, 0, 0], { spread: 1 }), UPRIGHT],
    [radial([A, 0, 0, 0], { focal: 0.5 }), UPRIGHT],
  ] as const) {
    assert.equal(through(fill, t as number[]), fill);
  }
});

test("layers are settled once for a transform and a version, and one that draws as it is stays", () => {
  const layers = [...layersOf(gradient([A, 0, 0, 0])), ...layersOf(gradient([A, 0, 0, A]))];
  layers[0].strokes.push({ line: {} as never, paths: [], paint: gradient([A, 0, 0, 0]) });
  const once = settleGradients(layers, 1, 0, 0, 1, 3);
  assert.notEqual(once[0], layers[0]);
  assert.notEqual(once[0].strokes[0].paint, layers[0].strokes[0].paint);
  assert.equal(once[1], layers[1]);
  assert.equal(settleGradients(layers, 1, 0, 0, 1, 3), once);
  assert.equal(settleGradients(layers, 2, 0, 0, 5, 3), once);
  assert.notEqual(settleGradients(layers, 1, 0, 0, 1, 4), once);
  assert.equal(settleGradients(layers, 0, 1, -1, 0, 4), layers);
});
