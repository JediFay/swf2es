// What an object's draws take on the CPU and on WebGL, and so which of
// them draws it. The cheaper side has the draws. The other is tried again
// once the time spent since its last try is so many times what a try is
// expected to lose: what trying costs is a small part of the time spent,
// and what a side grown cheaper costs until it is found out is bounded by
// the same, in whatever order sizes and times come.

/** The other side takes over where it takes less than this of the time: about as fast is not worth the change. */
const CHEAPER = 0.8;
/** The draws a side's mean is of at most: WebGL's first readback of a frame waits for all the rest. */
const MEAN = 16;
/** And one that is slower counts as one of so many at least, as that readback may be the second. */
const SLOWER = 8;
/** Each try lost makes the wait for the next so many times as long, up to 4 ** 4 = 256 times its loss. */
const LONGER = 4;
const MOST_LOST = 4;
/** So many times as slow, a side's first draw was no mere cold start, and it waits as if it had lost two. */
const FAR = 4;
/** The ms of draws before a side that nothing is known of is tried: WebGL's first may wait for as many. */
const UNTRIED = 100;
/** The CPU keeps draws of fewer ms: little to win, and the GPU's queue may be long. */
const LIGHT = 2;
/** The CPU's first draw may build geometry and wake its code: one of fewer ms has a second. */
const LONG = 30;
/** The samples a side is taken to draw in a ms, before it has. */
export const SAMPLES_A_MS = 384 * 1024;
/** The sizes of draws an object is known by at most. */
const SIZES = 16;

/** What one side takes for draws of a size: their mean, or nothing yet. */
class Side {
  ms = 0;
  draws = 0;

  /** One of the draws it has. */
  add(ms: number): void {
    // The first may have linked a shader or built its geometry.
    if (this.draws === 1 && ms < this.ms) {
      this.ms = ms;
    } else {
      const of = Math.min(this.draws + 1, MEAN);
      this.ms += (ms - this.ms) / (this.draws > 0 && ms > this.ms ? Math.max(of, SLOWER) : of);
    }

    this.draws++;
  }

  /** A try: what it took before may be long past. */
  set(ms: number): void {
    this.ms = ms;
    this.draws = 1;
  }
}

/** An object's draws of about one size. */
export class SizeCosts {
  readonly cpu = new Side();
  readonly gpu = new Side();
  /** The ms its side has taken since the other's last try. */
  private spent = 0;
  /** The tries the other lost in a row, and the ms the last of them did. */
  private lost = 0;
  private loss = 0;
  /** What the other's try, or the time since it took over by one, has lost so far. */
  private losing = 0;
  /** Whether the other has lost a try since the side changed, or the change may have been chance. */
  private confirmed = true;
  /**
   * Whether the try goes on for one more draw: WebGL's first may have waited
   * for the queue of all that was drawn, or linked shaders.
   */
  private again = false;
  /** What its side took when the other last lost. */
  private lostTo = 0;
  /** Whether WebGL's reads were too fast for the CPU to be given light draws whatever they take. */
  quick = false;

  /** `parts` is the power of two that the scene list's entries are under. */
  constructor(
    readonly key: number,
    readonly samples: number,
    readonly parts: number,
    public onCpu: boolean,
  ) {}

  /** Whether the CPU has too little to do for WebGL to be tried. */
  get light(): boolean {
    return this.onCpu && !this.quick && this.cpu.draws > 0 && this.cpu.ms < LIGHT;
  }

  /** Whether each side has drawn this size. */
  get known(): boolean {
    return this.cpu.draws > 0 && this.gpu.draws > 0;
  }

  /**
   * Whether the CPU has the next draw. A side not measured yet is `expected`
   * to take so many ms, if known, and its first try waits as if it had
   * lost `lost` before.
   */
  prefersCpu(expected?: number, lost = this.lost): boolean {
    return this.onCpu !== this.tries(expected, lost);
  }

  private tries(expected: number | undefined, lost: number): boolean {
    if (this.light || this.again) {
      return this.again;
    }

    const other = this.onCpu ? this.gpu : this.cpu;
    const ms = other.draws > 0 ? other.ms : expected;
    if (ms === undefined) {
      return this.spent >= UNTRIED;
    }

    const mine = this.onCpu ? this.cpu.ms : this.gpu.ms;
    // About as fast, it is not tried at every draw either.
    const loss = Math.max(ms - mine, mine / 4, this.loss);
    return this.spent >= loss * LONGER ** lost;
  }

  /** A draw took `ms`; `chosen` unless this had no say in which side drew it. */
  time(cpu: boolean, ms: number, chosen: boolean): void {
    const side = cpu ? this.cpu : this.gpu;
    if (cpu !== this.onCpu && chosen) {
      this.tried(side, ms);
      return;
    }

    side.add(ms);
    if (cpu === this.onCpu && chosen) {
      this.spent += ms;
      if (!this.confirmed) {
        this.losing += Math.max(0, ms - (cpu ? this.gpu : this.cpu).ms);
      } else if (this.lost > 0 && side.ms > this.lostTo * 2) {
        // The object has changed, for the other side as well.
        this.lost = 0;
        this.loss = 0;
      }
    }

    this.compare();
  }

  /** The other side had a draw, to see what it takes now. */
  private tried(side: Side, ms: number): void {
    const { again } = this;
    const mine = this.onCpu ? this.cpu : this.gpu;
    const more = !again && (this.onCpu || (side.draws === 0 && ms < LONG));
    const loss = mine.draws > 0 ? Math.max(0, ms - mine.ms) : 0;
    this.losing = again ? this.losing + loss : loss;
    side.set(again ? Math.min(ms, side.ms) : ms);
    this.again = false;
    if (this.compare()) {
      return;
    }

    if (more) {
      this.again = true;
      return;
    }

    this.lose();
    this.confirmed = true;
    this.lostTo = mine.ms;
  }

  /** Give the draws to the other side where it takes so much less, or to the CPU where it takes few ms. */
  private compare(): boolean {
    const mine = this.onCpu ? this.cpu : this.gpu;
    const other = this.onCpu ? this.gpu : this.cpu;
    const light = !this.quick && this.cpu.draws > 0 && this.cpu.ms < LIGHT;
    if (
      other.draws === 0 ||
      (light ? this.onCpu : mine.draws > 0 && other.ms >= mine.ms * CHEAPER)
    ) {
      return false;
    }

    this.onCpu = !this.onCpu;
    this.again = false;
    if (this.confirmed) {
      this.lost = this.least(mine.ms, other.ms);
      this.loss = 0;
      this.spent = 0;
      this.confirmed = false;
    } else {
      // Back before the other was tried again: one of the changes was chance.
      this.lose();
    }

    return true;
  }

  /** The tries lost by one of `ms` against `mine`. */
  private least(ms: number, mine: number): number {
    return ms > mine * FAR ? 2 : 1;
  }

  private lose(): void {
    const { ms } = this.onCpu ? this.cpu : this.gpu;
    const least = this.least((this.onCpu ? this.gpu : this.cpu).ms, ms);
    this.lost = Math.min(Math.max(this.lost + 1, least), MOST_LOST);
    this.loss = this.losing;
    this.losing = 0;
    this.spent = 0;
  }

  /**
   * What a side that drew this size may take for `samples`: as much, and more
   * for each there is more. With fewer the CPU takes as much less.
   */
  guess(cpu: boolean, samples: number): number {
    const { ms } = cpu ? this.cpu : this.gpu;
    if (samples > this.samples) {
      return ms + (samples - this.samples) / SAMPLES_A_MS;
    }

    return cpu ? (ms * samples) / this.samples : ms;
  }

  /**
   * The tries a side has as good as lost at another size, which has the CPU
   * where `onCpu`: never the most, as a guess may be far off.
   */
  patience(onCpu: boolean): number {
    return onCpu === this.onCpu ? Math.min(this.lost + 1, MOST_LOST - 1) : 1;
  }

  /** The time spent so far does not count towards a try of a side never tried. */
  rest(): void {
    if ((this.onCpu ? this.gpu : this.cpu).draws === 0) {
      this.spent = 0;
    }
  }
}

/** Halves of a power of two: 1 for 1, 3 for 2, 5 for 4, and 0 for nothing. */
function step(n: number): number {
  return n > 0 ? Math.round(Math.log2(n) * 2) + 1 : 0;
}

/** An object's costs, by the size of a draw: its samples, its store's pixels and the scene list's entries. */
export class DrawCosts {
  private readonly sizes: SizeCosts[] = [];
  private last: SizeCosts | undefined;

  /** The costs of draws of this size, if there were any. */
  find(samples: number, pixels: number, entries: number): SizeCosts | undefined {
    const key = keyOf(samples, pixels, entries);
    if (this.last?.key !== key) {
      this.last = this.sizes.find((size) => size.key === key);
    }

    return this.last;
  }

  /** Those, begun on the side that others say is the cheaper, or on the one given. */
  size(samples: number, pixels: number, entries: number, onCpu: boolean): SizeCosts {
    const found = this.find(samples, pixels, entries);
    if (found) {
      return found;
    }

    const parts = 32 - Math.clz32(entries);
    const cpu = this.expected(true, samples, parts);
    const gpu = this.expected(false, samples, parts);
    const size = new SizeCosts(
      keyOf(samples, pixels, entries),
      samples,
      parts,
      cpu !== undefined && gpu !== undefined ? cpu <= gpu : onCpu,
    );
    if (this.sizes.length === SIZES) {
      this.sizes.shift();
    }

    this.sizes.push(size);
    this.last = size;
    return size;
  }

  /**
   * Whether the CPU has the next draw of `size`. A side it has not had is
   * expected to take what the nearest other size tells, else `otherMs`,
   * and waits longer than it does there.
   */
  prefersCpu(size: SizeCosts, otherMs?: number): boolean {
    if (size.known) {
      return size.prefersCpu();
    }

    const near = this.nearest(!size.onCpu, size.samples, size.parts);
    return near
      ? size.prefersCpu(near.guess(!size.onCpu, size.samples), near.patience(size.onCpu))
      : size.prefersCpu(otherMs);
  }

  /** What a side may take for a size it has not drawn, if others tell. */
  private expected(cpu: boolean, samples: number, parts: number): number | undefined {
    return this.nearest(cpu, samples, parts)?.guess(cpu, samples);
  }

  /** The size nearest in samples that a side has drawn, not of many more or fewer parts. */
  nearest(cpu: boolean, samples: number, parts: number): SizeCosts | undefined {
    let found: SizeCosts | undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (const size of this.sizes) {
      const distance = Math.abs(Math.log2(samples / Math.max(1, size.samples)));
      if (
        (cpu ? size.cpu : size.gpu).draws > 0 &&
        distance < nearest &&
        Math.abs(size.parts - parts) <= 1
      ) {
        nearest = distance;
        found = size;
      }
    }

    return found;
  }
}

function keyOf(samples: number, pixels: number, entries: number): number {
  return (step(samples) * 128 + step(pixels)) * 64 + 32 - Math.clz32(entries);
}
