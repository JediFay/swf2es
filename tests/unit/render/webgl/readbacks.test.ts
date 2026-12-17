// The WebGL backend's record of how long readPixels waited, which the automatic drawer weighs a
// GPU trial against (packages/player/src/scene/choice.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ReadbackWaits } from "../../../../packages/render/dist/webgl/readbacks.js";

/** A read that takes `ms` of performance.now's clock, which the test moves. */
function reading(clock: { now: number }, ms: number): () => string {
  return () => {
    clock.now += ms;
    return "read";
  };
}

test("the floor is the least recent wait, and none before a read", (t) => {
  const clock = { now: 1000 };
  t.mock.method(performance, "now", () => clock.now);
  const waits = new ReadbackWaits();
  assert.equal(waits.floor(), 0);

  assert.equal(waits.time(reading(clock, 30)), "read");
  waits.time(reading(clock, 28));
  waits.time(reading(clock, 33));
  assert.equal(waits.floor(), 28);
});

test("a wait older than the window no longer counts, and eight are kept", (t) => {
  const clock = { now: 1000 };
  t.mock.method(performance, "now", () => clock.now);
  const waits = new ReadbackWaits();
  waits.time(reading(clock, 0.25));
  clock.now += 20_000;
  waits.time(reading(clock, 25));
  assert.equal(waits.floor(), 0.25);

  // The fast read ages out: what the GPU's load is now decides.
  clock.now += 15_000;
  assert.equal(waits.floor(), 25);
  clock.now += 30_000;
  assert.equal(waits.floor(), 0);

  // Only the last eight are kept, the oldest dropped first.
  waits.time(reading(clock, 1));
  for (let i = 0; i < 8; i++) {
    waits.time(reading(clock, 40));
  }
  assert.equal(waits.floor(), 40);
});
