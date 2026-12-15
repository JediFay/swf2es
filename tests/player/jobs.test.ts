// The player's runners' trace comparison (jobs.ts), which
// run.ts and node.ts hold every traced case to Flash's with: a trace
// changed in any way must part from its reference, where it parts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { traceMismatch } from "./jobs.ts";

const flash = ["one", "two", "three"];

test("the same trace matches", () => {
  assert.equal(traceMismatch(flash, [...flash]), null);
  assert.equal(traceMismatch([], []), null);
});

test("a line altered parts at that line", () => {
  assert.equal(
    traceMismatch(flash, ["one", "two (changed)", "three"]),
    'trace line 2: "two (changed)", Flash "two"',
  );
});

test("a line dropped parts where the trace ends early", () => {
  assert.equal(traceMismatch(flash, ["one", "two"]), 'trace line 3: "(end)", Flash "three"');
  assert.equal(traceMismatch(flash, ["one", "three"]), 'trace line 2: "three", Flash "two"');
  assert.equal(traceMismatch(flash, []), 'trace line 1: "(end)", Flash "one"');
});

test("a line added parts where Flash's ends", () => {
  assert.equal(traceMismatch(flash, [...flash, "four"]), 'trace line 4: "four", Flash "(end)"');
  assert.equal(traceMismatch([], ["one"]), 'trace line 1: "one", Flash "(end)"');
});
