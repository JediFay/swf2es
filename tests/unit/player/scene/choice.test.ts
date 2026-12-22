// Feed known read times to the same choice the browser tests exercise
// with real readbacks. No timing assertion depends on the test machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { DrawChoice } from "../../../../packages/player/dist/scene/choice.js";

const small = 64 * 1024;
const large = 1024 * 1024;
const cap = 6 * large;

function store(): BitmapStore {
  return new BitmapStore(1, 1, true, 0);
}

function read(choice: DrawChoice, key: BitmapObject, ms: number): void {
  const dst = store();
  assert.equal(choice.prefers(key, dst, large), false);
  choice.wrote(key, dst, false);
  choice.read(dst, ms);
}

test("a single fast read limits the next draw, even after a slow first shader compile", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  read(choice, key, 40);
  read(choice, key, 0.3);
  read(choice, key, 8);
  assert.equal(choice.prefers(key, store(), small), true);
  assert.equal(choice.prefers(key, store(), small + 1), false);

  // The key stayed on WebGL for its larger draw. A new streak can raise the limit.
  read(choice, key, 4);
  read(choice, key, 4);
  read(choice, key, 4);
  assert.equal(choice.prefers(key, store(), large), true);
  assert.equal(choice.prefers(key, store(), 2 * large), false);
});

test("even repeated long stalls cannot exceed the main thread budget", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 32);
  }

  for (const dst of [null, store()]) {
    assert.equal(choice.prefers(key, dst, cap), true);
    assert.equal(choice.prefers(key, dst, cap + 1), false);
  }
});

test("a fresh key needs twelve reads slow enough for this draw in the last sixteen", () => {
  const choice = new DrawChoice();
  const fresh = () => new BitmapObject(store());
  for (let i = 0; i < 11; i++) {
    read(choice, fresh(), 4);
  }

  read(choice, fresh(), 0.2);
  assert.equal(choice.prefers(fresh(), store(), small), true);
  assert.equal(choice.prefers(fresh(), store(), large), false);
  read(choice, fresh(), 4);
  assert.equal(choice.prefers(fresh(), store(), large), true);
});

test("snapshot trials require three expensive draws and two GPU wins of the same size", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const wantsCpu = () => choice.prefers(key, null, large);
  const cpu = (ms: number) => {
    assert(wantsCpu());
    choice.snapshotTime(key, large, true, ms);
  };
  const gpu = (ms: number) => {
    assert(!wantsCpu());
    choice.snapshotTime(key, large, false, ms);
  };

  cpu(10);
  cpu(1);
  cpu(9);
  cpu(6);
  cpu(8);
  assert(choice.prefers(key, null, small));
  gpu(2);
  gpu(5); // Above 80% of the fastest CPU draw.
  for (let i = 0; i < 96; i++) {
    // A fast draw, even one below the clock's resolution, keeps the decision.
    cpu(i === 0 ? 0 : 10);
  }

  // The cooldown's final CPU draw may begin the next sample.
  for (let i = 0; i < 3 && wantsCpu(); i++) {
    choice.snapshotTime(key, large, true, 10);
  }
  gpu(4);
  gpu(4);
  for (let i = 0; i < 96; i++) {
    gpu(4);
  }
  assert(wantsCpu());
  assert(!choice.prefers(key, null, cap + 1));
});

test("only a slow first snapshot followed by a win earns a deciding WebGL draw", () => {
  for (const [times, preferCpu] of [
    [[25, 10, 11], false],
    [[25, 10, 24], true],
    [[25, 24], true],
    [[10, 25], true],
  ] as const) {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    for (const ms of [50, 30, 31]) {
      assert(choice.prefers(key, null, large));
      choice.snapshotTime(key, large, true, ms);
    }

    for (const ms of times) {
      assert(!choice.prefers(key, null, large));
      choice.snapshotTime(key, large, false, ms);
    }

    for (let i = 0; i < 96; i++) {
      assert.equal(choice.prefers(key, null, large), preferCpu);
      choice.snapshotTime(key, large, preferCpu, 30);
    }
    assert(choice.prefers(key, null, large));
  }
});

test("a GPU that won is held against one CPU draw now and then, and by all its own", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  let cpuDraws = 0;
  const draw = (cpuMs: number, gpuMs: number) => {
    const cpu = choice.prefers(key, null, large);
    cpuDraws += cpu ? 1 : 0;
    choice.snapshotTime(key, large, cpu, cpu ? cpuMs : gpuMs);
  };
  for (let i = 0; i < 1000; i++) {
    draw(400, 10);
  }

  // Three to start with, one after 96 more, then one each 400: a tenth of WebGL's 10 ms a draw.
  assert.equal(cpuDraws, 6);

  // Every fifth now waits for the GPU's queue: in the mean they take longer than the CPU.
  for (let i = 0; i < 16; i++) {
    draw(400, i % 5 ? 10 : 10_000);
  }

  assert(choice.prefers(key, null, large));
});

test("plain trials count a deferred readback before choosing WebGL", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 25);
  }
  for (let i = 0; i < 3; i++) {
    const dst = store();
    assert(choice.prefers(key, dst, large));
    choice.wrote(key, dst, true, large, 8);
  }

  // A slow deferred read followed by a win gets no extra snapshot trial.
  for (const totalMs of [17, 0.1]) {
    const dst = store();
    assert(!choice.prefers(key, dst, large));
    choice.wrote(key, dst, false, large, 0.2);
    choice.read(dst, 0.1, totalMs);
  }
  assert(choice.prefers(key, store(), large));
});

test("a fast CPU draw keeps the decision only for comparable draws", () => {
  // After a CPU win, try a fast draw at the same size, with fewer samples
  // or into a larger store. Then return to the original workload.
  for (const [samples, dst, held] of [
    [large, store(), true],
    [small, store(), false],
    [large, new BitmapStore(2, 1, true, 0), false],
  ] as const) {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    const cpu = (ms: number, area = large, target = store()) => {
      assert(choice.prefers(key, target, area));
      choice.wrote(key, target, true, area, ms);
    };

    for (let i = 0; i < 3; i++) {
      read(choice, key, 25);
    }
    for (let i = 0; i < 3; i++) {
      cpu(8);
    }
    for (let i = 0; i < 2; i++) {
      const probe = store();
      assert(!choice.prefers(key, probe, large));
      choice.wrote(key, probe, false, large, 0.1);
      choice.read(probe, 20);
    }

    cpu(1.99, samples, dst);
    // Of the 95 remaining draws, the last counts toward the next streak.
    const untilTrial = held ? 95 + 2 : 3;
    for (let i = 0; i < untilTrial; i++) {
      cpu(8);
    }
    assert(!choice.prefers(key, store(), large));
  }
});

test("a plain GPU trial waits for a current read and rechecks after its hold", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 25);
  }
  for (let i = 0; i < 3; i++) {
    const dst = store();
    assert(choice.prefers(key, dst, large));
    choice.wrote(key, dst, true, large, 8);
  }
  assert(choice.prefers(key, new BitmapStore(2048, 2048, true, 0), large));
  for (let i = 0; i < 98; i++) {
    const dst = store();
    assert(!choice.prefers(key, dst, large));
    choice.wrote(key, dst, false, large, 0.2);
    choice.read(dst, 0.1);
  }
  assert(choice.prefers(key, store(), large));
});

test("an unread WebGL probe cannot vote on a later write", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 25);
  }
  for (let i = 0; i < 3; i++) {
    const dst = store();
    assert(choice.prefers(key, dst, large));
    choice.wrote(key, dst, true, large, 8);
  }
  const old = store();
  assert(!choice.prefers(key, old, large));
  choice.wrote(key, old, false, large, 0.2);
  read(choice, key, 25);
  choice.read(old, 0.1);
  read(choice, key, 25);
  read(choice, key, 25);
  assert(choice.prefers(key, store(), large));
});

test("forced snapshots above the cap cannot complete GPU trials", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    assert(choice.prefers(key, null, cap));
    choice.snapshotTime(key, cap, true, 8);
  }
  for (let i = 0; i < 2; i++) {
    assert(!choice.prefers(key, null, cap + 1));
    choice.snapshotTime(key, cap + 1, false, 1);
  }
  for (let i = 0; i < 2; i++) {
    assert(!choice.prefers(key, null, cap));
    choice.snapshotTime(key, cap, false, 12);
  }
  assert(choice.prefers(key, null, cap));
});

test("a fourth unread upload during a GPU trial restores ordinary readback scoring", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 25);
  }
  const dst = store();
  for (const ms of [0.6, 8, 8, 8]) {
    assert(choice.prefers(key, dst, large));
    choice.wrote(key, dst, true, large, ms);
    if (choice.uploads < 3) {
      choice.source(dst);
    }
  }
  choice.begin();
  assert(!choice.prefers(key, dst, large));
  choice.source(dst);
  choice.end();
  assert.equal(choice.uploads, 4);
  choice.wrote(key, dst, false, large, 0.2);
  choice.read(dst, 25);
  read(choice, key, 25);
  read(choice, key, 25);
  assert(choice.prefers(key, store(), large));
});

/** A choice whose host gives three threads, `slow` large draws already timed on WebGL. */
function threaded(slow = 6, ms = 80) {
  const threads = { loaded: 3, asked: 0 };
  const choice = new DrawChoice(3, () => {
    threads.asked++;
    return threads.loaded;
  });
  for (let i = 0; i < slow; i++) {
    choice.snapshotTime(new BitmapObject(store()), 2 * cap, false, ms);
  }

  return { choice, threads };
}

test("a draw past one thread's ceiling starts on WebGL, a new object each time", () => {
  // As a GPU has them, the first few held up by the shaders' links.
  const { choice, threads } = threaded(3, 160);
  for (let i = 0; i < 40; i++) {
    const key = new BitmapObject(store());
    assert.equal(choice.prefers(key, null, 2 * cap), false);
    choice.snapshotTime(key, 2 * cap, false, 22);
  }

  assert.equal(threads.asked, 0);

  // WebGL slow, any object goes to the CPU, up to the ceiling its threads give.
  const slow = threaded(5).choice;
  assert.equal(slow.prefers(new BitmapObject(store()), null, 2 * cap), false);
  slow.snapshotTime(new BitmapObject(store()), 2 * cap, false, 80);
  assert.equal(slow.prefers(new BitmapObject(store()), null, 2 * cap), true);
  assert.equal(slow.prefers(new BitmapObject(store()), null, 2 * cap + 1), false);
});

test("large draws slower on the CPU go back to WebGL, as ones no thread can share do", () => {
  const { choice } = threaded(6, 290);
  const draw = (ms: number) => {
    const key = new BitmapObject(store());
    assert.equal(choice.prefers(key, null, 2 * cap), true);
    choice.snapshotTime(key, 2 * cap, true, ms);
  };
  // Two pauses in a row are not enough.
  draw(100);
  draw(2000);
  draw(2000);
  for (let i = 0; i < 6; i++) {
    draw(100);
  }

  // The bitmaps they draw change each frame from here on, too large to copy to the threads.
  draw(620);
  draw(620);
  draw(620);
  for (let i = 0; i < 200; i++) {
    const key = new BitmapObject(store());
    assert.equal(choice.prefers(key, null, 2 * cap), false);
    choice.snapshotTime(key, 2 * cap, false, 290);
  }

  // One thread's draws are as they were.
  assert.equal(choice.prefers(new BitmapObject(store()), null, cap), true);

  // So do ones it cannot draw at all.
  const refused = threaded().choice;
  for (let i = 0; i < 3; i++) {
    assert.equal(refused.prefers(new BitmapObject(store()), null, 2 * cap), true);
    refused.refused(2 * cap);
  }

  assert.equal(refused.prefers(new BitmapObject(store()), null, 2 * cap), false);
});

test("threads start only for a draw the CPU will take", () => {
  const { choice, threads } = threaded(0);
  const key = new BitmapObject(store());
  threads.loaded = 0;
  assert.equal(choice.prefers(key, null, cap), true);
  // WebGL not known to be slow.
  assert.equal(choice.prefers(key, null, 2 * cap), false);
  for (let i = 0; i < 6; i++) {
    choice.snapshotTime(key, 2 * cap, false, 80);
  }

  // Past even the ceiling they give.
  assert.equal(choice.prefers(key, null, 2 * cap + 1), false);
  // An object its own trial gives to WebGL.
  const tried = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    choice.snapshotTime(tried, cap, true, 60);
  }

  assert.equal(choice.prefers(tried, null, cap + 1), false);
  assert.equal(threads.asked, 0);

  // WebGL has the draw till they load, and again once they are lost.
  assert.equal(choice.prefers(key, null, 2 * cap), false);
  assert.equal(threads.asked, 1);
  threads.loaded = 3;
  assert.equal(choice.prefers(key, null, 2 * cap), true);
  threads.loaded = 0;
  assert.equal(choice.prefers(key, null, 2 * cap), false);
});

test("a large plain draw needs its slow reads too", () => {
  const { choice, threads } = threaded(0);
  const key = new BitmapObject(store());
  const draw = (cpu: boolean, ms: number) => {
    const dst = store();
    assert.equal(choice.prefers(key, dst, 2 * cap), cpu);
    choice.wrote(key, dst, cpu, 2 * cap, cpu ? ms : 1);
    choice.read(dst, cpu ? 0 : ms);
  };
  // Slow enough for the object's own reads, not for a large draw.
  for (let i = 0; i < 12; i++) {
    draw(false, 40);
  }

  assert.equal(threads.asked, 0);
  for (let i = 0; i < 6; i++) {
    draw(false, 90);
  }

  draw(true, 30);
});
