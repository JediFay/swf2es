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
  assert.equal(waits.floor(100), 0);

  assert.equal(waits.time(100, reading(clock, 30)), "read");
  // One read alone may be a cold one: no floor till a second.
  assert.equal(waits.floor(100), 0);
  waits.time(100, reading(clock, 28));
  waits.time(100, reading(clock, 33));
  assert.equal(waits.floor(100), 28);
});

test("a wait older than the window no longer counts, and eight are kept", (t) => {
  const clock = { now: 1000 };
  t.mock.method(performance, "now", () => clock.now);
  const waits = new ReadbackWaits();
  waits.time(100, reading(clock, 0.25));
  clock.now += 20_000;
  waits.time(100, reading(clock, 25));
  waits.time(100, reading(clock, 26));
  assert.equal(waits.floor(100), 0.25);

  // The fast read ages out: what the GPU's load is now decides.
  clock.now += 15_000;
  assert.equal(waits.floor(100), 25);
  clock.now += 30_000;
  assert.equal(waits.floor(100), 0);

  // Only the last eight are kept, the oldest dropped first.
  waits.time(100, reading(clock, 1));
  for (let i = 0; i < 8; i++) {
    waits.time(100, reading(clock, 40));
  }
  assert.equal(waits.floor(100), 40);
});

test("a larger draw's wait does not stand for a smaller one's", (t) => {
  const clock = { now: 1000 };
  t.mock.method(performance, "now", () => clock.now);
  const waits = new ReadbackWaits();
  // A large filtered draw queued before its read waits long; a small draw's read does not.
  waits.time(1_000_000, reading(clock, 40));
  waits.time(1_000_000, reading(clock, 41));
  assert.equal(waits.floor(2_500), 0);
  assert.equal(waits.floor(1_000_000), 40);

  waits.time(2_500, reading(clock, 28));
  assert.equal(waits.floor(2_500), 0);
  waits.time(2_500, reading(clock, 29));
  assert.equal(waits.floor(2_500), 28);
  assert.equal(waits.floor(40_000), 28);
  assert.equal(waits.floor(1_000), 0);
});
