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
 * About what a snapshot takes longer than leaving the draw on WebGL, in ms
 * a sample drawn and, once for all of a store's draws, a pixel of the store,
 * whose upload it causes: 20 icons of 48 by 48 took 0.7 ms longer, one draw
 * of 580 by 600 nine, a store of 800 by 600 one and a half.
 */
const SAMPLE_SAVES = 1e-6;
const PIXEL_SAVES = 3e-6;
/** How many draws' savings a habit has to its credit at most. */
const CREDIT = 16;
/**
 * The samples up to which a draw of nothing known is taken for a read one:
 * a snapshot costs it little, and its first read may wait for a whole frame.
 */
const SMALL = 65_536;

/**
 * Whether an object's draws are read, or a kind's of new objects. Three
 * draws read or four shown unread change it, where three quarters of those
 * remembered went that way; reads change it sooner where every draw so far
 * was read. Where only some are, it goes by the time: one read may wait
 * for all that the GPU has queued, many times what the unread ones save, so
 * draws are snapshots till those unread would have saved what it waited.
 */
interface Habit {
  read: boolean;
  /** The draws of a known fate remembered, and those that went against it. */
  draws: number;
  against: number;
  /** What reads have waited in ms, past what the draws left unread have saved. */
  owed: number;
  /** What a read waited for each of its draws, about. */
  wait: number;
  /** Whether WebGL drew the last snapshot of one. */
  onGpu: boolean;
}

/** A habit of nothing drawn yet, as `like`. */
const guess = ({ read, wait, onGpu }: Pick<Habit, "read" | "wait" | "onGpu">): Habit => ({
  read,
  draws: 0,
  against: 0,
  owed: 0,
  wait,
  onGpu,
});

/** A habit's draws into a store. */
interface Draws {
  readonly habit: Habit;
  times: number;
  samples: number;
  /** Whether the habit counts them as unread already. */
  readonly counted: boolean;
}

/** The draws into a store since its pixels were last read, whichever way they went. */
interface Write {
  /** The store's version after the last of them. */
  version: number;
  /** Whether the stage or another draw took the store as a texture since. */
  shown: boolean;
  /** How many draws there are, those no habit counts included. */
  times: number;
  readonly draws: Draws[];
}

interface Shown {
  readonly store: BitmapStore;
  readonly write: Write;
  readonly version: number;
}

/** Draws remembered, the old ones for half as much past a window. */
function remember(habit: Habit, draws: number, against: number): void {
  habit.draws += draws;
  habit.against += against;
  while (habit.draws > WINDOW) {
    habit.draws /= 2;
    habit.against /= 2;
  }
}

/** `times` draws left unread, which saved `saved` in all. */
function credit(habit: Habit, times: number, saved: number): void {
  habit.owed = Math.max(habit.owed - saved, (-CREDIT * saved) / times);
}

/** `times` draws read, for `wait` each where that is known: past `saved`, what their snapshots would have taken. */
function charge(habit: Habit, times: number, saved: number, wait: number | null): void {
  if (wait !== null) {
    // The first read of a frame waits for them all, and the next for little.
    habit.wait = wait > habit.wait ? wait : habit.wait + (wait - habit.wait) / 4;
  }

  const cost = Math.max(0, (wait ?? habit.wait) * times - saved);
  habit.owed = habit.owed > 0 ? Math.max(habit.owed, cost) : habit.owed + cost;
}

/** Whether a habit changes for draws just `read`, or left unread. */
function changes(habit: Habit, read: boolean): boolean {
  if (habit.read === read) {
    return false;
  }

  const { draws, against, owed } = habit;
  const most = against * 4 >= draws * 3;
  return read
    ? owed > 0 || (against >= READ && most) || against >= draws
    : owed <= 0 && against >= UNREAD && most;
}

/** A draw into `write`'s store told to a habit: `left` on WebGL, or a snapshot of it. */
function add(write: Write, habit: Habit, drawn: number, left: boolean): void {
  // One left there is unread until a script asks, which may be never: counted so at once.
  const counted = left && !habit.read;
  if (counted) {
    remember(habit, 1, 0);
    credit(habit, 1, drawn * SAMPLE_SAVES);
  }

  const { draws } = write;
  const last = draws.length > 0 ? draws[draws.length - 1] : null;
  if (last?.habit === habit && last.counted === counted) {
    last.times++;
    last.samples += drawn;
  } else if (draws.length < MOST) {
    draws.push({ habit, times: 1, samples: drawn, counted });
  }
}

/** The fate of the draws into `store`, once: whether their pixels were read, and what that waited if known. */
function settle(store: BitmapStore, write: Write, read: boolean, ms: number | null): void {
  const { draws, times: all } = write;
  const wait = ms === null ? null : ms / all;
  const upload = (store.width * store.height * PIXEL_SAVES) / all;
  for (const { habit, times, samples, counted } of draws) {
    const saved = samples * SAMPLE_SAVES + times * upload;
    if (read) {
      charge(habit, times, saved, wait);
    } else if (!counted) {
      credit(habit, times, saved);
    }

    if (read || !counted) {
      remember(habit, counted ? 0 : times, habit.read === read ? 0 : times);
    }

    if (changes(habit, read)) {
      habit.read = read;
      habit.draws = 0;
      habit.against = 0;
    }
  }

  write.times = 0;
  draws.length = 0;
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
    return this.habit(o, samples, mode)?.read ?? samples <= SMALL;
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

  /** `o` drawn into `store`, at `version` after it: `left` on WebGL, or a snapshot. */
  wrote(
    o: DisplayObject,
    store: BitmapStore,
    samples: number,
    mode: number,
    version: number,
    left: boolean,
  ): void {
    let write = this.writes.get(store);
    if (!write) {
      write = { version, shown: false, times: 0, draws: [] };
      this.writes.set(store, write);
    }

    // Draws shown and not read by the next are not read: what a later read waits for is the last's.
    if (store.lastRead >= write.version) {
      settle(store, write, true, null);
    } else if (write.shown) {
      settle(store, write, false, null);
    }

    write.times++;
    write.version = version;
    write.shown = false;
    this.last.length = 0;

    let habit = this.objects.get(o);
    if (!habit) {
      const key = kindOf(samples, mode);
      const kind = this.kinds.get(key) ?? guess({ read: samples <= SMALL, wait: 0, onGpu: false });
      this.kinds.set(key, kind);
      habit = guess(kind);
      this.objects.set(o, habit);
      // A known object's draws say nothing of a new one's.
      add(write, kind, samples, left);
      this.last.push(kind);
    }

    add(write, habit, samples, left);
    this.last.push(habit);
  }

  /** Whether `store` holds draws whose fate is not known. */
  pending(store: BitmapStore): boolean {
    const write = this.writes.get(store);
    return write !== undefined && write.draws.length > 0;
  }

  /** `store` read back from WebGL, in `ms`. */
  read(store: BitmapStore, ms: number): void {
    const write = this.writes.get(store);
    if (write?.times) {
      settle(store, write, true, ms);
    }
  }

  /**
   * `store` taken as a texture. What WebGL drew stays there, and a script
   * may still ask for it; so may the next frame's of what the CPU drew, as
   * a trail blurred before it is drawn on again.
   */
  shown(store: BitmapStore): void {
    const write = this.writes.get(store);
    if (!write || write.shown || write.draws.length === 0) {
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
        settle(store, write, store.lastRead >= version, null);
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
