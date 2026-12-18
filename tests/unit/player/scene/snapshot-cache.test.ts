import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  Container,
  pickWork,
  ShapeObject,
  TextObject,
  TRANSFORM,
} from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { StaleCache } from "../../../../packages/player/dist/display/shapeobject.js";
import type { Paint } from "../../../../packages/player/dist/display/shapes.js";
import { TextLineObject } from "../../../../packages/player/dist/display/textline.js";
import { SnapshotCache } from "../../../../packages/player/dist/scene/snapshot-cache.js";

const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const bounds = { xMin: 0, yMin: 0, xMax: 80, yMax: 60 };

function icon(fill: Paint = { type: "solid", color: 0xffec5011 }) {
  const root = new Container();
  const art = new Container();
  const leaf = new ShapeObject({
    type: "shape",
    id: 1,
    shape: { bounds, edgeBounds: null },
    layers: [
      {
        fills: [{ fill, contours: [[1, 0, 0, 2, 4, 0, 2, 4, 3, 2, 0, 0]], winding: "evenOdd" }],
        strokes: [],
      },
    ],
  });
  root.addChildAt(art, 0);
  art.addChildAt(leaf, 0);

  return { root, art, leaf };
}

function save(cache: SnapshotCache, root: Container, width = 4, height = 3) {
  const pixels = new Uint32Array(width * height).fill(0xffec5011);
  cache.save(root, m, width, 4, "HIGH", pickWork.changes, pixels);
  return pixels;
}

test("the snapshot owns its matrix and pixels and each caller owns its copy", () => {
  const cache = new SnapshotCache();
  const { root } = icon();
  const pixels = new Uint32Array(12).fill(0xffec5011);
  const matrix = { ...m };
  cache.save(root, matrix, 4, 4, "HIGH", pickWork.changes, pixels);
  matrix.tx = 1;
  pixels.fill(0);
  const get = () => cache.get(root, m, 4, 3, 4, "HIGH");
  const copy = get();
  assert.ok(copy);
  assert.equal(copy[0], 0xffec5011);
  copy.fill(1);
  assert.equal(get()?.[0], 0xffec5011);

  for (const key of Object.keys(m) as (keyof typeof m)[]) {
    assert.equal(cache.get(root, { ...m, [key]: m[key] + 1 }, 4, 3, 4, "HIGH"), null);
  }

  assert.equal(cache.get(root, m, 3, 4, 4, "HIGH"), null);
  assert.equal(cache.get(root, m, 4, 2, 4, "HIGH"), null);
  assert.equal(cache.get(root, m, 4, 3, 2, "HIGH"), null);
  assert.equal(cache.get(root, m, 4, 3, 4, "LOW"), null);
  assert.equal(cache.get(icon().root, m, 4, 3, 4, "HIGH"), null);
  assert.ok(get());
});

test("a change inside the clip invalidates it even after unrelated changes", () => {
  const cache = new SnapshotCache();
  const { root, art, leaf } = icon();
  const label = new TextObject(null);
  label.setVisible(false);
  root.addChildAt(label, 1);
  leaf.filters = [filterDefaults("glow")];
  const get = () => cache.get(root, m, 4, 3, 4, "HIGH");
  save(cache, root);
  icon().leaf.setVisible(false);
  assert.ok(get());
  leaf.invalidate(TRANSFORM, true);
  assert.equal(get(), null);
  save(cache, root);
  assert.ok(get());
  art.removeChild(leaf);
  assert.equal(get(), null);
  art.addChildAt(leaf, 0);
  save(cache, root);
  label.setVisible(true);
  assert.equal(get(), null);
  save(cache, root);
  assert.equal(get(), null);
});

test("external inputs and art which can change without an invalidation stay live", () => {
  const cache = new SnapshotCache();
  const refused = (root: Container) => {
    save(cache, root);
    assert.equal(cache.get(root, m, 4, 3, 4, "HIGH"), null);
  };
  const store = new BitmapStore(4, 3, true, 0);
  refused(icon({ type: "image", image: store, matrix: m, repeat: false, smooth: true }).root);
  for (const child of [new BitmapObject(store), new TextLineObject({ runs: [], bounds })]) {
    const { root } = icon();
    root.addChildAt(child, 1);
    refused(root);
  }

  for (const kind of ["displacementMap", "shader"] as const) {
    const { root, leaf } = icon();
    leaf.filters = [filterDefaults(kind)];
    refused(root);
  }

  const { root, leaf } = icon();
  leaf.setMask(new Container());
  refused(root);
  leaf.setMask(null);
  assert.ok(leaf.shape);
  leaf.stale = new StaleCache(leaf.shape, leaf);
  refused(root);
  leaf.stale = null;
  // A drawing with a bitmap's paint shows the bitmap's pixels as they are.
  const bitmapInk = new Drawing();
  bitmapInk.beginFill({ type: "image", image: store, matrix: m, repeat: false, smooth: true });
  bitmapInk.drawRect(0, 0, 4, 3);
  bitmapInk.endFill();
  leaf.drawing = bitmapInk;
  refused(root);
});

test("a script's drawing is kept until it changes, whether or not its owner was marked", () => {
  const cache = new SnapshotCache();
  const ink = new Drawing();
  ink.beginFill({ type: "solid", color: 0xffc04020 });
  ink.drawRect(0, 0, 4, 3);
  ink.endFill();
  const root = new Container();
  const art = new Container();
  art.drawing = ink;
  root.addChildAt(art, 0);
  const get = () => cache.get(root, m, 4, 3, 4, "HIGH");
  save(cache, root);
  assert.ok(get());
  // A sprite with its drawing alone, no children, as a game stamps a tile.
  const tile = new Container();
  tile.drawing = ink;
  save(cache, tile);
  assert.ok(cache.get(tile, m, 4, 3, 4, "HIGH"));
  assert.equal(cache.keeps(new Container(), m, 12, pickWork.changes), false);

  // Graphics marks the owner on each change; the drawing's own count holds without it.
  ink.beginFill({ type: "solid", color: 0xff000000 });
  ink.drawRect(1, 1, 1, 1);
  ink.endFill();
  assert.equal(get(), null);
  save(cache, root);
  assert.ok(get());
  ink.clear();
  assert.equal(get(), null);

  // A script's Shape: a ShapeObject with a drawing and no shape of its own.
  const shape = new ShapeObject(null, "script");
  shape.drawing = new Drawing();
  shape.drawing.beginFill({ type: "solid", color: 0xff102030 });
  shape.drawing.drawRect(0, 0, 4, 3);
  shape.drawing.endFill();
  const holder = new Container();
  holder.addChildAt(shape, 0);
  save(cache, holder);
  assert.ok(cache.get(holder, m, 4, 3, 4, "HIGH"));
  shape.drawing.lineStyle({
    width: 20,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  });
  shape.drawing.lineTo(2, 2);
  assert.equal(cache.get(holder, m, 4, 3, 4, "HIGH"), null);
});

test("the snapshot budget bounds both a view's pixels and the work to check a tree", () => {
  const cache = new SnapshotCache();
  const clips = Array.from({ length: 9 }, () => icon().root);
  for (const clip of clips) {
    save(cache, clip, 64, 64);
  }

  const get = (i: number) => cache.get(clips[i], m, 64, 64, 4, "HIGH");
  assert.equal(get(0), null);
  assert.ok(get(1));
  assert.ok(get(8));
  save(cache, clips[0], 65, 64);
  assert.equal(cache.get(clips[0], m, 65, 64, 4, "HIGH"), null);
  assert.ok(get(1));
  for (let i = 0; i < 128; i++) {
    clips[0].addChildAt(new Container(), i);
  }
  save(cache, clips[0], 64, 64);
  assert.equal(get(0), null);
  assert.ok(get(1));
  cache.clear();
  assert.equal(get(1), null);
  assert.equal(get(8), null);
});
