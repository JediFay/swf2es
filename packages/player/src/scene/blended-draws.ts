// Whether scripts read what they draw in a blend mode other than normal
// (DrawChoice.leavesBlended). WebGL composites such a draw where it stays,
// which waits for nothing as long as nobody asks for its pixels. Once a
// script reads them, or an operation the CPU does takes them, as a trail's
// blur each frame, each draw is a readback, or a snapshot, for whose
// pixels the CPU and WebGL have trials.
import type { BitmapStore } from "../bitmap/bitmap.js";
import type { DisplayObject } from "../display/displayobject.js";

/** The draws that must go against a habit to change it: those read, and those shown unread. */
const READ = 3;
const UNREAD = 4;
/** About how many draws a habit remembers: past as many, the old ones weigh half. */
const WINDOW = 16;
/** The most habits a store's draws are counted for between two reads. */
const MOST = 64;

/**
 * Whether an object's draws are read, or a kind's of new objects. Three
 * draws read or four shown unread change it, where three quarters of those
 * remembered went that way; reads change it sooner where every draw so far
 * was read, as each may wait for all that the GPU has queued.
 */
interface Habit {
  read: boolean;
  draws: number;
  /** The draws remembered that went against it. */
  against: number;
  /** Whether WebGL drew the last snapshot of one. */
  onGpu: boolean;
}

const guess = (read: boolean): Habit => ({ read, draws: 0, against: 0, onGpu: false });

/** The draws into a store since its pixels were last read, whichever way they went. */
interface Write {
  /** The store's version after the last of them. */
  version: number;
  /** Whether the stage or another draw took the store as a texture since. */
  shown: boolean;
  readonly habits: Habit[];
  /** How many of the draws are each habit's. */
  readonly times: number[];
}

interface Shown {
  readonly store: BitmapStore;
  readonly write: Write;
  readonly version: number;
}

function drew(habit: Habit): void {
  if (++habit.draws > WINDOW) {
    habit.draws >>= 1;
    habit.against >>= 1;
  }
}

function count(habit: Habit, times: number, read: boolean): void {
  if (habit.read === read) {
    return;
  }

  habit.against = Math.min(habit.draws, habit.against + times);
  const enough = habit.against >= (read ? READ : UNREAD);
  const most = habit.against * 4 >= habit.draws * 3;
  if ((enough && most) || (read && habit.against === habit.draws)) {
    habit.read = read;
    habit.draws = 0;
    habit.against = 0;
  }
}

function add(write: Write, habit: Habit): void {
  const { habits, times } = write;
  const last = habits.length - 1;
  if (last >= 0 && habits[last] === habit) {
    times[last]++;
  } else if (last < MOST) {
    habits.push(habit);
    times.push(1);
  }
}

/** The draws' fate, once: whether their pixels were read. */
function settle(write: Write, read: boolean): void {
  const { habits, times } = write;
  for (let i = 0; i < habits.length; i++) {
    count(habits[i], times[i], read);
  }

  habits.length = 0;
  times.length = 0;
}

export class BlendedDraws {
  private readonly objects = new WeakMap<DisplayObject, Habit>();
  /** New objects' by blend mode and samples, to a power of two: what is known of a draw before its walk. */
  private readonly kinds = new Map<number, Habit>();
  private readonly writes = new WeakMap<BitmapStore, Write>();
  /** The habits of the draw told last. */
  private readonly last: Habit[] = [];
  /** The CPU's results shown unread in this frame, and in the one before, which its scripts may yet read. */
  private shownNow: Shown[] = [];
  private shownBefore: Shown[] = [];

  /** Whether a script will read `o`'s draw, as far as those before tell. */
  reads(o: DisplayObject, samples: number, mode: number): boolean {
    return this.habit(o, samples, mode)?.read ?? false;
  }

  /** Whether WebGL would draw a snapshot of `o`, as it did the last. */
  snapshotsOnGpu(o: DisplayObject, samples: number, mode: number): boolean {
    return this.habit(o, samples, mode)?.onGpu ?? false;
  }

  /** Which drew the snapshot of the draw told last (wrote). */
  snapshot(cpu: boolean): void {
    for (const habit of this.last) {
      habit.onGpu = !cpu;
    }
  }

  private habit(o: DisplayObject, samples: number, mode: number): Habit | undefined {
    return this.objects.get(o) ?? this.kinds.get(kindOf(samples, mode));
  }

  /** `o` drawn into `store`, by whichever way it goes: at `version` after it. */
  wrote(
    o: DisplayObject,
    store: BitmapStore,
    samples: number,
    mode: number,
    version: number,
  ): void {
    let write = this.writes.get(store);
    if (!write) {
      write = { version, shown: false, habits: [], times: [] };
      this.writes.set(store, write);
    }

    // Draws shown and not read by the next are not read: what a later read waits for is the last's.
    if (store.lastRead >= write.version) {
      settle(write, true);
    } else if (write.shown) {
      settle(write, false);
    }

    write.version = version;
    write.shown = false;
    this.last.length = 0;

    let habit = this.objects.get(o);
    if (!habit) {
      const key = kindOf(samples, mode);
      const kind = this.kinds.get(key) ?? guess(false);
      this.kinds.set(key, kind);
      habit = guess(kind.read);
      habit.onGpu = kind.onGpu;
      this.objects.set(o, habit);
      // A known object's draws say nothing of a new one's.
      drew(kind);
      add(write, kind);
      this.last.push(kind);
    }

    drew(habit);
    add(write, habit);
    this.last.push(habit);
  }

  /** Whether `store` holds draws whose fate is not known. */
  pending(store: BitmapStore): boolean {
    const write = this.writes.get(store);
    return write !== undefined && write.habits.length > 0;
  }

  /** `store` read back from WebGL. */
  read(store: BitmapStore): void {
    const write = this.writes.get(store);
    if (write) {
      settle(write, true);
    }
  }

  /**
   * `store` taken as a texture. What WebGL drew stays there, and a script
   * may still ask for it; so may the next frame's of what the CPU drew, as
   * a trail blurred before it is drawn on again.
   */
  shown(store: BitmapStore): void {
    const write = this.writes.get(store);
    if (!write || write.shown || write.habits.length === 0) {
      return;
    }

    write.shown = true;
    if (!store.newerOnGpu) {
      this.shownNow.push({ store, write, version: write.version });
    }
  }

  /** A frame of the player begins: the scripts that could read what the last but one showed have run. */
  frame(): void {
    const settled = this.shownBefore;
    for (const { store, write, version } of settled) {
      if (write.version === version) {
        settle(write, store.lastRead >= version);
      }
    }

    settled.length = 0;
    this.shownBefore = this.shownNow;
    this.shownNow = settled;
  }
}

function kindOf(samples: number, mode: number): number {
  return 32 * mode + 32 - Math.clz32(samples);
}
