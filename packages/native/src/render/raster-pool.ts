// Threads a RasterKernel draws its draws' bands on (docs/cpu-raster.md,
// "Threads"): each runs serveRasterThread (raster-thread.ts), with an
// instance of the render module of its own, and is posted each draw's input
// as the caller's kernel wrote it into its own instance, in shared memory.
// Every thread sets the draw up as the caller's instance does, and the
// bands are shared out by index: a thread, the caller's among them, claims
// the next band no other has, draws it and claims another, till none is
// left. No band reads another's samples, so the pixels are the same however
// many threads draw them and whichever draws each.
//
// Shared memory needs SharedArrayBuffer, which a browser gives only a page
// that is cross-origin isolated; without it the kernel draws alone, the
// same pixels. The caller's thread waits for the others' last bands with
// Atomics.wait, or where it may not wait, as a browser's page may not, by
// reading till they are done: no longer than a band takes, and half a second
// at most for a thread that died with one, after which it draws alone.

/** A thread the host started, running serveRasterThread. */
export interface RasterThread {
  post(message: unknown): void;
  /** Ends it, whatever it is doing. */
  terminate(): void;
}

/**
 * Starts the threads a RasterKernel draws bands on: worker_threads in node
 * (@swf2es/player-hosts' nodeRasterThreads), Web Workers in a browser.
 */
export interface RasterThreadHost {
  /** How many threads to start besides the caller's. */
  readonly threads: number;
  /**
   * The fewest samples (pixels times samples squared) a draw must have to
   * be shared: by default 256K (512 by 512 pixels at one sample, 128 by
   * 128 at four a side), below which posting it and setting it up on each
   * thread costs about what its bands save. Tests share every draw with 0,
   * whatever its textures cost to copy.
   */
  readonly minSamples?: number;
  /**
   * One thread started: what it posts goes to `receive`, and an error
   * that ends it to `failed`, from which nothing more comes.
   */
  start(receive: (message: unknown) => void, failed: () => void): RasterThread;
}

/** What a thread is posted besides a draw: the kernel's instance let go of, as the caller's was. */
export const RELEASE = "release";
/**
 * What a thread is posted as it starts, and answers once it can draw: a
 * thread counts as loaded only once it answers a message posted to it,
 * as Chrome holds what a page posts to a Web Worker that has just loaded
 * till the page's thread has run a task of its own (workers.ts in
 * @swf2es/player-hosts says more).
 */
export const PING = "ping";
export const READY = "ready";

/** A texture a shared draw names, its pixels in shared memory. */
export interface SharedTexture {
  id: number;
  generation: number;
  version: number;
  width: number;
  height: number;
  fill: number;
  pixels: SharedArrayBuffer | null;
}

interface PostedTexture extends SharedTexture {
  usedAt: number;
  /** Copies budgeted in readiness order, including threads still starting. */
  slots: number;
  /** Previous uses needed before another upload to part of the pool. */
  wait: number;
}

/**
 * A draw posted to the threads: its input as raster.zig's Params and the
 * fills' blocks, every address in it counted from its start, and a fill's
 * texture its place in `textures` and one (0: none).
 */
export interface SharedDraw {
  seq: number;
  control: SharedArrayBuffer;
  input: SharedArrayBuffer;
  bytes: number;
  /** What the kernel needs besides the input (RasterKernel's `run`). */
  extra: number;
  output: SharedArrayBuffer;
  states: SharedArrayBuffer;
  width: number;
  height: number;
  textures: SharedTexture[];
  /** The textures let go of since the last draw posted. */
  drops: number[];
}

/**
 * The control words: the next band, with the draw's sequence number above
 * it; how many bands the threads have finished; and the draw being drawn.
 */
const CLAIM = 0;
export const DONE = 1;
export const SEQ = 2;
const CONTROL_WORDS = 4;
/**
 * The most bytes of textures' pixels kept shared, and the most a draw may
 * name and be shared: each such texture is held once more in shared memory
 * and once in each thread's instance, besides the registry's and the
 * caller's instance's copies.
 */
const SHARED_TEXTURE_BYTES = 32 << 20;
// A few short-lived layers can turn over every draw. Keep their buffers
// within the shared texture budget, behind all live textures.
const SPARE_BYTES = 256 << 10;
const SPARE_COUNT = 4;
/** Four competing requests between uses when five large textures alternate. */
const KEEP_ATTEMPTS = 4;
/** A partial upload needs about three reuses to pay for itself on a narrow strip. */
const UPLOAD_USES = 3;
/** Even after several short-lived uploads, let a steady texture through after eight uses. */
const MAX_WAIT = 8;
/** Each band's state, its first row and its rows: drawn by a thread, failed there, drawn by the caller. */
export const BAND_WORDS = 3;
export const DRAWN = 1;
export const FAILED = 2;
export const MINE = 3;
/** The most bands a draw shares out: the claim's low half. */
export const BANDS_MOST = 0xfffe;
const CLOSED = 0xffff;
const SEQ_MASK = 0x7fff;
/** How long the caller waits at most for the threads' last bands without one finishing. */
const STALL_MS = 5000;
/**
 * The same where the caller may not sleep, as a browser's page: it reads
 * the count meanwhile, its window frozen, and hears of no thread that ended
 * till it is back in its event loop. A band is a few ms at most.
 */
const SPIN_MS = 500;
/**
 * The most of that one look at the count may use up. More went by only if
 * the caller did not run: a machine suspended or a process stopped, its
 * threads with it, or a clock set.
 */
const LOOK_MS = 100;

/**
 * The next band of draw `seq` no thread has claimed, claimed; -1 with none
 * left of `total`, or with another draw begun.
 */
export function claimBand(control: Int32Array, seq: number, total: number): number {
  const tag = tagOf(seq);
  for (;;) {
    const word = Atomics.load(control, CLAIM);
    const next = word & 0xffff;
    if ((word & ~0xffff) !== tag || next >= total) {
      return -1;
    }

    if (Atomics.compareExchange(control, CLAIM, word, word + 1) === word) {
      return next;
    }
  }
}

/** A draw's sequence number as the claim's high half holds it. */
function tagOf(seq: number): number {
  return (seq & SEQ_MASK) << 16;
}

/** Whether this realm shares memory between threads: never on a page that is not cross-origin isolated. */
export function sharesMemory(): boolean {
  const scope = globalThis as { crossOriginIsolated?: boolean };
  return typeof SharedArrayBuffer === "function" && scope.crossOriginIsolated !== false;
}

function endThread(thread: RasterThread): void {
  try {
    thread.terminate();
  } catch {
    // The host may have ended it already.
  }
}

/** The caller's side: the threads, the shared memory a draw is posted in, and the textures' copies there. */
export class RasterPool {
  private readonly threads: RasterThread[] = [];
  /** Shared draws go to the first threads in readiness order that the upload budget covers. */
  private readonly ready = new Set<RasterThread>();
  private control = new Int32Array(new SharedArrayBuffer(CONTROL_WORDS * 4));
  private input = new SharedArrayBuffer(0);
  /** The output the threads draw their bands into, and the bands' states, as the last draw posted holds them. */
  output = new Uint32Array(new SharedArrayBuffer(0));
  states = new Int32Array(new SharedArrayBuffer(0));
  private readonly shared = new Map<number, PostedTexture>();
  private readonly spares: SharedArrayBuffer[] = [];
  private spareBytes = 0;
  /** How many threads the upload budget allows for the next draw. */
  private posting = 0;
  /** Count requests for a larger upload, including those waiting for room. */
  private attempt = 0;
  private drops: number[] = [];
  private seq = 0;
  /** Whether a thread kept a band past reason (settle), after which no draw is shared again. */
  private stalled = false;
  /** Whether Atomics.wait may be called here: not on a browser's page. */
  private waits = true;
  /** The threads that have neither said they can draw nor failed, and what settles `loaded` then. */
  private pending: number;
  private resolveLoaded: () => void = () => {};
  /** Resolves once every thread started has said it can draw, or failed. */
  readonly loaded: Promise<void>;

  constructor(host: RasterThreadHost) {
    const requested = Math.floor(host.threads);
    const count = Number.isSafeInteger(requested) ? Math.max(0, requested) : 0;
    this.pending = count;
    this.loaded = new Promise((resolve) => {
      this.resolveLoaded = resolve;
    });
    if (count === 0) {
      this.resolveLoaded();
    }

    for (let i = 0; i < count; i++) {
      // A host may answer at once, before `start` gives the thread back.
      let thread: RasterThread | null = null;
      let ready = false;
      let lost = false;
      let counted = false;
      const settled = () => {
        if (!counted) {
          counted = true;
          this.loadedOne();
        }
      };
      const receive = (message: unknown) => {
        if (message !== READY) {
          return;
        }

        if (thread === null) {
          ready = true;
        } else if (this.threads.includes(thread)) {
          this.ready.add(thread);
        }

        settled();
      };
      const failed = () => {
        if (thread === null) {
          lost = true;
        } else {
          this.lose(thread);
        }

        settled();
      };
      try {
        thread = host.start(receive, failed);
      } catch {
        // No worker could be made here (none in this scope, or refused by a policy): a thread lost.
        failed();
        continue;
      }

      if (lost) {
        continue;
      }

      this.threads.push(thread);
      if (ready) {
        this.ready.add(thread);
      }

      try {
        thread.post(PING);
      } catch {
        failed();
        endThread(thread);
      }
    }
  }

  /** How many threads are available for draws. */
  get size(): number {
    return this.stalled ? 0 : this.ready.size;
  }

  /** The bytes of shared memory held: the input, output and states, and the textures' copies. */
  get bytes(): number {
    let bytes =
      this.input.byteLength + this.output.byteLength + this.states.byteLength + this.spareBytes;
    for (const texture of this.shared.values()) {
      bytes += texture.pixels ? texture.pixels.byteLength : 0;
    }

    return bytes;
  }

  /** The control words, which the caller claims bands through too. */
  get words(): Int32Array {
    return this.control;
  }

  /**
   * A draw posted to the threads: its input, `bytes` of `memory` from
   * `at`, which `relocate` makes into a shared draw's; a `width` by
   * `height` target; the textures it names, by id, one with no bytes of
   * its own copied from `held`, the caller's instance's copy. Its sequence
   * number.
   */
  post(
    memory: ArrayBuffer,
    at: number,
    bytes: number,
    extra: number,
    width: number,
    height: number,
    textures: Iterable<SharedTextureSource>,
    held: (id: number) => Uint8Array,
    relocate: (words: Uint32Array, index: Map<number, number>) => void,
  ): number {
    const seq = (this.seq + 1) & SEQ_MASK;
    if (seq === 0) {
      // A thread delayed before its first claim never held a band for settle
      // to wait for. Leave the old claims closed forever and invalidate any
      // copy of the input still in progress before reusing a tag.
      Atomics.store(this.control, SEQ, -1);
      this.control = new Int32Array(new SharedArrayBuffer(CONTROL_WORDS * 4));
    }

    this.seq = seq;
    // Before overwriting the input or textures. A thread copying
    // either meanwhile finds the draw gone and discards the copy.
    Atomics.store(this.control, SEQ, seq);
    Atomics.store(this.control, DONE, 0);
    Atomics.store(this.control, CLAIM, tagOf(seq));
    this.input = grown(this.input, bytes);
    const output = grown(this.output.buffer as SharedArrayBuffer, width * height * 4);
    if (output !== this.output.buffer) {
      this.output = new Uint32Array(output);
    }

    // A band a pixel row at most, so as many bands as rows.
    const states = grown(this.states.buffer as SharedArrayBuffer, height * BAND_WORDS * 4);
    if (states !== this.states.buffer) {
      this.states = new Int32Array(states);
    }

    this.states.fill(0, 0, height * BAND_WORDS);
    new Uint8Array(this.input).set(new Uint8Array(memory, at, bytes));

    const table: SharedTexture[] = [];
    const index = new Map<number, number>();
    for (const texture of textures) {
      index.set(texture.id, table.length);
      table.push(this.share(texture, held));
    }

    this.trim(index);

    relocate(new Uint32Array(this.input, 0, bytes >> 2), index);
    const draw: SharedDraw = {
      seq,
      control: this.control.buffer as SharedArrayBuffer,
      input: this.input,
      bytes,
      extra,
      output: this.output.buffer as SharedArrayBuffer,
      states: this.states.buffer as SharedArrayBuffer,
      width,
      height,
      textures: table,
      drops: this.drops,
    };
    this.drops = [];
    this.send(draw);
    return seq;
  }

  /**
   * Draw `seq`'s bands closed to the threads, and those they claimed waited
   * for, `mine` being those the caller drew. Then `states` say which bands
   * the threads drew into `output` and which they failed; but where a
   * thread keeps one past STALL_MS (SPIN_MS on a page), its band is left
   * undrawn there, and no draw is shared again (`broken`).
   */
  settle(seq: number, mine: number): void {
    const control = this.control;
    const claimed = Atomics.exchange(control, CLAIM, tagOf(seq) | CLOSED) & 0xffff;
    const theirs = claimed - mine;
    let done = Atomics.load(control, DONE);
    let last = Date.now();
    let waited = 0;
    while (done < theirs) {
      if (this.waits) {
        try {
          Atomics.wait(control, DONE, done, LOOK_MS);
        } catch {
          this.waits = false;
        }
      }

      const time = Date.now();
      waited += Math.min(Math.max(time - last, 0), LOOK_MS);
      last = time;
      const now = Atomics.load(control, DONE);
      if (now !== done) {
        done = now;
        waited = 0;
      } else if (waited > (this.waits ? STALL_MS : SPIN_MS)) {
        this.stalled = true;
        warn(
          "a raster thread stopped answering, so large draws are drawn on one thread from now on",
        );
        return;
      }
    }
  }

  /** Band `band`, drawn by the caller, marked so in `states`. */
  mine(band: number): void {
    Atomics.store(this.states, band * BAND_WORDS, MINE);
  }

  /** Texture `id`'s shared copy let go of, and the threads' copies with the next draw. */
  drop(id: number): void {
    const texture = this.shared.get(id);
    if (texture) {
      this.shared.delete(id);
      if (texture.pixels) {
        this.recycle(texture.pixels);
      }

      this.drops.push(id);
    }
  }

  /** The threads' instances let go of, as the caller's was, and the shared copies of textures. */
  release(): void {
    this.shared.clear();
    this.spares.length = 0;
    this.spareBytes = 0;
    this.drops = [];
    this.input = new SharedArrayBuffer(0);
    this.output = new Uint32Array(new SharedArrayBuffer(0));
    this.states = new Int32Array(new SharedArrayBuffer(0));
    this.send(RELEASE);
  }

  /** The threads ended. */
  dispose(): void {
    this.release();
    this.ready.clear();
    while (this.threads.length) {
      endThread(this.threads.pop() as RasterThread);
    }

    // A worker ended before its first reply need never signal failure.
    this.resolveLoaded();
  }

  /** Whether sharing has ended for good. */
  get broken(): boolean {
    return this.stalled || this.threads.length === 0;
  }

  private send(message: SharedDraw | typeof RELEASE): void {
    // Even if a later post fails, the caller must settle every band a
    // thread already claimed before reusing the shared input and output.
    let remaining = this.posting;
    for (const thread of this.ready) {
      try {
        if (message === RELEASE || remaining-- > 0) {
          thread.post(message);
        } else if (message.drops.length) {
          // A worker skipping this draw may still hold a discarded id.
          thread.post(message.drops);
        }
      } catch {
        this.lose(thread);
        endThread(thread);
      }
    }
  }

  /** One more thread said it can draw, or failed: `loaded` settled after the last. */
  private loadedOne(): void {
    this.pending--;
    if (this.pending === 0) {
      this.resolveLoaded();
    }
  }

  private lose(thread: RasterThread): void {
    this.ready.delete(thread);
    const at = this.threads.indexOf(thread);
    if (at >= 0) {
      this.threads.splice(at, 1);
    }
  }

  /**
   * Choose the threads for a draw, or return false to draw it alone.
   * Charge one shared copy and one per worker for fresh textures. For
   * the higher budget (`uses` prior uses of the same pixels), preserve
   * recently shared textures even if this draw does not name them.
   */
  takes(
    textures: ReadonlyMap<number, SharedTextureSource>,
    ordinary: number,
    repeated: number,
    uses = 0,
  ): boolean {
    const workers = this.threads.length;
    let common = workers;
    let all = 0;
    let partial = 0;
    let fresh = 0;
    let wait = 0;
    for (const texture of textures.values()) {
      if (solid(texture)) {
        continue;
      }

      const bytes = texture.width * texture.height * 4;
      all += bytes;
      const held = this.shared.get(texture.id);
      if (!held || !this.current(held, texture)) {
        fresh += bytes;
        wait = Math.max(wait, held?.wait ?? 0);
      } else if (held.slots < workers) {
        partial += bytes;
        common = Math.min(common, held.slots);
      }
    }

    if (all > SHARED_TEXTURE_BYTES) {
      return false;
    }

    // Include threads still starting so a late reply can take its slot.
    const budget = uses ? repeated : ordinary;
    let slots = workers;
    if (fresh * (workers + 1) > budget) {
      slots = Math.floor(budget / fresh) - 1;
      if (slots < 1 || (slots < this.ready.size && uses < Math.max(1, wait))) {
        return false;
      }
    }

    // Charge all copies of a partial texture to expand, or identical
    // small draws would eventually fill the pool. Fully shared ones
    // already cover every thread.
    if (common < slots) {
      const fit = Math.floor(Math.max(ordinary, repeated) / (partial + fresh)) - 1;
      slots = Math.min(slots, Math.max(common, fit));
    }

    if (uses) {
      this.attempt++;
      for (const texture of this.shared.values()) {
        if (
          texture.pixels &&
          this.attempt - texture.usedAt <= KEEP_ATTEMPTS &&
          !textures.has(texture.id)
        ) {
          all += texture.pixels.byteLength;
        }
      }
    }

    this.posting = slots;
    return all <= SHARED_TEXTURE_BYTES;
  }

  /** Whether the shared copy has the requested generation, version and size. */
  private current(held: PostedTexture, texture: SharedTextureSource): boolean {
    const one = solid(texture);
    return (
      held.generation === texture.generation &&
      held.version === texture.version &&
      held.width === texture.width &&
      held.height === texture.height &&
      (held.pixels === null) === one &&
      (!one || held.fill === texture.fill)
    );
  }

  /**
   * Trim shared copies beyond SHARED_TEXTURE_BYTES, keeping those of
   * `named`. Tell workers to drop their copies now too. Once the shared
   * entry is gone, removing the texture later cannot find it to do so.
   */
  private trim(named: Map<number, number>): void {
    let bytes = 0;
    for (const texture of this.shared.values()) {
      bytes += texture.pixels ? texture.pixels.byteLength : 0;
    }

    // Evict the copies that takes left out first. An ordinary upload
    // may still need room that recently used textures occupy.
    for (let pass = 0; pass < 2 && bytes > SHARED_TEXTURE_BYTES; pass++) {
      for (const texture of this.shared.values()) {
        if (
          texture.pixels &&
          !named.has(texture.id) &&
          (pass === 1 || this.attempt - texture.usedAt > KEEP_ATTEMPTS)
        ) {
          bytes -= texture.pixels.byteLength;
          this.drop(texture.id);
          if (bytes <= SHARED_TEXTURE_BYTES) {
            break;
          }
        }
      }
    }

    if (bytes + this.spareBytes > SHARED_TEXTURE_BYTES) {
      this.trimSpares(Math.max(0, SHARED_TEXTURE_BYTES - bytes));
    }
  }

  private trimSpares(limit: number): void {
    while (this.spares.length > SPARE_COUNT || this.spareBytes > limit) {
      this.spareBytes -= (this.spares.shift() as SharedArrayBuffer).byteLength;
    }
  }

  private recycle(buffer: SharedArrayBuffer): void {
    if (buffer.byteLength <= SPARE_BYTES) {
      this.spares.push(buffer);
      this.spareBytes += buffer.byteLength;
      this.trimSpares(SPARE_BYTES);
    }
  }

  /** Only during post, after advancing SEQ. A worker still copying the
   * previous draw's pixels will discard that copy before using it. */
  private takePixels(bytes: number): SharedArrayBuffer {
    const spares = this.spares;
    for (let i = spares.length - 1; i >= 0; i--) {
      const buffer = spares[i] as SharedArrayBuffer;
      if (buffer.byteLength === bytes) {
        spares[i] = spares[spares.length - 1] as SharedArrayBuffer;
        spares.pop();
        this.spareBytes -= bytes;
        return buffer;
      }
    }

    return new SharedArrayBuffer(bytes);
  }

  /** Refresh a changed texture in place if its shared copy is the same size. */
  private share(texture: SharedTextureSource, instance: (id: number) => Uint8Array): SharedTexture {
    const held = this.shared.get(texture.id);
    if (held && this.current(held, texture)) {
      held.usedAt = this.attempt;
      held.slots = Math.max(held.slots, this.posting);
      held.wait = Math.max(0, held.wait - 1);
      return held;
    }

    const { id, generation, version, width, height } = texture;
    // A lazy one's bytes are in the caller's instance, which set the draw up with them.
    const source = solid(texture) ? null : (texture.pixels ?? instance(id));
    if (held && held.slots > this.posting) {
      this.drops.push(id);
    }

    let pixels: SharedArrayBuffer | null = null;
    if (source) {
      const bytes = width * height * 4;
      pixels = held?.pixels?.byteLength === bytes ? held.pixels : this.takePixels(bytes);
      new Uint8Array(pixels).set(source.subarray(0, bytes));
    }

    if (held?.pixels && held.pixels !== pixels) {
      this.recycle(held.pixels);
    }

    // Back off if we keep replacing a large upload before it earns
    // back the copy cost. Each reuse above shortens the next wait.
    const wait =
      this.posting < this.threads.length ? Math.min(MAX_WAIT, (held?.wait ?? 0) + UPLOAD_USES) : 0;
    const copy = {
      id,
      generation,
      version,
      width,
      height,
      fill: source ? 0 : texture.fill,
      pixels,
      usedAt: this.attempt,
      slots: this.posting,
      wait,
    };
    this.shared.set(id, copy);
    return copy;
  }
}

/** A texture as the kernel is told of it (RasterTexture). */
export interface SharedTextureSource {
  id: number;
  generation: number;
  version: number;
  width: number;
  height: number;
  pixels: Uint8Array | null;
  load?: (id: number) => Uint8Array | null;
  fill: number;
}

/** Said on the console where there is one, which this package's types leave out. */
function warn(text: string): void {
  (globalThis as { console?: { warn(text: string): void } }).console?.warn(`swf2es: ${text}`);
}

/** Whether a texture is of one colour, its `fill`: one with pixels to load has them elsewhere. */
export function solid(texture: Pick<SharedTextureSource, "pixels" | "load">): boolean {
  return texture.pixels === null && !texture.load;
}

/** `buffer`, or one of twice the bytes and more where it holds fewer than `bytes`. */
function grown(buffer: SharedArrayBuffer, bytes: number): SharedArrayBuffer {
  if (buffer.byteLength >= bytes) {
    return buffer;
  }

  return new SharedArrayBuffer(Math.max(bytes, buffer.byteLength * 2, 4096));
}
