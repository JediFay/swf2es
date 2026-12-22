// Which small bitmaps one readback brings with it (scene/reads-ahead.ts), by counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  type ReadAhead,
  ReadsAhead,
  type TextureRead,
} from "../../../../packages/player/dist/scene/reads-ahead.js";

/** Stores drawn into on a GPU whose reads give each texture's id in its first byte. */
function gpu(wait = () => {}) {
  const waits: number[] = [];
  const ahead = new ReadsAhead((reads: readonly TextureRead[]) => {
    waits.push(reads.length);
    wait();
    return reads.map(({ id, width, height }) => new Uint8Array(width * height * 4).fill(id % 251));
  });
  const kept: ReadAhead[] = [];
  const draw = (copy: ReadAhead) => {
    copy.store.drawnOnGpu({
      version: 0,
      read: () => new Uint32Array(copy.store.width * copy.store.height),
      copy: () => true,
      fill: () => true,
      destroy: () => {},
    });
    ahead.drawn(copy);
  };
  const make = (side: number) => {
    const copy = {
      store: new BitmapStore(side, side, true, 0),
      id: kept.length + 1,
      ahead: null,
      aheadOf: -1,
      aheadMs: 0,
    } as unknown as ReadAhead;
    Object.assign(copy, { ref: new WeakRef<ReadAhead>(copy) });
    kept.push(copy);
    draw(copy);
    return copy;
  };
  /** As StoreCopy reads one: whether it waited, alone or for others too. */
  const read = (copy: ReadAhead) => {
    const { taken } = ahead;
    const bytes = ahead.take(copy);
    if (bytes) {
      assert.equal(bytes[0], (copy.id as number) % 251);
      assert.equal(bytes.length, copy.store.width * copy.store.height * 4);
    }

    ahead.forget(copy.ref);
    void copy.store.readable;
    return ahead.taken === taken;
  };
  return { ahead, waits, make, draw, read };
}

test("the first read of many small bitmaps brings the others", () => {
  const { ahead, waits, make, read } = gpu();
  const copies = Array.from({ length: 1500 }, () => make(22));
  // In any order.
  const order = copies.map((_, i) => copies[(i * 7 + 400) % copies.length]);
  assert.equal(order.filter(read).length, 1);
  assert.deepEqual(waits, [1500]);
  assert.equal(ahead.fetched, 1499);
});

test("a bitmap drawn into since is read again, and one filled or gone not at all", () => {
  const { waits, make, draw, read } = gpu();
  const [a, b, c, d, e] = Array.from({ length: 5 }, () => make(16));
  c.store.onGpu(() => true, 0xff112233);
  d.store.disposed = true;
  read(a);
  assert.deepEqual(waits, [3]);
  draw(b);
  assert.equal(read(b), true);
  assert.equal(read(e), false);

  // Written by a way the renderer is not told of: its version alone says so.
  const f = make(16);
  const g = make(16);
  read(f);
  g.store.onGpu(() => true);
  assert.equal(read(g), true);
});

test("large bitmaps are read alone, and many small ones a few MiB at a time", () => {
  const { waits, make, read } = gpu();
  const large = make(129);
  const small = make(16);
  assert.equal(read(large), true);
  assert.deepEqual(waits, []);
  assert.equal(read(small), true);
  assert.deepEqual(waits, []);

  const copies = Array.from({ length: 100 }, () => make(128));
  assert.equal(copies.filter(read).length, 2);
  assert.deepEqual(waits, [64, 36]);
});

test("a script that reads few of those it draws has them fetched no longer", () => {
  const { ahead, waits, make, draw, read } = gpu();
  const copies = Array.from({ length: 200 }, () => make(24));
  const frames = (count: number, reads: number) => {
    const { fetched } = ahead;
    for (let i = 0; i < count; i++) {
      copies.forEach(draw);
      for (let k = 0; k < reads; k++) {
        read(copies[k]);
      }
    }

    return ahead.fetched - fetched;
  };
  frames(20, 1);
  const batches = waits.length;
  assert(frames(500, 1) <= 500, "fetched more than one bitmap a read in vain");
  assert(waits.length - batches <= 10, `${waits.length - batches} batches for 500 reads`);
  // Reading them all, it has them fetched again: slowly at first, then all.
  frames(100, 200);
  assert.equal(frames(1, 200), 199);
});

test("one bitmap fetched in vain at each read is no better", () => {
  const { waits, make, draw, read } = gpu();
  const copies = [make(24), make(24)];
  for (let i = 0; i < 2000; i++) {
    copies.forEach(draw);
    read(copies[0]);
  }

  // Some 250 for the allowance, then one for every nine reads that earn it.
  assert(waits.length < 250 + 2000 / 9, `${waits.length} batches for 2000 reads`);
});

test("each of the bitmaps read together is told its share of the wait", () => {
  const now = performance.now;
  let clock = 0;
  performance.now = () => clock;
  try {
    const { make, read } = gpu(() => {
      clock += 12;
    });
    const copies = Array.from({ length: 6 }, () => make(16));
    assert.equal(copies.filter(read).length, 1);
    assert.deepEqual(
      copies.map((copy) => copy.aheadMs),
      Array(6).fill(2),
    );
  } finally {
    performance.now = now;
  }
});

test("the refs of bitmaps read or gone are let go of", () => {
  const { ahead, make, read } = gpu();
  const { waiting } = ahead as unknown as { waiting: Set<unknown> };
  const copies = Array.from({ length: 50 }, () => make(16));
  assert.equal(waiting.size, 50);
  ahead.forget(copies[0].ref);
  assert.equal(waiting.size, 49);
  copies.forEach(read);
  assert.equal(waiting.size, 0);
});
