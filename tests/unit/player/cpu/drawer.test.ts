// The CPU drawer (@swf2es/player/cpu, the CPU rasterizer's design, #1013,
// slices 1d, 2a, 2b, 3a and 4a): BitmapData's draws of display objects on
// the CPU in node, bitmaps and bitmap fills among them, read from their
// stores as they are now, gradients, held to the ramps rampOf builds and to
// the places radialPixels finds, masks, scroll rectangles and nine-slice
// clips, and blend modes; what it does not draw yet drawn as nothing and
// counted, its kernel's instance let go of once draws stop coming, as the
// player's frames tell it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { readPbj } from "../../../../packages/format/dist/index.js";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { BitmapStore, type GpuCopy } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import { CpuDrawer, cpuDrawer } from "../../../../packages/player/dist/cpu/index.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { Container } from "../../../../packages/player/dist/display/container.js";
import { ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { CONTENT } from "../../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import type { Rect } from "../../../../packages/player/dist/display/geometry.js";
import {
  drawnFocal,
  index,
  leastEntry,
  radialPixels,
  radialPlace,
  ramp,
} from "../../../../packages/player/dist/display/gradients.js";
import type { Paint } from "../../../../packages/player/dist/display/shapes.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { PbjAssembler } from "../../../pbj-assembler.ts";
import * as w from "../../../swf-writer.ts";

const RED = 0xffff0000;
const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** A shape of a 10 pixel square at (x, y), (2, 3) if left out, filled with `paint`. */
function square(paint: Paint = { type: "solid", color: RED }, x = 2, y = 3): ShapeObject {
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  drawing.beginFill(paint);
  drawing.drawRect(x, y, 10, 10);
  drawing.endFill();
  shape.drawing = drawing;
  return shape;
}

function deviceLabels(first: string, second: string): Uint8Array {
  return w.swf({
    width: 600,
    height: 48,
    frameCount: 1,
    tags: [
      w.fontName(1, "_sans"),
      w.editText(2, first, 11200, 440, 0, { font: 1, fontHeight: 240 }),
      w.editText(3, second, 11200, 440, 0, { font: 1, fontHeight: 240 }),
      w.place({ depth: 1, character: 2 }),
      w.place({ depth: 2, character: 3, matrix: { tx: 0, ty: 500 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

test("standalone snapshots release old glyph quads and whole runs without a stage frame", async () => {
  const drawer = cpuDrawer();
  const state = drawer as unknown as {
    view: { geometries: { size: number }; textures: { size: number } };
  };
  const fonts = {
    measureText: (_font: string, text: string) => ({
      width: 6 * text.length,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 4,
      actualBoundingBoxAscent: 6,
      actualBoundingBoxDescent: 2,
      fontBoundingBoxAscent: 8,
      fontBoundingBoxDescent: 2,
    }),
    rasterize: (_font: string, _text: string, box: { width: number; height: number }) =>
      new Uint8Array(box.width * box.height * 4).fill(255),
  };
  try {
    for (let i = 0; i < 1100; i++) {
      // One run on the atlas, one with a combining mark on its own
      // texture. Switch to a fresh provider each time in the second half.
      const swf = deviceLabels(`A${i}`, `A\u0301${i}`);
      const player = new Player(swf, null, null, i < 550 ? fonts : { ...fonts });
      try {
        await player.start();
        const image = drawer.snapshot(player.stage, identity, 56, 48, 1);
        assert.equal(image[6 * 56 + 4] >>> 24, 255);
        assert.equal(image[31 * 56 + 4] >>> 24, 255);
      } finally {
        player.destroy();
      }
    }

    assert.equal(drawer.unsupported, 0);
    // The sweep starts at 512 strings. Both registries reuse their ids.
    assert.ok(state.view.geometries.size < 512);
    assert.ok(state.view.textures.size < 512);
  } finally {
    drawer.destroy();
  }
});

// Each cell is 250 by 250 with its gutters. Only 64 fit at once.
const FULL_PAGE = Array.from({ length: 64 }, (_, i) => String.fromCharCode(i + 33)).join("");

function largeDeviceFonts() {
  const pixels = new Uint8Array(250 * 250 * 4).fill(255);
  return {
    measureText: (_font: string, text: string) => ({
      width: 8 * text.length,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 248,
      actualBoundingBoxAscent: 242,
      actualBoundingBoxDescent: 6,
      fontBoundingBoxAscent: 8,
      fontBoundingBoxDescent: 2,
    }),
    rasterize: (_font: string, text: string) => (text.length === 1 ? pixels : null),
  };
}

test("one movie's device glyphs cannot force the next snapshot into drawing whole runs", async () => {
  const fonts = largeDeviceFonts();
  const drawer = cpuDrawer();
  const small = deviceLabels("ABC", "DE");
  const hosts = Array.from({ length: 16 }, () => ({ ...fonts }));
  async function draw(host: typeof fonts, swf = small) {
    const player = new Player(swf, null, null, host);
    try {
      await player.start();
      return drawer.snapshot(player.stage, identity, 600, 48, 1);
    } finally {
      player.destroy();
    }
  }

  try {
    for (let pass = 0; pass < 2; pass++) {
      for (const host of hosts) {
        const image = await draw(host);
        assert.equal(image[6 * 600 + 4] >>> 24, 255);
        assert.equal(image[31 * 600 + 4] >>> 24, 255);
      }
    }

    assert.equal(drawer.unsupported, 0);

    await draw(fonts, deviceLabels(FULL_PAGE, ""));
    await draw(fonts, deviceLabels("ab", "cd"));
    assert.equal(drawer.unsupported, 0);

    // The first field still needs the old page while the second
    // runs out of space on it. Both must survive the same pass.
    const mixed = { ...fonts };
    await draw(mixed, deviceLabels(FULL_PAGE, ""));
    const fields = await draw(mixed, deviceLabels("AB", "cd"));
    assert.equal(fields[6 * 600 + 4] >>> 24, 255);
    assert.equal(fields[31 * 600 + 4] >>> 24, 255);
    assert.equal(drawer.unsupported, 0);

    // A run too large on its own can fall back. The next snapshot
    // in the same frame should have an empty page to draw on.
    const host = { ...fonts };
    await draw(host, deviceLabels(`${FULL_PAGE}a`, ""));
    assert.equal(drawer.unsupported, 1);
    const image = await draw(host);
    assert.equal(image[31 * 600 + 4] >>> 24, 255);
    assert.equal(drawer.unsupported, 1);
  } finally {
    drawer.destroy();
  }
});

test("a projected label and its filter retry the text crowded off a full page", async () => {
  const player = new Player(deviceLabels(FULL_PAGE, "ab"), null, null, largeDeviceFonts());
  const drawer = cpuDrawer();
  try {
    await player.start();
    const [first, label] = player.root.children;
    player.root.removeChild(label);
    label.set3D("rotationY", 3);
    const clip = new Container();
    // Keep a nonempty filter output even when the label is missing.
    clip.addChildAt(square(undefined, 25, 26), 0);
    clip.addChildAt(label, 1);
    clip.filters = [{ ...filterDefaults("blur"), blurX: 2, blurY: 2 }];
    player.root.addChildAt(clip, 1);
    const frame = drawer.render(player, { transparent: true });
    assert.ok(frame?.missingDeviceText);
    assert.equal(frame.pixels[31 * 600 + 4] >>> 24, 0);
    assert.equal(drawer.filteredRects.length, 4);

    // Nothing in the filter or the plane changed. The missing
    // glyphs now fit, and the complete result can be kept again.
    first.setVisible(false);
    for (let i = 0; i < 2; i++) {
      const next = drawer.render(player, { transparent: true });
      assert.ok(next && !next.missingDeviceText);
      assert.equal(next.pixels[31 * 600 + 4] >>> 24, 255);
      assert.equal(drawer.filteredRects.length, i === 0 ? 4 : 0);
    }

    assert.equal(drawer.unsupported, 1);
  } finally {
    drawer.destroy();
    player.destroy();
  }
});

test("the stage grid follows quality and texture limits without changing bitmap draws", () => {
  const player = new Player(
    w.swf({ width: 10, height: 8, frameCount: 1, tags: [w.showFrame(), w.end()] }),
  );
  const shape = square(undefined, 1.3, 0);
  player.stage.addChildAt(shape, 1);
  const drawer = cpuDrawer({ textureLimit: 40 });
  const first = drawer.render(player, { transparent: true });
  assert.ok(first);
  assert.equal(first.pixels[1], 0xbfbf0000);
  assert.equal(
    drawer.render(player, { quality: "MEDIUM", transparent: true })?.pixels[1],
    0x80800000,
  );
  assert.equal(drawer.render(player, { quality: "LOW", transparent: true })?.pixels[1], RED);
  assert.equal(player.quality, "HIGH");

  // At 2× only two samples a side fit. The edge lies at 2.6 output pixels.
  assert.equal(drawer.render(player, { scale: 2, transparent: true })?.pixels[2], 0x80800000);
  // The same 12 of 16 samples round to 191 on stage and 192 over two halvings.
  assert.equal(drawer.snapshot(shape, identity, 10, 8, 4)[1], 0xc0c00000);
  assert.equal(drawer.render(player, { scale: 5 }), null);
  assert.equal(drawer.refused, 1);
  assert.equal(drawer.filteredRects.length, 0);
  for (const scale of [0, -1, NaN, Infinity]) {
    assert.throws(() => drawer.render(player, { scale }), RangeError);
  }

  assert.deepEqual(drawer.render(player, { transparent: true })?.pixels, first.pixels);
  drawer.destroy();
  assert.deepEqual(drawer.render(player, { transparent: true })?.pixels, first.pixels);
  assert.equal(drawer.unsupported, 0);
  player.destroy();
  drawer.destroy();
});

test("an unchanged blended stage keeps its first capture's rounding", () => {
  const player = new Player(
    w.swf({
      width: 20,
      height: 20,
      frameCount: 1,
      tags: [w.backgroundColor(0x567890), w.showFrame(), w.end()],
    }),
  );
  const drawer = cpuDrawer();
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  for (const [x, color] of [
    [0, 0x80e01018],
    [10, 0xc0e02018],
  ]) {
    drawing.beginFill({ type: "solid", color });
    drawing.drawRect(x, 3, 8, 16);
    drawing.endFill();
  }

  shape.drawing = drawing;
  shape.setBlendMode("multiply");
  player.stage.addChildAt(shape, 1);
  const first = drawer.render(player);
  assert.ok(first);
  assert.equal(first.pixels[4 * 20], 0xff51404e);
  assert.deepEqual(drawer.render(player)?.pixels, first.pixels);
  // BitmapData draws share the geometry and may mark it flat.
  drawer.snapshot(player.stage, identity, 20, 20, 4);
  assert.deepEqual(drawer.render(player)?.pixels, first.pixels);
  player.destroy();
  drawer.destroy();
});

test("the stage keeps a child's clip until the filtered sprite changes", (t) => {
  const player = new Player(
    w.swf({ width: 40, height: 24, frameCount: 1, tags: [w.showFrame(), w.end()] }),
  );
  const drawer = cpuDrawer();
  t.after(() => {
    player.destroy();
    drawer.destroy();
  });
  const filtered = new Container();
  const holder = new Container();
  const child = new ShapeObject(null);
  const mask = square();
  player.stage.addChildAt(filtered, 1);
  player.stage.addChildAt(holder, 2);
  filtered.addChildAt(child, 0);
  holder.addChildAt(mask, 0);
  filtered.filters = [filterDefaults("colorMatrix")];
  child.setMask(mask);
  const paint = (color: number) => {
    const drawing = new Drawing();
    drawing.beginFill({ type: "solid", color });
    drawing.drawRect(0, 0, 32, 20);
    drawing.endFill();
    child.drawing = drawing;
    child.invalidate(CONTENT);
  };
  const sample = () => {
    const frame = drawer.render(player, { transparent: true });
    assert.ok(frame);
    drawer.frame();
    return [frame.pixels[8 * 40 + 7], frame.pixels[8 * 40 + 21]];
  };

  // AIR and FP32 both keep the old clip on screen when only the
  // external mask moves. A fresh rasterization would move it early.
  paint(RED);
  assert.deepEqual(sample(), [RED, 0]);
  holder.setMatrix({ ...identity, tx: 14 });
  assert.deepEqual(sample(), [RED, 0]);
  paint(0xff00ff00);
  assert.deepEqual(sample(), [0, 0xff00ff00]);
});

test("a second drawer cannot reuse a layer whose changes the first one saw and cleared", () => {
  const player = new Player(
    w.swf({ width: 40, height: 30, frameCount: 1, tags: [w.showFrame(), w.end()] }),
  );
  const shape = square();
  shape.filters = [filterDefaults("blur")];
  player.stage.addChildAt(shape, 1);
  const drawers = [cpuDrawer(), cpuDrawer()];
  for (const drawer of drawers) {
    assert.equal(drawer.render(player)?.pixels[8 * 40 + 7], RED);
  }

  const green = 0xff00ff00;
  shape.drawing = square({ type: "solid", color: green }).drawing;
  shape.invalidate(CONTENT);
  for (const drawer of drawers) {
    assert.equal(drawer.render(player)?.pixels[8 * 40 + 7], green);
    drawer.destroy();
  }

  player.destroy();
});

test("filters at a stage scale cover the pixel centres in the scaled box", () => {
  const player = new Player(
    w.swf({ width: 40, height: 30, frameCount: 1, tags: [w.showFrame(), w.end()] }),
  );
  const drawer = cpuDrawer();
  const shape = square(undefined, 10, 10);
  player.stage.addChildAt(shape, 1);
  const row = (scale: number) => {
    shape.invalidate(CONTENT);
    const frame = drawer.render(player, { scale, transparent: true });
    assert.ok(frame);
    const from = Math.floor(15 * scale) * frame.width;
    return frame.pixels.subarray(from, from + frame.width);
  };
  const right = (pixels: Uint32Array) =>
    pixels.length - pixels.slice().reverse().findIndex(Boolean);

  // The bitmap extends one stage pixel beyond this Shape. Its right and
  // bottom edges may be fractional, or several texels past the layer.
  shape.filters = [
    { ...filterDefaults("convolution"), matrixX: 1, matrixY: 1, matrix: [1], divisor: 1 },
  ];
  for (const scale of [0.5, 0.75, 1, 1.25, 1.5, 2, 3]) {
    const pixels = row(scale);
    assert.equal(pixels[Math.floor(15 * scale)], RED);
    assert.equal(pixels.findIndex(Boolean), Math.floor(10 * scale));
    assert.equal(right(pixels), 20 * scale);
  }

  // The box ends at 15.75. Its last centre (15.5) reads clear,
  // but a tap past it clamps to the centre at 14.5 on both axes.
  const clamped = {
    ...filterDefaults("convolution"),
    matrixX: 3,
    matrixY: 1,
    matrix: [0, 0, 1],
    divisor: 1,
    clamp: true,
    preserveAlpha: false,
  };
  shape.filters = [clamped];
  assert.deepEqual([...row(0.75).subarray(13, 17)], [RED, 0, RED, RED]);

  // The other end clamps to the first covered pixel, before the solid fill.
  shape.filters = [{ ...clamped, matrix: [1, 0, 0] }];
  const left = row(0.75);
  assert.ok(left[8]);
  assert.deepEqual([...left.subarray(6, 9)], [left[8], left[8], left[8]]);

  // A tap above or left of the box clamps its other axis too, even
  // when that axis alone would read its last, transparent pixel.
  shape.filters = [{ ...clamped, matrixY: 3, matrix: [1, 0, 0, 0, 0, 0, 0, 0, 0] }];
  shape.invalidate(CONTENT);
  const corner = drawer.render(player, { scale: 0.75, transparent: true });
  assert.ok(corner);
  const at = (x: number, y: number) => corner.pixels[y * corner.width + x];
  assert.ok(at(8, 8));
  assert.equal(at(6, 6), at(8, 8));
  assert.equal(at(7, 16), at(8, 12));
  assert.equal(at(16, 7), at(12, 8));
  assert.equal(at(8, 16), 0);
  assert.equal(at(16, 8), 0);

  const matrix = filterDefaults("colorMatrix");
  matrix.matrix[19] = 255;
  shape.filters = [
    { ...filterDefaults("dropShadow"), distance: 1, angle: 0, blurX: 0, blurY: 0, alpha: 0 },
    matrix,
  ];
  // The shadow grows the box to 16.75. Its last centre is 16.5.
  assert.equal(right(row(0.75)), 17);

  shape.filters = [
    {
      ...filterDefaults("gradientGlow"),
      type: "full",
      blurX: 4,
      blurY: 4,
      distance: 0,
      colors: [0x0000ff, 0x0000ff],
      alphas: [1, 1],
      ratios: [0, 255],
    },
  ];
  for (const scale of [1, 2, 3]) {
    const pixels = row(scale);
    assert.equal(pixels.findIndex(Boolean), 8 * scale);
    assert.equal(right(pixels), 23 * scale);
  }

  // A disabled axis stays disabled however large its unit.
  shape.filters = [{ ...filterDefaults("blur"), blurX: 1, blurY: 0 }];
  assert.deepEqual([...row(3).subarray(29, 31)], [0, RED]);
  shape.filters = [{ ...filterDefaults("blur"), blurX: 160, blurY: 0, quality: 0 }];
  assert.equal(row(2)[20], RED);
  assert.equal(drawer.refused + drawer.unsupported, 0);

  shape.filters = [{ ...filterDefaults("blur"), blurX: 160, blurY: 0 }];
  shape.invalidate(CONTENT);
  assert.equal(drawer.render(player, { scale: 2 }), null);
  assert.equal(drawer.refused, 1);
  assert.ok(drawer.render(player));
  player.destroy();
  drawer.destroy();
});

test("a Shape drawn into a BitmapData is drawn on the CPU and composited into the store", () => {
  const drawer = cpuDrawer();
  assert.ok(drawer instanceof CpuDrawer);
  const store = new BitmapStore(20, 20, true, 0);
  drawDisplayObject(drawer, store, square(), identity, null, "normal", null, 4);

  // Inside the square, its colour; outside, as it was; its edges on whole pixels, whole.
  const pixels = store.pixels;
  assert.equal(pixels[5 * 20 + 5], RED);
  assert.equal(pixels[3 * 20 + 2], RED);
  assert.equal(pixels[12 * 20 + 11], RED);
  assert.equal(pixels[2 * 20 + 2], 0);
  assert.equal(pixels[5 * 20 + 12], 0);
  assert.equal(pixels[0], 0);
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  assert.ok(drawer.held);
  drawer.destroy();
  assert.ok(!drawer.held);
});

test("destroy lets go of the view's uploads even when the host keeps the CPU drawer", async () => {
  const drawer = cpuDrawer();
  const state = drawer as unknown as {
    view: { textures: { heldBytes: number }; geometries: { count: number } } | null;
  };
  const store = new BitmapStore(256, 256, true, 0xff123456);
  store.pixels[0] = RED;
  const source = new BitmapObject(store);
  assert.equal(drawer.snapshot(source, identity, 1, 1, 1)[0], RED);
  assert.equal(state.view?.textures.heldBytes, 256 * 256 * 4);
  assert.equal(state.view?.geometries.count, 1);

  drawer.destroy();
  drawer.destroy();
  drawer.frame();
  assert.ok(!drawer.held);
  assert.equal(await drawer.startThreads(), 0);
  assert.equal(state.view?.textures.heldBytes ?? 0, 0);
  assert.equal(state.view?.geometries.count ?? 0, 0);

  // The host can still use the drawer on the caller's thread. No
  // handle or texture from its old view may be used for a new draw.
  store.pixels[0] = 0xffabcdef;
  store.changed();
  const target = new BitmapStore(1, 1, true, 0);
  assert.ok(drawer.drawInto(target, source, identity, 0, 0, 1, 1, 1));
  assert.equal(target.readable[0], 0xffabcdef);
  drawer.destroy();
  assert.equal(drawer.snapshot(square(undefined, 0, 0), identity, 1, 1, 1)[0], RED);
  drawer.destroy();
  assert.equal(drawer.refused + drawer.unsupported, 0);
});

test("its snapshot and plain source over use premultiplied ARGB", () => {
  const drawer = cpuDrawer();
  const pixels = drawer.snapshot(square({ type: "solid", color: 0x80ff0000 }), identity, 4, 4, 1);
  assert.equal(pixels.length, 16);
  // Half red, premultiplied: as the GPU's blend unit rounds 255 * 128 / 255.
  assert.equal(pixels[3 * 4 + 3], 0x80800000);
  assert.equal(pixels[0], 0);

  const store = new BitmapStore(4, 4, true, 0);
  const before = store.version;
  assert.equal(drawer.drawInto(store, square(), identity, 0, 0, 4, 4, 1), true);
  assert.equal(drawer.displayDraws, false);
  assert.equal(store.pixels[3 * 4 + 3], RED);
  assert.equal(store.version, before + 1);
  // An all-clear layer does not bump the version.
  assert.ok(drawer.drawInto(store, square(undefined, 20, 20), identity, 0, 0, 4, 4, 4));
  assert.equal(store.version, before + 1);
  assert.ok(!drawer.drawInto(store, square(), identity, 1, 0, 4, 4, 1));
  assert.equal(store.version, before + 1);
  drawer.destroy();
});

// A drawer with threads composites a snapshot even below the size at
// which the workers start. Keep its scheduling out of these tests.
function snapshotDrawer(): CpuDrawer {
  return cpuDrawer({
    threads: {
      threads: 1,
      minSamples: Number.POSITIVE_INFINITY,
      start: () => assert.fail("unexpected worker"),
    },
  });
}

test("source over reuses its snapshot without lending out the previous draw's pixels", () => {
  const drawer = snapshotDrawer();
  const state = drawer as unknown as { scratch: Uint32Array };
  const store = new BitmapStore(160, 96, true, 0);
  const red = square(undefined, 0, 0);
  const blue = square({ type: "solid", color: 0xff0000ff }, 0, 0);
  assert.ok(drawer.drawInto(store, red, identity, 0, 0, 100, 64, 1));
  const first = state.scratch;
  assert.equal(first.length, 6400);
  assert.notEqual(first.buffer, store.readable.buffer);
  const snapshot = drawer.snapshot(red, identity, 100, 64, 1);
  assert.notEqual(snapshot.buffer, first.buffer);

  // An equal size, then a smaller draw at an offset. An empty draw
  // must not composite anything left over in either part of the buffer.
  assert.ok(drawer.drawInto(store, blue, identity, 10, 4, 100, 64, 2));
  assert.equal(state.scratch, first);
  assert.equal(store.readable[0], RED);
  assert.equal(store.readable[4 * 160 + 10], 0xff0000ff);
  assert.equal(snapshot[0], RED);
  const shared = new Uint32Array(64 * 64).fill(RED);
  const copy = new BitmapStore(64, 64, true, 0, shared);
  assert.ok(drawer.drawInto(copy, square(undefined, 80, 80), identity, 1, 1, 40, 35, 4));
  assert.equal(copy.version, 0);
  assert.equal(copy.readable, shared);
  assert.equal(state.scratch, first);
  assert.ok(drawer.drawInto(copy, blue, identity, 1, 1, 40, 35, 4));
  assert.equal(copy.readable[65], 0xff0000ff);
  assert.equal(copy.readable[64], RED);
  assert.equal(shared[65], RED);
  assert.equal(state.scratch, first);

  assert.ok(drawer.drawInto(store, red, identity, 0, 0, 160, 96, 1));
  assert.ok(state.scratch.length >= 160 * 96);
  for (let i = 0; i < 130; i++) {
    drawer.frame();
  }
  assert.equal(state.scratch.length, 0);
  assert.ok(drawer.drawInto(store, blue, identity, 0, 0, 100, 64, 1));
  assert.ok(state.scratch.length >= 6400);
  drawer.destroy();
  assert.equal(state.scratch.length, 0);
  assert.equal(drawer.refused + drawer.unsupported, 0);
});

test("another draw during composition cannot overwrite the source being read", () => {
  const drawer = snapshotDrawer();
  const inner = new BitmapStore(100, 64, true, 0);
  const blue = square({ type: "solid", color: 0xff0000ff }, 0, 0);
  class Nested extends BitmapStore {
    override get readable(): Uint32Array {
      if (!inner.version) {
        assert.ok(drawer.drawInto(inner, blue, identity, 0, 0, 100, 64, 1));
        drawer.destroy();
      }

      return super.readable;
    }
  }

  const outer = new Nested(100, 64, true, 0);
  const red = square(undefined, 0, 0);
  const warm = new BitmapStore(100, 64, true, 0);
  assert.ok(drawer.drawInto(warm, red, identity, 0, 0, 100, 64, 1));
  assert.ok(drawer.drawInto(outer, red, identity, 0, 0, 100, 64, 1));
  assert.equal(inner.readable[0], 0xff0000ff);
  assert.equal(outer.readable[0], RED);
  const state = drawer as unknown as { scratch: Uint32Array };
  assert.equal(state.scratch.length, 0);
});

test("a shared destination stays shared until a draw puts a pixel", () => {
  const drawer = cpuDrawer();
  const shared = new Uint32Array(400).fill(0xff001122);
  const store = new BitmapStore(20, 20, true, 0, shared, () => shared);
  const empty = square({ type: "solid", color: 0x00ff0000 });
  drawDisplayObject(drawer, store, empty, identity, null, "normal", null, 2);
  assert.equal(store.version, 0);
  assert.ok(store.readable === shared, "an empty draw took ownership");
  store.uploaded();
  assert.ok(store.releasedPixels);
  drawDisplayObject(drawer, store, square(), identity, null, "normal", null, 2);
  assert.equal(store.version, 1);
  assert.ok(store.readable !== shared);
  assert.equal(store.readable[3 * 20 + 3], RED);
  assert.ok(shared.every((p) => p === 0xff001122));
  drawer.destroy();
});

test("a direct draw samples its own store before writing and matches a separate snapshot", () => {
  const direct = cpuDrawer();
  const reference = cpuDrawer();
  reference.drawInto = () => false;
  const run = (drawer: CpuDrawer, transparent: boolean) => {
    const store = new BitmapStore(51, 35, transparent, 0x80406080);
    const source = new BitmapObject(store);
    const box = square({ type: "solid", color: 0x80ff8040 });
    for (const samples of [1, 2, 4]) {
      drawDisplayObject(drawer, store, box, identity, null, "normal", null, samples);
      // The shifted, clipped input overlaps the destination.
      const clip = { x: 2, y: 1, width: 41, height: 30 };
      const move = { ...identity, tx: 1, ty: 2 };
      drawDisplayObject(drawer, store, source, move, null, "normal", clip, samples);
    }
    assert.equal(drawer.unsupported + drawer.refused, 0);
    return { pixels: store.readable, version: store.version };
  };
  for (const transparent of [false, true]) {
    assert.deepEqual(run(direct, transparent), run(reference, transparent));
  }
  direct.destroy();
  reference.destroy();
});

test("a child in a blend mode is composited in its layer as the GPU composites it", () => {
  // Multiply over a green square under it: red times green is black, green where it is alone.
  const drawer = cpuDrawer();
  const blended = new Container();
  const child = square();
  child.setBlendMode("multiply");
  blended.addChildAt(square({ type: "solid", color: 0xff00ff00 }, 0, 0), 0);
  blended.addChildAt(child, 1);
  const store = new BitmapStore(20, 20, true, 0);
  drawDisplayObject(drawer, store, blended, identity, null, "normal", null, 4);
  assert.equal(store.pixels[5 * 20 + 5], 0xff000000);
  assert.equal(store.pixels[0], 0xff00ff00);
  assert.equal(store.pixels[12 * 20 + 11], RED);
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  drawer.destroy();
});

test("what the CPU backend does not draw yet is drawn as nothing and counted", () => {
  // A child with a ShaderFilter, a filtered layer whose chain it does not run.
  const drawer = cpuDrawer();
  const filtered = new Container();
  const child = square();
  const kernel = readPbj(
    new PbjAssembler()
      .version(1)
      .name("k")
      .param("out", "float4", "f0.rgba", "dst")
      .ld("f0.r", 1)
      .ld("f0.a", 1)
      .bytes(),
  );
  child.filters = [
    { ...filterDefaults("shader"), shaderUse: { kernel, values: new Map(), images: new Map() } },
  ];
  filtered.addChildAt(child, 0);
  const store = new BitmapStore(20, 20, true, 0xff00ff00);
  drawDisplayObject(drawer, store, filtered, identity, null, "normal", null, 4);
  assert.ok(store.pixels.every((p) => p === 0xff00ff00));
  assert.equal(drawer.unsupported, 1);
  assert.equal(drawer.refused, 0);

  // A draw it supports after it is drawn, and not counted.
  drawDisplayObject(drawer, store, square(), identity, null, "normal", null, 4);
  assert.equal(store.pixels[5 * 20 + 5], RED);
  assert.equal(drawer.unsupported, 1);
  drawer.destroy();
});

test("a scroll rectangle, a mask and both keep a draw to the pixels they cover", () => {
  const drawer = cpuDrawer();
  const drawn = (object: Container) => {
    const pixels = drawer.snapshot(object, identity, 16, 16, 1);
    const red: string[] = [];
    for (let i = 0; i < pixels.length; i++) {
      assert.ok(pixels[i] === RED || pixels[i] === 0, `pixel ${i} is whole`);
      if (pixels[i] === RED) {
        red.push(`${i % 16},${Math.floor(i / 16)}`);
      }
    }

    return red;
  };
  /** The pixels from (x0, y0) to before (x1, y1). */
  const block = (x0: number, y0: number, x1: number, y1: number) => {
    const all: string[] = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        all.push(`${x},${y}`);
      }
    }

    return all;
  };
  const holder = () => {
    const container = new Container();
    container.addChildAt(square(), 0);
    return container;
  };

  // The square's (2, 3) to (12, 13), all of it.
  assert.deepEqual(drawn(holder()), block(2, 3, 12, 13));

  // Its (4, 5) to (9, 9), shown from the container's origin.
  const scrolled = holder();
  scrolled.scroll = { xMin: 4, yMin: 5, xMax: 9, yMax: 9 };
  assert.deepEqual(drawn(scrolled), block(0, 0, 5, 4));

  // A mask's pixels of it: another square, at (x, y), beside it in a container, which may scroll.
  const maskedBy = (x: number, y: number, scroll: Rect | null, about: Rect | null) => {
    const masked = holder();
    const outer = new Container();
    const mask = square(undefined, x, y);
    outer.addChildAt(masked, 0);
    outer.addChildAt(mask, 1);
    masked.setMask(mask);
    masked.scroll = scroll;
    outer.scroll = about;
    return outer;
  };
  assert.deepEqual(drawn(maskedBy(8, 1, null, null)), block(8, 3, 12, 11));

  // Both: the mask's pixels of those the scroll rectangle shows, the square's (9, 4) to (12, 9)
  // from the origin; and a scroll rectangle about them all, which shows its (2, 0) to (16, 3).
  const scroll = { xMin: 9, yMin: 4, xMax: 14, yMax: 9 };
  assert.deepEqual(drawn(maskedBy(1, 1, scroll, null)), block(1, 1, 3, 5));
  const about = { xMin: 2, yMin: 0, xMax: 16, yMax: 3 };
  assert.deepEqual(drawn(maskedBy(1, 1, scroll, about)), block(0, 1, 1, 3));
  assert.equal(drawer.unsupported + drawer.refused, 0);
  drawer.destroy();
});

const BLUE = 0xff0000ff;
const GREEN = 0xff00ff00;

/** A 2 by 2 store: red and blue above, green and half-transparent white below. */
function quarters(): BitmapStore {
  const store = new BitmapStore(2, 2, true, 0);
  store.pixels.set([RED, BLUE, GREEN, 0x80808080]);
  return store;
}

test("a Bitmap and a bitmap fill are drawn from their stores' pixels", () => {
  const drawer = cpuDrawer();
  const source = quarters();
  const into = new BitmapStore(4, 4, true, 0);
  // A texel a pixel, a pixel right and down.
  const moved = { ...identity, tx: 1, ty: 1 };
  drawDisplayObject(drawer, into, new BitmapObject(source), moved, null, "normal", null, 4);
  assert.deepEqual(Array.from(into.pixels.subarray(4, 12)), [
    ...[0, RED, BLUE, 0],
    ...[0, GREEN, 0x80808080, 0],
  ]);

  // Twice as large, unsmoothed: each texel four pixels. Then a fill of it, repeated over a
  // square from (2, 3): the texture's corner is the shape's origin, so the square begins
  // at the texture's first column and second row.
  const twice = new BitmapStore(4, 4, true, 0);
  const doubled = { ...identity, a: 2, d: 2 };
  drawDisplayObject(drawer, twice, new BitmapObject(source), doubled, null, "normal", null, 4);
  assert.deepEqual(Array.from(twice.pixels.subarray(0, 4)), [RED, RED, BLUE, BLUE]);
  assert.deepEqual(Array.from(twice.pixels.subarray(8, 12)), [
    GREEN,
    GREEN,
    0x80808080,
    0x80808080,
  ]);
  const tiled = new BitmapStore(6, 6, true, 0);
  const fill: Paint = {
    type: "image",
    image: source,
    matrix: identity,
    repeat: true,
    smooth: false,
  };
  drawDisplayObject(drawer, tiled, square(fill), identity, null, "normal", null, 4);
  const half = 0x80808080;
  assert.deepEqual(Array.from(tiled.pixels.subarray(18, 24)), [0, 0, GREEN, half, GREEN, half]);
  assert.deepEqual(Array.from(tiled.pixels.subarray(24, 30)), [0, 0, RED, BLUE, RED, BLUE]);
  assert.deepEqual(Array.from(tiled.pixels.subarray(0, 18)), new Array(18).fill(0));

  // A store still the one colour it was made of is a texture of no pixels.
  const plain = new BitmapStore(3, 3, false, 0x336699);
  const over = new BitmapStore(3, 3, true, 0);
  drawDisplayObject(drawer, over, new BitmapObject(plain), identity, null, "normal", null, 4);
  assert.ok(over.pixels.every((pixel) => pixel === 0xff336699));
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  drawer.destroy();
});

test("a store's pixels changed since it was drawn are the next draw's", () => {
  const drawer = cpuDrawer();
  const source = quarters();
  const bitmap = new BitmapObject(source);
  const draw = () => {
    const into = new BitmapStore(2, 2, true, 0);
    drawDisplayObject(drawer, into, bitmap, identity, null, "normal", null, 4);
    return Array.from(into.pixels);
  };
  assert.deepEqual(draw(), [RED, BLUE, GREEN, 0x80808080]);
  source.setPixel32(0, 0, BLUE);
  assert.deepEqual(draw(), [BLUE, BLUE, GREEN, 0x80808080]);
  source.fillRect({ x: 0, y: 0, width: 2, height: 2 }, GREEN);
  assert.deepEqual(draw(), [GREEN, GREEN, GREEN, GREEN]);
  drawer.destroy();
});

test("a store a GPU's draw left newest on the GPU is read back for the CPU's draw of it", () => {
  // As under the page's ?drawer=check, where the GPU's drawer draws into a store's texture and
  // leaves the pixels there (drawnOnGpu), and the CPU's drawer, a view of its own, next draws
  // an object that shows that store: its texture is made of the store's texels, which the
  // store reads back from the GPU's copy, once for each draw into it.
  const drawer = cpuDrawer();
  const source = quarters();
  const bitmap = new BitmapObject(source);
  const draw = () => {
    const into = new BitmapStore(2, 2, true, 0);
    drawDisplayObject(drawer, into, bitmap, identity, null, "normal", null, 4);
    return Array.from(into.pixels);
  };
  assert.deepEqual(draw(), [RED, BLUE, GREEN, 0x80808080]);

  let reads = 0;
  let onGpu = Uint32Array.of(GREEN, GREEN, BLUE, BLUE);
  const copy: GpuCopy = {
    version: 0,
    read: () => {
      reads++;
      return onGpu.slice();
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  };
  source.drawnOnGpu(copy);
  assert.ok(source.newerOnGpu);
  assert.deepEqual(draw(), [GREEN, GREEN, BLUE, BLUE]);
  assert.equal(reads, 1);
  assert.ok(!source.newerOnGpu);
  // Drawn again with nothing drawn into it since, it is not read again.
  assert.deepEqual(draw(), [GREEN, GREEN, BLUE, BLUE]);
  assert.equal(reads, 1);

  onGpu = Uint32Array.of(RED, RED, RED, RED);
  source.drawnOnGpu(copy);
  assert.deepEqual(draw(), [RED, RED, RED, RED]);
  assert.equal(reads, 2);
  assert.equal(drawer.unsupported, 0);
  drawer.destroy();
});

test("a texture limit below the draw's samples takes fewer, as on a GPU", () => {
  assert.throws(() => cpuDrawer({ textureLimit: 40000 }), RangeError);
  const fine = cpuDrawer();
  const coarse = cpuDrawer({ textureLimit: 20 });
  const shape = square(undefined, 2.3, 3.6);
  // 20 pixels at 4 samples a side is past 20, at 1 not: drawn at 1, its edges not averaged.
  const a = fine.snapshot(shape, identity, 20, 20, 4);
  const b = coarse.snapshot(shape, identity, 20, 20, 4);
  const c = fine.snapshot(shape, identity, 20, 20, 1);
  assert.notDeepEqual(a, b);
  assert.deepEqual(b, c);
  assert.equal(coarse.refused, 0);

  // Past it even at a sample a pixel: drawn as nothing, as on a GPU, and counted as refused.
  const store = new BitmapStore(30, 10, true, 0xff00ff00);
  const wide = { a: 2.5, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  drawDisplayObject(coarse, store, square(), wide, null, "normal", null, 4);
  assert.ok(store.pixels.every((p) => p === 0xff00ff00));
  assert.deepEqual(Array.from(new Set(coarse.snapshot(shape, identity, 21, 4, 1))), [0]);
  assert.equal(coarse.refused, 2);
  assert.equal(coarse.unsupported, 0);
  fine.destroy();
  coarse.destroy();
});

test("an identity filter on a shape at the texture limit still draws every pixel", () => {
  const shape = square(undefined, 0, 0);
  const scene = new Container();
  scene.addChildAt(shape, 0);
  for (const filter of [
    { ...filterDefaults("convolution"), matrixX: 1, matrixY: 1, matrix: [1], divisor: 1 },
    {
      ...filterDefaults("displacementMap"),
      mapBitmap: { $store: new BitmapStore(10, 10, true, 0xff808080) },
      componentX: 1,
      componentY: 2,
      scaleX: 1,
      scaleY: 1,
    },
  ]) {
    shape.filters = [filter];
    for (const n of [1, 2, 4]) {
      for (const limit of [10, 15, 16]) {
        const drawer = cpuDrawer({ textureLimit: limit * n });
        const pixels = drawer.snapshot(scene, identity, 10, 10, n);
        assert.equal(drawer.unsupported + drawer.refused, 0);
        assert.ok(
          pixels.every((p) => p === RED),
          `${filter.kind} at ${n}, room ${limit}`,
        );
        drawer.destroy();
      }
    }
  }
});

test("a filter's border can reach the bitmap from a shape outside it", () => {
  const green = 0xff00ff00;
  const shift = {
    ...filterDefaults("displacementMap"),
    mapBitmap: { $store: new BitmapStore(10, 10, true, 0xff808080) },
    componentX: 1,
    componentY: 2,
    scaleX: 8,
    scaleY: 0,
    mode: "color",
    color: 0x00ff00,
    alpha: 1,
  };
  const convolve = {
    ...filterDefaults("convolution"),
    matrixX: 5,
    matrixY: 1,
    matrix: [0, 0, 1, 0, 0],
    divisor: 1,
    preserveAlpha: false,
    clamp: false,
    color: 0x00ff00,
    alpha: 1,
  };
  const biased = { ...convolve, clamp: true, bias: 120 };
  // SwiftShader at this cap leaves a box zero pixels wide on the
  // right, or one pixel inside out on the left. Its padding is visible.
  for (const n of [1, 2, 4]) {
    const drawer = cpuDrawer({ textureLimit: 20 * n });
    for (const [x, filter, from, to, color] of [
      [11, shift, 8, 10, green],
      [-12, shift, 0, 1, green],
      [11, convolve, 9, 10, green],
      [-12, convolve, 0, 1, green],
      [11, biased, 9, 10, 0x78383838],
      [-12, biased, 0, 1, 0x78383838],
    ] as const) {
      const scene = new Container();
      const shape = square(undefined, x, 0);
      shape.filters = [filter];
      scene.addChildAt(shape, 0);
      const pixels = drawer.snapshot(scene, identity, 10, 10, n);
      assert.equal(drawer.unsupported + drawer.refused, 0);
      assert.ok(
        pixels.every((p, i) => p === (i % 10 >= from && i % 10 < to ? color : 0)),
        `${filter.kind} at x=${x}, ${n} samples a side`,
      );
    }
    drawer.destroy();
  }
});

test("a distant shadow cannot allocate a layer larger than the raster arena", () => {
  const drawer = cpuDrawer();
  const scene = new Container();
  const child = square();
  scene.addChildAt(child, 0);
  child.filters = [{ ...filterDefaults("dropShadow"), distance: 50000 }];
  const original = globalThis.Uint32Array;
  try {
    // Intercept the request before a regression could try to touch almost 4 GiB.
    globalThis.Uint32Array = new Proxy(original, {
      construct(target, args) {
        if (typeof args[0] === "number" && args[0] >= 32 << 20) {
          assert.fail(`requested ${args[0]} pixels`);
        }

        return Reflect.construct(target, args);
      },
    });
    assert.ok(drawer.snapshot(scene, identity, 20, 20, 1).every((p) => p === 0));
    assert.equal(drawer.refused, 1);
    assert.equal(drawer.unsupported, 0);
    assert.equal(drawer.held, false);
    child.filters = [];
    assert.equal(drawer.snapshot(scene, identity, 20, 20, 1)[4 * 20 + 4], RED);
  } finally {
    globalThis.Uint32Array = original;
    drawer.destroy();
  }
});

test("successive bitmap draws release their planes without waiting for a stage frame", () => {
  const drawer = cpuDrawer();
  const state = drawer as unknown as {
    view: { keeps: { count: number } };
    backend: { textureBytes: number; outputs: { keptBytes: number } };
  };
  for (let i = 0; i < 10; i++) {
    const source = new Container();
    const shape = square();
    shape.set3D("rotationY", 3);
    source.addChildAt(shape, 0);
    assert.equal(drawer.snapshot(source, identity, 20, 20, 1)[8 * 20 + 7], RED);
    assert.equal(state.view.keeps.count, 0);
    // The next draw takes the removals, even if its own plane reuses an id.
    assert.equal(state.backend.outputs.keptBytes, 12 * 12 * 4);
    assert.equal(state.backend.textureBytes, state.backend.outputs.keptBytes);
  }

  drawer.snapshot(square(), identity, 20, 20, 1);
  assert.equal(state.backend.outputs.keptBytes, 0);
  assert.equal(state.backend.textureBytes, 0);
  assert.equal(drawer.unsupported + drawer.refused, 0);
  drawer.destroy();
});

test("a projected filter's texels do not count as filtered pixels of the final draw", () => {
  const source = new Container();
  const shape = square();
  shape.filters = [{ ...filterDefaults("blur"), blurX: 2, blurY: 2 }];
  shape.set3D("rotationY", 3);
  source.addChildAt(shape, 0);
  for (const textureLimit of [20, 100]) {
    const drawer = cpuDrawer({ textureLimit });
    assert.equal(drawer.snapshot(source, identity, 20, 20, 1)[8 * 20 + 7], RED);
    assert.equal(drawer.filteredPixels, 0);
    assert.deepEqual(drawer.filteredRects, []);
    assert.equal(drawer.unsupported + drawer.refused, 0);
    drawer.destroy();
  }
});

test("a draw's filtered layers are its own, none for one too large to draw", () => {
  const drawer = cpuDrawer({ textureLimit: 40 });
  const blurred = new Container();
  const child = square();
  child.filters = [{ ...filterDefaults("blur"), blurX: 4, blurY: 4 }];
  blurred.addChildAt(child, 0);
  drawer.snapshot(blurred, identity, 20, 20, 1);
  assert.equal(drawer.filteredRects.length, 4);

  // Past the limit the backend never runs: no rects, not the last draw's.
  drawer.snapshot(blurred, identity, 41, 20, 1);
  assert.equal(drawer.filteredRects.length, 0);
  drawer.snapshot(blurred, identity, 20, 20, 1);
  assert.equal(drawer.filteredRects.length, 4);
  drawer.snapshot(square(), identity, 20, 20, 1);
  assert.equal(drawer.filteredRects.length, 0);
  drawer.destroy();
});

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

/** A 20 pixel red square, shape 1. */
const redSquare = w.shape({
  id: 1,
  bounds: [0, 400, 0, 400],
  fills: [0xff0000],
  paths: [
    {
      fill1: 1,
      commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [400, 400] }, { line: [0, 400] }],
    },
  ],
});

/**
 * An AVM1 SWF 8 whose root places `a`, a clip of the red square, at (10,
 * 5) and runs `source` on its first frame, played with a CPU drawer as
 * AVM1's: what it traced, the drawer, the player, and how many frames the
 * player told the drawer of.
 */
async function avm1Play(source: string) {
  const swf = w.swf({
    version: 8,
    width: 40,
    height: 30,
    frameCount: 1,
    tags: [
      redSquare,
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "a", matrix: { tx: 200, ty: 100 } }),
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const errors: unknown[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
  });
  const player = new Player(swf, null, avm1);
  const drawer = cpuDrawer();
  const told = { frames: 0 };
  const frame = drawer.frame.bind(drawer);
  drawer.frame = () => {
    told.frames++;
    frame();
  };
  avm1.drawer = drawer;
  await player.start();
  assert.deepEqual(errors, []);
  return { lines, drawer, player, told };
}

// In decimal: AVM1's toString(16) casts to int.
const px = `function px(b, x, y) { var p = b.getPixel32(x, y); return p < 0 ? p + 4294967296 : p; }
var b = new flash.display.BitmapData(40, 30, true, 0);
`;

test("AVM1's BitmapData.draw draws through the same drawer", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}b.draw(this);
trace(px(b, 15, 10) + " " + px(b, 5, 5) + " " + px(b, 30, 10));`);
  assert.deepEqual(lines, [`${RED} 0 0`]);
  assert.equal(drawer.unsupported, 0);
  player.destroy();
  drawer.destroy();
});

test("a clip in a blend mode is composited by AVM1's draw, and one filtered is filtered", async () => {
  // Difference onto a clear bitmap: the clip's own red.
  const blended = await avm1Play(`${px}a.blendMode = "difference";
b.draw(this); trace(px(b, 15, 10));`);
  assert.deepEqual(blended.lines, [`${RED}`]);
  assert.equal(blended.drawer.unsupported, 0);
  blended.player.destroy();
  blended.drawer.destroy();

  // Blurred: the square's inside red still, as adl draws it.
  const { lines, drawer, player } =
    await avm1Play(`${px}a.filters = [new flash.filters.BlurFilter()];
b.draw(this); trace(px(b, 15, 10));`);
  assert.deepEqual(lines, [`${RED}`]);
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  player.destroy();
  drawer.destroy();
});

test("a mask keeps AVM1's draw to the pixels it covers", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}this.createEmptyMovieClip("m", 9);
m.beginFill(0); m.moveTo(12, 7); m.lineTo(20, 7); m.lineTo(20, 15); m.lineTo(12, 15); m.endFill();
a.setMask(m);
b.draw(this);
trace([px(b, 12, 7), px(b, 19, 14), px(b, 11, 7), px(b, 20, 14), px(b, 12, 15), px(b, 12, 6)].join(" "));`);
  assert.deepEqual(lines, [`${RED} ${RED} 0 0 0 0`]);
  assert.equal(drawer.unsupported + drawer.refused, 0);
  player.destroy();
  drawer.destroy();
});

test("a clip scaled under a nine-slice grid is drawn in its slices", async () => {
  // The 20 pixel square half as wide again: its sides' 5 pixels kept, its middle stretched.
  const { lines, drawer, player } =
    await avm1Play(`${px}a.scale9Grid = new flash.geom.Rectangle(5, 5, 10, 10);
a._xscale = 150;
b.draw(this);
trace([px(b, 10, 5), px(b, 24, 15), px(b, 39, 24), px(b, 9, 5), px(b, 10, 25)].join(" "));`);
  assert.deepEqual(lines, [`${RED} ${RED} ${RED} 0 0`]);
  assert.equal(drawer.unsupported + drawer.refused, 0);
  player.destroy();
  drawer.destroy();
});

test("device text, with no canvas in node, is left out, the rest drawn, and counted", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}this.createTextField("t", 5, 0, 0, 40, 20);
t.text = "WWWW"; b.draw(t); trace(px(b, 2, 5));
b.draw(this); trace(px(b, 15, 10));`);
  assert.deepEqual(lines, ["0", `${RED}`]);
  assert.equal(drawer.unsupported, 2);
  for (let i = 0; i < 3; i++) {
    const frame = drawer.render(player);
    assert.ok(frame?.missingDeviceText);
    assert.equal(frame.pixels[10 * frame.width + 15], RED);
    assert.equal(drawer.unsupported, 3 + i);
  }

  player.destroy();
  drawer.destroy();
});

test("a projected bitmap reports missing text on reuse until it is drawn without the text", async () => {
  const { drawer, player } = await avm1Play(`a.createTextField("t", 5, 0, 0, 40, 20);
a.t.text = "WWWW";`);
  const clip = player.root.children[0];
  assert.ok(clip instanceof Container);
  clip.set3D("rotationY", 3);
  for (let i = 0; i < 3; i++) {
    assert.equal(drawer.render(player)?.missingDeviceText, true);
    assert.equal(drawer.unsupported, i + 1);
  }

  assert.equal(clip.children[1].name, "t");
  clip.removeChild(clip.children[1]);
  assert.equal(drawer.render(player)?.missingDeviceText, false);
  assert.equal(drawer.render(player)?.missingDeviceText, false);
  assert.equal(drawer.unsupported, 3);
  player.destroy();
  drawer.destroy();
});

test("a kept filter reports the device text left out when it was drawn", async () => {
  const { drawer, player } = await avm1Play(`a.createTextField("t", 5, 0, 0, 40, 20);
a.t.text = "WWWW";
a.filters = [new flash.filters.BlurFilter()];`);
  for (let i = 0; i < 3; i++) {
    assert.ok(drawer.render(player)?.missingDeviceText);
    assert.equal(drawer.filteredRects.length, i === 0 ? 4 : 0);
    assert.equal(drawer.unsupported, i + 1);
  }

  player.destroy();
  drawer.destroy();
});

test("the player tells the drawer its frames; idle, its kernel's instance goes", async () => {
  const { player, drawer, told } = await avm1Play(`${px}b.draw(this);`);
  assert.ok(drawer.held);
  const before = told.frames;
  player.tick();
  assert.equal(told.frames, before + 1);

  // Kept while frames with no draw are few, let go of after 120 of them.
  for (let i = 0; i < 100; i++) {
    player.tick();
  }

  assert.ok(drawer.held);
  for (let i = 0; i < 30; i++) {
    player.tick();
  }

  assert.ok(!drawer.held);

  // The next draw makes another, the registries having let go of what no draw used meanwhile.
  const again = drawer.snapshot(player.root, identity, 40, 30, 4);
  assert.equal(again[10 * 40 + 15], RED);
  assert.ok(drawer.held);
  player.destroy();
  drawer.destroy();
});

type Gradient = Extract<Paint, { type: "gradient" }>;
type GradientMatrix = Gradient["matrix"];

/** A ramp whose entries name themselves: black to red, entry i's red i. */
const ENTRIES = [
  { ratio: 0, color: 0xff000000 },
  { ratio: 255, color: RED },
];
/** Stops of several colours, one half transparent. */
const COLOURS = [
  { ratio: 0, color: 0xffff0000 },
  { ratio: 60, color: 0xff20c040 },
  { ratio: 150, color: 0x800000ff },
  { ratio: 255, color: 0xffffffff },
];

/** A gradient's fill of a rectangle from the origin, `width` by `height`. */
function gradientShape(paint: Gradient, width: number, height: number): ShapeObject {
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  drawing.beginFill(paint);
  drawing.drawRect(0, 0, width, height);
  drawing.endFill();
  shape.drawing = drawing;
  return shape;
}

/** The gradient square over a box of `width` by `height` at (x, y), turned by `turn`. */
function boxOf(width: number, height: number, turn = 0, x = 0, y = 0): GradientMatrix {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return {
    a: (cos * width) / 1638.4,
    b: (sin * width) / 1638.4,
    c: (-sin * height) / 1638.4,
    d: (cos * height) / 1638.4,
    tx: x + width / 2,
    ty: y + height / 2,
  };
}

/** Entry `p` of a ramp spread 0 pad, 1 reflect, 2 repeat, no lower than `least`. */
function spreadOf(p: number, spread: number, least = 0): number {
  const wrapped =
    spread === 2
      ? ((p % 256) + 256) % 256
      : spread === 1
        ? (511 - Math.abs(511 - 2 * (((p % 512) + 512) % 512))) >> 1
        : Math.max(0, Math.min(255, p));

  return Math.max(least, wrapped);
}

/**
 * How far a single float's place may lie from the reference's, in doubles,
 * for each unit of the largest place among the shape's corners: the
 * corners' places are single floats, and each sample's is found between
 * them in single floats, some tens of a float's last place.
 */
const FLOAT_ERROR = 4e-6;

/** The corners of a shape `width` by `height` from the origin, each half a pixel back, as a fill samples. */
function cornersOf(width: number, height: number): number[][] {
  return [
    [-0.5, -0.5],
    [width - 0.5, -0.5],
    [width - 0.5, height - 0.5],
    [-0.5, height - 0.5],
  ];
}

test("a linear gradient is its ramp's entries along its square, each pixel's at its top left corner", () => {
  // The square over 256 pixels from the origin: pixel x reads entry x, as Flash's ramps are
  // read back entry by entry (the gradient-ramps case), through the ramp rampOf builds of
  // the stops, in RGB and spanned in linear light.
  const drawer = cpuDrawer();
  for (const linearRgb of [false, true]) {
    const stops = COLOURS.map((stop) => ({ ...stop, color: (stop.color | 0xff000000) >>> 0 }));
    const paint: Gradient = {
      type: "gradient",
      radial: false,
      focal: 0,
      stops,
      spread: 0,
      linearRgb,
      matrix: boxOf(256, 2),
    };
    const pixels = drawer.snapshot(gradientShape(paint, 256, 2), identity, 256, 2, 1);
    const colors = ramp(stops, linearRgb);
    assert.deepEqual(Array.from(pixels.subarray(0, 256)), Array.from(colors));
    assert.deepEqual(Array.from(pixels.subarray(256)), Array.from(colors));
  }

  // Squares of other sizes, turned and moved, the three spreads: each pixel the entry of the
  // place at its top left corner (index), or the one beside it where that place is within a
  // single float's error of the edge between two; and before the ramp's start, reflected or
  // repeated, the entry after within a 256th of its edge, as SwiftShader's sampler cuts a place
  // in 65536ths of the ramp toward zero (docs/cpu-raster.md, section 3), which the CPU follows.
  let pixelsRead = 0;
  let onEdges = 0;
  const [width, height] = [90, 40];
  const cases = [
    { m: boxOf(70, 70, 0, 7.3, 0), spread: 0 },
    { m: boxOf(33.7, 20, 0.5, 20, 9), spread: 1 },
    { m: boxOf(21.3, 50, -1.1, 40, 3), spread: 2 },
    { m: boxOf(300, 300, 2.9, -90, -200), spread: 0 },
    { m: boxOf(12.5, 12.5, Math.PI / 2, 31, 2), spread: 1 },
    { m: boxOf(1000, 4, 0.01, -400, 5), spread: 2 },
  ];
  for (const { m, spread } of cases) {
    const paint: Gradient = {
      type: "gradient",
      radial: false,
      focal: 0,
      stops: ENTRIES,
      spread,
      linearRgb: false,
      matrix: m,
    };
    const pixels = drawer.snapshot(gradientShape(paint, width, height), identity, width, height, 1);
    const det = m.a * m.d - m.b * m.c;
    // The place along the square in entries: x through the matrix's inverse, 0 to 256 across it.
    const placeAt = (x: number, y: number) =>
      (((m.d * (x - m.tx) - m.c * (y - m.ty)) / det + 819.2) / 1638.4) * 256;
    const error =
      FLOAT_ERROR *
      Math.max(256, ...cornersOf(width, height).map(([x, y]) => Math.abs(placeAt(x, y))));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const place = placeAt(x, y);
        const drawn = (pixels[y * width + x] >>> 16) & 0xff;
        assert.equal(pixels[y * width + x] >>> 24, 0xff);
        pixelsRead++;
        if (drawn === index(place / 256, spread)) {
          continue;
        }

        onEdges++;
        const cut = place < 0 ? 1 / 256 : 0;
        const beside = [
          spreadOf(Math.floor(place - error), spread),
          spreadOf(Math.floor(place + error + cut), spread),
        ];
        assert.ok(beside.includes(drawn), `(${x}, ${y}): entry ${drawn} at place ${place}`);
      }
    }
  }

  assert.equal(pixelsRead, cases.length * width * height);
  assert.ok(onEdges < pixelsRead / 200, `${onEdges} of ${pixelsRead} pixels on an entry's edge`);
  assert.equal(drawer.unsupported + drawer.refused, 0);
  drawer.destroy();
});

test("a radial gradient is radialPixels', each pixel's place about the focal point rounded to its entry", () => {
  const drawer = cpuDrawer();
  const [width, height] = [80, 60];
  const region = { x: 0, y: 0, width, height };
  let pixelsRead = 0;
  let onEdges = 0;
  const cases = [
    { m: boxOf(60, 60, 0, 10, 0), focal: 0, spread: 0 },
    { m: boxOf(60, 60, 0, 10, 0), focal: 0, spread: 1 },
    { m: boxOf(47, 31, 0.6, 12, 9), focal: 0.5, spread: 0 },
    { m: boxOf(47, 31, 0.6, 12, 9), focal: -0.75, spread: 2 },
    { m: boxOf(25, 25, -2, 30, 20), focal: 1, spread: 1 },
    { m: boxOf(25, 25, -2, 30, 20), focal: -1, spread: 0 },
    { m: boxOf(400, 300, 1, -100, -100), focal: 0.99, spread: 0 },
    { m: boxOf(13, 90, 0.2, 33, -10), focal: 0, spread: 2 },
    { m: boxOf(13, 90, 0.2, 33, -10), focal: 0.3, spread: 1 },
    // Collapsed, the square has no inverse: the centre's entry throughout, but for a padded one
    // about its centre (collapsed-gradients.ts).
    { m: { a: 0, b: 0, c: 0, d: 0, tx: 20, ty: 20 }, focal: 0, spread: 1 },
    { m: { a: 0.02, b: 0.01, c: 0.04, d: 0.02, tx: -300, ty: 0 }, focal: 0.5, spread: 2 },
  ];
  for (const { m, focal, spread } of cases) {
    const entries = ramp(ENTRIES, false);
    const fill = { radial: true, focal, spread };
    const paint: Gradient = {
      type: "gradient",
      ...fill,
      stops: ENTRIES,
      linearRgb: false,
      matrix: m,
    };
    const pixels = drawer.snapshot(gradientShape(paint, width, height), identity, width, height, 1);
    const expected = radialPixels(entries, m, focal, spread, region, width, height);
    const det = m.a * m.d - m.b * m.c || Number.POSITIVE_INFINITY;
    const least = leastEntry(fill);
    const drawn = drawnFocal(focal);
    // A point of the shape on the gradient's square, a unit its radius, as radialPixels finds it.
    const squareAt = (x: number, y: number) => {
      const [sx, sy] = [x - m.tx, y - m.ty];
      return [(m.d * sx - m.c * sy) / det / 819.2, (m.a * sy - m.b * sx) / det / 819.2];
    };
    const error =
      FLOAT_ERROR *
      Math.max(1, ...cornersOf(width, height).flatMap(([x, y]) => squareAt(x, y).map(Math.abs)));
    let apart = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = y * width + x;
        pixelsRead++;
        if (pixels[at] === expected[at]) {
          continue;
        }

        // Another entry than radialPixels' only where a point within a single float's error of
        // the pixel's on the square has it: beside the edge between two entries.
        apart++;
        const [px, py] = squareAt(x, y);
        let [from, to] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
        for (const [ex, ey] of [
          [0, 0],
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ]) {
          const place = radialPlace(px + ex * error, py + ey * error, drawn) * 256 + 0.5;
          from = Math.min(from, place * (1 - FLOAT_ERROR) - FLOAT_ERROR);
          to = Math.max(to, place * (1 + FLOAT_ERROR) + FLOAT_ERROR);
        }

        const entry = (pixels[at] >>> 16) & 0xff;
        let found = false;
        for (let p = Math.floor(from); !found && p <= Math.floor(to); p++) {
          found = spreadOf(p, spread, least) === entry;
        }

        assert.ok(
          pixels[at] >>> 24 === 0xff && found,
          `focal ${focal}, spread ${spread}, (${x}, ${y}): entry ${entry}, places ${from} to ${to}`,
        );
      }
    }

    onEdges += apart;
    // The colours themselves, half transparent among them, spanned in linear light: exactly
    // radialPixels' wherever the entries were.
    const stops = COLOURS;
    const colours = drawer.snapshot(
      gradientShape({ ...paint, stops, linearRgb: true }, width, height),
      identity,
      width,
      height,
      1,
    );
    const colors = ramp(stops, true);
    for (let at = 0; at < width * height; at++) {
      const entry = (pixels[at] >>> 16) & 0xff;
      assert.equal(colours[at], straightOver(colors[entry]), `pixel ${at}, entry ${entry}`);
    }
  }

  assert.equal(pixelsRead, cases.length * width * height);
  assert.ok(onEdges < pixelsRead / 200, `${onEdges} of ${pixelsRead} pixels on an entry's edge`);
  assert.equal(drawer.unsupported + drawer.refused, 0);
  drawer.destroy();
});

/**
 * A ramp's entry, premultiplied as Flash premultiplies it, as the fill
 * program draws it over nothing: made straight, a channel at a time, and
 * premultiplied again by the blend unit, as a bitmap's texel is.
 */
function straightOver(entry: number): number {
  const alpha = entry >>> 24;
  if (alpha === 0) {
    return 0;
  }

  const channel = (shift: number) => {
    const straight = Math.fround(
      Math.fround(((entry >>> shift) & 0xff) / 255) / Math.fround(alpha / 255),
    );
    return Math.round(Math.min(1, straight) * Math.fround(alpha / 255) * 255);
  };

  return ((alpha << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)) >>> 0;
}

test("a gradient under a colour transform that clamps a stop is the ramp of the stops transformed", () => {
  // Flash transforms the stops and spans the ramp between them (transformsStops): the draw's
  // colour transform adding red past a byte, the ramp is built again of the stops clamped.
  const drawer = cpuDrawer();
  const stops = [
    { ratio: 0, color: 0xff800000 },
    { ratio: 255, color: 0xffff00ff },
  ];
  const paint: Gradient = {
    type: "gradient",
    radial: false,
    focal: 0,
    stops,
    spread: 0,
    linearRgb: false,
    matrix: boxOf(256, 1),
  };
  const ct = { rMul: 1, gMul: 1, bMul: 0.5, aMul: 1, rAdd: 100, gAdd: 0, bAdd: 0, aAdd: 0 };
  const store = new BitmapStore(256, 1, true, 0);
  const shape = gradientShape(paint, 256, 1);
  const parent = new Container();
  parent.addChildAt(shape, 0);
  shape.colorTransform = ct;
  drawDisplayObject(drawer, store, parent, identity, null, "normal", null, 1);
  const moved = stops.map(({ ratio, color }) => ({
    ratio,
    color:
      (0xff000000 |
        (Math.min(255, ((color >>> 16) & 0xff) + 100) << 16) |
        Math.floor((color & 0xff) * 0.5)) >>>
      0,
  }));
  assert.deepEqual(Array.from(store.pixels), Array.from(ramp(moved, false)));
  // And drawn itself, its own colour transform no part of the draw: the stops' own ramp.
  const plain = new BitmapStore(256, 1, true, 0);
  drawDisplayObject(drawer, plain, shape, identity, null, "normal", null, 1);
  assert.deepEqual(Array.from(plain.pixels), Array.from(ramp(stops, false)));
  assert.equal(drawer.unsupported + drawer.refused, 0);
  drawer.destroy();
});
