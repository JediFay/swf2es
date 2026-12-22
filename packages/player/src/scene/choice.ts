// Backend selection for BitmapData.draw in a WebGL view. A script may
// draw the same object into a new BitmapData each time. Learn from the
// object, and keep only its counters on each outstanding store write.
import type { BitmapStore } from "../bitmap/bitmap.js";
import { BitmapOutput } from "../bitmap/output.js";
import type { DisplayObject } from "../display/displayobject.js";
import { BlendedDraws } from "./blended-draws.js";
import { DrawCosts, SAMPLES_A_MS, SizeCosts } from "./draw-costs.js";
import { LargeDraws } from "./large-draws.js";
import type { Paints } from "./paints.js";
import { SnapshotCache } from "./snapshot-cache.js";
import { Stamps } from "./stamps.js";

// See docs/benchmarks.md. A pair of reads then a run of uploads kept
// choosing the wrong backend for both halves at 2 and 8.
const READS = 3;
const UPLOADS = 4;
const PRIOR = 12;
const LARGE_STORE = 1024 * 1024;
/** The most samples a draw takes on the CPU where the caller's thread draws them alone. */
const SAMPLE_BUDGET = 6 * 1024 * 1024;
/** The draws an object the CPU refused twice in a row stays on WebGL for. */
const REFUSED = 96;
/**
 * The ms the CPU's snapshots take in a frame, all kinds summed, from which a
 * kind may try WebGL. A try can wait a hundred and more for a busy GPU.
 */
const HEAVY_FRAME = 30;
/**
 * A read draw is composited on WebGL past as many pixels, which the CPU takes
 * a tenth of a millisecond to composite and SnapshotCache may keep, into a
 * store of at most as many times its own, all of which is read back.
 */
const COMPOSITED = 4096;
const STORE_READ = 2;
/** The most draws one read is shared by. */
const TIMED = 64;

/** A draw WebGL composited, until its store is read. */
interface Timing {
  readonly o: DisplayObject;
  readonly pixels: number;
  readonly samples: number;
  readonly entries: number;
  readonly ms: number;
}

/** The tries the CPU has as good as lost for a draw that reads did not take long enough for. */
const UNLIKELY = 4;
/** Small draws can pay off even for a fast read, of however many parts. */
const SMALL = 64 * 1024;
/**
 * The samples an entry of the scene list counts for besides, 5 us: the least
 * it was seen to take the CPU, in a corner of a scene of 2,670 few of them reach.
 */
const ENTRY = 2048;

// Above small draws, allow more samples only where readPixels has
// actually stalled the caller.
function readBudget(ms: number): number {
  return Math.max(SMALL, (ms - 0.4) * SAMPLES_A_MS);
}

/**
 * The most samples a draw takes with `threads` drawing its bands besides
 * the caller's. They do not share the planning, so twice as many take it
 * up by less than two (docs/cpu-raster.md, "Threads").
 */
function ceiling(threads: number): number {
  return SAMPLE_BUDGET * Math.sqrt(1 + threads);
}

/**
 * The kind of a snapshot: within twice the samples and twice the entries of
 * the scene list, what is known of a draw before it is made. A small icon
 * then says nothing of a large drawing of many parts, nor that of the icon.
 */
function kindOf(samples: number, entries: number): number {
  return 32 * (32 - Math.clz32(samples)) + 32 - Math.clz32(entries);
}

interface Mode {
  cpu: boolean;
  /** Its last draw's side. */
  drewOnCpu: boolean;
  budget: number;
  /** The least budget the reads of the streak so far earned. */
  fastest: number;
  last: number;
  consecutive: number;
  scored: boolean;
  readonly costs: DrawCosts;
  /** The scene list's entries its last draw was planned as. */
  entries: number;
  /** Whether its costs gave WebGL the last draw, while the CPU might have had it. */
  given: boolean;
  awaitingRead: boolean;
  /** The draws the CPU refused in a row. */
  refusals: number;
  /** The draws WebGL has for that yet. */
  refused: number;
}

interface Write {
  mode: Mode;
  version: number;
  serial: number;
  /** Position in the history of the GPU write, or 0 for a CPU draw. */
  gpu: number;
  samples: number;
  /** For the first draw of an object, the entries it was planned as, else -1. */
  fresh: number;
  /** What drawing took, and once read what reading did with it. */
  ms: number;
}

export class DrawChoice {
  readonly cache = new SnapshotCache();
  readonly stamps = new Stamps();
  private readonly snapshots = new WeakMap<DisplayObject, DrawCosts>();
  /** Snapshots' costs by kind (kindOf), for objects not drawn before. */
  private readonly kinds = new Map<number, SizeCosts>();
  private readonly modes = new WeakMap<DisplayObject, Mode>();
  /** What the first plain draws of objects take, as a script may draw a new one each time. */
  private readonly fresh = new DrawCosts();
  private readonly writes = new WeakMap<BitmapStore, Write>();
  private serial = 0;
  // The budget each of the last sixteen GPU results earned. An
  // unread upload also ages out a result, so even a stream of entirely
  // new objects can return to WebGL when the reads stop.
  private readonly history = new Float64Array(16);
  private events = 0;
  /** Which stores the walk took as sources, until the plan picks a backend. */
  private readonly sources: BitmapStore[] = [];
  private walking = false;
  private usedCpu = false;
  private readonly large = new LargeDraws();
  /** Which draws in blend modes other than normal scripts read. */
  private readonly blended = new BlendedDraws();
  /** The store WebGL last composited draws known to be read into, and those, which its read times. */
  private composited: BitmapStore | null = null;
  private compositedAt = 0;
  private readonly timings: Timing[] = [];
  /** What the CPU takes to composite a pixel of a snapshot in a blend mode, about its fastest. */
  private pixelMs = 0;
  /** Whether the next snapshot is such a draw's. */
  private snapshotsBlended = false;
  private costlySource = false;
  /** The store a draw goes into, whose texture taken for it shows nothing. */
  into: BitmapStore | null = null;
  /** The frames the player has played. */
  frames = 0;
  /** What the CPU's snapshots took this frame so far, and in the frame before. */
  private frameMs = 0;
  private lastFrameMs = 0;

  /** Counts for the player tests and bench.ts. */
  cpu = 0;
  gpu = 0;
  readbacks = 0;
  uploads = 0;
  checked = 0;
  fallbacks = 0;
  reused = 0;

  /**
   * `most` is how many threads the host gives besides the caller's, and
   * `loaded` how many draw. That is asked only of a draw the CPU would
   * take but for them, so that it may start them. `software` is whether
   * WebGL runs on the CPU, which a context restored may do where the one
   * lost did not.
   */
  constructor(
    private readonly most = 0,
    private readonly loaded: () => number = () => 0,
    public software = false,
  ) {}

  /** A frame of the player begins, drawn or not. */
  frame(): void {
    this.frames++;
    this.blended.frame();
    // A script reads what it drew by the next frame's end, or not at all.
    if (this.composited && this.frames - this.compositedAt > 1) {
      this.forgetTimings();
    }

    this.lastFrameMs = this.frameMs;
    this.frameMs = 0;
  }

  /**
   * Whether the CPU may draw `samples` once its threads have loaded. Past
   * one thread's ceiling WebGL must have been slow, and the CPU faster.
   */
  private affords(samples: number): boolean {
    return samples <= SAMPLE_BUDGET || (samples <= ceiling(this.most) && this.large.onCpu);
  }

  /** Whether the threads a draw the CPU affords needs have loaded, which this may start. */
  private ready(samples: number): boolean {
    return samples <= SAMPLE_BUDGET || samples <= ceiling(this.loaded());
  }

  /**
   * Whether the CPU draws a snapshot of `o`, planned as `entries` of a scene
   * list. Its pixels are needed on the CPU whichever draws it.
   */
  prefersSnapshot(o: DisplayObject, samples: number, entries: number): boolean {
    if (!this.affords(samples)) {
      return false;
    }

    return this.cheaperSnapshot(o, samples, entries) && this.ready(samples);
  }

  /**
   * Whether the CPU has a snapshot of `o` by what its own took, or for one
   * not drawn before its kind's, as a script may draw a new object each time.
   * Past one thread's ceiling LargeDraws knows new objects.
   */
  private cheaperSnapshot(o: DisplayObject, samples: number, entries: number): boolean {
    const kind = samples <= SAMPLE_BUDGET ? this.kinds.get(kindOf(samples, entries)) : undefined;
    const own = this.snapshots.get(o);
    if (!own) {
      return kind?.prefersCpu() ?? true;
    }

    const size = own.size(samples, 0, entries, true);
    return own.prefersCpu(size, size.onCpu && kind?.gpu.draws ? kind.gpu.ms : undefined);
  }

  /**
   * Whether WebGL composites a draw in a blend mode other than normal into
   * `store`, `pixels` of it: one no script is known to read, or one whose
   * snapshot WebGL would draw, where reading the store back takes little
   * more than the snapshot and saves compositing it on the CPU
   * (composites). None where WebGL runs on the CPU, slower at a small draw
   * than the rasterizer.
   */
  leavesBlended(
    o: DisplayObject,
    store: BitmapStore,
    pixels: number,
    samples: number,
    mode: number,
  ): boolean {
    if (this.software) {
      return false;
    }

    if (
      !this.blended.reads(o, samples, mode) ||
      (this.blended.snapshotsOnGpu(o, samples, mode) &&
        pixels > COMPOSITED &&
        store.width * store.height <= pixels * STORE_READ)
    ) {
      return true;
    }

    this.snapshotBlended(o, store, samples, mode);
    return false;
  }

  /** Whether WebGL still composites such a draw, now planned as `entries` of a scene list. */
  composites(
    o: DisplayObject,
    store: BitmapStore,
    samples: number,
    entries: number,
    mode: number,
  ): boolean {
    if (!this.blended.reads(o, samples, mode) || !this.prefersSnapshot(o, samples, entries)) {
      return true;
    }

    this.snapshotBlended(o, store, samples, mode);
    return false;
  }

  /** The caller composites a snapshot of `o` instead: at the version that will leave. */
  private snapshotBlended(
    o: DisplayObject,
    store: BitmapStore,
    samples: number,
    mode: number,
  ): void {
    this.blended.wrote(o, store, samples, mode, store.version + 1, false);
    this.snapshotsBlended = true;
    store.drawnByChoice = true;
  }

  /** A snapshot begins: whether it is of a draw in a blend mode other than normal (snapshotTime). */
  startSnapshot(): boolean {
    const blended = this.snapshotsBlended;
    this.snapshotsBlended = false;
    return blended;
  }

  /**
   * WebGL composited such a draw in `ms`, planned as `entries`, after the
   * store has its new version.
   */
  wroteBlended(
    o: DisplayObject,
    store: BitmapStore,
    pixels: number,
    samples: number,
    mode: number,
    entries: number,
    ms: number,
  ): void {
    if (this.blended.reads(o, samples, mode)) {
      if (this.composited !== store) {
        this.forgetTimings();
        this.composited = store;
      }

      this.compositedAt = this.frames;
      if (this.timings.length < TIMED) {
        this.timings.push({ o, pixels, samples, entries, ms });
      }
    }

    this.blended.wrote(o, store, samples, mode, store.version, true);
  }

  /** The CPU composited `pixels` of a snapshot in a blend mode in `ms`. */
  snapshotComposited(pixels: number, ms: number): void {
    if (pixels > COMPOSITED) {
      const each = ms / pixels;
      // The first may be slow to run; a machine that has slowed is known in a few.
      this.pixelMs = this.pixelMs ? Math.min(this.pixelMs * 1.25, each) : each;
    }
  }

  /**
   * `store` read in `ms`: what the draws WebGL composited into it took with
   * their shares of that, less what compositing snapshots of them would
   * have, as snapshots of WebGL's, so that the CPU is held against that.
   */
  private timeComposited(store: BitmapStore, ms: number): void {
    if (this.composited !== store) {
      return;
    }

    const share = ms / this.timings.length;
    for (const { o, pixels, samples, entries, ms: drawn } of this.timings) {
      const taken = Math.max(0, drawn + share - pixels * this.pixelMs);
      this.timeSnapshot(o, samples, entries, false, taken);
    }

    this.forgetTimings();
  }

  private forgetTimings(): void {
    this.composited = null;
    this.timings.length = 0;
  }

  /**
   * Whether the CPU makes a plain draw into `store`, planned as `entries` of
   * a scene list, which WebGL would leave on the GPU.
   */
  prefers(
    o: DisplayObject,
    store: BitmapStore,
    samples: number,
    paints?: Paints,
    entries = 0,
  ): boolean {
    const cost = samples > SMALL ? samples + entries * ENTRY : samples;
    let mode = this.modes.get(o);
    if (!mode) {
      const budget = store.newerOnGpu ? 0 : this.prior(cost);
      mode = {
        cpu: budget > 0,
        drewOnCpu: budget > 0,
        budget,
        fastest: 0,
        last: 0,
        consecutive: 0,
        scored: false,
        costs: new DrawCosts(),
        entries: 0,
        given: false,
        awaitingRead: false,
        refusals: 0,
        refused: 0,
      };
      this.modes.set(o, mode);
    }

    mode.entries = entries;
    if (mode.awaitingRead) {
      // The draw WebGL was given was displayed, overwritten or left unread. Resume
      // the ordinary policy until actual reads justify CPU ownership again.
      mode.awaitingRead = false;
      mode.cpu = false;
      mode.consecutive = 0;
    }

    // A cold key can avoid uploading an entire recently edited CPU bitmap
    // for a small draw. Recheck the destination each time. A key that
    // switched to WebGL still needs ordinary readback evidence to return.
    // One over what WebGL composited in a blend mode goes there too: the CPU would read that back.
    const eligible =
      !(store.newerOnGpu && this.blended.pending(store)) &&
      ((mode.cpu && mode.budget > 0 && this.affords(samples)) ||
        ((mode.last === 0 || mode.cpu) &&
          !this.costlySource &&
          samples <= 4096 &&
          store.width * store.height >= LARGE_STORE &&
          store.version > 0 &&
          Math.max(store.lastRead, store.lastTaken) >= store.version - 1 &&
          paints?.needsPixelUpload(store) === true));
    mode.given = eligible && !this.cheaper(mode, store, samples, cost);
    return eligible && !mode.given && this.ready(samples);
  }

  /** Whether the CPU has a plain draw that it may have, by what the object's took. */
  private cheaper(mode: Mode, store: BitmapStore, samples: number, cost: number): boolean {
    if (mode.refused > 0) {
      mode.refused--;
      return false;
    }

    // A stamp into pixels scripts edit saves their upload, which these know nothing of.
    const first = mode.last === 0 && mode.budget > 0;
    const costs = first ? this.fresh : mode.costs;
    const pixels = store.width * store.height;
    const size = costs.size(samples, pixels, first ? mode.entries : 0, false);
    if (size.known || size.onCpu || costs.nearest(true, samples, size.parts)) {
      return costs.prefersCpu(size);
    }

    // Its reads were slow enough for the CPU to be tried at once, or that waits. Many parts
    // take the CPU that long at least, and often many times as long: they are not tried.
    size.quick = cost > Math.max(mode.budget, SMALL);
    return !size.quick || (cost < samples * 2 && size.prefersCpu(cost / SAMPLES_A_MS, UNLIKELY));
  }

  /**
   * The CPU refused a plain draw of `o` it was preferred for. It may have
   * waited on a source; refused again, it is not asked for a while, as each
   * time it takes the arrays of all that is drawn.
   */
  refusedDraw(o: DisplayObject): void {
    const mode = this.modes.get(o);
    if (mode && ++mode.refusals > 1) {
      mode.refused = REFUSED;
    }
  }

  refusedSnapshot(o: DisplayObject): void {
    // The CPU cannot draw it: what it took before no longer stands.
    // Its kind's does: it is of objects the CPU could draw.
    this.snapshots.delete(o);
  }

  /** What a snapshot of `o` took, its pixels in the caller's hands; `blended` as startSnapshot said. */
  snapshotTime(
    o: DisplayObject,
    samples: number,
    entries: number,
    cpu: boolean,
    ms: number,
    blended = false,
  ): void {
    if (blended) {
      this.blended.snapshot(cpu);
    }

    this.timeSnapshot(o, samples, entries, cpu, ms);
  }

  private timeSnapshot(
    o: DisplayObject,
    samples: number,
    entries: number,
    cpu: boolean,
    ms: number,
  ): void {
    if (cpu) {
      this.frameMs += ms;
    }

    let own = this.snapshots.get(o);
    const size = own?.find(samples, 0, entries);
    // The CPU's draws of an object known itself say nothing of a new one's.
    if (samples <= SAMPLE_BUDGET && !(cpu && size && (size.light || size.gpu.draws > 0))) {
      this.kindTime(kindOf(samples, entries), cpu, ms);
    }

    if (this.affords(samples)) {
      if (!own && cpu) {
        own = new DrawCosts();
        this.snapshots.set(o, own);
      }

      own?.time(own.size(samples, 0, entries, true), cpu, ms, true);
    }

    this.took(samples, cpu, ms);
  }

  /**
   * What a snapshot of `kind` took. The CPU's draws lead up to a try only in
   * frames they take long in, and to the first only in such frames in a row,
   * or a long frame now and then would add up to it.
   */
  private kindTime(kind: number, cpu: boolean, ms: number): void {
    let costs = this.kinds.get(kind);
    if (!costs) {
      costs = new SizeCosts(kind, 0, 0, true);
      this.kinds.set(kind, costs);
    }

    const heavy = Math.max(this.frameMs, this.lastFrameMs) >= HEAVY_FRAME;
    const { onCpu } = costs;
    costs.time(cpu, ms, !cpu || !onCpu || heavy);
    if (cpu && onCpu && !heavy) {
      costs.rest();
    }
  }

  /** The CPU refused a draw of `samples` it was preferred for. */
  refused(samples: number): void {
    this.fallbacks++;
    if (samples > SAMPLE_BUDGET) {
      this.large.cpu(samples, Number.POSITIVE_INFINITY);
    }
  }

  /** What a draw past one thread's ceiling took, its pixels in the caller's hands. */
  private took(samples: number, cpu: boolean, ms: number): void {
    if (samples <= SAMPLE_BUDGET || samples > ceiling(this.most)) {
      return;
    }

    if (cpu) {
      this.large.cpu(samples, ms);
    } else {
      this.large.gpu(samples, ms);
    }
  }

  private prior(samples: number): number {
    let count = 0;
    let budget = Number.POSITIVE_INFINITY;
    for (const limit of this.history) {
      if (limit >= samples) {
        count++;
        budget = Math.min(budget, limit);
      }
    }

    return count >= PRIOR ? budget : 0;
  }

  private advance(): number {
    this.events++;
    this.history[this.events % this.history.length] = 0;
    return this.events;
  }

  /** A successful plain draw, after the store has its new version. */
  wrote(o: DisplayObject, store: BitmapStore, cpu: boolean, samples = 0, ms = 0): void {
    const mode = this.modes.get(o);
    if (!mode) {
      return;
    }

    if (!mode.scored || cpu !== mode.drewOnCpu) {
      mode.consecutive = 0;
    }

    mode.drewOnCpu = cpu;

    // The walk may have uploaded a fourth unread CPU result after prefers().
    mode.awaitingRead = !cpu && mode.given && mode.cpu;
    if (cpu) {
      mode.refusals = 0;
    }

    const fresh = mode.last === 0 ? mode.entries : -1;
    if (cpu && samples) {
      this.timeDraw(mode, store, samples, fresh, true, ms, true);
      this.took(samples, true, ms);
    }

    // Only a draw its costs gave WebGL keeps the existing readback eligibility.
    mode.scored = false;
    mode.cpu = cpu || mode.awaitingRead;
    mode.last = ++this.serial;

    let write = this.writes.get(store);
    if (!write) {
      write = { mode, version: 0, serial: 0, gpu: 0, samples: 0, fresh, ms: 0 };
      this.writes.set(store, write);
    }

    write.samples = samples;
    write.fresh = fresh;
    write.ms = ms;
    write.mode = mode;
    write.serial = mode.last;
    write.version = store.version;
    write.gpu = cpu ? 0 : this.advance();
  }

  /** What a plain draw into `store` took, one of `fresh` entries the first of its object. */
  private timeDraw(
    { costs }: Mode,
    store: BitmapStore,
    samples: number,
    fresh: number,
    cpu: boolean,
    ms: number,
    chosen: boolean,
  ): void {
    const pixels = store.width * store.height;
    costs.time(costs.size(samples, pixels, 0, cpu), cpu, ms, chosen);
    if (fresh >= 0) {
      this.fresh.time(this.fresh.size(samples, pixels, fresh, cpu), cpu, ms, chosen);
    }
  }

  /**
   * R: a successful readPixels before the result was shown or changed. One
   * that found its pixels fetched with another's (ReadsAhead) counts as any
   * other but in `readbacks`: a script reads what it draws all the same, and
   * on the CPU the one that waited for them all would not have.
   */
  read(store: BitmapStore, ms: number, totalMs = ms, waited = true): void {
    // Not one for the CPU to composite a draw it was given: that says nothing of what scripts read.
    if (!store.drawnByChoice) {
      this.blended.read(store, totalMs);
    }

    this.timeComposited(store, totalMs);
    const write = this.writes.get(store);
    if (!write?.gpu || write.version !== store.version) {
      return;
    }

    write.version = -1;
    this.readbacks += waited ? 1 : 0;
    write.ms += totalMs;
    this.took(write.samples, false, write.ms);
    const budget = readBudget(ms);
    if (this.events - write.gpu < this.history.length) {
      this.history[write.gpu % this.history.length] = budget;
    }

    const { mode } = write;
    const given = write.serial === mode.last && mode.awaitingRead;
    if (write.samples) {
      this.timeDraw(mode, store, write.samples, write.fresh, false, write.ms, given);
    }

    if (given) {
      mode.awaitingRead = false;
    }

    this.score(write, budget);
  }

  private score(write: Write, budget: number): void {
    const mode = write.mode;
    // A delayed read of an older store may count for the prior, but it
    // cannot complete a streak interrupted by a newer draw of this object.
    if (write.serial !== mode.last) {
      return;
    }

    // Take the fastest read of the streak. A slow first shader compile
    // alone must not move large draws to the CPU.
    if (write.gpu) {
      mode.fastest = mode.consecutive ? Math.min(mode.fastest, budget) : budget;
    }

    mode.scored = true;
    if (++mode.consecutive >= (write.gpu ? READS : UPLOADS)) {
      mode.cpu = !!write.gpu;
      mode.consecutive = 0;
      if (write.gpu) {
        mode.budget = mode.fastest;
      }
    }
  }

  /** A store taken for a texture. A bitmap draw may still take it on the CPU. */
  source(store: BitmapStore): void {
    // A small clip can still need a full source readback, decode, or copy
    // into the raster kernel. Keep these draws on the ordinary policy.
    if (
      this.walking &&
      !this.costlySource &&
      (store.newerOnGpu ||
        store.releasedPixels ||
        (store.width * store.height >= LARGE_STORE && store.solidPixel === null))
    ) {
      this.costlySource = true;
    }
    if (this.writes.get(store)?.version === store.version || this.showsBlended(store)) {
      if (this.walking) {
        this.sources.push(store);
      } else {
        this.shown(store);
      }
    }
  }

  private showsBlended(store: BitmapStore): boolean {
    return store !== this.into && this.blended.pending(store);
  }

  private shown(store: BitmapStore): void {
    if (this.showsBlended(store)) {
      this.blended.shown(store);
    }

    const write = this.writes.get(store);
    if (write?.version !== store.version) {
      return;
    }

    write.version = -1;
    // U: a CPU result uploaded with no intervening read of its pixels.
    if (!write.gpu && Math.max(store.lastRead, store.lastTaken) !== store.version) {
      this.uploads++;
      this.advance();
      this.score(write, 0);
    }
  }

  begin(): void {
    this.walking = true;
    this.usedCpu = false;
    this.costlySource = false;
  }

  drawnOnCpu(): void {
    this.usedCpu = true;
    this.cpu++;
  }

  end(): void {
    this.walking = false;
    if (!this.usedCpu) {
      this.gpu++;
    }

    for (const store of this.sources) {
      if (this.usedCpu) {
        const write = this.writes.get(store);
        if (write?.version === store.version) {
          write.version = -1;
        }
      } else {
        this.shown(store);
      }
    }

    this.sources.length = 0;
  }

  check(
    cpu: Uint32Array,
    gpu: Uint32Array,
    width: number,
    height: number,
    rects: readonly number[],
  ): void {
    checkDraw(cpu, gpu, width, height, rects);
    this.checked++;
  }

  /** Keep composition code in the optional CPU chunk. */
  output(store: BitmapStore, x: number, y: number): BitmapOutput {
    return new BitmapOutput(store, x, y);
  }
}

/** SwiftShader bounds from check-drawer.ts. A filtered layer only relaxes its own pixels. */
function checkDraw(
  cpu: Uint32Array,
  gpu: Uint32Array,
  width: number,
  height: number,
  rects: readonly number[],
): void {
  if (cpu.length !== width * height || cpu.length !== gpu.length) {
    throw new Error("CPU bitmap draw has a different size from WebGL");
  }

  let inside: Uint8Array | null = null;
  let outliers = 0;
  for (let i = 0; i < cpu.length; i++) {
    if (cpu[i] === gpu[i]) {
      continue;
    }

    if (rects.length && !inside) {
      inside = new Uint8Array(cpu.length);
      for (let r = 0; r < rects.length; r += 4) {
        const left = Math.max(0, rects[r]);
        const right = Math.min(width, rects[r] + rects[r + 2]);
        const bottom = Math.min(height, rects[r + 1] + rects[r + 3]);
        for (let y = Math.max(0, rects[r + 1]); y < bottom && left < right; y++) {
          inside.fill(1, y * width + left, y * width + right);
        }
      }
    }

    for (let shift = 0; shift < 32; shift += 8) {
      const d = Math.abs(((cpu[i] >>> shift) & 255) - ((gpu[i] >>> shift) & 255));
      if (d > (inside?.[i] ? 8 : 0)) {
        throw new Error(
          `CPU bitmap draw differs from WebGL at (${i % width}, ${Math.floor(i / width)}) by ${d}`,
        );
      }
      outliers += d > 3 ? 1 : 0;
    }
  }

  if (inside && outliers && outliers * 1000 > inside.reduce((a, b) => a + b, 0)) {
    throw new Error(`CPU bitmap draw differs from WebGL in ${outliers} filtered channels past 3`);
  }
}
