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
