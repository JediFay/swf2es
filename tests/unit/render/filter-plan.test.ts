// A filtered layer's chain as passes planned ahead of the GPU
// (render/filter-plan.ts): which programs, through which slots, with what.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BACK_PASS,
  BOX_PASS,
  FilterPlan,
  GLOW_PASS,
  HALVE_PASS,
  INPUT_BLUR,
  MATRIX_PASS,
  NO_BLUR,
  planChain,
  READ_BACK_PASS,
  SHRINK_PASS,
} from "../../../packages/render/dist/filter-plan.js";
import * as filterShaders from "../../../packages/render/dist/filter-shaders.js";
import {
  BLUR,
  COLOR_MATRIX,
  CONVOLUTION,
  DISPLACEMENT,
  Filters,
  GLOW,
} from "../../../packages/render/dist/filters.js";

/** The plan's passes as [program, input, output, blurred] each. */
function passes(plan: FilterPlan): number[][] {
  return plan.passes.slice(0, plan.count).map((p) => [p.program, p.input, p.output, p.blurred]);
}

/** A plan of the one chain of `add`'s filters, over a layer of 40 by 30 at a texel a unit. */
function planned(add: (filters: Filters) => void, hasTexture = (_: number) => true): FilterPlan {
  const filters = new Filters();
  add(filters);
  const chain = filters.close();
  const plan = new FilterPlan();
  planChain(plan, filters, chain, 40, 30, 1, hasTexture);
  return plan;
}

test("a blur of quality 2 both ways is four runs in turn, through two slots between", () => {
  const plan = planned((f) => f.add(BLUR, [4, 4, 2, 1]));
  assert.deepEqual(passes(plan), [
    [BOX_PASS, 0, 2, NO_BLUR],
    [BOX_PASS, 2, 3, NO_BLUR],
    [BOX_PASS, 3, 2, NO_BLUR],
    [BOX_PASS, 2, 1, NO_BLUR],
  ]);
  assert.equal(plan.result, 1);
  // Across, then down, each run as wide as the blur.
  const direction = (k: number) => {
    const at = plan.uniformAt[plan.passes[k].first];
    return [plan.values[at], plan.values[at + 1]];
  };
  assert.deepEqual([0, 1, 2, 3].map(direction), [
    [1, 0],
    [0, 1],
    [1, 0],
    [0, 1],
  ]);
});

test("a blur that changes nothing plans nothing, and the layer is its own output", () => {
  const plan = planned((f) => f.add(BLUR, [1, 1, 1, 1]));
  assert.equal(plan.count, 0);
  assert.equal(plan.result, 0);
});

test("a wide glow blurs its input coarser and reads it back in its pass, its colour a uniform", () => {
  const plan = planned((f) => f.add(GLOW, [64, 64, 1, 3, 1, 0.5, 0, 1, 1, 0, 0, 0, 0, 0]));
  const list = passes(plan);
  assert.equal(list[0][0], SHRINK_PASS);
  assert.deepEqual(list.at(-1), [GLOW_PASS, 0, plan.result, list.at(-2)?.[2]]);
  const glow = plan.passes[plan.count - 1];
  assert.ok(glow.across > 1 && glow.down > 1);
  const names = plan.uniformName.slice(glow.first, glow.end);
  assert.deepEqual(names, [
    "uColor",
    "uAlpha",
    "uStrength",
    "uOffset",
    "uInner",
    "uKnockout",
    "uHide",
  ]);
  // Shrunk into a slot of the coarser frame.
  assert.equal(plan.slotWidth[list[0][2]], Math.ceil(40 / glow.across));
});

test("a glow that blurs nothing reads its input as its blur", () => {
  const plan = planned((f) => f.add(GLOW, [0, 0, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]));
  assert.deepEqual(passes(plan), [[GLOW_PASS, 0, 1, INPUT_BLUR]]);
});

test("filters in a chain read each other's output, and one whose texture is gone is passed over", () => {
  const matrix = Array.from({ length: 20 }, (_, i) => (i % 5 === 0 ? 1 : 0));
  const plan = planned(
    (f) => {
      f.add(COLOR_MATRIX, matrix);
      f.add(DISPLACEMENT, new Array(25).fill(0), 7);
      f.add(BLUR, [4, 1, 1, 1]);
    },
    () => false,
  );
  assert.deepEqual(passes(plan), [
    [MATRIX_PASS, 0, 1, NO_BLUR],
    [BOX_PASS, 1, 2, NO_BLUR],
  ]);
  assert.equal(plan.result, 2);
});

test("a colour matrix keeps to its record's box, the whole layer where it has none", () => {
  const matrix = Array.from({ length: 20 }, (_, i) => (i % 5 === 0 ? 1 : 0));
  const box = (values: number[]) => {
    const plan = planned((f) => f.add(COLOR_MATRIX, values));
    const pass = plan.passes[0];
    const at = plan.uniformName.indexOf("uBox", pass.first);
    assert.ok(at >= 0 && at < pass.end);
    return Array.from(plan.values.slice(plan.uniformAt[at], plan.uniformAt[at] + 4));
  };

  // From its left, top, right and bottom insets to the corners of a layer of 40 by 30.
  assert.deepEqual(box([...matrix, 3, 4, 5, 6]), [3, 4, 35, 24]);
  assert.deepEqual(box(matrix), [0, 0, 40, 30]);
});

test("a convolution reads its record's box, each side its own", () => {
  // 3 by 3, the edge colour, divisor, reciprocal, bias, clamp, preserve; the box; the taps.
  const plan = planned((f) =>
    f.add(CONVOLUTION, [3, 3, 0, 0, 0, 0, 1, 0, 0, 1, 1, 7, 7, 3, 3, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
  );
  const pass = plan.passes[0];
  const at = plan.uniformName.indexOf("uBox", pass.first);
  assert.ok(at >= 0 && at < pass.end);
  assert.deepEqual(
    Array.from(plan.values.slice(plan.uniformAt[at], plan.uniformAt[at] + 4)),
    [7, 7, 37, 27],
  );
});

test("a blur close enough coarser is drawn back between its texels", () => {
  const plan = planned((f) => f.add(BLUR, [64, 64, 1, 3]));
  const last = plan.passes[plan.count - 1];
  assert.equal(last.program, READ_BACK_PASS);
  assert.equal(last.input, 0);
  assert.ok(last.blurred > 0);
});

test("every filter shader reads its input and its blur as the runner can keep them to a rectangle", () => {
  for (const [name, source] of Object.entries(filterShaders)) {
    if (typeof source !== "string") {
      continue;
    }

    const reads = source.replaceAll("texture(uTexture,", "").replaceAll("texture(uBlurred,", "");
    assert.doesNotMatch(reads, /\b(texture\w*|texelFetch\w*)\s*\(\s*u(Texture|Blurred)\b/, name);
  }
});

test("a draw's layer of 4 samples a pixel is halved to its pixels, filtered there and drawn back", () => {
  const filters = new Filters();
  filters.add(BLUR, [4, 4, 1, 1]);
  filters.add(COLOR_MATRIX, new Array(20).fill(0));
  const plan = new FilterPlan();
  planChain(plan, filters, filters.close(), 40, 32, 1, () => true, undefined, null, 4);
  // Halved twice, as the draw's output is; the blur's two runs and the matrix over the bitmap's
  // 10 by 8 pixels; then each texel of the layer its pixel's.
  assert.deepEqual(passes(plan), [
    [HALVE_PASS, 0, 1, NO_BLUR],
    [HALVE_PASS, 1, 2, NO_BLUR],
    [BOX_PASS, 2, 4, NO_BLUR],
    [BOX_PASS, 4, 3, NO_BLUR],
    [MATRIX_PASS, 3, 5, NO_BLUR],
    [BACK_PASS, 5, 6, NO_BLUR],
  ]);
  const sizes = plan.passes
    .slice(0, plan.count)
    .map((p) => [p.readWidth, p.readHeight, p.width, p.height]);
  assert.deepEqual(sizes, [
    [40, 32, 20, 16],
    [20, 16, 10, 8],
    [10, 8, 10, 8],
    [10, 8, 10, 8],
    [10, 8, 10, 8],
    [10, 8, 40, 32],
  ]);
  assert.equal(plan.result, 6);
  assert.deepEqual([plan.slotWidth[6], plan.slotHeight[6]], [40, 32]);
  // The blur as wide in the bitmap's pixels as its filter says, a texel a step.
  const blur = plan.passes[2];
  const names = plan.uniformName.slice(blur.first, blur.end);
  assert.deepEqual(names, ["uDirection", "uWidth"]);
  assert.equal(plan.values[plan.uniformAt[blur.first + 1]], 4);
  // Drawn back by a pass of its own, which is told nothing: its sizes say how many times over.
  const back = plan.passes[5];
  assert.equal(back.kernel, null);
  assert.equal(back.end, back.first);
});

test("a chain that changes nothing still leaves a draw's layer as its pixels", () => {
  const filters = new Filters();
  filters.add(BLUR, [1, 1, 1, 1]);
  const plan = new FilterPlan();
  planChain(plan, filters, filters.close(), 40, 32, 1, () => true, undefined, null, 2);
  assert.deepEqual(passes(plan), [
    [HALVE_PASS, 0, 1, NO_BLUR],
    [BACK_PASS, 1, 2, NO_BLUR],
  ]);
  assert.equal(plan.result, 2);
});
