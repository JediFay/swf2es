// Full collections between frames, for playback in node (node-play.ts).
//
// Flash calls a weak ENTER_FRAME listener's object every frame until it is
// collected, so the player reads a WeakRef to each such object every frame.
// V8 keeps what a WeakRef's deref gave alive to the end of the job, and marks
// it live where it is marking the heap meanwhile. Marking a large heap goes on
// for several frames, so every one of V8's own major collections finds each of
// those objects read, and frees none, however long ago the scripts dropped
// them: what a game's players wore stays for as long as it plays. A collection
// that marks the heap at once, between two frames, frees them.
import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** How often the heap's size is read, in milliseconds. */
const CHECK_MS = 1000;
/** The heap is collected once it is this many times what the last collection left, and SLACK more. */
const GROWTH = 1.5;
const SLACK = 32 << 20;
/**
 * How many times over, a check apart: V8 keeps the shapes of objects, and what
 * they lead to, for two collections more than the objects (its
 * --retain-maps-for-n-gc), so the first leaves some of what was dropped.
 */
const ROUNDS = 3;
/** The least time from the last round to the next collection, by how long its rounds took: a thirtieth of the time at most. */
const REST = 30;

/** `undefined` until it is first wanted, null where the engine gives none. */
let collect: (() => void) | null | undefined;
let checkedAt = Number.NEGATIVE_INFINITY;
let restUntil = 0;
/** The rounds still to come of the collection under way, and the time its rounds took so far. */
let rounds = 0;
let spent = 0;
/** What the last collection left, or less where one of V8's own left less. */
let left = Number.POSITIVE_INFINITY;

/** The heap in use and the buffers and wasm memories it holds, in bytes: this thread's alone. */
function heapSize(): number {
  const { used_heap_size, external_memory } = getHeapStatistics();
  return used_heap_size + external_memory;
}

/**
 * V8's gc, exposed already or asked for: node has no other way to a full
 * collection. The flag is off again at once, so that no other context finds
 * a gc it did not have.
 */
function engineCollect(): (() => void) | null {
  const exposed = (globalThis as { gc?: unknown }).gc;
  if (typeof exposed === "function") {
    return () => exposed();
  }

  try {
    setFlagsFromString("--expose-gc");
    try {
      const gc: unknown = runInNewContext("gc");
      return typeof gc === "function" ? () => gc() : null;
    } finally {
      setFlagsFromString("--no-expose-gc");
    }
  } catch {
    return null;
  }
}

/** Whether the heap has grown enough since the last collection for another; cheap enough to ask every frame. */
export function collectionDue(): boolean {
  const now = performance.now();
  if (collect === null || now - checkedAt < CHECK_MS) {
    return false;
  }

  checkedAt = now;
  if (rounds > 0) {
    return true;
  }

  const size = heapSize();
  left = Math.min(left, size);
  return now >= restUntil && size > left * GROWTH + SLACK;
}

/** Collect the whole heap, a round of it: only in a job that has read no WeakRef, as a frame's does. */
export function collectBetweenFrames(): void {
  collect ??= engineCollect();
  if (collect === null) {
    return;
  }

  if (rounds === 0) {
    rounds = ROUNDS;
    spent = 0;
  }

  const from = performance.now();
  collect();
  const now = performance.now();
  spent += now - from;
  rounds--;
  restUntil = now + spent * REST;
  left = heapSize();
}
