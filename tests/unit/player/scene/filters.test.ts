import assert from "node:assert/strict";
import { test } from "node:test";
import { type PbjKernel, PbjOp } from "@swf2es/format";
import {
  type Filter,
  type FilterKind,
  filterDefaults,
  paddingCap,
} from "../../../../packages/player/dist/display/filters.js";
import { needsBitmapEdges, planFilters } from "../../../../packages/player/dist/scene/filters.js";
import { BLUR, COLOR_MATRIX, CONVOLUTION, GLOW } from "../../../../packages/render/dist/index.js";

test("filters pad by their reach at the units a stage pixel, each inset by those after it", () => {
  const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 4, quality: 2 };
  const shadow = { ...filterDefaults("dropShadow"), distance: 10 };
  const convolution = { ...filterDefaults("convolution"), matrixX: 5, matrixY: 3 };
  const plan = planFilters([blur, shadow, convolution], 2);
  assert.ok(plan);
  // The blur's bitmap on the stage reaches 9 stage pixels, the shadow 2 of blur plus 10 away, the
  // convolution its taps and a pixel, whatever the units.
  assert.deepEqual(plan.wanted, [18, 24, 3]);
  assert.equal(plan.padding, 45);
  assert.deepEqual(
    plan.passes.map((p) => p.kind),
    [BLUR, GLOW, CONVOLUTION],
  );
  // The convolution's box: the object grown by the blur's rect (9 by 4 stage pixels) and the
  // shadow's, cast down and right, 10 on the stage and 9 in a draw, at 2 units a pixel.
  assert.deepEqual(Array.from(plan.passes[2].values.slice(11, 15)), [27, 37, 7, 17]);
  const drawn = planFilters([blur, shadow, convolution], 2, Number.POSITIVE_INFINITY, null, {
    drawing: true,
  });
  assert.deepEqual(Array.from(drawn?.passes[2].values.slice(11, 15) ?? []), [27, 37, 9, 19]);
});

test("blurs drawn outside the object pad as far as adl's bitmap of them on the stage reaches", () => {
  const padding = (kind: FilterKind, more: object) => {
    const plan = planFilters([{ ...filterDefaults(kind), ...more }], 1);
    assert.ok(plan);
    return [plan.padding, plan.solid];
  };

  // A pixel past what a glow draws, rounded half up where generateFilterRect rounds half to even.
  assert.deepEqual(padding("glow", { blurX: 4, blurY: 4 }), [3, true]);
  assert.deepEqual(padding("glow", { blurX: 5, blurY: 5 }), [3, true]);
  assert.deepEqual(padding("glow", { blurX: 8, blurY: 8, quality: 2 }), [9, true]);
  // A blur's as far as its rect, which its passes' spread keeps short of their number at quality 3.
  assert.deepEqual(padding("blur", { blurX: 6, blurY: 6, quality: 2 }), [7, true]);
  assert.deepEqual(padding("blur", { blurX: 8, blurY: 8, quality: 3 }), [11, true]);
  assert.deepEqual(padding("bevel", { type: "outer", distance: 0 }), [3, true]);
  assert.deepEqual(padding("gradientGlow", { type: "outer", distance: 0 }), [3, true]);
  // Longer one way it pads its furthest each way and is not the bitmap.
  assert.deepEqual(padding("glow", { blurX: 8, blurY: 1 }), [5, false]);
  // Cast, it pads its passes and its distance, which adl's bitmap reaches past between pixels.
  assert.deepEqual(padding("dropShadow", { distance: 4 }), [6, false]);
  assert.deepEqual(padding("bevel", { type: "outer" }), [6, false]);
  // Of no passes, it leaves the object as it is.
  assert.deepEqual(padding("glow", { quality: 0 }), [0, false]);
  // An inner one reads past the object as its passes and its distance reach.
  assert.deepEqual(padding("glow", { blurX: 4, blurY: 4, inner: true }), [2, false]);
  assert.deepEqual(padding("bevel", {}), [6, false]);
  assert.deepEqual(padding("colorMatrix", {}), [0, true]);
});

test("a colour matrix maps the object grown by the filters before it, as far in from the layer's sides", () => {
  const matrix = { ...filterDefaults("colorMatrix") };
  const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 8, quality: 2 };
  const box = (filters: Filter[], units = 1, planFor = {}) => {
    const plan = planFilters(filters, units, Number.POSITIVE_INFINITY, null, planFor);
    assert.ok(plan);
    const pass = plan.passes.find((p) => p.kind === COLOR_MATRIX);
    assert.ok(pass);
    return [plan.padding, ...pass.values.slice(20)];
  };

  // First, the object alone: the whole padding in; after a blur, the blur's bitmap, the layer.
  assert.deepEqual(box([matrix, blur]), [9, 9, 9, 9, 9]);
  assert.deepEqual(box([blur, matrix]), [9, 0, 0, 0, 0]);
  assert.deepEqual(box([blur, matrix], 2), [18, 0, 0, 0, 0]);
  assert.deepEqual(box([blur, matrix, blur]), [18, 9, 9, 9, 9]);
  // An inner glow grows nothing; a shadow mostly to its side, right and down at 45°, by its
  // bitmap's rect on the stage and by applyFilter's in a draw.
  const inner = { ...filterDefaults("glow"), blurX: 4, blurY: 4, inner: true };
  assert.deepEqual(box([inner, matrix]), [2, 2, 2, 2, 2]);
  const shadow = { ...filterDefaults("dropShadow"), distance: 4 };
  assert.deepEqual(box([shadow, matrix]), [6, 5, 5, 1, 1]);
  assert.deepEqual(box([shadow, matrix], 1, { drawing: true }), [6, 6, 6, 2, 2]);
  // A glow's bitmap reaches a pixel further on the stage.
  const glow = { ...filterDefaults("glow"), blurX: 4, blurY: 4 };
  assert.deepEqual(box([glow, matrix]), [3, 0, 0, 0, 0]);
  assert.deepEqual(box([glow, matrix], 1, { drawing: true }), [3, 1, 1, 1, 1]);
  // A convolution grows it by its taps' reach, not its padding's pixel more.
  const convolution = { ...filterDefaults("convolution"), matrixX: 3, matrixY: 3 };
  assert.deepEqual(box([convolution, matrix]), [2, 1, 1, 1, 1]);
  // A Shape's bitmap has a pixel more right and down, which a matrix alone pads for: what
  // bitmapEdges gives one at whole pixels, past the solid layer's rectangle and the other one's.
  const shape = { solid: [1, 1], edge: [1, 1], whole: [0, 0] };
  assert.deepEqual(box([matrix], 1, { edges: shape }), [1, 1, 1, 0, 0]);
  assert.deepEqual(box([blur, matrix], 1, { edges: shape }), [10, 1, 1, 0, 0]);
  assert.deepEqual(box([matrix], 2, { edges: shape }), [2, 2, 2, 0, 0]);
  // One at (0.5, 0.5) in a container: past the solid layer's width rounded up, as far as the pixel
  // its right edge lies on, which the other layer's rectangle reaches already.
  const half = { solid: [1, 1], edge: [0, 0], whole: [0, 0] };
  assert.deepEqual(box([matrix], 1, { edges: half }), [1, 1, 1, 0, 0]);
  assert.deepEqual(box([shadow, matrix], 1, { edges: half }), [7, 6, 6, 2, 2]);
  // On a target of several pixels a stage pixel, where the other rectangle ends within one.
  const quarter = { solid: [0, 0], edge: [0.5, 0.25], whole: [0, 0] };
  assert.deepEqual(box([shadow, matrix], 1, { edges: quarter }), [7, 6, 6, 1.5, 1.75]);
});

test("only filters that fill or read a clear pixel past the object need adl's bitmap's edges", () => {
  const matrix = (offset: number) => {
    const m = { ...filterDefaults("colorMatrix") };
    m.matrix = [...m.matrix];
    m.matrix[19] = offset;
    return m;
  };
  // A tint or greyscale leaves a clear pixel clear; an alpha offset turns it opaque.
  assert.equal(needsBitmapEdges([matrix(0)]), false);
  assert.equal(needsBitmapEdges([matrix(-20)]), false);
  assert.equal(needsBitmapEdges([matrix(128)]), true);
  assert.equal(needsBitmapEdges([filterDefaults("blur"), matrix(0)]), false);
  assert.equal(needsBitmapEdges([filterDefaults("convolution")]), true);
  assert.equal(needsBitmapEdges([filterDefaults("shader")]), true);
});

test("a plan says whether a draw's would box its filters otherwise than the stage's", () => {
  const matrix = filterDefaults("colorMatrix");
  const glow = { ...filterDefaults("glow"), blurX: 4, blurY: 4 };
  const differs = (filters: Filter[]) => planFilters(filters, 1)?.differsInDraws;
  assert.equal(differs([glow, matrix]), true);
  assert.equal(differs([matrix, glow]), false);
  assert.equal(differs([glow]), false);
  assert.equal(
    planFilters([glow], 1, Number.POSITIVE_INFINITY, null, { drawing: true })?.drawing,
    true,
  );
});

test("a padding past the room is cut alike from the furthest reaching", () => {
  assert.equal(paddingCap([10, 20], 30), Number.POSITIVE_INFINITY);
  assert.equal(paddingCap([10, 1000], 30), 20);
  assert.equal(paddingCap([1000, 1000, 2], 30), 14);
  assert.equal(paddingCap([5, 5], -4), 0);
  const far = { ...filterDefaults("dropShadow"), distance: 1e9 };
  const plan = planFilters([far], 1, 100);
  assert.ok(plan);
  assert.equal(plan.padding, 100);
});

test("a gradient filter planned again keeps its texture where its colours are the same", () => {
  const glow = filterDefaults("gradientGlow");
  const first = planFilters([glow], 1);
  assert.ok(first);
  const texture = { id: 3, generation: 1 };
  first.passes[0].texture = texture;
  const blurred = planFilters([{ ...glow, blurX: 20 }], 1, Number.POSITIVE_INFINITY, first);
  assert.equal(blurred?.passes[0].texture, texture);
  const recoloured = planFilters(
    [{ ...glow, colors: [0xff0000, 0x00ff00] }],
    1,
    Number.POSITIVE_INFINITY,
    first,
  );
  assert.equal(recoloured?.passes[0].texture, null);
});

test("a displacement map with no map leaves the object be", () => {
  assert.equal(planFilters([filterDefaults("displacementMap")], 1), null);
});

test("a ShaderFilter whose kernel is past the GLSL caps is planned without one", () => {
  const dst = { int: false, index: 0, channels: [0, 1, 2, 3], size: 4, matrix: 0 };
  const huge: PbjKernel = {
    name: "huge",
    metadata: [],
    inputs: [],
    parameters: [],
    operations: Array.from({ length: 6000 }, () => ({ op: PbjOp.load, dst, value: 1 })),
  };
  const shaderFilter = {
    ...filterDefaults("shader"),
    shaderUse: { kernel: huge, values: new Map(), images: new Map() },
  };
  const plan = planFilters([shaderFilter], 1);
  assert.ok(plan);
  assert.equal(plan.passes[0].kernel, null);
});
