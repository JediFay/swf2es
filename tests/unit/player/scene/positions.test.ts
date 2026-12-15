import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import { BitmapObject, Container } from "../../../../packages/player/dist/display/display.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { pointerTarget } from "../../../../packages/player/dist/input/hit-test.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import { CpuBackend } from "../../../../packages/render/dist/cpu/index.js";

const width = 128;
const height = 32;
const red = 0xffff0000;
const at = (tx: number, ty = 0) => ({ a: 1, b: 0, c: 0, d: 1, tx, ty });

function scene() {
  const backend = new CpuBackend();
  const view = new RenderView({ width, height, backend, checked: true });
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const sprite = new Container();
  sprite.object = { $display: sprite } as never;
  stage.addChildAt(sprite, 0);
  const marker = new BitmapObject(new BitmapStore(4, 4, true, red));
  sprite.addChildAt(marker, 0);
  const draw = (mode?: "midpoint" | "sample") => {
    const moved = view.render(stage, mode);
    const pixels = backend.takeFrame();
    assert.ok(pixels);

    return { moved, first: pixels.indexOf(red) };
  };

  return { backend, view, stage, sprite, marker, draw };
}

test("a halfway presentation changes only the stage pixels, then lands even when movement stops", (t) => {
  const { view, stage, sprite, draw } = scene();
  t.after(() => view.destroy());
  assert.deepEqual(draw("sample"), { moved: false, first: 0 });
  sprite.setMatrix(at(24, 8));
  assert.deepEqual(draw("midpoint"), { moved: true, first: 4 * width + 12 });
  assert.equal(view.unchanged(stage), false);
  assert.deepEqual(sprite.matrix, at(24, 8));
  assert.equal(pointerTarget(stage, 14, 6, width, height), stage);
  assert.equal(pointerTarget(stage, 26, 10, width, height), sprite);

  const snapshot = new BitmapStore(width, height, true, 0);
  drawDisplayObject(view, snapshot, stage, at(0), null, "normal", null, 1);
  assert.equal(snapshot.getPixel32(14, 6), 0);
  assert.equal(snapshot.getPixel32(26, 10), red);
  assert.deepEqual(draw("sample"), { moved: false, first: 8 * width + 24 });
  assert.equal(view.unchanged(stage), true);

  for (let i = 0; i < 4; i++) {
    assert.deepEqual(draw("midpoint"), { moved: false, first: 8 * width + 24 });
  }
});

test("filtered bitmaps land with their effects at the midpoint and the end", (t) => {
  for (const kind of ["glow", "blur", "dropShadow"] as const) {
    const actual = scene();
    const reference = scene();
    for (const { view, marker } of [actual, reference]) {
      t.after(() => view.destroy());
      view.background = 0x102030;
      marker.filters = [{ ...filterDefaults(kind), blurX: 4, blurY: 4 }];
      marker.blendMode = kind === "glow" ? "add" : "normal";
      marker.setMatrix(at(8, 8));
    }

    actual.draw("sample");
    reference.draw();
    for (const x of [24, 40, 56, 72]) {
      actual.marker.setMatrix(at(x, 8));
      for (const mode of ["midpoint", "sample"] as const) {
        reference.marker.setMatrix(at(mode === "midpoint" ? x - 8 : x, 8));
        reference.view.render(reference.stage);
        assert.equal(actual.view.render(actual.stage, mode), mode === "midpoint");
        const expected = reference.backend.takeFrame();
        assert.ok(expected?.some((pixel) => pixel !== expected[0]));
        assert.deepEqual(actual.backend.takeFrame(), expected, kind);
        assert.equal(actual.marker.matrix.tx, x);
      }
    }
  }
});

test("nested motion composes under scale and a regular draw restores exact spans", (t) => {
  const { view, sprite, marker, draw } = scene();
  t.after(() => view.destroy());
  sprite.setMatrix({ ...at(0), a: 2 });
  draw("sample");
  for (let i = 1; i <= 8; i++) {
    sprite.setMatrix({ ...at(4 * i), a: 2 });
    marker.setMatrix(at(2 * i));
    assert.deepEqual(draw("midpoint"), { moved: true, first: 8 * i - 4 });
    assert.deepEqual(draw("sample"), { moved: false, first: 8 * i });
  }

  marker.setMatrix(at(20));
  assert.deepEqual(draw(), { moved: false, first: 72 });
  marker.setMatrix(at(24));
  assert.deepEqual(draw("midpoint"), { moved: false, first: 80 });
});

test("teleports, new parents, returning objects and changes beyond translation snap into place", (t) => {
  const { view, stage, sprite, marker, draw } = scene();
  t.after(() => view.destroy());
  draw("sample");
  marker.setMatrix(at(90));
  assert.deepEqual(draw("midpoint"), { moved: false, first: 90 });
  marker.setMatrix({ ...at(80), a: 2 });
  assert.deepEqual(draw("midpoint"), { moved: false, first: 80 });
  const next = new Container();
  stage.addChildAt(next, 1);
  next.addChildAt(marker, 0);
  marker.setMatrix({ ...at(70), a: 2 });
  assert.deepEqual(draw("midpoint"), { moved: false, first: 70 });
  next.setVisible(false);
  assert.deepEqual(draw("midpoint"), { moved: false, first: -1 });
  next.setVisible(true);
  marker.setMatrix({ ...at(60), a: 2 });
  assert.deepEqual(draw("midpoint"), { moved: false, first: 60 });
  next.setMask(sprite);
  marker.setMatrix({ ...at(50), a: 2 });
  assert.equal(draw("midpoint").moved, false);
});

test("a moving parent carries its child's mask along with it", (t) => {
  const { view, sprite, marker, draw } = scene();
  t.after(() => view.destroy());
  const mask = new BitmapObject(new BitmapStore(2, 4, true, 0xff000000));
  mask.setMatrix(at(1));
  sprite.addChildAt(mask, 1);
  marker.setMask(mask);
  assert.deepEqual(draw("sample"), { moved: false, first: 1 });
  sprite.setMatrix(at(20));
  assert.deepEqual(draw("midpoint"), { moved: true, first: 11 });
  assert.deepEqual(draw("sample"), { moved: false, first: 21 });
});

test("a mask in a later sibling samples its moving parent only once", (t) => {
  const { view, stage, sprite, marker, draw } = scene();
  t.after(() => view.destroy());
  const sibling = new Container();
  stage.addChildAt(sibling, 1);
  const mask = new BitmapObject(new BitmapStore(2, 4, true, 0xff000000));
  mask.setMatrix(at(1));
  sibling.addChildAt(mask, 0);
  marker.setMask(mask);
  assert.deepEqual(draw("sample"), { moved: false, first: 1 });
  for (let i = 1; i <= 4; i++) {
    sprite.setMatrix(at(20 * i));
    sibling.setMatrix(at(20 * i));
    assert.deepEqual(draw("midpoint"), { moved: true, first: 20 * i - 9 });
    assert.deepEqual(draw("sample"), { moved: false, first: 20 * i + 1 });
    assert.deepEqual(mask.matrix, at(1));
  }
});
