import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { deflate, memoryInUse } from "@swf2es/native/compress";
import { measured, nativeMemory, track } from "@swf2es/native/memory";
import { RasterKernel, Tessellator } from "@swf2es/native/render";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const PAGE = 65536;
// The wasm memories, which the declarations the tests take from native leave out.
const { Memory } = (
  globalThis as unknown as {
    WebAssembly: {
      Memory: new (descriptor: {
        initial: number;
      }) => WebAssembly.Memory & { grow(pages: number): number };
    };
  }
).WebAssembly;

/** Collected memories' finalizers given turns to run, with no collection between. */
async function turns(done: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** A memory tracked and let go of, out of the caller's frame, which might keep the last. */
function tracked(probe: FinalizationRegistry<null>): void {
  const memory = new Memory({ initial: 1 });
  track(memory);
  probe.register(memory, null);
}

// V8 keeps a WeakRef's target alive until the job that made it ends: a job
// making more instances than the wasm memories a process may reserve (some
// 128 in Chrome) failed, an MP3 decoder for each of many sounds.
test("tracked memories can be collected in the job that made them", async () => {
  const count = 32;
  let collected = 0;
  const probe = new FinalizationRegistry<null>(() => collected++);
  const before = nativeMemory();
  for (let i = 0; i < count; i++) {
    tracked(probe);
  }

  assert.equal(nativeMemory(), before + count * PAGE);
  // Still in the job that made them, which a WeakRef to each would keep them alive through.
  gc();
  await turns(() => collected === count && nativeMemory() === before);
  assert.equal(collected, count);
  assert.equal(nativeMemory(), before);
});

test("nativeMemory counts the memories of the modules' live instances", () => {
  deflate(
    new Uint8Array(1 << 16).map((_, i) => i % 251),
    6,
    false,
  );
  // compress keeps its instance between calls: its memory is among them.
  assert.ok(memoryInUse() > 0);
  const withCompress = nativeMemory();
  assert.ok(withCompress >= memoryInUse(), `${withCompress} for ${memoryInUse()}`);

  // A tessellator's instance, made as it first fills, is counted too.
  const tessellator = new Tessellator();
  assert.ok(tessellator.tessellate([[0, 0, 10, 0, 10, 10, 0, 10]], false));
  assert.ok(nativeMemory() >= withCompress + tessellator.capacity);
  assert.ok(nativeMemory() > withCompress, `${nativeMemory()} after ${withCompress}`);
});

test("nativeMemory follows a memory's growth as its owner measures it", () => {
  const memory = new Memory({ initial: 1 });
  const before = nativeMemory();
  track(memory);
  track(memory);
  assert.equal(nativeMemory(), before + PAGE);

  memory.grow(2);
  measured(memory);
  assert.equal(nativeMemory(), before + 3 * PAGE);
});

test("nativeMemory follows the rasterizer's instance as its bands grow", () => {
  const kernel = new RasterKernel();
  const before = nativeMemory();
  const draw = (size: number) => {
    kernel.begin({
      width: size,
      height: size,
      samples: 4,
      view: [2 / size, 2 / size, -1, -1],
      unit: 1,
      clear: 0,
    });
    assert.ok(kernel.finish(new Uint32Array(size * size)));
    assert.equal(nativeMemory(), before + kernel.capacity);
  };
  draw(4);
  const small = kernel.capacity;
  draw(1024);
  assert.ok(kernel.capacity > small);
  kernel.dispose();
});
