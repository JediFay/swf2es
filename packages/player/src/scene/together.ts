// Which of the pieces or contours of a fill must be filled together
// (mask-fills.ts, grown-fills.ts): those that overlap one that may take
// away what they cover, and what those overlap in turn. All others cover
// what they do on their own.
import { CLOCKWISE, COUNTER, UNSURE, type Wound } from "./mask-pieces.js";

/** What Boxes begins with, as most fills' contours all wind one way. */
const NONE = new Float64Array(0);
const NO_NUMBERS = new Int32Array(0);

/** The boxes of those that wind one way, packed to be looked through, and their numbers. */
class Boxes {
  count = 0;
  boxes: Float64Array = NONE;
  numbers: Int32Array = NO_NUMBERS;

  add(number: number, box: Wound): void {
    if (this.count === this.numbers.length) {
      const { boxes, numbers } = this;
      const room = Math.max(8, this.count * 2);
      this.boxes = new Float64Array(room * 4);
      this.boxes.set(boxes);
      this.numbers = new Int32Array(room);
      this.numbers.set(numbers);
    }

    const at = this.count * 4;
    this.numbers[this.count++] = number;
    this.boxes[at] = box.x0;
    this.boxes[at + 1] = box.y0;
    this.boxes[at + 2] = box.x1;
    this.boxes[at + 3] = box.y1;
  }
}

/**
 * What is filled with what, as one after another is added: those that wind
 * the same way only add up under the non-zero rule, so that only one wound
 * the other way, or not known to be wound as they are, is filled with those
 * it overlaps. Under the even-odd rule none is known to be (UNSURE).
 */
export class Together {
  /** How many were added, a number each in their order. */
  count = 0;
  /** Whether any is filled with another. */
  joined = false;
  /** A forest of their numbers, and its roots' sizes. */
  private readonly parents: number[] = [];
  private readonly sizes: number[] = [];
  private readonly clockwise = new Boxes();
  private readonly counter = new Boxes();
  private readonly unsure = new Boxes();

  /**
   * The next, wound the way `sense` says or holding nothing, for null: the
   * roots of those it is filled with are left in `met`, as they were.
   */
  add(box: Wound, sense: number | null, met?: number[]): void {
    const at = this.count++;
    this.parents.push(at);
    this.sizes.push(1);
    switch (sense) {
      case CLOCKWISE:
        this.join(at, box, this.counter, met);
        this.join(at, box, this.unsure, met);
        this.clockwise.add(at, box);
        break;
      case COUNTER:
        this.join(at, box, this.clockwise, met);
        this.join(at, box, this.unsure, met);
        this.counter.add(at, box);
        break;
      case UNSURE:
        this.join(at, box, this.clockwise, met);
        this.join(at, box, this.counter, met);
        this.join(at, box, this.unsure, met);
        this.unsure.add(at, box);
        break;
    }
  }

  /** Which stands for all that number `i` is filled with, itself where with none. */
  root(i: number): number {
    const { parents } = this;
    let at = i;
    while (parents[at] !== at) {
      parents[at] = parents[parents[at]];
      at = parents[at];
    }

    return at;
  }

  /** How many are filled with the root `i`, itself among them. */
  size(i: number): number {
    return this.sizes[i];
  }

  /** Number `at` joined with each of `others` that its box overlaps. */
  private join(at: number, box: Wound, others: Boxes, met: number[] | undefined): void {
    const { x0, y0, x1, y1 } = box;
    const { boxes, numbers, count } = others;
    for (let i = 0, k = 0; i < count; i++, k += 4) {
      if (x0 < boxes[k + 2] && boxes[k] < x1 && y0 < boxes[k + 3] && boxes[k + 1] < y1) {
        const other = this.root(numbers[i]);
        const own = this.root(at);
        if (own !== other) {
          met?.push(other);
          this.unite(own, other);
        }
      }
    }
  }

  private unite(one: number, other: number): void {
    const [from, to] = this.sizes[one] > this.sizes[other] ? [other, one] : [one, other];
    this.parents[from] = to;
    this.sizes[to] += this.sizes[from];
    this.joined = true;
  }
}

/** How many pairs Together compares for as many that wind each way as `senses` says. */
export function pairsOf(senses: Iterable<number | null>): number {
  let clockwise = 0;
  let counter = 0;
  let unsure = 0;
  for (const sense of senses) {
    switch (sense) {
      case CLOCKWISE:
        clockwise++;
        break;
      case COUNTER:
        counter++;
        break;
      case UNSURE:
        unsure++;
        break;
    }
  }

  return clockwise * counter + unsure * (clockwise + counter + unsure / 2);
}
