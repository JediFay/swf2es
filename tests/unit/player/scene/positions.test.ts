import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import {
  BitmapObject,
  CONTENT,
  Container,
} from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { ShapeObject } from "../../../../packages/player/dist/display/shapeobject.js";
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
    const moved = view.renderPositions(stage, mode);
    const pixels = backend.takeFrame();
    assert.ok(pixels);

    return { moved, first: pixels.indexOf(red) };
  };

  return { backend, view, stage, sprite, marker, draw };
}

test("the stage and its midpoint read a host subclass's own matrix field", (t) => {
  class Marker extends BitmapObject {
    override matrix = at(12);
  }

  const backend = new CpuBackend();
  const view = new RenderView({ width, height, backend, checked: true });
  t.after(() => view.destroy());
  const stage = new Container();
  const mark = new Marker(new BitmapStore(4, 4, true, red));
  stage.addChildAt(mark, 0);
  mark.matrix.tx += 2;
  view.renderPositions(stage, "sample");
  assert.equal(backend.takeFrame()?.indexOf(red), 14);

  mark.setMatrix(at(22));
  assert.equal(mark.matrix.tx, 22);
  assert.ok(view.renderPositions(stage, "midpoint"));
  assert.equal(backend.takeFrame()?.indexOf(red), 18);
  view.render(stage);
  assert.equal(backend.takeFrame()?.indexOf(red), 22);
});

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
        assert.equal(actual.view.renderPositions(actual.stage, mode), mode === "midpoint");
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

test("a turn across 180 degrees takes the short arc and averages the two scales", (t) => {
  const actual = scene();
  const reference = scene();
  for (const { view, marker } of [actual, reference]) {
    t.after(() => view.destroy());
    marker.setMatrix(at(16, 2));
  }

  const sprite = actual.sprite;
  sprite.setMatrix(at(52, 16));
  sprite.setRotation(170);
  actual.draw("sample");
  sprite.setMatrix({ ...sprite.matrix, tx: 60 });
  sprite.setRotation(-170);
  sprite.setScaleX(1.4);
  sprite.setScaleY(0.8);
  const end = { ...sprite.matrix };
  reference.sprite.setMatrix({ ...at(56, 16), a: -1.2, d: -0.9 });
  reference.view.render(reference.stage);
  assert.equal(actual.view.renderPositions(actual.stage, "midpoint"), true);
  assert.deepEqual(actual.backend.takeFrame(), reference.backend.takeFrame());
  assert.deepEqual(sprite.matrix, end);
  reference.sprite.setMatrix(end);
  reference.view.render(reference.stage);
  assert.equal(actual.view.renderPositions(actual.stage, "sample"), false);
  assert.deepEqual(actual.backend.takeFrame(), reference.backend.takeFrame());
});

test("a gradient whose matrix is singular draws as its turn on screen has it, halfway too", (t) => {
  const degrees = (n: number) => {
    const [cos, sin] = [Math.cos((n * Math.PI) / 180), Math.sin((n * Math.PI) / 180)];
    return { a: cos, b: sin, c: -sin, d: cos, tx: 64, ty: 16 };
  };
  const [actual, reference] = [scene(), scene()];
  for (const { view, sprite, marker } of [actual, reference]) {
    t.after(() => view.destroy());
    sprite.removeChild(marker);
    for (const radial of [false, true]) {
      const shape = new ShapeObject(null, "script");
      shape.drawing = new Drawing();
      shape.drawing.beginFill({
        type: "gradient",
        radial,
        focal: 0,
        stops: [
          { ratio: 0, color: red },
          { ratio: 255, color: 0xff0000ff },
        ],
        spread: 0,
        linearRgb: false,
        matrix: { a: 1 / 32, b: 0, c: 0, d: 0, tx: 0, ty: 0 },
      });
      shape.drawing.drawRect(radial ? 0 : -20, -10, 20, 20);
      sprite.addChildAt(shape, 0);
    }
  }

  const pictures = new Set<string>();
  actual.sprite.setMatrix(degrees(0));
  actual.draw("sample");
  let before = 0;
  for (const turned of [20, 40, 20, 0]) {
    actual.sprite.setMatrix(degrees(turned));
    for (const mode of ["midpoint", "sample"] as const) {
      reference.sprite.setMatrix(degrees(mode === "midpoint" ? (before + turned) / 2 : turned));
      reference.view.render(reference.stage);
      assert.equal(actual.view.renderPositions(actual.stage, mode), mode === "midpoint");
      const expected = reference.backend.takeFrame();
      const pixels = actual.backend.takeFrame();
      assert.ok(expected && pixels);
      assert.ok(
        Buffer.from(pixels.buffer).equals(Buffer.from(expected.buffer)),
        `${turned} ${mode}`,
      );
      pictures.add(Buffer.from(pixels.buffer).toString("base64"));
    }

    before = turned;
  }

  assert.equal(pictures.size, 5);
});

test("a mask in a later sibling follows nested turns and scales", (t) => {
  const actual = scene();
  const reference = scene();
  const setup = ({ view, stage, marker }: ReturnType<typeof scene>) => {
    t.after(() => view.destroy());
    marker.setMatrix({ ...at(12, 4), a: 10, d: 6 });
    const pivot = new Container();
    const arm = new Container();
    const mask = new BitmapObject(new BitmapStore(6, 4, true, red));
    stage.addChildAt(pivot, 1);
    pivot.addChildAt(arm, 0);
    arm.addChildAt(mask, 0);
    pivot.setMatrix(at(16, 8));
    arm.setMatrix(at(10, 0));
    mask.setMatrix(at(8, 0));
    marker.setMask(mask);
    return (angle: number, scale: number) => {
      pivot.setRotation(angle);
      arm.setScaleX(scale);
    };
  };
  const move = setup(actual);
  const place = setup(reference);
  actual.draw("sample");
  move(24, 1.4);
  place(12, 1.2);
  assert.equal(actual.view.renderPositions(actual.stage, "midpoint"), true);
  reference.view.render(reference.stage);
  const expected = reference.backend.takeFrame();
  assert.ok(expected?.includes(red));
  assert.deepEqual(actual.backend.takeFrame(), expected);
});

test("flips, collapsed axes, large turns, new skew and a change of artwork snap", (t) => {
  const { view, marker, draw } = scene();
  t.after(() => view.destroy());
  for (const change of [{ a: -1 }, { d: 0 }, { a: 0, b: 1, c: -1, d: 0 }, { c: 0.1 }]) {
    marker.setMatrix(at(8));
    draw("sample");
    marker.setMatrix({ ...at(12), ...change });
    assert.equal(draw("midpoint").moved, false);
  }

  marker.setMatrix(at(8));
  draw("sample");
  marker.invalidate(CONTENT);
  marker.setScaleY(1.1);
  assert.equal(draw("midpoint").moved, false);
});

test("teleports, large scale changes, new parents and returning objects snap into place", (t) => {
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

test("a filtered ancestor cannot keep a child's external mask at its midpoint", (t) => {
  const { view, stage, sprite, marker, draw } = scene();
  t.after(() => view.destroy());
  sprite.filters = [{ ...filterDefaults("glow"), blurX: 4, blurY: 4, color: 0x00ff00 }];
  marker.setMatrix({ ...at(0), a: 20 });
  const sibling = new Container();
  stage.addChildAt(sibling, 1);
  const mask = new BitmapObject(new BitmapStore(6, 4, true, red));
  sibling.addChildAt(mask, 0);
  marker.setMask(mask);
  draw("sample");
  draw("sample");
  sibling.setMatrix(at(20));
  marker.invalidate(CONTENT);
  assert.deepEqual(draw("midpoint"), { moved: true, first: 10 });
  assert.deepEqual(draw("sample"), { moved: false, first: 20 });
  assert.deepEqual(draw(), { moved: false, first: 20 });
});

test("a mask's jump limit uses the same parent scale in either sibling order", (t) => {
  for (const index of [0, 1]) {
    const { view, stage, marker, draw } = scene();
    t.after(() => view.destroy());
    marker.setMatrix({ ...at(0), a: 30 });
    const pivot = new Container();
    const arm = new Container();
    const mask = new BitmapObject(new BitmapStore(6, 4, true, red));
    stage.addChildAt(pivot, index);
    pivot.addChildAt(arm, 0);
    arm.addChildAt(mask, 0);
    marker.setMask(mask);
    draw("sample");
    pivot.setScaleX(1.5);
    arm.setMatrix(at(48));
    assert.deepEqual(draw("midpoint"), { moved: true, first: 30 });
    assert.deepEqual(draw("sample"), { moved: false, first: 72 });
  }
});
