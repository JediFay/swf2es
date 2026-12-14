import assert from "node:assert/strict";
import { test } from "node:test";
import { DrawGrid } from "../../../../packages/player/dist/bitmap/draw-grid.js";

test("the two axes round separately before cancellation at the far corner", () => {
  const grid = new DrawGrid();
  const m = { a: 1, b: -0.375, c: 0, d: 4, tx: 1, ty: -2 };
  grid.place(m, { width: 27, height: 1 }, 4, false, undefined, true);
  // The displacement there is -40.5 + 16 subpixels, a tie at -24.5.
  assert.deepEqual([...grid.job.corners], [4, -8, 112, -48, 112, -32, 4, 8]);
});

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
