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
/** Each try lost makes the wait for the next so many times as long, up to 4 ** 4 = 256 times its loss. */
const LONGER = 4;
const MOST_LOST = 4;
/**
 * What a side is held to have lost at a time: so many times what the other
 * takes, or the loss before. One long wait is soon forgotten, and what
 * loses as much each time is known for it in a few tries.
 */
const FAR = 4;
/** The ms of draws before a side that nothing is known of is tried: WebGL's first may wait for as many. */
const UNTRIED = 100;
/** The CPU keeps draws of fewer ms: little to win, and the GPU's queue may be long. */
const LIGHT = 2;
/** The CPU's first draw may build geometry and wake its code: one of fewer ms has a second. */
const LONG = 30;
/** The samples a side is taken to draw in a ms, before it has. */
export const SAMPLES_A_MS = 384 * 1024;
/** The sizes of draws an object is known by at most, others going by the nearest. */
const SIZES = 32;
/** A size gives its place to a new one once the object has had so many draws of others. */
const STALE = 1024;

/** What one side takes for draws of a size, and how its tries went. */
class Side {
  /** The mean of its draws, and the fastest since its last try. */
  ms = 0;
  least = 0;
  draws = 0;
  /** The tries it lost in a row, and about the ms the last did. */
  lost = 0;
  loss = 0;
  /** What the other took then. */
  lostTo = 0;

  /** One of the draws it has. */
  add(ms: number): void {
    // The first may have linked a shader or built its geometry.
    if (this.draws === 0 || (this.draws === 1 && ms < this.ms)) {
      this.set(ms);
    } else {
      this.ms += (ms - this.ms) / Math.min(this.draws + 1, MEAN);
      this.least = Math.min(this.least, ms);
      this.draws++;
    }
  }

  /** A try: what it took before may be long past. */
  set(ms: number): void {
    this.ms = ms;
    this.least = ms;
    this.draws = 1;
  }

  /** It lost a try, or the draws, by `ms` to an `other` that takes so many. */
  lose(ms: number, other: number): void {
    this.lost = Math.min(this.lost + 1, MOST_LOST);
    this.loss = Math.max(0, Math.min(ms, Math.max(other, this.loss) * FAR));
    this.lostTo = other;
  }

  forgive(): void {
    this.lost = 0;
    this.loss = 0;
  }
}

/** An object's draws of about one size. */
export class SizeCosts {
  readonly cpu = new Side();
  readonly gpu = new Side();
  /** The ms its side has taken since the other's last try. */
  private spent = 0;
  /** The ms its side has yet to keep the draws for, as long as it waited for them, or its win was chance. */
  private owed = 0;
  /**
   * Whether the try goes on for one more draw: WebGL's first may have waited
   * for the queue of all that was drawn, or linked shaders.
   */
  private again = false;
  /** Whether WebGL's reads were too fast for the CPU to be given light draws whatever they take. */
  quick = false;
  /** The object's draws at its last. */
  drawn = 0;

  /** `parts` is the power of two that the scene list's entries are under. */
  constructor(
    readonly key: number,
    readonly samples: number,
    readonly parts: number,
    public onCpu: boolean,
  ) {}

  /** The side that has the draws, and the other. */
  private get mine(): Side {
    return this.onCpu ? this.cpu : this.gpu;
  }

  get other(): Side {
    return this.onCpu ? this.gpu : this.cpu;
  }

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
   * lost `lost` before. If not known, it waits for UNTRIED ms of `spent`.
   */
  prefersCpu(expected?: number, lost = this.other.lost, spent = this.spent): boolean {
    return this.onCpu !== this.tries(expected, lost, spent);
  }

  private tries(expected: number | undefined, lost: number, spent: number): boolean {
    if (this.light || this.again) {
      return this.again;
    }

    const { mine, other } = this;
    // The fastest it was, as a mean may hold one long wait.
    const ms = other.draws > 0 ? other.least : expected;
    if (ms === undefined) {
      return spent >= UNTRIED;
    }

    // About as fast, it is not tried at every draw either.
    const loss = Math.max(ms - mine.ms, mine.ms / 4, other.loss);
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
    const has = cpu === this.onCpu;
    if (this.compare(has ? ms : undefined) || !has || !chosen) {
      return;
    }

    this.spent += ms;
    this.owed -= ms;
    if (this.owed <= 0) {
      side.forgive();
    }

    if (side.ms > this.other.lostTo * 2) {
      // The object has changed, for the other side as well.
      this.other.forgive();
    }
  }

  /** The other side had a draw, to see what it takes now. */
  private tried(side: Side, ms: number): void {
    const { again, mine } = this;
    const more = !again && (this.onCpu || (side.draws === 0 && ms < LONG));
    const lost = again ? side.ms + ms - mine.ms * 2 : ms - mine.ms;
    side.set(again ? Math.min(ms, side.ms) : ms);
    this.again = false;
    if (this.compare()) {
      return;
    }

    if (more) {
      this.again = true;
      return;
    }

    side.lose(lost, mine.ms);
    this.spent = 0;
  }

  /**
   * Give the draws to the other side where it takes so much less, or to the
   * CPU where it takes few ms. The last of its side's took `ms`.
   */
  private compare(ms = this.mine.ms): boolean {
    const { mine, other } = this;
    const light = !this.quick && this.cpu.draws > 0 && this.cpu.ms < LIGHT;
    if (
      other.draws === 0 ||
      (light ? this.onCpu : mine.draws > 0 && other.ms >= mine.ms * CHEAPER)
    ) {
      return false;
    }

    mine.lose(ms - other.ms, other.ms);
    this.onCpu = !this.onCpu;
    this.again = false;
    this.owed = this.spent;
    this.spent = 0;
    return true;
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
    return onCpu === this.onCpu ? Math.min(this.other.lost + 1, MOST_LOST - 1) : 1;
  }

  /** The time spent so far does not count towards a try of a side never tried. */
  rest(): void {
    if (this.other.draws === 0) {
      this.spent = 0;
    }
  }
}

/** The powers of two between a size's samples and others. */
function apart(size: SizeCosts, samples: number): number {
  return Math.abs(Math.log2(samples / Math.max(1, size.samples)));
}

/** Halves of a power of two: 1 for 1, 3 for 2, 5 for 4, and 0 for nothing. */
function step(n: number): number {
  return n > 0 ? Math.round(Math.log2(n) * 2) + 1 : 0;
}

/** An object's costs, by the size of a draw: its samples, its store's pixels and the scene list's entries. */
export class DrawCosts {
  private readonly sizes: SizeCosts[] = [];
  /** The size asked for last, as it is asked for before and after each draw. */
  private last: SizeCosts | undefined;
  private lastKey = -1;
  private draws = 0;
  /** The ms spent on draws whose other side nothing is known of, since such a side was tried. */
  private untried = 0;

  /** The costs of draws of this size, if there were any. */
  find(samples: number, pixels: number, entries: number): SizeCosts | undefined {
    const key = keyOf(samples, pixels, entries);
    if (this.lastKey !== key) {
      this.lastKey = key;
      this.last = this.sizes.find((size) => size.key === key);
      // No more are kept, or what is known would go before it is used.
      if (!this.last && this.sizes.length === SIZES) {
        this.last = this.closest(samples, 32 - Math.clz32(entries));
      }
    }

    return this.last;
  }

  /** Of all the sizes the one most like this, unless one has not been drawn for long, which goes. */
  private closest(samples: number, parts: number): SizeCosts | undefined {
    const stale = this.sizes.findIndex((size) => this.draws - size.drawn > STALE);
    if (stale >= 0) {
      this.sizes.splice(stale, 1);
      return undefined;
    }

    return this.sizes.reduce((a, b) =>
      apart(a, samples) + Math.abs(a.parts - parts) <= apart(b, samples) + Math.abs(b.parts - parts)
        ? a
        : b,
    );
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
    size.drawn = this.draws;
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
      : size.prefersCpu(otherMs, 0, this.untried);
  }

  /** A draw of `size` took `ms` (SizeCosts.time). */
  time(size: SizeCosts, cpu: boolean, ms: number, chosen: boolean): void {
    size.drawn = ++this.draws;
    const first = cpu !== size.onCpu && size.other.draws === 0;
    size.time(cpu, ms, chosen);
    if (first) {
      this.untried = 0;
    } else if (!size.known && !size.light && !this.nearest(!cpu, size.samples, size.parts)) {
      this.untried += ms;
    }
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
      const distance = apart(size, samples);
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
