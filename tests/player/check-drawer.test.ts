// The test page's drawer (check-drawer.ts) over drawers that hand back
// pixels given them: what it counts, compares and keeps, and that the
// drawer's pixels and draws are what the player gets.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Drawer } from "@swf2es/player";
import {
  CheckingDrawer,
  type CpuCounts,
  FILTERED_FURTHEST,
  FILTERED_OUTLIERS,
  FILTERED_TOLERANCE,
  KEPT_PIXELS,
} from "./check-drawer.ts";

const o = {} as Parameters<Drawer["snapshot"]>[0];
const other = {} as Parameters<Drawer["snapshot"]>[0];
const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const store = {} as Parameters<Drawer["drawInto"]>[0];

/** A GPU's drawer: snapshots of `pixels`, drawInto answering `into`, its calls counted. */
function gpuDrawer(pixels: (size: number) => Uint32Array, into = true) {
  const calls = { snapshot: 0, drawInto: 0, frame: 0 };
  const drawer: Drawer = {
    snapshot: (_o, _m, width, height) => {
      calls.snapshot++;

      return pixels(width * height);
    },
    drawInto: () => {
      calls.drawInto++;

      return into;
    },
    frame: () => {
      calls.frame++;
    },
  };

  return { drawer, calls };
}

/** A CPU's drawer: snapshots of `pixels`, each call's `outcome` counted as CpuDrawer counts it. */
function cpuDrawer(
  pixels: (size: number) => Uint32Array,
  outcome: () => "drawn" | "unsupported" | "refused" = () => "drawn",
  filteredRects: number[] = [],
) {
  const calls = { snapshot: 0, frame: 0 };
  const counts = { unsupported: 0, refused: 0 };
  const drawer: CpuCounts = {
    get unsupported() {
      return counts.unsupported;
    },
    get refused() {
      return counts.refused;
    },
    get filteredRects() {
      return filteredRects;
    },
    snapshot(_o, _m, width, height) {
      calls.snapshot++;
      const how = outcome();
      if (how !== "drawn") {
        counts[how]++;

        return new Uint32Array(width * height);
      }

      return pixels(width * height);
    },
    drawInto: () => false,
    frame: () => {
      calls.frame++;
    },
    destroy() {},
  };

  return { drawer, calls };
}

const solid = (pixel: number) => (size: number) => new Uint32Array(size).fill(pixel);

test("a draw both drew alike is compared and the GPU's pixels given back", () => {
  const gpuPixels = new Uint32Array(4).fill(0xff336699);
  const gpu = gpuDrawer(() => gpuPixels);
  const cpu = cpuDrawer(solid(0xff336699));
  const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

  assert.equal(checking.snapshot(o, m, 2, 2, 4), gpuPixels);
  assert.deepEqual(checking.checks, {
    draws: 1,
    compared: 1,
    unsupported: 0,
    refused: 0,
    mismatches: [],
    filtered: { draws: 0, pixels: 0, outliers: 0, share: 0, maxDifference: 0 },
  });
});

test("a draw's filtered layers are compared at their tolerance, a share of their pixels apart", () => {
  const size = 4000;
  const allowed = size * FILTERED_OUTLIERS;
  const gpuPixels = solid(0xff336699);
  // Channels a level further apart than the tolerance, `apart` of them, `by` past it.
  const drawn = (apart: number, rects = [0, 0, size, 1], by = FILTERED_TOLERANCE + 1) => {
    const cpu = cpuDrawer(
      (n) => {
        const pixels = gpuPixels(n);
        for (let i = 0; i < n; i++) {
          pixels[i] = i < apart ? 0xff336699 + by : 0xff336699 + (i % 2 ? FILTERED_TOLERANCE : 0);
        }

        return pixels;
      },
      () => "drawn",
      rects,
    );
    const checking = new CheckingDrawer(gpuDrawer(gpuPixels).drawer, cpu.drawer);
    checking.snapshot(o, m, size, 1, 1);
    return checking.checks;
  };
  const within = drawn(allowed);
  assert.equal(within.mismatches.length, 0);
  assert.deepEqual(within.filtered, {
    draws: 1,
    pixels: size,
    outliers: allowed,
    share: FILTERED_OUTLIERS,
    maxDifference: FILTERED_TOLERANCE + 1,
  });
  const past = drawn(allowed + 1);
  assert.equal(past.mismatches.length, 1);
  assert.deepEqual(
    [past.mismatches[0].outliers, past.mismatches[0].filteredPixels, past.mismatches[0].allowed],
    [allowed + 1, size, allowed],
  );

  // One channel past the furthest an outlier may be is a mismatch, however few.
  const far = drawn(1, [0, 0, size, 1], FILTERED_FURTHEST + 1);
  assert.equal(far.mismatches.length, 1);
  assert.equal(far.mismatches[0].beyond, 1);

  // Outside the filtered layers a draw is held to the plain tolerance.
  const outside = drawn(0, [size / 2, 0, size / 2, 1]);
  assert.equal(outside.mismatches.length, 1);
  assert.equal(outside.mismatches[0].beyond, size / 4);

  // A nested layer's pixels are its outer one's, counted once.
  const nested = drawn(0, [0, 0, size, 1, 10, 0, 100, 1]);
  assert.equal(nested.mismatches.length, 0);
  assert.equal(nested.filtered.pixels, size);

  // A layer wholly off the draw has no pixels, and shares none.
  const off = drawn(0, [size + 10, 0, 5, 1]);
  assert.equal(off.filtered.pixels, 0);
  assert.equal(off.filtered.share, 0);

  // A draw with none is held to the tolerance of the rest.
  const cpu = cpuDrawer(() => Uint32Array.of(0xff33669a));
  const checking = new CheckingDrawer(gpuDrawer(solid(0xff336699)).drawer, cpu.drawer);
  checking.snapshot(o, m, 1, 1, 1);
  assert.equal(checking.checks.mismatches.length, 1);
  assert.equal(checking.checks.filtered.draws, 0);
});

test("a channel a level apart is a mismatch at no tolerance, its pixels kept", () => {
  const cpu = cpuDrawer(() => Uint32Array.of(0xff336699, 0xff336699, 0xff33669a, 0xff336699));
  const checking = new CheckingDrawer(gpuDrawer(solid(0xff336699)).drawer, cpu.drawer);

  checking.snapshot(o, m, 2, 2, 4);
  const [mismatch] = checking.checks.mismatches;
  assert.equal(checking.checks.compared, 1);
  assert.equal(mismatch.draw, 1);
  assert.equal(mismatch.outliers, 1);
  assert.equal(mismatch.maxDifference, 1);
  assert.deepEqual([mismatch.width, mismatch.height, mismatch.samples], [2, 2, 4]);
  assert.equal(mismatch.cpu?.[2], 0xff33669a);
  assert.equal(mismatch.gpu?.[2], 0xff336699);
});

test("draws the CPU leaves out or refuses are counted and not compared", () => {
  const outcomes = ["unsupported", "refused", "drawn"] as const;
  let k = 0;
  const cpu = cpuDrawer(solid(0), () => outcomes[k++]);
  const checking = new CheckingDrawer(gpuDrawer(solid(0xffffffff)).drawer, cpu.drawer);

  for (let i = 0; i < 3; i++) {
    checking.snapshot(o, m, 2, 2, 4);
  }

  const { draws, compared, unsupported, refused, mismatches } = checking.checks;
  assert.deepEqual(
    { draws, compared, unsupported, refused },
    { draws: 3, compared: 1, unsupported: 1, refused: 1 },
  );
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].draw, 3);
});

test("a draw into a store is compared once, whether the GPU takes it or leaves it", () => {
  for (const into of [true, false]) {
    const gpu = gpuDrawer(solid(0xff000000), into);
    const cpu = cpuDrawer(solid(0xff000000));
    const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

    assert.equal(checking.drawInto(store, o, m, 3, 4, 2, 2, 4), into);
    if (!into) {
      // The snapshot compared is handed back, not drawn again.
      checking.snapshot(o, { ...m }, 2, 2, 4);
    }

    assert.deepEqual([gpu.calls.drawInto, gpu.calls.snapshot, cpu.calls.snapshot], [1, 1, 1]);
    assert.deepEqual([checking.checks.draws, checking.checks.compared], [1, 1]);
    // The next draw is a draw of its own.
    checking.snapshot(o, m, 2, 2, 4);
    assert.deepEqual([checking.checks.draws, checking.checks.compared], [2, 2]);
  }
});

test("a snapshot of another draw after a refused one is counted and compared, not skipped", () => {
  const gpu = gpuDrawer(solid(0xff000000), false);
  const cpu = cpuDrawer(solid(0xff000000));
  const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

  checking.drawInto(store, o, m, 0, 0, 2, 2, 4);
  checking.snapshot(other, m, 2, 2, 4);
  checking.drawInto(store, o, m, 0, 0, 2, 2, 4);
  checking.snapshot(o, m, 2, 2, 1);

  assert.deepEqual([checking.checks.draws, checking.checks.compared], [4, 4]);
  assert.equal(gpu.calls.snapshot, 4);
});

test("with no CPU drawer it only counts draws, and passes every call through", () => {
  const gpu = gpuDrawer(solid(0xff000000), false);
  const checking = new CheckingDrawer(gpu.drawer);

  checking.drawInto(store, o, m, 0, 0, 2, 2, 4);
  checking.snapshot(o, m, 2, 2, 4);
  checking.snapshot(o, m, 2, 2, 4);
  checking.frame();

  assert.deepEqual(checking.checks, {
    draws: 2,
    compared: 0,
    unsupported: 0,
    refused: 0,
    mismatches: [],
    filtered: { draws: 0, pixels: 0, outliers: 0, share: 0, maxDifference: 0 },
  });
  assert.deepEqual([gpu.calls.drawInto, gpu.calls.snapshot, gpu.calls.frame], [1, 2, 1]);
});

test("only the first few mismatches no larger than the cap keep their pixels", () => {
  const gpu = gpuDrawer(solid(0));
  const cpu = cpuDrawer(solid(0xff000000));
  const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);
  const side = Math.sqrt(KEPT_PIXELS) + 1;

  checking.snapshot(o, m, side, side, 1);
  for (let i = 0; i < 5; i++) {
    checking.snapshot(o, m, 2, 2, 1);
  }

  checking.frame();
  const kept = checking.checks.mismatches.map((mismatch) => mismatch.cpu !== undefined);
  assert.deepEqual(kept, [false, true, true, true, false, false]);
  assert.deepEqual([gpu.calls.frame, cpu.calls.frame], [1, 1]);
});
