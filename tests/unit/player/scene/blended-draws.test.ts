// Which draws in a blend mode other than normal the automatic drawer leaves on WebGL
// (scene/blended-draws.ts): those no script reads, by the object and by its kind.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore, type GpuCopy } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { scroll } from "../../../../packages/player/dist/bitmap/ops.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { DrawChoice } from "../../../../packages/player/dist/scene/choice.js";
import { ADD, SCREEN } from "../../../../packages/render/dist/index.js";

const SAMPLES = 80_000;
/** Few enough for a draw to be taken for a read one till it is known. */
const SMALL = 40_000;

const store = () => new BitmapStore(4, 4, true, 0);
const object = () => new BitmapObject(store());

/** `into` drawn into by WebGL, whose reading back takes `ms`. */
function onGpu(choice: DrawChoice, into: BitmapStore, ms: number): void {
  const copy: GpuCopy = {
    version: -1,
    read: () => {
      choice.read(into, ms);
      return new Uint32Array(into.width * into.height);
    },
    copy: () => true,
    fill: () => true,
    destroy: () => {},
  };
  into.drawnOnGpu(copy);
}

/** A draw into `into` as blendStore and drawObject make it, a read of it `ms`; whether WebGL kept it. */
function draw(
  choice: DrawChoice,
  o: BitmapObject,
  into: BitmapStore,
  mode = ADD,
  samples = SAMPLES,
  ms = 0.2,
): boolean {
  if (!choice.leavesBlended(o, into, into.width * into.height, samples, mode)) {
    choice.startSnapshot();
    void into.pixels;
    into.changed();
    into.drawnByChoice = false;
    return false;
  }

  onGpu(choice, into, ms);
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
    "ssssswww",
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
      const cpu = choice.prefersSnapshot(o, samples, 1);
      choice.snapshotTime(o, samples, 1, cpu, 1, choice.startSnapshot());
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
  const samples = SAMPLES;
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
        choice.snapshotTime(o, samples, 1, cpu, cpu ? 20 : gpu, choice.startSnapshot());
        choice.snapshotComposited(samples, 4);
        ways += cpu ? "c" : "g";
      }
    }

    return ways;
  };

  // The first unknown, 100 ms on the CPU, WebGL's try, then composited but for the CPU's tries.
  assert.match(went(80, 15), /^dc{5}g(d+c?g?)+$/);
  assert.match(went(100, 50), /^d+c+(gdc+){1,2}$/);
});

test("a small draw of nothing known is a snapshot till a few were shown unread", () => {
  const choice = new DrawChoice();
  assert.equal(draw(choice, object(), store(), ADD, SMALL), false);
  let went = "";
  for (let i = 0; i < 12; i++) {
    choice.frame();
    const s = store();
    went += draw(choice, object(), s, ADD, SMALL) ? "w" : "s";
    choice.source(s);
  }

  assert.match(went, /^s{4,6}w+$/);
});

/** `n` frames of ten objects drawn into one kept bitmap after `clear`, shown, and read in the first `read`. */
function cleared(clear: (choice: DrawChoice, s: BitmapStore) => void, n: number, read: number) {
  const choice = new DrawChoice();
  const parts = Array.from({ length: 10 }, object);
  const layer = new BitmapStore(64, 64, true, 0);
  layer.setPixel32(1, 1, 0xff112233);
  let went = "";
  for (let i = 0; i < n; i++) {
    choice.frame();
    clear(choice, layer);
    went += parts.map((o) => draw(choice, o, layer)).every((on) => on) ? "w" : "s";
    if (i < read) {
      layer.getPixel32(3, 3);
    }

    choice.source(layer);
  }

  return went;
}

test("a bitmap the CPU clears each frame goes back to WebGL once no script reads it", () => {
  const all = { x: 0, y: 0, width: 64, height: 64 };
  const part = { x: 0, y: 0, width: 64, height: 60 };
  const from = new BitmapStore(64, 64, true, 0);
  from.setPixel32(2, 2, 0x80112233);
  const clears = {
    fill: (s: BitmapStore) => s.fillRect(all, 0),
    "part filled": (s: BitmapStore) => s.fillRect(part, 0),
    copy: (s: BitmapStore) => s.copyPixels(from, all, 0, 0, false),
    "copy of itself": (s: BitmapStore) => s.copyPixels(s, part, 0, 4, false),
    scroll: (s: BitmapStore) => scroll(s, 1, 2),
  };
  for (const [name, clear] of Object.entries(clears)) {
    assert.match(
      cleared((_, s) => clear(s), 40, 1),
      /^ws{2,8}w+$/,
      name,
    );
  }
});

test("a bitmap whose pixels an operation of the CPU's takes each frame keeps to snapshots", () => {
  const all = { x: 0, y: 0, width: 64, height: 64 };
  const from = new BitmapStore(64, 64, true, 0);
  from.setPixel32(2, 2, 0x80112233);
  const other = new BitmapStore(64, 64, true, 0);
  const takes = {
    "blending copy": (s: BitmapStore) => s.copyPixels(from, all, 0, 0, true),
    source: (s: BitmapStore) => other.copyPixels(s, all, 0, 0, false),
    pixel: (s: BitmapStore) => s.setPixel32(1, 1, 5),
  };
  for (const [name, take] of Object.entries(takes)) {
    assert.match(
      cleared((_, s) => take(s), 40, 1),
      /^ws+$/,
      name,
    );
  }
});

test("a readback the CPU's compositing causes is no script's read", () => {
  // A plain draw below each frame, which WebGL has: the first snapshot over it reads it back.
  assert.match(
    cleared((choice, s) => onGpu(choice, s, 5), 40, 5),
    /^ws{6,20}w+$/,
  );
});

test("nor is a plain draw the CPU makes over those it composited", () => {
  const choice = new DrawChoice();
  const o = object();
  const layer = store();
  let went = "";
  for (let i = 0; i < 40; i++) {
    choice.frame();
    went += draw(choice, o, layer) ? "w" : "s";
    if (i === 0) {
      reads(layer);
    }

    if (!layer.newerOnGpu) {
      layer.drawnByChoice = true;
      void layer.pixels;
      layer.changed();
      layer.drawnByChoice = false;
    }

    choice.source(layer);
  }

  assert.match(went, /^ws{4,8}w+$/);
});

test("a plain draw over blended ones WebGL has goes there too", () => {
  const choice = new DrawChoice();
  const o = object();
  const layer = new BitmapStore(64, 64, true, 0);
  for (let i = 0; i < 3; i++) {
    choice.prefers(o, layer, SMALL);
    onGpu(choice, layer, 20);
    choice.wrote(o, layer, false, SMALL, 1);
    layer.getPixel32(1, 1);
  }

  assert.equal(choice.prefers(o, layer, SMALL), true);
  assert.equal(draw(choice, object(), layer), true);
  assert.equal(choice.prefers(o, layer, SMALL), false);
});

/**
 * Frames of twenty draws of one icon into new bitmaps, every `every`-th read past the first
 * `unread` frames, `ms` for the frame's first: how many of the draws since WebGL had.
 */
function partlyRead(every: number, ms: number, frames: number, unread = 0): number {
  const choice = new DrawChoice();
  const icon = object();
  let had = 0;
  let drawn = 0;
  for (let i = 0; i < unread + frames; i++) {
    choice.frame();
    let wait = ms;
    for (let k = 0; k < 20; k++) {
      const s = new BitmapStore(48, 48, true, 0);
      const left = draw(choice, icon, s, ADD, SMALL, wait);
      if (i >= unread) {
        had += left ? 1 : 0;
        drawn++;
        if (drawn % every === 0) {
          wait = left ? 0.1 : wait;
          s.getPixel32(3, 3);
        }
      }

      choice.source(s);
    }
  }

  return had;
}

test("draws of which some are read are snapshots where those reads wait longer than the others save", () => {
  // Behind a busy stage a read waits 15 ms, twenty icons' snapshots take 1.
  assert.equal(partlyRead(2, 15, 200) <= 60, true, "half");
  assert.equal(partlyRead(20, 15, 200) <= 60, true, "one in twenty");
  assert.equal(partlyRead(2, 2, 200) <= 60, true, "half, on an idle stage");
  assert.equal(partlyRead(60, 15, 200) <= 200, true, "one every three frames");
  assert.equal(partlyRead(2, 2, 200, 500) <= 100, true, "half, after none for long");
  // Read once a frame for a tenth of what the others save, they are left there.
  assert.equal(partlyRead(20, 0.1, 200) >= 3_500, true, "for little");
  assert.equal(partlyRead(Number.POSITIVE_INFINITY, 15, 200) >= 3_800, true, "none");
});

test("a snapshot is a blended draw's once", () => {
  const choice = new DrawChoice(0, () => 0, false);
  assert.equal(choice.leavesBlended(object(), store(), 16, SMALL, ADD), false);
  assert.equal(choice.startSnapshot(), true);
  // As one taken from the cache, which times nothing.
  assert.equal(choice.startSnapshot(), false);
});
