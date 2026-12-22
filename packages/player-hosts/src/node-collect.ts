// Full collections between frames, for playback in node (node-play.ts).
//
// Flash calls a weak ENTER_FRAME listener's object every frame until it is
// collected, so the player reads a WeakRef to each such object every frame,
// and V8 holds what a WeakRef's deref gave to the end of the job. Its own
// major collections seldom find those objects unread. Most start as a frame's
// scripts allocate, in the job that read them, so that even one made at once
// (--no-incremental-marking) keeps them; and one that marks a large heap bit
// by bit goes on through frames that each read them again. What a game's
// players wore stays so for as long as it plays, however long ago the scripts
// dropped it. A collection of the whole heap at once, between two frames,
// frees it.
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

/** How many times a gc is asked for, a check apart, before this thread does without. */
const ATTEMPTS = 20;

/** `undefined` until it is found, null where the engine gives none. */
let collect: (() => void) | null | undefined;
let attempts = 0;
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

/** A new context's gc, which it has while --expose-gc is set. */
function contextGc(): (() => void) | undefined {
  return runInNewContext("typeof gc === 'function' ? gc : undefined");
}

/**
 * V8's gc, exposed already or asked for: node has no other way to a full
 * collection. The flag is the whole process's, so it is off again at once, for
 * no other context to find a gc it did not have; where a new context has one
 * before, the flag is the host's, or another thread's for the moment, and is
 * left alone. Another thread may also turn it off between this one's setting
 * and its use, and then this gives undefined, to be tried again at a later
 * check, which seldom fall together. null where the flag cannot be set, or
 * never gave a gc.
 */
function engineCollect(): (() => void) | null | undefined {
  const exposed = (globalThis as { gc?: () => void }).gc;
  if (typeof exposed === "function") {
    return exposed;
  }

  attempts++;
  try {
    let gc = contextGc();
    if (gc === undefined) {
      setFlagsFromString("--expose-gc");
      try {
        gc = contextGc();
      } finally {
        setFlagsFromString("--no-expose-gc");
      }
    }

    return gc ?? (attempts < ATTEMPTS ? undefined : null);
  } catch {
    return null;
  }
}

/**
 * Whether the heap has grown enough since the last collection for another, or
 * one begun has rounds to come; cheap enough to ask every frame. One begins
 * only where `wanted`, by a player whose frames read objects weakly, as it
 * frees nothing else that V8's own would not, and what grew may be a host's.
 * Not only once more such objects were made since the last: a scene that was
 * held then and is dropped after would stay until another adds its own.
 */
export function collectionDue(wanted: boolean): boolean {
  if (collect === null || (!wanted && rounds === 0)) {
    return false;
  }

  const now = performance.now();
  if (now - checkedAt < CHECK_MS) {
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
  if (collect === undefined) {
    collect = engineCollect();
  }

  if (!collect) {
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
