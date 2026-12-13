import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyFilter,
  type Filter,
  type FilterKind,
  filterDefaults,
} from "../../../../packages/player/dist/display/filters.js";
import { sameFilter } from "../../../../packages/player/dist/display/shapeobject.js";

const KINDS: FilterKind[] = [
  "blur",
  "glow",
  "dropShadow",
  "bevel",
  "gradientGlow",
  "gradientBevel",
  "colorMatrix",
  "convolution",
  "shader",
];

const json = (a: Filter, b: Filter) => JSON.stringify(a) === JSON.stringify(b);

test("filters of plain values are the same as their JSON says", () => {
  for (const kind of KINDS) {
    const a = filterDefaults(kind);
    const b = copyFilter(a);
    assert.equal(sameFilter(a, b), true, kind);
    assert.equal(sameFilter(a, b), json(a, b), kind);

    for (const key of Object.keys(a) as (keyof Filter)[]) {
      const value = a[key];
      const c = copyFilter(a) as unknown as Record<string, unknown>;
      if (typeof value === "number") {
        c[key] = value + 1;
      } else if (typeof value === "boolean") {
        c[key] = !value;
      } else if (typeof value === "string") {
        c[key] = `${value}x`;
      } else if (Array.isArray(value)) {
        c[key] = [...value, 1];
      } else {
        continue;
      }

      const d = c as unknown as Filter;
      assert.equal(sameFilter(a, d), false, `${kind}.${key}`);
      assert.equal(sameFilter(d, a), false, `${kind}.${key}`);
      assert.equal(sameFilter(a, d), json(a, d), `${kind}.${key}`);
    }
  }
});

test("filters' lists are compared element by element", () => {
  const a = { ...filterDefaults("gradientGlow"), colors: [1, 2], alphas: [1, 1], ratios: [0, 255] };
  assert.equal(sameFilter(a, copyFilter(a)), true);
  assert.equal(sameFilter(a, { ...a, ratios: [0, 254] }), false);
  assert.equal(sameFilter(a, { ...a, colors: [1] }), false);

  const m = filterDefaults("colorMatrix");
  const n = copyFilter(m);
  n.matrix[19] = 0.5;
  assert.equal(sameFilter(m, n), false);

  const c = { ...filterDefaults("convolution"), matrix: [Number.NaN, 1, -0] };
  assert.equal(sameFilter(c, { ...c, matrix: [Number.NaN, 1, 0] }), true);
});

test("NaN is NaN and -0 is 0, as JSON had them, and Infinity is no NaN", () => {
  const a = { ...filterDefaults("blur"), blurX: Number.NaN, blurY: -0 };
  const b = { ...filterDefaults("blur"), blurX: Number.NaN, blurY: 0 };
  assert.equal(sameFilter(a, b), true);
  assert.equal(json(a, b), true);

  const inf = { ...b, blurX: Number.POSITIVE_INFINITY };
  assert.equal(sameFilter(a, inf), false);
  assert.equal(sameFilter(inf, { ...inf }), true);
});

test("undefined counts as no key, and the keys' order as nothing", () => {
  const a = filterDefaults("shader");
  const b = { ...a, shaderUse: undefined };
  assert.equal(sameFilter(a, b), true);
  assert.equal(sameFilter(b, a), true);
  assert.equal(sameFilter(a, { ...a, shaderUse: null }), false);

  const reordered = { blurY: 4, quality: 1, blurX: 4, kind: "blur" } as Filter;
  assert.equal(sameFilter(filterDefaults("blur"), reordered), true);
});

test("an object is the same only as itself", () => {
  const shader = {};
  const a = { ...filterDefaults("shader"), shader };
  assert.equal(sameFilter(a, { ...a }), true);
  assert.equal(sameFilter(a, { ...a, shader: {} }), false);

  const use = { values: new Map([[1, [1]]]) };
  const other = { values: new Map([[1, [2]]]) };
  const b = { ...a, shaderUse: use } as unknown as Filter;
  const c = { ...a, shaderUse: other } as unknown as Filter;
  assert.equal(json(b, c), true);
  assert.equal(sameFilter(b, c), false);
});
