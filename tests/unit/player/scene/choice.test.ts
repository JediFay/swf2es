// Feed known read times to the same choice the browser tests exercise
// with real readbacks. No timing assertion depends on the test machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { DrawChoice } from "../../../../packages/player/dist/scene/choice.js";
import { DrawCosts, type SizeCosts } from "../../../../packages/player/dist/scene/draw-costs.js";
import type { Paints } from "../../../../packages/player/dist/scene/paints.js";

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

/** Which side draws each of `count` snapshots of `key`, "c" or "g", as slow as given on each. */
function went(
  choice: DrawChoice,
  key: BitmapObject,
  count: number,
  cpuMs: number,
  gpuMs: number | ((drawn: number) => number),
): string {
  let sides = "";
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    const cpu = choice.prefersSnapshot(key, large, 1);
    const ms = cpu ? cpuMs : typeof gpuMs === "number" ? gpuMs : gpuMs(drawn++);
    choice.snapshotTime(key, large, 1, cpu, ms);
    sides += cpu ? "c" : "g";
  }

  return sides;
}

/** How many draws in a row each side had, in turn. */
function runs(sides: string): number[] {
  return (sides.match(/c+|g+/g) ?? []).map((run) => run.length);
}

test("WebGL is tried once an object's snapshots add up to 100 ms, light ones aside", () => {
  assert.match(went(new DrawChoice(), new BitmapObject(store()), 40, 10, 2), /^c{10}g+c?g+$/);
  assert.match(went(new DrawChoice(), new BitmapObject(store()), 40, 80, 2), /^c{2}g+$/);
  assert.match(went(new DrawChoice(), new BitmapObject(store()), 500, 1.9, 0.1), /^c+$/);

  // It takes over only where it is a fifth faster.
  const even = went(new DrawChoice(), new BitmapObject(store()), 1000, 10, 8.5);
  assert(even.replaceAll("g", "").length > 950, even);

  // What it draws past the CPU's ceiling says nothing of what the CPU may draw.
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  choice.snapshotTime(key, cap, 1, true, 8);
  for (let i = 0; i < 20; i++) {
    assert(!choice.prefersSnapshot(key, cap + 1, 1));
    choice.snapshotTime(key, cap + 1, 1, false, 1);
  }

  assert(choice.prefersSnapshot(key, cap, 1));
});

test("a try of WebGL's has a second draw, as the first may link shaders or wait", () => {
  const first = (ms: number, then: number) =>
    went(new DrawChoice(), new BitmapObject(store()), 12, 50, (i) => (i ? then : ms));
  assert.equal(first(400, 10), "cc" + "g".repeat(10));
  assert.match(first(400, 60), /^ccggc+$/);
});

test("the side that lost is tried after so many times what its last try lost", () => {
  // Two draws a try, 20 ms lost by each: after 4, 16, 64 and then 256 times that.
  const lost = runs(went(new DrawChoice(), new BitmapObject(store()), 6000, 10, 30));
  assert.deepEqual(
    lost,
    [10, 2, 16, 2, 64, 2, 256, 2, 1024, 2, 1024, 2, 1024, 2, 1024, 2, 1024, 2, 516],
  );

  // The CPU has one, and 570 ms lost by it are 28 draws of WebGL's.
  const slow = runs(went(new DrawChoice(), new BitmapObject(store()), 9000, 590, 20));
  assert.deepEqual(slow, [1, 115, 1, 456, 1, 1824, 1, 6601]);

  // WebGL grown slower than that gives them back in the few draws its mean takes to tell.
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  went(choice, key, 1000, 590, 20);
  assert(runs(went(choice, key, 40, 590, 2000))[0] <= 8);
});

test("one long wait of WebGL's does not lose it the draws for long", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  went(choice, key, 1000, 80, 2);
  const after = went(choice, key, 100, 80, (i) => (i ? 2 : 5000));
  assert.match(after, /^gc+g+/);
  assert(runs(after)[1] * 80 < 5000 / 3, after);
});

test("nor does one early on, nor a few of its first", () => {
  /** What 10,000 draws lose of 30 ms on the CPU and 5 on WebGL but for `slow` ones, 0 the first. */
  const lost = (ms: number, slow: (i: number, drawn: number) => boolean) => {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    let [drawn, cpu] = [0, 0];
    for (let i = 0; i < 10_000; i++) {
      const onCpu = choice.prefersSnapshot(key, large, 1);
      const late = !onCpu && slow(i, drawn++) ? ms : 0;
      choice.snapshotTime(key, large, 1, onCpu, onCpu ? 30 : 5 + late);
      cpu += onCpu ? 1 : 0;
    }

    return cpu * 25;
  };
  for (const ms of [300, 1000, 5000]) {
    for (let at = 1; at <= 100; at++) {
      const over = lost(ms, (i) => i === at);
      assert(over < 1500, `${over} ms lost by one wait of ${ms} at draw ${at}`);
    }
  }

  const few = lost(800, (_, drawn) => drawn < 4);
  assert(few < 15_000, `${few} ms lost by four slow draws`);
});

test("a WebGL that waits now and then keeps the draws it is faster at", () => {
  // Every fortieth takes 150 ms, 9 ms each in all against 30.
  const often = went(new DrawChoice(), new BitmapObject(store()), 4000, 30, (i) =>
    i % 40 === 39 ? 150 : 5,
  );
  const cpu = often.replaceAll("g", "").length;
  assert(cpu < 400, `${cpu} of 4000 on the CPU`);

  // One long wait costs as little the tenth time, those before being long past.
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  went(choice, key, 1000, 30, 5);
  let last = 0;
  for (let i = 0; i < 10; i++) {
    last = went(choice, key, 5000, 30, (n) => (n ? 5 : 2000)).replaceAll("g", "").length;
  }

  assert(last < 60, `${last} on the CPU`);
});

test("a kept object whose parts go is tried anew, not one whose parts vary", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const draw = (entries: number, cpuMs: number, gpuMs: number) => {
    const cpu = choice.prefersSnapshot(key, large, entries);
    choice.snapshotTime(key, large, entries, cpu, cpu ? cpuMs : gpuMs);
    return cpu;
  };
  let drawn = 0;
  for (let i = 0; i < 100; i++) {
    // Across a power of two, where its kind changes each time.
    drawn += draw(i % 2 ? 60 : 70, 400, 10) ? 1 : 0;
  }

  assert(drawn <= 3, `${drawn} of 100 on the CPU`);

  // What is left would wait on WebGL for 30 ms each time.
  for (let i = 0; i < 100; i++) {
    assert(draw(2, 0.5, 30));
  }
});

test("a plain draw on WebGL took what drawing and reading it did, not readPixels alone", () => {
  for (const [totalMs, cpu] of [
    [17, true],
    [2, false],
  ] as const) {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    let drawn = 0;
    for (let i = 0; i < 20; i++) {
      const dst = store();
      const onCpu = choice.prefers(key, dst, small);
      choice.wrote(key, dst, onCpu, small, onCpu ? 8 : 0.2);
      choice.read(dst, 0.1, totalMs);
      drawn += onCpu ? 1 : 0;
    }

    assert(cpu ? drawn >= 14 : drawn <= 2, `${drawn} of 20 on the CPU against ${totalMs} ms`);
  }
});

test("each size of an object's draws has the side that is faster at it", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  // A wide one the CPU is slow at, and a small one and a large one it is not.
  const sizes = [
    { dst: new BitmapStore(512, 512, true, 0), cpu: 80, gpu: 14 },
    { dst: new BitmapStore(32, 32, true, 0), cpu: 1, gpu: 12 },
    { dst: new BitmapStore(600, 600, true, 0), cpu: 5, gpu: 20 },
  ];
  const drew = sizes.map(() => ({ cpu: 0, gpu: 0 }));
  for (let i = 0; i < 1800; i++) {
    const { dst, cpu, gpu } = sizes[i % 3];
    const samples = dst.width * dst.height * 16;
    const onCpu = choice.prefers(key, dst, samples);
    choice.wrote(key, dst, onCpu, samples, onCpu ? cpu : 1);
    choice.read(dst, gpu - 1);
    drew[i % 3][onCpu ? "cpu" : "gpu"]++;
  }

  assert(drew[0].cpu <= 6 && drew[1].gpu <= 4 && drew[2].cpu > 350, JSON.stringify(drew));
});

test("a draw given to WebGL and not read has the next ones wait for reads again", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const draw = (cpuMs: number, gpuMs: number, readIt = true) => {
    const dst = store();
    const cpu = choice.prefers(key, dst, large);
    choice.wrote(key, dst, cpu, large, cpu ? cpuMs : 0.2);
    if (readIt) {
      choice.read(dst, gpuMs);
    }

    return cpu;
  };
  // WebGL has them, 5 ms against 40, though the CPU might.
  for (let i = 0; i < 10; i++) {
    draw(40, 5);
  }

  assert(!draw(40, 5, false));
  // Now the CPU would be faster, but nothing says that scripts still read.
  assert(!draw(1, 500));
  assert(!draw(1, 500));
  assert(!draw(1, 500));
  assert(draw(1, 500));
});

test("a fourth unread upload gives an object back to WebGL, whichever side is faster", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  for (let i = 0; i < 3; i++) {
    read(choice, key, 25);
  }

  const dst = store();
  for (let i = 0; i < 4; i++) {
    assert(choice.prefers(key, dst, large));
    choice.wrote(key, dst, true, large, 8);
    if (i < 3) {
      choice.source(dst);
    }
  }

  // The fourth is taken for a texture by the walk of the fifth draw itself.
  choice.begin();
  choice.prefers(key, dst, large);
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

test("new objects slow on the CPU reach WebGL as one kept does", () => {
  const choice = new DrawChoice();
  const heavy = newObjects(choice, 5 * large, 80);
  assert.deepEqual(
    sides(100, () => heavy(400, 10)),
    { cpu: 1, gpu: 99 },
  );
  // The CPU is tried again less and less often, a pause each time.
  const rest = sides(5000, () => heavy(400, 10));
  assert(rest.cpu <= 4, `${rest.cpu} pauses`);

  // Where they have grown light, one such draw tells.
  let last = 0;
  for (let i = 0; i < 12_000; i++) {
    last = heavy(1, 10) === "gpu" ? i : last;
  }

  assert(last < 10_000, "never found out");
  assert(choice.prefersSnapshot(new BitmapObject(store()), 5 * large, 80));
});

/** `frame` played `count` times, each told to `choice` first, as the player does. */
function play(choice: DrawChoice, count: number, frame: () => void): void {
  for (let i = 0; i < count; i++) {
    choice.frame();
    frame();
  }
}

/** `count` new objects a frame, WebGL's first draw of each held up `stall` ms by the GPU's queue. */
function stalling(choice: DrawChoice, count: number, cpuMs: number, stall: () => number) {
  const draw = newObjects(choice, large, 8);
  const made = { stalls: 0, trials: 0 };
  let before = false;
  const frame = () => {
    let waited = false;
    for (let i = 0; i < count; i++) {
      waited = draw(cpuMs, waited ? 0.5 : 0.5 + stall()) === "gpu" || waited;
    }

    made.stalls += waited ? 1 : 0;
    made.trials += waited && !before ? 1 : 0;
    before = waited;
  };
  return { made, frame };
}

test("new objects try WebGL only in frames the CPU takes long in", () => {
  // 16 ms a frame stay, whatever WebGL would take, and however many frames.
  const one = new DrawChoice();
  const drawn = newObjects(one, large, 8);
  play(one, 500, () => assert.equal(drawn(16, 1), "cpu"));

  // Nor do long frames now and then, a machine busy elsewhere, add up to three.
  let n = 0;
  play(one, 500, () => assert.equal(drawn(n++ % 10 ? 16 : 35, 1), "cpu"));

  // Two of them do not: the first frame's second draw, and both of the next three, add up to 100 ms.
  const two = new DrawChoice();
  const pair = newObjects(two, large, 8);
  const made: string[] = [];
  play(two, 6, () => made.push(pair(16, 1), pair(16, 1)));
  assert.equal(made.map((side) => side[0]).join(""), "ccccccccgggg");

  // Then the CPU's one draw now and then keeps them there, alone in a frame of 17 ms.
  made.length = 0;
  play(two, 400, () => made.push(pair(16, 1), pair(16, 1)));
  assert(made.filter((side) => side === "cpu").length <= 4);

  // An object drawn again and again goes by its own.
  const kept = new DrawChoice();
  const again = newObjects(kept, large, 8);
  const key = new BitmapObject(store());
  const sidesOf = { cpu: 0, gpu: 0 };
  play(kept, 90, () => sidesOf[again(16, 1, key)]++);
  assert.deepEqual(sidesOf, { cpu: 8, gpu: 82 });
});

test("kinds that take 5 ms each try WebGL where they add up", () => {
  const run = (count: number) => {
    const choice = new DrawChoice();
    const kinds = Array.from({ length: count }, (_, i) => newObjects(choice, large, 1 << i));
    let last = { cpu: 0, gpu: 0 };
    play(choice, 50, () => {
      last = { cpu: 0, gpu: 0 };
      for (const draw of kinds) {
        last[draw(5, 1)]++;
      }
    });
    return last;
  };
  assert.deepEqual(run(5), { cpu: 5, gpu: 0 });
  // The later ones of a frame reach 30 ms in it, the first by the frame before's.
  assert.deepEqual(run(8), { cpu: 0, gpu: 8 });
});

test("only long frames in a row add up to a kind's first try", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  play(choice, 20, () => {
    // 90 ms, then two frames of little.
    choice.frame();
    assert.deepEqual(
      sides(2, () => draw(45, 5)),
      { cpu: 2, gpu: 0 },
    );
    choice.frame();
    draw(1, 5);
    choice.frame();
    draw(1, 5);
  });
});

test("a kind that keeps losing on WebGL stalls few frames", () => {
  // Forty draws a frame, 100 ms on the CPU and 120 behind WebGL's queue.
  const choice = new DrawChoice();
  const { made, frame } = stalling(choice, 40, 2.5, () => 100);
  play(choice, 1500, frame);
  assert(made.trials <= 10 && made.stalls <= 20, JSON.stringify(made));

  // The CPU's draws grown twenty times as slow, it is not kept waiting.
  const draw = newObjects(choice, large, 8);
  play(choice, 1, () => {
    assert(sides(40, () => draw(50, 5)).gpu > 20);
  });
});

test("a WebGL that is fast only just after each try is tried less and less often", () => {
  // Three fast draws each time it is tried, then slow ones.
  let run = 0;
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const waits: number[] = [];
  let cpuRun = 0;
  for (let i = 0; i < 20_000; i++) {
    const cpu = choice.prefersSnapshot(key, large, 1);
    if (!cpu && cpuRun > 0) {
      waits.push(cpuRun);
      run = 0;
    }

    cpuRun = cpu ? cpuRun + 1 : 0;
    run += cpu ? 0 : 1;
    choice.snapshotTime(key, large, 1, cpu, cpu ? 50 : run > 3 ? 500 : 5);
  }

  assert(waits.length <= 14, `tried ${waits.length} times: ${waits}`);
});

test("two views count their own frames and their own draws", () => {
  const busy = new DrawChoice();
  const other = new DrawChoice();
  play(busy, 3, () => sides(4, () => newObjects(busy, large, 8)(50, 5)));
  assert(!busy.prefersSnapshot(new BitmapObject(store()), large, 8));
  assert(other.prefersSnapshot(new BitmapObject(store()), large, 8));

  // Nor do one's long frames let the other's short ones try WebGL.
  const light = new DrawChoice();
  const draw = newObjects(light, large, 8);
  const heavy = newObjects(busy, large, 100);
  play(light, 50, () => {
    busy.frame();
    heavy(200, 10);
    assert.equal(draw(5, 1), "cpu");
  });
});

test("the size of a draw may move within its kind", () => {
  const choice = new DrawChoice();
  const small = newObjects(choice, 2.1 * large, 70);
  const wide = newObjects(choice, 3.9 * large, 120);
  assert.deepEqual([small(80, 5), wide(120, 5), small(80, 5)], ["cpu", "cpu", "gpu"]);
  assert.deepEqual([small(80, 5), wide(120, 5), small(80, 5)], ["gpu", "gpu", "gpu"]);
});

test("light new objects stay on the CPU beside heavy ones, which they do not touch", () => {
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

  assert.deepEqual(drew, { heavy: { cpu: 1, gpu: 89 }, light: { cpu: 180, gpu: 0 } });
});

test("a slow GPU gives new objects back, and is tried less and less often", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const { cpu, gpu } = sides(1000, () => draw(10, 30));
  assert.equal(cpu + gpu, 1000);
  assert(gpu <= 8, `${gpu} of 1000 new objects waited for a slow GPU`);
});

test("a GPU whose first readback of a frame waits for its queue is judged by them all", () => {
  // Twelve draws a frame, 36 ms on the CPU and 42 behind the queue; only the first waits.
  const choice = new DrawChoice();
  const { made, frame } = stalling(choice, 12, 3, () => 36);
  play(choice, 1000, frame);
  assert(made.stalls < 40, `${made.stalls} of 1000 frames stayed on the stalling GPU`);

  // Where the CPU takes longer than the stall shared out, WebGL keeps them.
  const slow = new DrawChoice();
  const kept = stalling(slow, 12, 20, () => 36);
  play(slow, 90, kept.frame);
  assert.equal(kept.made.stalls, 90);
});

test("an object known to be light, or tried itself, does not follow its kind", () => {
  const choice = new DrawChoice();
  const draw = newObjects(choice, large, 8);
  const light = new BitmapObject(store());
  const tried = new BitmapObject(store());
  // WebGL loses against the CPU's 5 ms.
  sides(400, () => draw(5, 30, tried));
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

  assert.deepEqual(heavy, { cpu: 2, gpu: 48 });
});

test("draws the CPU refuses leave what their kind takes as it was", () => {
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
  draw(50, 5);
  assert(refuse());
  // The second slow draw is still the second, and the next still WebGL's.
  assert.equal(draw(50, 5), "cpu");
  assert(!refuse());
  assert.deepEqual(
    sides(20, () => draw(50, 5)),
    { cpu: 0, gpu: 20 },
  );
});

/** What each side takes for a draw into a tile: `cpu` and `gpu` ms for a whole one of 512 by 512. */
interface Tiles {
  cpu: number;
  gpu: number;
  /** The scene list's entries. */
  entries?: number;
}

const TILE = 512;

/** One object drawn into tiles in turn, `[width, height]`, each read at once: how many the CPU drew. */
function drawTiles(
  choice: DrawChoice,
  key: BitmapObject,
  tiles: readonly (readonly [number, number])[],
  { cpu, gpu, entries = 0 }: Tiles,
): number {
  let drawn = 0;
  for (const [width, height] of tiles) {
    const dst = new BitmapStore(width, height, true, 0);
    const samples = width * height * 16;
    const share = (width * height) / TILE ** 2;
    const onCpu = choice.prefers(key, dst, samples, undefined, entries);
    drawn += onCpu ? 1 : 0;
    choice.wrote(key, dst, onCpu, samples, onCpu ? cpu * share : 1);
    if (!onCpu) {
      // A smaller readback waits for less, but not in proportion.
      choice.read(dst, (gpu - 1) * (0.3 + 0.7 * share));
    }
  }

  return drawn;
}

/** The tiles of a picture, the last of each row and of each column cut short. */
function picture(columns: number, rows: number, right: number, bottom: number) {
  return Array.from({ length: columns * rows }, (_, i): [number, number] => [
    i % columns === columns - 1 ? right : TILE,
    i >= columns * (rows - 1) ? bottom : TILE,
  ]);
}

test("tiles of a picture cut short at its edges go by the whole ones", () => {
  for (const [cpu, first, most] of [
    [100.5, 2, 9],
    [80, 2, 9],
    [25, 8, 110],
  ] as const) {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    const capture = () => drawTiles(choice, key, picture(10, 5, 192, 427), { cpu, gpu: 14 });
    // One tells of all the sizes. The CPU is tried again now and then.
    const early = capture();
    assert(early <= first, `${early} of the first 50 tiles of ${cpu} ms on the CPU`);
    let drawn = 0;
    for (let i = 0; i < 20; i++) {
      drawn += capture();
    }

    assert(drawn <= most, `${drawn} of 1000 tiles of ${cpu} ms on the CPU`);
  }

  // Rows of four, no three whole ones in turn, do as well.
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const drawn = drawTiles(
    choice,
    key,
    Array(40)
      .fill(picture(4, 3, 384, 400))
      .flat(),
    {
      cpu: 60,
      gpu: 25,
    },
  );
  assert(drawn <= 25, `${drawn} of 480`);
});

test("tiles the CPU is faster at go to it, the whole ones beside them to WebGL", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  // The last column is 16 pixels wide: 3 ms on the CPU, less than its readback.
  const tiles = picture(10, 5, 16, TILE);
  const whole = tiles.filter(([width]) => width === TILE);
  const times = { cpu: 100.5, gpu: 14 };
  assert.equal(drawTiles(choice, key, whole.slice(0, 20), times), 1);
  let narrow = 0;
  let wide = 0;
  for (let i = 0; i < 10; i++) {
    for (const tile of tiles) {
      const cpu = drawTiles(choice, key, [tile], times);
      narrow += tile[0] === TILE ? 0 : cpu;
      wide += tile[0] === TILE ? cpu : 0;
    }
  }

  assert(narrow >= 44, `${narrow} of 50 narrow tiles on the CPU`);
  assert(wide <= 4, `${wide} of 450 whole tiles on the CPU`);
});

test("WebGL grown slower gives every size back", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const tiles = picture(10, 5, 192, 427);
  drawTiles(choice, key, tiles, { cpu: 100.5, gpu: 14 });
  assert(drawTiles(choice, key, tiles, { cpu: 100.5, gpu: 400 }) >= 50 - 24);
});

test("a draw left unread does not lose what is known", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const tiles = picture(10, 5, 192, 427);
  const times = { cpu: 100.5, gpu: 14 };
  drawTiles(choice, key, tiles, times);
  let drawn = 0;
  for (let i = 0; i < 10; i++) {
    const shown = new BitmapStore(TILE, TILE, true, 0);
    assert.equal(choice.prefers(key, shown, cap / 2), false);
    choice.wrote(key, shown, false, cap / 2, 1);
    drawn += drawTiles(choice, key, tiles, times);
  }

  assert(drawn <= 6, `${drawn} of 500 tiles on the CPU`);
});

test("one CPU draw settles it for draws that WebGL just took", () => {
  const after = (cpu: number, gpu: number) => {
    const choice = new DrawChoice();
    const tiles = Array.from({ length: 20 }, (): [number, number] => [TILE, TILE]);
    return drawTiles(choice, new BitmapObject(store()), tiles, { cpu, gpu });
  };
  assert(after(60, 14) <= 2);
  // The faster CPU has all but WebGL's three reads and its one try.
  assert.equal(after(60, 200), 15);
});

test("a CPU draw grown slow has WebGL tried, which has grown slower too", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const tiles = (count: number) =>
    Array.from({ length: count }, (): [number, number] => [TILE, TILE]);
  assert.equal(drawTiles(choice, key, tiles(10), { cpu: 1, gpu: 14 }), 7);
  assert(drawTiles(choice, key, tiles(60), { cpu: 90, gpu: 300 }) >= 50);
});

test("the CPU keeps a light draw only where the reads were slow enough for it", () => {
  /** How many of the last 1,000 of 5,000 draws the CPU made, 1 ms each, WebGL's read in `gpu`. */
  const kept = (gpu: number) => {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    let cpu = 0;
    for (let i = 0; i < 5000; i++) {
      const dst = store();
      const onCpu = choice.prefers(key, dst, large);
      cpu += onCpu && i >= 4000 ? 1 : 0;
      choice.wrote(key, dst, onCpu, large, onCpu ? 1 : 0);
      choice.read(dst, onCpu ? 0 : gpu);
    }

    return cpu;
  };
  assert(kept(0.3) < 100, `${kept(0.3)} on the CPU at three times WebGL's time`);
  assert.equal(kept(8), 1000);
});

test("a stamp into pixels scripts edit is no evidence that draws are read", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const edited = new BitmapStore(1024, 1024, true, 0);
  edited.version = 1;
  edited.lastRead = 1;
  const paints = { needsPixelUpload: () => true } as unknown as Paints;
  assert.equal(choice.prefers(key, edited, 256, paints), true);
  choice.wrote(key, edited, true, 256, 0.1);

  // One of the same size that WebGL has the pixels of: the CPU's fast stamp does not speak for it.
  const current = new BitmapStore(1024, 1024, true, 0);
  const none = { needsPixelUpload: () => false } as unknown as Paints;
  assert.equal(choice.prefers(key, current, 256, none), false);

  // Nor does WebGL, once faster at new objects where it had the pixels, take a stamp and their
  // upload. The last twenty are not read.
  for (let i = 0; i < 100; i++) {
    const other = new BitmapObject(store());
    const dst = new BitmapStore(1024, 1024, true, 0);
    const cpu = choice.prefers(other, dst, 256, none);
    choice.wrote(other, dst, cpu, 256, cpu ? 40 : 1);
    if (i < 80) {
      choice.read(dst, 2);
    }
  }

  assert.equal(choice.prefers(new BitmapObject(store()), edited, 256, paints), true);
});

test("the parts of a draw count against what its readbacks allow", () => {
  const after = (entries: number, gpu: number) => {
    const choice = new DrawChoice();
    const tiles = Array.from({ length: 4 }, (): [number, number] => [TILE, TILE]);
    return drawTiles(choice, new BitmapObject(store()), tiles, { cpu: 100, gpu, entries });
  };
  // 4 Mi samples: 11 ms of reading, and 13 more for 2,500 parts.
  assert.equal(after(1, 14), 1);
  assert.equal(after(2500, 14), 0);
  assert.equal(after(2500, 30), 1);

  // Nor later, however long it goes on. Without parts, reads as fast have it tried in time.
  const later = (entries: number, length = 1000) =>
    drawTiles(
      new DrawChoice(),
      new BitmapObject(store()),
      Array.from({ length }, (): [number, number] => [TILE, TILE]),
      { cpu: 100, gpu: 9, entries },
    );
  assert.equal(later(2500), 0);
  assert.equal(later(1, 50), 0);
  const drawn = later(1);
  assert(drawn > 0 && drawn <= 4, `${drawn} of 1000 on the CPU`);

  // A small draw is worth trying however many it has.
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  assert.equal(
    drawTiles(choice, key, Array(4).fill([48, 48]), { cpu: 1, gpu: 1.2, entries: 60 }),
    1,
  );
});

test("a first draw that was slow to start tells nothing for long", () => {
  /** How many of 40 draws read at once the CPU drew, the first of each side as slow as given. */
  const drew = (cpu: number, gpu: number, first: { cpu: number; gpu: number }) => {
    const choice = new DrawChoice();
    const key = new BitmapObject(store());
    const made = { cpu: 0, gpu: 0 };
    for (let i = 0; i < 40; i++) {
      const dst = store();
      const side = choice.prefers(key, dst, large) ? "cpu" : "gpu";
      const ms = made[side]++ ? (side === "cpu" ? cpu : gpu) : first[side];
      choice.wrote(key, dst, side === "cpu", large, side === "cpu" ? ms : 0);
      choice.read(dst, ms);
    }

    return made.cpu;
  };
  // WebGL's, whose shaders were linked for it: the CPU gets no more than its tries.
  assert(drew(20, 5, { cpu: 20, gpu: 100 }) <= 3);
  // The CPU's, whose second follows at once: all but WebGL's three reads and one try.
  assert.equal(drew(5, 12, { cpu: 25, gpu: 12 }), 35);
});

test("a CPU grown much slower has WebGL tried soon, however often that lost", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  went(choice, key, 20_000, 5, 100);
  const after = runs(went(choice, key, 200, 40, 5));
  assert(after[0] <= 12, `${after[0]} draws of 40 ms`);
});

/** An object's draw of its `i`-th size on the CPU, each twice the samples of the one before. */
function sized(costs: DrawCosts, i: number, gpu = false): SizeCosts {
  const size = costs.size(2 ** i, 1, 1, true);
  costs.time(size, !gpu, 5, true);
  return size;
}

test("an object is known by a few sizes, others going by the nearest", () => {
  const costs = new DrawCosts();
  const sizes = Array.from({ length: 32 }, (_, i) => sized(costs, i));
  assert.equal(new Set(sizes).size, 32);

  // None of them goes while they are drawn, whatever number of others are.
  for (let round = 0; round < 100; round++) {
    for (let i = 0; i < 40; i++) {
      assert.equal(sized(costs, i), sizes[Math.min(i, 31)]);
    }
  }
});

test("a size not drawn for long gives its place to a new one", () => {
  const costs = new DrawCosts();
  const first = sized(costs, 0);
  for (let i = 1; i < 32; i++) {
    sized(costs, i);
  }

  for (let i = 0; i < 1100; i++) {
    sized(costs, 1 + (i % 31));
  }

  const samples = 2 ** 40;
  assert.equal(costs.size(samples, 1, 1, true).samples, samples);
  assert.notEqual(costs.find(1, 1, 1), first);
});

test("the time towards a first try is the object's, not each size's", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  let cpu = 0;
  for (let i = 0; i < 20; i++) {
    // Each larger than the last by half and more: none is drawn twice.
    const samples = 64 * 1.6 ** i;
    const onCpu = choice.prefersSnapshot(key, samples, 8);
    choice.snapshotTime(key, samples, 8, onCpu, onCpu ? 40 : 4);
    cpu += onCpu ? 1 : 0;
  }

  assert(cpu <= 5, `${cpu} of 20 on the CPU`);
});

test("light draws do not lead up to WebGL's first try of heavy ones", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const draw = (entries: number, ms: number) => {
    const cpu = choice.prefersSnapshot(key, large, entries);
    choice.snapshotTime(key, large, entries, cpu, ms);
    return cpu;
  };
  for (let i = 0; i < 500; i++) {
    assert(draw(1, 1));
  }

  assert(draw(500, 40));
  assert(draw(500, 40));

  // One grown heavy counts from its first such draw on.
  const grown = new DrawChoice();
  const other = new BitmapObject(store());
  const sides = [0, 1, 60, 60, 60].map((ms) => {
    const cpu = grown.prefersSnapshot(other, large, 1);
    grown.snapshotTime(other, large, 1, cpu, ms);
    return cpu ? "c" : "g";
  });
  assert.equal(sides.join(""), "ccccg");
});

test("what a kept object takes says nothing of new ones", () => {
  const choice = new DrawChoice();
  const draw = (key: BitmapObject, cpu: number, gpu: number) => {
    const dst = store();
    const onCpu = choice.prefers(key, dst, large, undefined, 8);
    choice.wrote(key, dst, onCpu, large, onCpu ? cpu : 1);
    choice.read(dst, gpu);
    return onCpu;
  };
  for (let i = 0; i < 100; i++) {
    draw(new BitmapObject(store()), 5, 12);
  }

  const kept = new BitmapObject(store());
  draw(kept, 5, 12);
  for (let i = 0; i < 100; i++) {
    draw(kept, 300, 12);
  }

  assert(draw(new BitmapObject(store()), 5, 12));
});

test("new objects into stores read at once go to the side faster at it", () => {
  const drew = (cpu: number, gpu: number, readIt = true) => {
    const choice = new DrawChoice();
    let drawn = 0;
    for (let i = 0; i < 2000; i++) {
      const key = new BitmapObject(store());
      const dst = store();
      const onCpu = choice.prefers(key, dst, large, undefined, 8);
      choice.wrote(key, dst, onCpu, large, onCpu ? cpu : 1);
      if (!onCpu && (readIt || i < 1000)) {
        choice.read(dst, gpu - 1);
      }

      drawn += onCpu ? 1 : 0;
    }

    return drawn;
  };
  const slow = drew(250, 12);
  assert(slow > 0 && slow <= 5, `${slow} of 2,000 of 250 ms on the CPU`);
  assert(drew(5, 12) > 1950);
  // Those shown from the middle on stay with WebGL, as nothing says that scripts still read.
  assert(drew(250, 12, false) <= 5);
});

test("the CPU is asked again after one refusal between draws it makes", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  let refused = 0;
  for (let i = 0; i < 60; i++) {
    const dst = store();
    let cpu = choice.prefers(key, dst, small);
    if (cpu && i % 10 === 9) {
      choice.refusedDraw(key);
      refused++;
      cpu = false;
    }

    choice.wrote(key, dst, cpu, small, 1);
    choice.read(dst, 9);
  }

  assert(refused >= 4, `asked ${refused} times at a draw it refuses`);
});

test("a draw the CPU refuses again is not asked for a while", () => {
  const choice = new DrawChoice();
  const key = new BitmapObject(store());
  const asked: number[] = [];
  for (let i = 0; i < 300; i++) {
    // Tiles of two sizes: what cannot be drawn into one cannot into the other.
    const dst = new BitmapStore(i % 5 ? 64 : 40, 64, true, 0);
    const samples = dst.width * dst.height * 16;
    if (choice.prefers(key, dst, samples)) {
      asked.push(i);
      choice.refusedDraw(key);
    }

    choice.wrote(key, dst, false, samples, 1);
    choice.read(dst, 1);
  }

  // Three reads before the first, the refused draw's own one of the next, and the hold from the second on.
  assert.deepEqual(asked.slice(0, 2), [3, 6]);
  assert(asked[2] > 6 + 96 && asked.length <= 5, `asked at ${asked}`);
});
