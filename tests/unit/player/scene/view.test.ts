// A view over a backend of its own (RenderViewOptions' `backend`), as the
// CPU drawer will be (the CPU rasterizer's design, #1013, slice 0b): it has
// no canvas, and a Shape drawn into a BitmapData is walked and planned as on
// WebGL, the backend getting the commands the GPU would. A recording backend
// stands in for one, its snapshot reading back pixels of one colour.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import {
  BitmapObject,
  Container,
  type DisplayObject,
  ShapeObject,
} from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import {
  type Backend,
  CLEAR,
  type Commands,
  type Geometries,
  NORMAL,
  ROW_FLOATS,
  type Rows,
  RUN,
  type SceneList,
  type Target,
} from "../../../../packages/render/dist/index.js";

/** What a draw handed the backend, copied as it came: the lists are the view's, reused. */
interface Draw {
  method: string;
  ops: number[];
  params: number[];
  /** Each entry's geometry's positions, and its row's transform, a b c d tx ty. */
  entries: { positions: number[]; row: number[] }[];
  target: Target;
  width: number;
  height: number;
  samples: number;
}

/** What the recording backend's snapshot reads back for every pixel, and that as ARGB. */
const SNAPSHOT_RGBA = [0x11, 0x22, 0x33, 0xff];
const SNAPSHOT_ARGB = 0xff112233;

class RecordingBackend implements Backend {
  samples = 1;
  lost = false;
  stale = false;
  textureLimit = 4096;
  targetWidth = 0;
  targetHeight = 0;
  /** Every method called, in order, and the draws in full. */
  readonly calls: string[] = [];
  readonly draws: Draw[] = [];
  /** Whether drawIntoTexture says it drew: no, as the CPU drawer's drawInto will at first. */
  drawsInto = false;
  restored: (() => void) | null = null;

  resize(width: number, height: number): void {
    this.calls.push("resize");
    this.targetWidth = width;
    this.targetHeight = height;
  }

  resume(): boolean {
    this.calls.push("resume");
    return true;
  }

  restore(): void {
    this.calls.push("restore");
  }

  onRestore(listener: () => void): void {
    this.calls.push("onRestore");
    this.restored = listener;
  }

  execute(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    _textures: unknown,
    _filters: unknown,
    _keeps: unknown,
    target: Target,
  ): void {
    this.record(
      "execute",
      commands,
      scene,
      rows,
      geometries,
      target,
      target.width,
      target.height,
      1,
    );
  }

  snapshot(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    _textures: unknown,
    _filters: unknown,
    _keeps: unknown,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint8Array {
    this.record("snapshot", commands, scene, rows, geometries, target, width, height, samples);
    // Opaque RGBA of its own, for the test to find in the store.
    const bytes = new Uint8Array(width * height * 4);
    for (let i = 0; i < bytes.length; i += 4) {
      bytes.set(SNAPSHOT_RGBA, i);
    }

    return bytes;
  }

  drawIntoTexture(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    _textures: unknown,
    _filters: unknown,
    _keeps: unknown,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): boolean {
    this.record(
      "drawIntoTexture",
      commands,
      scene,
      rows,
      geometries,
      target,
      width,
      height,
      samples,
    );
    return this.drawsInto;
  }

  readTexture(): Uint8Array | null {
    this.calls.push("readTexture");
    return null;
  }

  readTextures(): null {
    this.calls.push("readTextures");
    return null;
  }

  fillTexture(): boolean {
    this.calls.push("fillTexture");
    return false;
  }

  copyTexture(): boolean {
    this.calls.push("copyTexture");
    return false;
  }

  drawPlane(): void {
    this.calls.push("drawPlane");
  }

  uploadOutlines(): void {
    this.calls.push("uploadOutlines");
  }

  destroy(): void {
    this.calls.push("destroy");
  }

  private record(
    method: string,
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): void {
    this.calls.push(method);
    const entries: Draw["entries"] = [];
    for (let i = 0; i < scene.length; i++) {
      const at = scene.row[i] * ROW_FLOATS;
      entries.push({
        positions: Array.from(geometries.get(scene.geometry[i])?.positions ?? []),
        row: Array.from(rows.data.subarray(at, at + 6)),
      });
    }

    this.draws.push({
      method,
      ops: Array.from(commands.ops.subarray(0, commands.length * 4)),
      params: Array.from(commands.params.subarray(0, commands.paramLength)),
      entries,
      target: { ...target },
      width,
      height,
      samples,
    });
  }
}

/** A Shape of one red square, 10 pixels a side at (2, 3). */
function square(): ShapeObject {
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  drawing.beginFill({ type: "solid", color: 0xffff0000 });
  drawing.drawRect(2, 3, 10, 10);
  drawing.endFill();
  shape.drawing = drawing;
  return shape;
}

function view(backend: RecordingBackend): RenderView {
  return new RenderView({ width: 40, height: 30, resolution: 2, backend });
}

test("a view given a backend has no canvas, and sizes the backend's target as it would the canvas", () => {
  const backend = new RecordingBackend();
  const v = view(backend);
  assert.deepEqual(backend.calls, ["onRestore", "resize"]);
  assert.equal(backend.targetWidth, 80);
  assert.equal(backend.targetHeight, 60);
  assert.throws(() => v.canvas, /no canvas/);
  assert.throws(() => v.gl, /no canvas/);
  assert.throws(() => v.bindPointer({} as Parameters<RenderView["bindPointer"]>[0]), /no canvas/);
  v.destroy();
  assert.equal(backend.calls.at(-1), "destroy");
});

test("a Shape drawn into a BitmapData is walked and planned, its commands handed to the backend", () => {
  const backend = new RecordingBackend();
  const v = view(backend);
  const store = new BitmapStore(20, 20, true, 0);
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  drawDisplayObject(v, store, square(), identity, null, "normal", null, 4);

  // As on WebGL: drawn into the store's texture first, and, the backend having drawn nothing,
  // drawn again and read back (bitmap/draw.ts).
  const drawn = backend.draws.map((d) => d.method);
  assert.deepEqual(drawn, ["drawIntoTexture", "snapshot"]);
  const [into, snapshot] = backend.draws;
  assert.deepEqual(snapshot.ops, into.ops);
  assert.deepEqual(snapshot.params, into.params);
  assert.deepEqual(snapshot.entries, into.entries);

  // Over the square's bounds a pixel wider each way, within the bitmap, at 4 samples a side,
  // its filters at the bitmap's pixels.
  assert.equal(snapshot.width, 12);
  assert.equal(snapshot.height, 12);
  assert.equal(snapshot.samples, 4);
  assert.deepEqual(snapshot.target, {
    width: 48,
    height: 48,
    scale: 4,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: 4,
    filterPixel: 4,
  });

  // Cleared to transparent, then the one fill drawn in the normal mode.
  assert.deepEqual(snapshot.ops, [CLEAR, 0, 0, 0, RUN, 0, 1, NORMAL]);
  assert.deepEqual(snapshot.params, [0, 0, 0, 0]);
  assert.equal(snapshot.entries.length, 1);

  // The square's corners in the drawn rectangle's pixels, which begins at (1, 2) of the bitmap:
  // the target's scale, the samples, is the backend's to apply.
  const [{ positions, row }] = snapshot.entries;
  const xs = positions.filter((_, i) => i % 2 === 0).map((x) => x * row[0] + row[4]);
  const ys = positions.filter((_, i) => i % 2 === 1).map((y) => y * row[3] + row[5]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [1, 11]);
  assert.deepEqual([Math.min(...ys), Math.max(...ys)], [1, 11]);

  // What the snapshot read back is composited into the store over the drawn rectangle, (1, 2)
  // to (13, 14), and nowhere else; no texture was read back.
  assert.ok(!backend.calls.includes("readTexture"));
  const pixels = store.pixels;
  let inside = 0;
  let outside = 0;
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 20; x++) {
      const p = pixels[y * 20 + x];
      if (x >= 1 && x < 13 && y >= 2 && y < 14) {
        inside += p === SNAPSHOT_ARGB ? 1 : 0;
      } else {
        outside += p === 0 ? 1 : 0;
      }
    }
  }

  assert.equal(inside, 12 * 12);
  assert.equal(outside, 20 * 20 - 12 * 12);
  v.destroy();
});

test("a host can override the ordinary stage draw with a void method", (t) => {
  class HostView extends RenderView {
    override render(root: DisplayObject): void {
      assert.equal(super.render(root), undefined);
    }
  }

  const backend = new RecordingBackend();
  const host = new HostView({ width: 80, height: 60, backend });
  t.after(() => host.destroy());
  host.render(square());
  assert.equal(backend.draws.length, 1);
});

test("a stage's frame goes to the backend's execute, at the target's size", () => {
  const backend = new RecordingBackend();
  const v = view(backend);
  const shape = square();
  v.render(shape);
  const [frame] = backend.draws;
  assert.equal(frame.method, "execute");
  assert.equal(frame.target.width, 80);
  assert.equal(frame.target.height, 60);
  assert.equal(frame.target.scale, 2);
  assert.equal(frame.entries.length, 1);
  assert.ok(v.unchanged(shape));

  // A loss the backend tells of draws nothing till it is restored, and the frame after anew.
  backend.lost = true;
  assert.ok(!v.unchanged(shape));
  v.render(shape);
  assert.equal(backend.draws.length, 1);
  backend.lost = false;
  backend.restored?.();
  assert.equal(backend.calls.filter((c) => c === "restore").length, 1);
  v.render(shape);
  assert.equal(backend.draws.length, 2);
  v.destroy();
});

test("an enlarged bitmap retains its first visible frame when its source animates", (t) => {
  const backend = new RecordingBackend();
  backend.drawsInto = true;
  const v = new RenderView({
    width: 40,
    height: 30,
    resolution: 2,
    backend,
    bitmapResolution: "display",
  });
  t.after(() => v.destroy());
  const source = new Container();
  const child = square();
  source.addChildAt(child, 0);
  const store = new BitmapStore(20, 20, true, 0);
  drawDisplayObject(
    v,
    store,
    source,
    { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    null,
    "normal",
    null,
    4,
  );

  const stage = new Container();
  v.render(stage);
  assert.equal(v.displayBitmapBytes, 0);
  stage.addChildAt(new BitmapObject(store), 0);
  v.render(stage);
  assert.equal(v.unchanged(stage), false);
  child.setVisible(false);
  v.render(stage);
  assert.equal(v.displayBitmapBytes, 40 * 40 * 4);
  assert.deepEqual(
    backend.draws.filter((d) => d.method === "drawIntoTexture").map((d) => d.entries.length),
    [1, 1],
  );
});
