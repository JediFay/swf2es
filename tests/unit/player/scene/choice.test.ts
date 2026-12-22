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

  assert.equal(choice.prefersSnapshot(key, cap, 1), true);
  assert.equal(choice.prefersSnapshot(key, cap + 1, 1), false);
  assert.equal(choice.prefers(key, store(), cap), true);
  assert.equal(choice.prefers(key, store(), cap + 1), false);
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
  const wantsCpu = () => choice.prefersSnapshot(key, large, 1);
  const cpu = (ms: number) => {
    assert(wantsCpu());
    choice.snapshotTime(key, large, 1, true, ms);
  };
  const gpu = (ms: number) => {
    assert(!wantsCpu());
    choice.snapshotTime(key, large, 1, false, ms);
  };

  cpu(10);
  cpu(1);
  cpu(9);
  cpu(6);
  cpu(8);
  assert(choice.prefersSnapshot(key, small, 1));
  gpu(2);
  gpu(5); // Above 80% of the fastest CPU draw.
  for (let i = 0; i < 96; i++) {
    // A fast draw, even one below the clock's resolution, keeps the decision.
    cpu(i === 0 ? 0 : 10);
  }

  // The cooldown's final CPU draw may begin the next sample.
  for (let i = 0; i < 3 && wantsCpu(); i++) {
    choice.snapshotTime(key, large, 1, true, 10);
  }
  gpu(4);
  gpu(4);
  for (let i = 0; i < 96; i++) {
    gpu(4);
  }
  assert(wantsCpu());
  assert(!choice.prefersSnapshot(key, cap + 1, 1));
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
      assert(choice.prefersSnapshot(key, large, 1));
      choice.snapshotTime(key, large, 1, true, ms);
    }

    for (const ms of times) {
      assert(!choice.prefersSnapshot(key, large, 1));
      choice.snapshotTime(key, large, 1, false, ms);
    }

    for (let i = 0; i < 96; i++) {
      assert.equal(choice.prefersSnapshot(key, large, 1), preferCpu);
      choice.snapshotTime(key, large, 1, preferCpu, 30);
    }
    assert(choice.prefersSnapshot(key, large, 1));
  }
});

test("a GPU that won is held against one CPU draw now and then, and by all its own", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  let cpuDraws = 0;
  const draw = (cpuMs: number, gpuMs: number) => {
    const cpu = choice.prefersSnapshot(key, large, 1);
    cpuDraws += cpu ? 1 : 0;
    choice.snapshotTime(key, large, 1, cpu, cpu ? cpuMs : gpuMs);
  };
  for (let i = 0; i < 1000; i++) {
    draw(80, 2);
  }

  // Three to start with, one after 96 more, then one each 400: a tenth of WebGL's 2 ms a draw.
  assert.equal(cpuDraws, 6);

  // Every fifth now waits for the GPU's queue: in the mean they take longer than the CPU.
  for (let i = 0; i < 16; i++) {
    draw(80, i % 5 ? 2 : 2_000);
  }

  assert(choice.prefersSnapshot(key, large, 1));
});

test("a CPU draw long enough to see comes back once in 3,072", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const at: number[] = [];
  for (let i = 0; i < 6300; i++) {
    const cpu = choice.prefersSnapshot(key, large, 1);
    if (cpu) {
      at.push(i);
    }

    choice.snapshotTime(key, large, 1, cpu, cpu ? 590 : 20);
  }

  assert.deepEqual(at, [0, 1, 2, 5 + 3072, 6 + 2 * 3072]);

  // WebGL grown slower than that draw gives them back all the same.
  for (let i = 0; i < 32; i++) {
    choice.snapshotTime(key, large, 1, choice.prefersSnapshot(key, large, 1), 700);
  }

  assert(choice.prefersSnapshot(key, large, 1));
});

test("a kept object whose parts go is tried anew, not one whose parts vary", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const draw = (entries: number, cpuMs: number, gpuMs: number) => {
    const cpu = choice.prefersSnapshot(key, large, entries);
    choice.snapshotTime(key, large, entries, cpu, cpu ? cpuMs : gpuMs);
    return cpu;
  };
  for (let i = 0; i < 100; i++) {
    // Across a power of two, where its kind changes each time.
    assert.equal(draw(i % 2 ? 60 : 70, 400, 10), i < 3);
  }

  // What is left would wait on WebGL for 30 ms each time.
  for (let i = 0; i < 100; i++) {
    assert(draw(2, 0.5, 30));
  }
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
    assert(choice.prefersSnapshot(key, cap, 1));
    choice.snapshotTime(key, cap, 1, true, 8);
  }
  for (let i = 0; i < 2; i++) {
    assert(!choice.prefersSnapshot(key, cap + 1, 1));
    choice.snapshotTime(key, cap + 1, 1, false, 1);
  }
  for (let i = 0; i < 2; i++) {
    assert(!choice.prefersSnapshot(key, cap, 1));
    choice.snapshotTime(key, cap, 1, false, 12);
  }
  assert(choice.prefersSnapshot(key, cap, 1));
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
    choice.snapshotTime(new BitmapObject(store()), 2 * cap, 1, false, ms);
  }

  return { choice, threads };
}

test("a draw past one thread's ceiling starts on WebGL, a new object each time", () => {
  // As a GPU has them, the first few held up by the shaders' links.
  const { choice, threads } = threaded(3, 160);
  for (let i = 0; i < 40; i++) {
    const key = new BitmapObject(store());
    assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), false);
    choice.snapshotTime(key, 2 * cap, 1, false, 22);
  }

  assert.equal(threads.asked, 0);

  // WebGL slow, any object goes to the CPU, up to the ceiling its threads give.
  const slow = threaded(5).choice;
  assert.equal(slow.prefersSnapshot(new BitmapObject(store()), 2 * cap, 1), false);
  slow.snapshotTime(new BitmapObject(store()), 2 * cap, 1, false, 80);
  assert.equal(slow.prefersSnapshot(new BitmapObject(store()), 2 * cap, 1), true);
  assert.equal(slow.prefersSnapshot(new BitmapObject(store()), 2 * cap + 1, 1), false);
});

test("large draws slower on the CPU go back to WebGL, as ones no thread can share do", () => {
  const { choice } = threaded(6, 290);
  const draw = (ms: number) => {
    const key = new BitmapObject(store());
    assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), true);
    choice.snapshotTime(key, 2 * cap, 1, true, ms);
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
    assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), false);
    choice.snapshotTime(key, 2 * cap, 1, false, 290);
  }

  // One thread's draws are as they were.
  assert.equal(choice.prefersSnapshot(new BitmapObject(store()), cap, 1), true);

  // So do ones it cannot draw at all.
  const refused = threaded().choice;
  for (let i = 0; i < 3; i++) {
    assert.equal(refused.prefersSnapshot(new BitmapObject(store()), 2 * cap, 1), true);
    refused.refused(2 * cap);
  }

  assert.equal(refused.prefersSnapshot(new BitmapObject(store()), 2 * cap, 1), false);
});

test("threads start only for a draw the CPU will take", () => {
  const { choice, threads } = threaded(0);
  const key = new BitmapObject(store());
  threads.loaded = 0;
  assert.equal(choice.prefersSnapshot(key, cap, 1), true);
  // WebGL not known to be slow.
  assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), false);
  for (let i = 0; i < 6; i++) {
    choice.snapshotTime(key, 2 * cap, 1, false, 80);
  }

  // Past even the ceiling they give.
  assert.equal(choice.prefersSnapshot(key, 2 * cap + 1, 1), false);
  // An object its own trial gives to WebGL.
  const tried = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    choice.snapshotTime(tried, cap, 1, true, 60);
  }

  assert.equal(choice.prefersSnapshot(tried, cap + 1, 1), false);
  assert.equal(threads.asked, 0);

  // WebGL has the draw till they load, and again once they are lost.
  assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), false);
  assert.equal(threads.asked, 1);
  threads.loaded = 3;
  assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), true);
  threads.loaded = 0;
  assert.equal(choice.prefersSnapshot(key, 2 * cap, 1), false);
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

/**
 * Snapshots by a script that draws a new object each time, each of `entries`
 * of a scene list and as slow as given on each side: which side draws one.
 */
function newObjects(choice: DrawChoice, samples: number, entries: number) {
  return (cpuMs: number, gpuMs: number, key = new BitmapObject(store())): "cpu" | "gpu" => {
    const cpu = choice.prefersSnapshot(key, samples, entries);
    choice.snapshotTime(key, samples, entries, cpu, cpu ? cpuMs : gpuMs);
    return cpu ? "cpu" : "gpu";
  };
}

/** `draw` made `count` times: the sides that drew. */
function sides(count: number, draw: () => "cpu" | "gpu"): { cpu: number; gpu: number } {
  const made = { cpu: 0, gpu: 0 };
  for (let i = 0; i < count; i++) {
    made[draw()]++;
  }

  return made;
}

test("new objects slow on the CPU reach WebGL after three draws", () => {
  const choice = new DrawChoice();
  const heavy = newObjects(choice, 5 * large, 80);
  assert.deepEqual(
    sides(3, () => heavy(400, 10)),
    { cpu: 3, gpu: 0 },
  );
  assert.deepEqual(
    sides(98, () => heavy(400, 10)),
    { cpu: 0, gpu: 98 },
  );
  // The CPU is tried again only once in 3,072, a pause each time.
  sides(3072 - 96, () => heavy(400, 10));
  assert.equal(heavy(400, 10), "cpu");
  assert.deepEqual(
    sides(3072, () => heavy(400, 10)),
    { cpu: 0, gpu: 3072 },
  );

  // Where they have grown light, that one draw ends it.
  assert.deepEqual(
    sides(100, () => heavy(1, 10)),
    { cpu: 100, gpu: 0 },
  );
});

test("only a CPU draw that WebGL beats again ends a run of lost trials", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  // Each trial is won, and WebGL then as fast for so many draws before it slows.
  const good = [20, 20, 150, 20, 20];
  const waited: number[] = [];
  let cpuRun = 0;
  let gpuRun = 0;
  for (let i = 0; i < 1500 && waited.length < good.length; i++) {
    const cpu = choice.prefersSnapshot(key, large, 1);
    if (cpu) {
      cpuRun++;
    } else {
      if (cpuRun > 1) {
        waited.push(cpuRun);
        gpuRun = 0;
      }

      cpuRun = 0;
      gpuRun++;
    }

    choice.snapshotTime(key, large, 1, cpu, cpu ? 50 : gpuRun > good[waited.length - 1] ? 500 : 5);
  }

  // The third outlasts its hold, so the loss after it is the first again.
  assert.deepEqual(waited, [3, 98, 195, 98, 195]);
});

test("the size of a draw may move within its kind", () => {
  const choice = new DrawChoice();
  const small = newObjects(choice, 2.1 * large, 70);
  const wide = newObjects(choice, 3.9 * large, 120);
  assert.deepEqual([small(80, 5), wide(120, 5), small(80, 5)], ["cpu", "cpu", "cpu"]);
  assert.deepEqual([small(80, 5), wide(120, 5), small(80, 5)], ["gpu", "gpu", "gpu"]);
});

test("light new objects stay on the CPU beside heavy ones, whose verdict they do not touch", () => {
  const choice = new DrawChoice();
  const heavy = newObjects(choice, 5 * large, 80);
  // As small on the page but of few parts, and as many parts but small.
  const plain = newObjects(choice, 5 * large, 2);
  const icon = newObjects(choice, 36 * 1024, 80);
  const drew = { heavy: { cpu: 0, gpu: 0 }, light: { cpu: 0, gpu: 0 } };
  for (let i = 0; i < 90; i++) {
    drew.heavy[heavy(400, 10)]++;
    drew.light[plain(1, 30)]++;
    drew.light[icon(0.2, 30)]++;
  }

  assert.deepEqual(drew, { heavy: { cpu: 3, gpu: 87 }, light: { cpu: 180, gpu: 0 } });
});

test("a slow GPU gives new objects back, and is tried less and less often", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const { cpu, gpu } = sides(1000, () => draw(10, 30));
  assert.equal(cpu + gpu, 1000);
  assert(gpu <= 8, `${gpu} of 1000 new objects waited for a slow GPU`);
});

test("a GPU whose first readback of a frame waits for its queue is judged by them all", () => {
  // Five draws a frame, the first held up 30 ms: 34 ms a frame against 15.
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  let n = 0;
  const { gpu } = sides(1000, () => draw(3, n++ % 5 ? 1 : 30));
  assert(gpu < 80, `${gpu} of 1000 stayed on the stalling GPU`);

  // Where the CPU takes longer than the stall shared out, WebGL keeps them.
  const slow = newObjects(new DrawChoice(), large, 8);
  assert(sides(90, () => slow(20, n++ % 5 ? 1 : 30)).gpu > 80);
});

test("an object known to be light, or tried itself, does not follow its kind", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const light = new BitmapObject(store());
  const tried = new BitmapObject(store());
  // WebGL loses its trial against the CPU's 5 ms.
  sides(5, () => draw(5, 30, tried));
  assert.equal(draw(1, 30, light), "cpu");
  const wide = newObjects(choice, large, 9);
  sides(200, () => wide(100, 10));
  assert.equal(wide(100, 10), "gpu");
  for (let i = 0; i < 50; i++) {
    assert.equal(draw(1, 30, light), "cpu");
    assert.equal(draw(5, 30, tried), "cpu");
  }

  assert.equal(wide(100, 10), "gpu");
});

test("an object known to be light does not hold up new ones of its kind", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const light = new BitmapObject(store());
  draw(1, 30, light);
  const heavy = { cpu: 0, gpu: 0 };
  for (let i = 0; i < 50; i++) {
    heavy[draw(100, 10)]++;
    assert.equal(draw(1, 30, light), "cpu");
  }

  assert.deepEqual(heavy, { cpu: 3, gpu: 47 });
});

test("draws the CPU refuses leave their kind's trials as they were", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const refuse = () => {
    const key = new BitmapObject(store());
    const cpu = choice.prefersSnapshot(key, large, 8);
    if (cpu) {
      choice.refused(large);
      choice.refusedSnapshot(key);
    }

    return cpu;
  };
  sides(2, () => draw(50, 5));
  assert(refuse());
  // The third slow draw is still the third, and the trial begun still WebGL's.
  assert.equal(draw(50, 5), "cpu");
  assert(!refuse());
  assert.deepEqual(
    sides(90, () => draw(50, 5)),
    { cpu: 0, gpu: 90 },
  );
});
