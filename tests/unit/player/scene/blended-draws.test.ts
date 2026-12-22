// Which draws in a blend mode other than normal the automatic drawer leaves on WebGL
// (scene/blended-draws.ts): those no script reads, by the object and by its kind.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore, type GpuCopy } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { DrawChoice } from "../../../../packages/player/dist/scene/choice.js";
import { ADD, SCREEN } from "../../../../packages/render/dist/index.js";

const SAMPLES = 40_000;

const store = () => new BitmapStore(4, 4, true, 0);
const object = () => new BitmapObject(store());

/** A draw into `into` as blendStore and drawObject make it; whether WebGL kept it. */
function draw(
  choice: DrawChoice,
  o: BitmapObject,
  into: BitmapStore,
  mode = ADD,
  samples = SAMPLES,
): boolean {
  if (!choice.leavesBlended(o, into, into.width * into.height, samples, mode)) {
    void into.pixels;
    into.changed();
    return false;
  }

  const copy: GpuCopy = {
    version: -1,
    read: () => {
      choice.read(into, 1);
      return new Uint32Array(16);
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  };
  into.drawnOnGpu(copy);
  choice.wroteBlended(o, into, 16, samples, mode, 1, 0);
  return true;
}

const reads = (s: BitmapStore) => void s.readable;

/** Where each of `n` frames' draws of `o` into new bitmaps went, w for WebGL, `then` done to them. */
function frames(
  choice: DrawChoice,
  n: number,
  o: () => BitmapObject,
  then: (s: BitmapStore) => void,
): string {
  let went = "";
  for (let i = 0; i < n; i++) {
    choice.frame();
    const s = store();
    went += draw(choice, o(), s) ? "w" : "s";
    then(s);
  }

  return went;
}

test("a draw only shown stays on WebGL, and one read at first takes snapshots", () => {
  const choice = new DrawChoice();
  const shown = object();
  const read = object();
  assert.equal(
    frames(
      choice,
      40,
      () => shown,
      (s) => choice.source(s),
    ),
    "w".repeat(40),
  );
  assert.equal(
    frames(choice, 6, () => read, reads),
    "wsssss",
  );
  // One known to be shown takes three reads, as many as three quarters of its draws.
  assert.equal(frames(choice, 60, () => shown, reads).indexOf("s") >= 3, true);
});

test("new objects go by those of their blend mode and size", () => {
  const choice = new DrawChoice();
  assert.equal(frames(choice, 6, object, reads), "wsssss");
  assert.equal(draw(choice, object(), store(), SCREEN), true);
  assert.equal(draw(choice, object(), store(), ADD, SAMPLES * 4), true);
  assert.equal(draw(choice, object(), store()), false);
});

test("a known object's draws count once for a new one's", () => {
  const choice = new DrawChoice();
  const known = object();
  const shown = (s: BitmapStore) => choice.source(s);
  assert.equal(
    frames(choice, 20, () => known, reads),
    `w${"s".repeat(19)}`,
  );
  assert.match(frames(choice, 20, object, shown), /^s{4,6}w+$/);
  assert.equal(
    frames(choice, 20, () => known, reads),
    "s".repeat(20),
  );
  assert.equal(draw(choice, object(), store()), true);
});

test("a read counts for every draw it waits for", () => {
  const choice = new DrawChoice();
  const parts = [object(), object(), object()];
  const layer = store();
  for (const o of parts) {
    assert.equal(draw(choice, o, layer), true);
  }

  reads(layer);

  for (const o of parts) {
    assert.equal(draw(choice, o, layer), false);
  }
});

test("a bitmap shown each frame and read now and then stays on WebGL", () => {
  const choice = new DrawChoice();
  const o = object();
  const layer = store();
  for (let i = 0; i < 200; i++) {
    choice.frame();
    if (i % 20 === 19) {
      reads(layer);
    }

    assert.equal(draw(choice, o, layer), true, `frame ${i}`);
    choice.source(layer);
  }
});

test("a trail, read after it was shown, takes snapshots and keeps to them", () => {
  const choice = new DrawChoice();
  const o = object();
  const layer = store();
  let went = "";
  for (let i = 0; i < 60; i++) {
    choice.frame();
    // What fades it on the CPU: reads its pixels, and writes them.
    void layer.pixels;
    layer.changed();
    went += draw(choice, o, layer) ? "w" : "s";
    choice.source(layer);
  }

  assert.equal(went, `w${"s".repeat(59)}`);
});

test("snapshots shown unread go back to WebGL, once the next frame could have read them", () => {
  const choice = new DrawChoice();
  const o = object();
  assert.equal(
    frames(choice, 2, () => o, reads),
    "ws",
  );
  // One draw read as a snapshot, then draws shown: four, known a frame later.
  assert.equal(
    frames(
      choice,
      8,
      () => o,
      (s) => choice.source(s),
    ),
    "sssssssw",
  );
  assert.equal(
    frames(
      choice,
      4,
      () => o,
      (s) => choice.source(s),
    ),
    "wwww",
  );
});

test("the texture a draw goes into shows nothing", () => {
  const choice = new DrawChoice();
  const o = object();
  const layer = store();
  frames(choice, 3, () => o, reads);
  for (let i = 0; i < 40; i++) {
    choice.frame();
    assert.equal(draw(choice, o, layer), false);
    choice.into = layer;
    choice.source(layer);
    choice.into = null;
  }
});

test("where WebGL draws on the CPU, every one is a snapshot", () => {
  const choice = new DrawChoice(0, () => 0, true);
  assert.equal(
    frames(choice, 4, object, (s) => choice.source(s)),
    "ssss",
  );
});

test("a read draw goes to WebGL where that draws its snapshots, and the store is little larger", () => {
  const choice = new DrawChoice();
  // Too large for the CPU, whose snapshots are WebGL's.
  const samples = 200 * 200 * 1024;
  const large = new BitmapStore(200, 200, true, 0);
  const o = object();
  const went = (into: BitmapStore, pixels: number) => {
    const left = choice.leavesBlended(o, into, pixels, samples, ADD);
    if (left) {
      assert.equal(choice.composites(o, into, samples, 1, ADD), true);
      choice.wroteBlended(o, into, pixels, samples, ADD, 1, 0);
      choice.read(into, 1);
    } else {
      choice.snapshotTime(o, samples, 1, choice.prefersSnapshot(o, samples, 1), 1);
    }

    return left;
  };

  assert.equal(went(large, 40_000), true, "the first");
  assert.equal(went(large, 40_000), false, "a snapshot, which WebGL draws");
  assert.equal(went(large, 40_000), true);
  assert.equal(went(large, 20_000), true);
  assert.equal(went(large, 19_000), false, "a store over twice the draw");
  assert.equal(went(new BitmapStore(64, 64, true, 0), 4096), false, "a small draw");
  // One the CPU would draw now, found as it is planned.
  assert.equal(choice.leavesBlended(o, large, 40_000, 40_000, ADD), true);
  assert.equal(choice.composites(o, large, 40_000, 1, ADD), false);
});

test("reads that wait longer than the CPU would draw give the draws back to it", () => {
  const choice = new DrawChoice();
  const samples = 40_000;
  const into = new BitmapStore(200, 200, true, 0);
  const o = object();
  // The CPU takes 20 ms, WebGL `gpu`, and compositing on the CPU 4 more: which way each of `n` draws goes, d composited by WebGL.
  const went = (n: number, gpu: number) => {
    let ways = "";
    for (let i = 0; i < n; i++) {
      choice.frame();
      if (
        choice.leavesBlended(o, into, samples, samples, ADD) &&
        choice.composites(o, into, samples, 1, ADD)
      ) {
        choice.wroteBlended(o, into, samples, samples, ADD, 1, gpu / 2 + 4);
        choice.read(into, gpu / 2);
        ways += "d";
      } else {
        const cpu = choice.prefersSnapshot(o, samples, 1);
        choice.snapshotTime(o, samples, 1, cpu, cpu ? 20 : gpu);
        choice.snapshotComposited(samples, 4);
        ways += cpu ? "c" : "g";
      }
    }

    return ways;
  };

  // The first unknown, three on the CPU, WebGL's trials, then composited.
  assert.match(went(40, 15), /^dcccgd+$/);
  assert.match(went(100, 50), /^d+c+g?c+$/);
});
