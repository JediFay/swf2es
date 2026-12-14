import assert from "node:assert/strict";
import { test } from "node:test";
import { DrawGrid } from "../../../../packages/player/dist/bitmap/draw-grid.js";

test("the last texel of a very large translation still covers the first target pixel", () => {
  const grid = new DrawGrid();
  const side = 2 ** 25 + 1;
  for (const [width, height] of [
    [side, 1],
    [1, side],
  ]) {
    const m = { a: 1, b: 0, c: 0, d: 1, tx: 1 - width, ty: 1 - height };
    const bounds = grid.place(m, { width, height }, 4, false, "never", true);
    assert.deepEqual(bounds, { x: m.tx, y: m.ty, width, height });
    assert.ok(grid.translation && !grid.moved);

    grid.coverage.scan(grid.job.corners, 0, 4);
    assert.equal(grid.coverage.hits(0, 4), 256);
    assert.equal(grid.coverage.hits(1, 4), 0);
  }
});
