// Backend selection for BitmapData.draw in a WebGL view. A script may
// draw the same object into a new BitmapData each time. Learn from the
// object, and keep only its counters on each outstanding store write.
import type { BitmapStore } from "../bitmap/bitmap.js";
import { BitmapOutput } from "../bitmap/output.js";
import type { DisplayObject } from "../display/displayobject.js";
import { BlendedDraws } from "./blended-draws.js";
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
/** The draws a trial's verdict holds for, before the object is tried again. */
const HOLD = 96;
/** The most a run of lost GPU trials doubles the wait: 96 << 5 is 3,072 draws. */
const MOST_BACKOFF = 5;
/** The GPU's draws a won trial is judged by again, as a mean, while it holds. */
const WATCHED = 16;
/** A GPU that wins again holds for so many draws that the CPU's one adds a tenth to them at most. */
const RETRY_SHARE = 10;
/** A CPU draw of more ms is a pause anyone sees: WebGL, having won, holds as long as it may. */
const PAUSE = 100;
/**
 * The ms the CPU's snapshots take in a frame, all kinds summed, from which a
 * kind may try WebGL. A trial can wait a hundred and more for a busy GPU.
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

// Small draws can pay off even for a fast read. Above that, allow more
// samples only where readPixels has actually stalled the caller.
function readBudget(ms: number): number {
  return Math.max(64 * 1024, (ms - 0.4) * 384 * 1024);
}

/**
 * The most samples a draw takes with `threads` drawing its bands besides
 * the caller's. They do not share the planning, so twice as many take it
 * up by less than two (docs/cpu-raster.md, "Threads").
 */
function ceiling(threads: number): number {
  return SAMPLE_BUDGET * Math.sqrt(1 + threads);
}

/** How many draws a WebGL that won holds for: `draws` within bounds, the most where the CPU pauses. */
function holdFor(cpuMs: number, draws: number): number {
  const most = HOLD << MOST_BACKOFF;
  return cpuMs > PAUSE ? most : Math.min(Math.max(HOLD, draws), most);
}

/** The view's frames so far (DrawChoice.frame). */
interface Clock {
  readonly frames: number;
}

/**
 * The GPU trials an object lost in a row on one path, snapshots or draws into
 * stores, or a kind of new objects did, and the CPU draws left before another
 * may start, which each loss doubles. Kept by object, not by trial: a trial is
 * made anew where the draw's size or time moves, and the wait must outlive it.
 * Each trial reads back, and where a read waits tens of milliseconds for the
 * GPU's queue, as on some systems it does, a trial is itself the stall.
 */
interface Streak {
  losses: number;
  wait: number;
  /** The CPU's time the last lost trial measured. */
  cpuMs: number;
  /** CPU draws in a row during the wait more than twice as slow as that. */
  slower: number;
  /** A kind's also waits in frames, till this one: many of its draws may be one frame's. */
  until: number;
  readonly clock: Clock | null;
}

/** Whether lost trials keep another from starting, for so many more draws or frames. */
function waits(streak: Streak): boolean {
  return streak.wait > 0 || (streak.clock !== null && streak.clock.frames < streak.until);
}

/**
 * A CPU draw of `ms` counted against the streak's wait; whether the wait
 * still holds. Three draws in a row more than twice as slow as the trial
 * measured end it, the object's content grown, as one may be a pause.
 */
function waiting(streak: Streak, ms: number): boolean {
  if (!waits(streak)) {
    return false;
  }

  streak.slower = ms > streak.cpuMs * 2 ? streak.slower + 1 : 0;
  if (streak.slower === 3) {
    streak.wait = 0;
    streak.until = 0;
    streak.slower = 0;
    return false;
  }

  streak.wait = Math.max(0, streak.wait - 1);
  return true;
}

// A trial runs the requested draw once on the other backend. For a plain
// GPU write the comparable time is available only if the result is read.
class DrawTrial {
  private cpuMs = 0;
  private slow = 0;
  private probes = 0;
  private wins = 0;
  private hold = 0;
  /** Whether three slow CPU draws have ever had WebGL tried. */
  tried = false;
  /** What a draw takes the GPU that won, and its draws timed since. */
  private gpuMs = 0;
  private watched = 0;
  private watchedMs = 0;

  constructor(
    private readonly samples: number,
    private readonly storePixels: number,
    private readonly streak: Streak,
    private readonly entries: number,
  ) {}

  /** Whether a draw is near enough in size and, where told, in the scene list's entries. */
  similar(samples: number, storePixels = 0, entries = 0): boolean {
    return (
      this.storePixels === storePixels &&
      entries * 2 >= this.entries &&
      entries <= this.entries * 2 &&
      samples >= this.samples * 0.8 &&
      samples <= this.samples * 1.25
    );
  }

  get holding(): boolean {
    return this.hold > 0;
  }

  /** Whether WebGL has the draws, or the CPU for as long as it holds. */
  get settled(): boolean {
    return this.wins >= 2 || this.holding;
  }

  prefersCpu(): boolean {
    if (this.holding) {
      this.hold--;
      return this.wins < 2;
    }

    return this.probes === 0;
  }

  cpu(ms: number): void {
    // The GPU won until now, and would again: one slow draw is enough to know.
    // It kept its verdict to the end, and only that ends a run of losses.
    if (this.wins >= 2 && this.gpuMs < ms * 0.8) {
      this.cpuMs = ms;
      this.hold = holdFor(ms, Math.ceil((RETRY_SHARE * ms) / this.gpuMs));
      this.streak.losses = 0;
      return;
    }

    this.wins = 0;
    // Use the fastest of three consecutive expensive CPU draws.
    this.cpuMs = this.slow ? Math.min(this.cpuMs, ms) : ms;
    if (++this.slow === 3) {
      this.tried = true;
      this.probes = 2;
      this.wins = 0;
      this.slow = 0;
    }
  }

  gpu(ms: number): void {
    if (this.probes === 0) {
      this.watch(ms);
      return;
    }

    const won = ms < this.cpuMs * 0.8;
    if (won) {
      this.wins++;
      this.gpuMs = ms;
    }

    if (--this.probes === 0) {
      // The first snapshot may pay for a cold shader. If only the second
      // won, ask for one more win. A third result always settles the trial.
      if (this.storePixels === 0 && won && this.wins === 1) {
        this.probes = 1;
        return;
      }

      // Revisit even a winning GPU when the object's content changes in place. A GPU that keeps
      // losing is tried less and less often (Streak).
      this.watched = 0;
      this.watchedMs = 0;
      if (this.wins < 2) {
        this.lost();
      } else {
        this.hold = holdFor(this.cpuMs, HOLD);
        this.streak.wait = 0;
        this.streak.slower = 0;
      }
    }
  }

  private lost(): void {
    const streak = this.streak;
    this.wins = 0;
    this.hold = HOLD;
    const wait = HOLD << Math.min(streak.losses++, MOST_BACKOFF);
    // One loss leaves it to the trial's hold, which a draw of another size ends.
    streak.wait = streak.losses > 1 ? wait : 0;
    streak.until = (streak.clock?.frames ?? 0) + wait;
    streak.cpuMs = this.cpuMs;
    streak.slower = 0;
  }

  /**
   * A draw on the GPU that won. The first readback of several in a frame
   * waits for all the GPU has queued and the rest for nothing, so the trial
   * may have seen the rest alone: their mean counts them both. A mean under
   * the CPU's time ends no run of losses, as the first may have missed it too.
   */
  private watch(ms: number): void {
    if (!this.holding || this.wins < 2) {
      return;
    }

    this.watchedMs += ms;
    if (++this.watched === WATCHED) {
      this.gpuMs = this.watchedMs / WATCHED;
      this.watched = 0;
      this.watchedMs = 0;
      if (this.gpuMs > this.cpuMs) {
        this.lost();
      }
    }
  }
}

/** An object's trials, or a kind's: the one it has now, and those lost in a row. */
interface Trials {
  trial?: DrawTrial;
  readonly streak: Streak;
}

function noTrials(clock: Clock | null = null): Trials {
  return { streak: { losses: 0, wait: 0, cpuMs: 0, slower: 0, until: 0, clock } };
}

function cpuTrial(
  trial: DrawTrial | undefined,
  samples: number,
  ms: number,
  streak: Streak,
  storePixels = 0,
  entries = 0,
): DrawTrial | undefined {
  // A fast draw breaks the streak of expensive draws. Once the CPU has
  // won, keep the decision until the hold expires or the size changes.
  // While lost trials' wait lasts, no trial starts, whatever its size.
  const current = trial?.similar(samples, storePixels, entries) ? trial : undefined;
  if (waiting(streak, ms) || current?.holding) {
    return current;
  }

  if (ms < 2) {
    return undefined;
  }

  const next = current ?? new DrawTrial(samples, storePixels, streak, entries);
  next.cpu(ms);
  return next;
}

/** What a snapshot took, in the trials of its object or of its kind. */
function timeTrial(
  trials: Trials,
  samples: number,
  entries: number,
  cpu: boolean,
  ms: number,
): void {
  if (cpu) {
    trials.trial = cpuTrial(trials.trial, samples, ms, trials.streak, 0, entries);
  } else if (trials.trial?.similar(samples, 0, entries)) {
    trials.trial.gpu(ms);
  }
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
  budget: number;
  last: number;
  consecutive: number;
  scored: boolean;
  trial?: DrawTrial;
  testing: boolean;
  awaitingRead: boolean;
}

interface Write {
  mode: Mode;
  version: number;
  serial: number;
  /** Position in the history of the GPU write, or 0 for a CPU draw. */
  gpu: number;
  samples: number;
  ms: number;
}

export class DrawChoice {
  readonly cache = new SnapshotCache();
  readonly stamps = new Stamps();
  private readonly snapshots = new WeakMap<DisplayObject, Trials>();
  /** Snapshots' trials by kind (kindOf), for the objects with nothing settled of their own. */
  private readonly kinds = new Map<number, Trials>();
  private readonly modes = new WeakMap<DisplayObject, Mode>();
  private readonly writes = new WeakMap<BitmapStore, Write>();
  private readonly storeStreaks = new WeakMap<DisplayObject, Streak>();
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
  /** The frames the player has played, which kinds' waits count. */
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

    const own = this.snapshots.get(o)?.trial;
    const trial = this.unknown(o, samples, entries)
      ? this.kinds.get(kindOf(samples, entries))?.trial
      : own?.similar(samples, 0, entries)
        ? own
        : undefined;
    return (!trial || trial.prefersCpu()) && this.ready(samples);
  }

  /**
   * Whether a snapshot of `o` goes by its kind's trials, as a script may draw
   * a new object each time: until it has had one of its own, or its last CPU
   * draw was fast. Past one thread's ceiling LargeDraws knows new objects.
   */
  private unknown(o: DisplayObject, samples: number, entries: number): boolean {
    if (samples > SAMPLE_BUDGET) {
      return false;
    }

    const own = this.snapshots.get(o);
    if (!own) {
      return true;
    }

    // Drawn on the CPU with no trial left: the draw was fast, or waits after lost trials.
    const { trial, streak } = own;
    return !!trial && streak.wait === 0 && !(trial.tried && trial.similar(samples, 0, entries));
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
   * have, as snapshots of WebGL's, so that the trials that chose it go on.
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

  /** Whether the CPU makes a plain draw into `store`, which WebGL would leave on the GPU. */
  prefers(o: DisplayObject, store: BitmapStore, samples: number, paints?: Paints): boolean {
    let mode = this.modes.get(o);
    if (!mode) {
      const budget = store.newerOnGpu ? 0 : this.prior(samples);
      mode = {
        cpu: budget > 0,
        budget,
        last: 0,
        consecutive: 0,
        scored: false,
        testing: false,
        awaitingRead: false,
      };
      this.modes.set(o, mode);
    }

    if (mode.awaitingRead) {
      // The previous trial was displayed, overwritten or left unread. Resume
      // the ordinary policy until actual reads justify CPU ownership again.
      mode.awaitingRead = false;
      mode.cpu = false;
      mode.consecutive = 0;
      mode.trial = undefined;
    }

    // A cold key can avoid uploading an entire recently edited CPU bitmap
    // for a small draw. Recheck the destination each time. A key that
    // switched to WebGL still needs ordinary readback evidence to return.
    // One over what WebGL composited in a blend mode goes there too: the CPU would read that back.
    const eligible =
      !(store.newerOnGpu && this.blended.pending(store)) &&
      ((mode.cpu && samples <= mode.budget && this.affords(samples)) ||
        ((mode.last === 0 || mode.cpu) &&
          !this.costlySource &&
          samples <= 4096 &&
          store.width * store.height >= LARGE_STORE &&
          store.version > 0 &&
          Math.max(store.lastRead, store.lastTaken) >= store.version - 1 &&
          paints?.needsPixelUpload(store) === true));
    mode.testing = !!(
      eligible &&
      mode.trial?.similar(samples, store.width * store.height) &&
      !mode.trial.prefersCpu()
    );
    return eligible && !mode.testing && this.ready(samples);
  }

  private storeStreak(o: DisplayObject): Streak {
    let streak = this.storeStreaks.get(o);
    if (!streak) {
      streak = noTrials().streak;
      this.storeStreaks.set(o, streak);
    }

    return streak;
  }

  refusedSnapshot(o: DisplayObject): void {
    // The CPU cannot draw it: what lost trials measured no longer stands.
    // Its kind's stands: it is of objects the CPU could draw.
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

    // A known object's CPU draws say nothing of a new one's, but its trial on WebGL is its kind's too.
    if (samples <= SAMPLE_BUDGET && (!cpu || this.unknown(o, samples, entries))) {
      this.kindTime(kindOf(samples, entries), cpu, ms);
    }

    if (this.affords(samples)) {
      let own = this.snapshots.get(o);
      if (!own && cpu) {
        own = noTrials();
        this.snapshots.set(o, own);
      }

      if (own) {
        timeTrial(own, samples, entries, cpu, ms);
      }
    }

    this.took(samples, cpu, ms);
  }

  /**
   * What a snapshot of `kind` took. The CPU's draws lead up to a trial only
   * in frames they take long in, one in any other breaking the streak, or a
   * long frame now and then would add up to it. Once a trial has settled, and
   * while lost ones wait, each counts as an object's own do.
   */
  private kindTime(kind: number, cpu: boolean, ms: number): void {
    let trials = this.kinds.get(kind);
    if (!trials) {
      trials = noTrials(this);
      this.kinds.set(kind, trials);
    }

    const heavy = Math.max(this.frameMs, this.lastFrameMs) >= HEAVY_FRAME;
    if (!cpu || heavy || trials.trial?.settled || waits(trials.streak)) {
      // Its draws are all similar: the kind says how large they are.
      timeTrial(trials, 0, 0, cpu, ms);
    } else {
      trials.trial = undefined;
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

    if (!mode.scored || cpu !== mode.cpu) {
      mode.consecutive = 0;
    }

    // The walk may have uploaded a fourth unread CPU result after prefers().
    mode.awaitingRead = !cpu && mode.testing && mode.cpu;
    if (cpu && samples) {
      mode.trial = cpuTrial(
        mode.trial,
        samples,
        ms,
        this.storeStreak(o),
        store.width * store.height,
      );
      this.took(samples, true, ms);
    } else if (!cpu && !mode.awaitingRead) {
      mode.trial = undefined;
    }

    // Only a deliberate GPU trial keeps the existing readback eligibility.
    mode.scored = false;
    mode.cpu = cpu || mode.awaitingRead;
    mode.last = ++this.serial;

    let write = this.writes.get(store);
    if (!write) {
      write = { mode, version: 0, serial: 0, gpu: 0, samples: 0, ms: 0 };
      this.writes.set(store, write);
    }

    write.samples = samples;
    write.ms = ms;
    write.mode = mode;
    write.serial = mode.last;
    write.version = store.version;
    write.gpu = cpu ? 0 : this.advance();
  }

  /** R: a successful readPixels before the result was shown or changed. */
  read(store: BitmapStore, ms: number, totalMs = ms): void {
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
    this.readbacks++;
    this.took(write.samples, false, write.ms + totalMs);
    const budget = readBudget(ms);
    if (this.events - write.gpu < this.history.length) {
      this.history[write.gpu % this.history.length] = budget;
    }

    if (write.serial === write.mode.last && write.mode.awaitingRead) {
      write.mode.awaitingRead = false;
      write.mode.trial?.gpu(write.ms + totalMs);
      return;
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
      mode.budget = mode.consecutive ? Math.min(mode.budget, budget) : budget;
    }

    mode.scored = true;
    if (++mode.consecutive >= (write.gpu ? READS : UPLOADS)) {
      mode.cpu = !!write.gpu;
      mode.consecutive = 0;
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
