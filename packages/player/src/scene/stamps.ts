// Small objects drawn again and again into one bitmap in a blend mode
// other than normal, as a game builds a scene (blendStore). WebGL takes
// some 40 us for each, compositing pixels kept from the first a third of
// it; but what the CPU composites is uploaded, all of the bitmap. So it
// pays from some number of draws a frame on, told by the frame before, or
// by the draws so far.
import type { Matrix } from "@swf2es/format";
import type { BitmapStore } from "../bitmap/bitmap.js";
import type { DisplayObject } from "../display/displayobject.js";

/** The draws at least, for the smallest bitmaps, and those that a pixel of a larger one adds. */
const LEAST = 16;
const A_PIXEL = 5e-5;
/** How many times as many where the pixels are read back from WebGL for them each frame. */
const READ_BACK = 6;
/** How many draws may find nothing kept, and one more for each so many that did. */
const MISSED = 12;
const HITS = 16;
/** The frames till a bitmap or an object where it did not pay is tried again. */
const WAIT = 60;

/** A frame's draws into a bitmap of objects drawn just so before. */
export interface Round {
  readonly frame: number;
  /** Those in the bitmap's last frame, which this one is likely to have again. */
  readonly before: number;
  /** The first frame that may try again, and that may take reading back as the only one. */
  retry: number;
  readBack: number;
  stamps: number;
  /** Whether kept pixels have been composited: a draw of WebGL's would now cost reading back. */
  on: boolean;
  /** Those with nothing kept, drawn anew on the CPU. */
  missed: number;
  /** Whether it does not pay: draws that miss, or WebGL's between them. */
  failed: boolean;
}

/** An object's last draw, and the round it was in. */
interface Mark {
  round: Round;
  before: number;
  retry: number;
  readonly m: Matrix;
  width: number;
  height: number;
  samples: number;
}

export class Stamps {
  private readonly rounds = new WeakMap<BitmapStore, Round>();
  private readonly marks = new WeakMap<DisplayObject, Mark>();
  /** Whether the draw told last was one its object's last had been just so. */
  repeated = false;

  /** The round of `o`'s draw into `store` if kept pixels are to be composited for it, else null. */
  take(
    o: DisplayObject,
    store: BitmapStore,
    m: Matrix,
    width: number,
    height: number,
    samples: number,
    frame: number,
  ): Round | null {
    const round = this.roundOf(store, frame);
    let mark = this.marks.get(o);
    if (!mark) {
      mark = { round, before: 0, retry: 0, m: { ...m }, width, height, samples };
      this.marks.set(o, mark);
      this.repeated = false;
    } else {
      if (mark.round !== round) {
        mark.before = mark.round.stamps;
        mark.retry = mark.round.retry;
        mark.round = round;
      }

      this.repeated = repeats(mark, m, width, height, samples);
    }

    if (this.repeated) {
      round.stamps++;
    }

    if (round.failed || frame < Math.max(round.retry, mark.retry)) {
      return null;
    }

    const count = Math.max(round.before, mark.before, round.stamps);
    const enough = LEAST + store.width * store.height * A_PIXEL;
    if (store.needsReadBack) {
      // Read back once a frame, not after each of WebGL's draws between them.
      if (round.on) {
        this.fail(round);
        return null;
      }

      if (!this.repeated || count < (frame < round.readBack ? enough * READ_BACK : enough)) {
        return null;
      }

      round.readBack = frame + WAIT;
    }

    // One unlike its object's last draw goes with the others, or they would be read back for it.
    round.on ||= count >= enough;
    return round.on ? round : null;
  }

  /** A draw of `round` found nothing kept; whether another may. */
  missed(round: Round): boolean {
    if (++round.missed > MISSED + round.stamps / HITS) {
      this.fail(round);
    }

    return !round.failed;
  }

  fail(round: Round): void {
    round.failed = true;
    round.retry = round.frame + WAIT;
  }

  private roundOf(store: BitmapStore, frame: number): Round {
    const last = this.rounds.get(store);
    if (last?.frame === frame) {
      return last;
    }

    const round = {
      frame,
      before: last?.stamps ?? 0,
      retry: last?.retry ?? 0,
      readBack: last?.readBack ?? 0,
      stamps: 0,
      on: false,
      missed: 0,
      failed: false,
    };
    this.rounds.set(store, round);
    return round;
  }
}

/** Whether a draw is as `mark` has the object's last, and has it as this one. */
function repeats(mark: Mark, m: Matrix, width: number, height: number, samples: number): boolean {
  const last = mark.m;
  const same =
    last.a === m.a &&
    last.b === m.b &&
    last.c === m.c &&
    last.d === m.d &&
    last.tx === m.tx &&
    last.ty === m.ty &&
    mark.width === width &&
    mark.height === height &&
    mark.samples === samples;
  if (!same) {
    last.a = m.a;
    last.b = m.b;
    last.c = m.c;
    last.d = m.d;
    last.tx = m.tx;
    last.ty = m.ty;
    mark.width = width;
    mark.height = height;
    mark.samples = samples;
  }

  return same;
}
