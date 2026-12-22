// A BitmapData's pixels, as Flash keeps them: ARGB, premultiplied by alpha,
// so that setPixel32 premultiplies and getPixel32 divides back, with the
// arithmetic Flash's does (Ruffle's bitmapdata_accuracy tabulates every
// alpha and value): premultiplied c' = (c * a + 127) / 255, and back
// c = (c' * floor(0xFF00 / a) + 127) >> 8, 0 for alpha 0. An
// opaque bitmap can hold lower alphas too (BitmapStore.holdsAlpha).
import {
  type BitmapSource,
  over,
  transferRows,
  WORDS_PLAIN,
  WORDS_PREMULTIPLY,
  WORDS_SOLID,
  WORDS_UNMULTIPLY,
} from "@swf2es/native/render";
import {
  type BitmapCharacter,
  type BitmapPixels,
  INVALID_PIXELS,
  losslessPixels,
} from "../display/timeline.js";
import { bitmapKernel } from "./kernel.js";
import type { PixelRect } from "./pixel-rect.js";

export { over };

/** The pixels of a store that has none yet, shared by every such store. */
const NO_PIXELS = new Uint32Array(0);

// One private buffer for a repeated size, at most 1 MiB. Take it out of
// circulation before any write, and overwrite it completely before use.
let spare: Uint32Array = NO_PIXELS;

function takeSpare(length: number): Uint32Array {
  if (spare.length !== length) {
    return NO_PIXELS;
  }

  const pixels = spare;
  spare = NO_PIXELS;
  return pixels;
}

function copyOf(pixels: Uint32Array): Uint32Array {
  const copy = takeSpare(pixels.length);
  if (!copy.length) {
    return new Uint32Array(pixels);
  }

  copy.set(pixels);
  return copy;
}

/**
 * The most pixels a store made of one colour leaves unmade till they are
 * used: a larger one is allocated as it is made, so that one the browser
 * cannot allocate is refused there, as BitmapData's constructor refuses it.
 * A smaller one that cannot be allocated when first used fails there, with
 * the engine's RangeError rather than ArgumentError 2015: 64 MB at most.
 */
const LAZY_PIXELS = 1 << 24;
/** No gaps, shared by every copy that leaves none. */
const NO_GAPS: readonly PixelRect[] = [];
/** The fewest pixels copyPixels blends in the native module rather than here. */
const NATIVE_OVER = 2048;
const OVER = { op: "over" } as const;

/**
 * The round of change notices: a store tells the Bitmaps showing it of its
 * first change in a round alone. They stay marked changed till a render
 * reads and clears the marks, and a draw of a display object into a bitmap
 * or a render keeps what it drew by when they were marked (the
 * DisplayObject's `changedAt`): each starts a round and ends one
 * (`noticesRead`), so a change after it marks them again. A setPixel loop
 * over a bitmap shown then marks its Bitmap once, not once a pixel.
 */
let noticeRound = 0;

/** A render or a draw of a display object starts or ends: the next change of each store is told. */
export function noticesRead(): void {
  noticeRound++;
}

/** The reciprocals Flash divides alpha out with, 8.8 fixed point. */
const RECIPROCAL = new Uint32Array(256);
for (let a = 1; a < 256; a++) {
  RECIPROCAL[a] = Math.floor(0xff00 / a);
}

/**
 * `argb` with its colour channels premultiplied by its alpha: each the
 * nearest whole number to c * a / 255, which (t + (t >> 8)) >> 8 of
 * t = c * a + 128 is with no division, red and blue at once in the two
 * halves of a word. No test but the solid pixel's, which most are: a run
 * of every alpha takes the one way through.
 */
export function premultiply(argb: number): number {
  const a = argb >>> 24;
  if (a === 255) {
    return argb >>> 0;
  }

  const rb = (Math.imul(argb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((argb >>> 8) & 0xff) * a + 0x80;
  return (
    ((a << 24) |
      (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) |
      ((g + (g >>> 8)) & 0xff00)) >>>
    0
  );
}

/**
 * `premultiply` of `rgb`'s colour at alpha `a`, as the int32 a typed array
 * stores the same: setPixel's and setPixel32's, without premultiply's
 * branch and uint32 result, which measured slower there in V8.
 */
function premultipliedBits(rgb: number, a: number): number {
  const rb = (Math.imul(rgb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((rgb >>> 8) & 0xff) * a + 0x80;
  return (
    (a << 24) | (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) | ((g + (g >>> 8)) & 0xff00)
  );
}

/** A premultiplied pixel with its alpha divided back out; a clear one's reciprocal is 0, and so is it. */
export function unmultiply(pixel: number): number {
  const a = pixel >>> 24;
  if (a === 255) {
    return pixel >>> 0;
  }

  const k = RECIPROCAL[a];
  const r = Math.min(255, (((pixel >>> 16) & 0xff) * k + 127) >> 8);
  const g = Math.min(255, (((pixel >>> 8) & 0xff) * k + 127) >> 8);
  const b = Math.min(255, ((pixel & 0xff) * k + 127) >> 8);
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/**
 * When setPixels ends within a row, or AVM1 writes a straight colour
 * through pixelDissolve or SWF 8 threshold, a channel can exceed alpha.
 * Flash's pixel reads OR the divided channels together without clipping.
 */
export function readColor(pixel: number): number {
  const a = pixel >>> 24;
  const k = RECIPROCAL[a];
  const r = (((pixel >>> 16) & 255) * k + 127) >> 8;
  const g = (((pixel >>> 8) & 255) * k + 127) >> 8;
  const b = ((pixel & 255) * k + 127) >> 8;
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/**
 * Whether a typed array's words are little-endian here: a store's pixels
 * are ARGB words in the host's order, so a ByteArray's bytes in the same
 * order are its words as they are, and in the other each reversed.
 */
const HOST_LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** `w` with its four bytes in the other order. */
function reversed(w: number): number {
  return (w << 24) | ((w & 0xff00) << 8) | ((w >>> 8) & 0xff00) | (w >>> 24);
}

// A run of pixels set from or read into words, each kind by a loop of its
// own with nothing to decide inside: the byte order, whether the store is
// opaque and what holds the words are settled once a call, not once a
// pixel, and each loop sees one kind of array.

/** `n` of `pixels` from `to` set from unmultiplied ARGB `words` from `from`, reversed first where `swap`. */
function setRun(
  pixels: Uint32Array,
  to: number,
  words: Uint32Array,
  from: number,
  n: number,
  swap: boolean,
  transparent: boolean,
): void {
  if (!transparent) {
    // Alpha 255 premultiplies to itself.
    if (swap) {
      for (let i = 0; i < n; i++) {
        pixels[to + i] = reversed(words[from + i]) | 0xff000000;
      }
    } else {
      for (let i = 0; i < n; i++) {
        pixels[to + i] = words[from + i] | 0xff000000;
      }
    }
  } else if (swap) {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(reversed(words[from + i]));
    }
  } else {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(words[from + i]);
    }
  }
}

/** The fewest pixels of a run that setRunOf writes through a view of it, an object made for it. */
const VIEWED_RUN = 64;

/** `setRun` from a Vector's elements, an array of numbers. */
function setRunOf(
  pixels: Uint32Array,
  to: number,
  values: ArrayLike<number>,
  from: number,
  n: number,
  transparent: boolean,
): void {
  if (transparent) {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(values[from + i] | 0);
    }
  } else if (from === 0 && n >= VIEWED_RUN) {
    // A Vector's elements from its start, as a rect as wide as the store takes them, into a view
    // of the run: V8 runs this loop a quarter faster than the one below (setVector-opaque in
    // tests/bench/players.ts, 38 to 27 ms in Chrome). One loop walking two indices for every run
    // was as fast as this in isolation, but 20% slower here in Chrome 159 (27 to 32.5 ms).
    const run = pixels.subarray(to, to + n);
    for (let i = 0; i < n; i++) {
      run[i] = values[i] | 0xff000000;
    }
  } else {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = values[from + i] | 0xff000000;
    }
  }
}

/**
 * `n` of `values` from `from` into `words` from 0, as words: by a loop, as
 * TypedArray.prototype.set from an array of doubles is slower than one in V8
 * (82 against 33 ms for 100 copies of 640 by 480 in node 24).
 */
function wordsOf(words: Uint32Array, values: ArrayLike<number>, from: number, n: number): void {
  for (let i = 0; i < n; i++) {
    words[i] = values[from + i];
  }
}

/** `n` of `words` from `from` into `values` from `to`, as they are. */
function valuesOf(values: number[], to: number, words: Uint32Array, from: number, n: number): void {
  for (let i = 0; i < n; i++) {
    values[to + i] = words[from + i];
  }
}

/**
 * The fewest pixels of a run that the native module makes rather than the
 * loops here: four at a time there, but copied in and out.
 */
const NATIVE_WORDS = 1024;

/**
 * A Vector's elements on their way to or from the native module, which
 * reads and writes no array of numbers: so many at a time, as words that
 * stay in the processor's cache between the two. 256 KB measured best in
 * Chrome 159: setVector-transparent 65 ms at 64 KB, 53-57.5 at 256 KB and
 * 57-60.5 at 1 MB, with getVector the same way.
 */
const SCRATCH = new Uint32Array(1 << 16);

/** The bytes of `n` of `words` from `at`. */
function bytesOf(words: Uint32Array, at: number, n: number): Uint8Array {
  return new Uint8Array(words.buffer, words.byteOffset + at * 4, n * 4);
}

/**
 * The native module for runs of `run` pixels, or null: where they are too
 * few, where the realm refused it, and where the host's words are not in
 * its order, little-endian, in which it reads the store's.
 */
function wordsKernel(run: number) {
  return run >= NATIVE_WORDS && HOST_LITTLE ? bitmapKernel() : null;
}

/** `n` of `pixels` from `from` read into `words` from `to` as their values, reversed where `swap`. */
function getRun(
  words: Uint32Array,
  to: number,
  pixels: Uint32Array,
  from: number,
  n: number,
  swap: boolean,
  transparent: boolean,
): void {
  if (!transparent) {
    // An opaque store's pixels are their values.
    if (swap) {
      for (let i = 0; i < n; i++) {
        words[to + i] = reversed(pixels[from + i]);
      }
    } else {
      words.set(pixels.subarray(from, from + n), to);
    }
  } else if (swap) {
    for (let i = 0; i < n; i++) {
      words[to + i] = reversed(readColor(pixels[from + i]));
    }
  } else {
    for (let i = 0; i < n; i++) {
      words[to + i] = readColor(pixels[from + i]);
    }
  }
}

/** `getRun` into a Vector's elements, an array of numbers. */
function getRunOf(
  values: number[],
  to: number,
  pixels: Uint32Array,
  from: number,
  n: number,
  transparent: boolean,
): void {
  if (transparent) {
    for (let i = 0; i < n; i++) {
      values[to + i] = readColor(pixels[from + i]);
    }
  } else {
    for (let i = 0; i < n; i++) {
      values[to + i] = pixels[from + i];
    }
  }
}

/** As many zeros as `packedDoubles` copies at once. */
const ZEROS_LENGTH = 1 << 15;
const ZEROS: number[] = [0.5];
ZEROS.pop();
while (ZEROS.length < ZEROS_LENGTH) {
  ZEROS.push(0);
}

/**
 * An array of `length` zeros as a Vector.<uint> keeps its elements, packed
 * doubles (vector-elements.ts), made at once: pushed one by one it grows
 * over and over, each time copied, which cost more than reading a bitmap's
 * pixels into it; `new Array(length)` is made at once but has holes, and
 * a site that stores into one such array takes every Vector's elements
 * for holey from then on. A slice or a concat of packed doubles is packed
 * doubles, allocated once at its length.
 */
function packedDoubles(length: number): number[] {
  if (length <= ZEROS_LENGTH) {
    return ZEROS.slice(0, length);
  }

  const parts: number[][] = [];
  for (let left = length - ZEROS_LENGTH; left >= ZEROS_LENGTH; left -= ZEROS_LENGTH) {
    parts.push(ZEROS);
  }

  parts.push(ZEROS.slice(0, length % ZEROS_LENGTH));
  return ZEROS.concat(...parts);
}

/**
 * A store's copy on the GPU, where a renderer keeps one: a texture holding
 * the same premultiplied ARGB, which a draw may render into.
 */
export interface GpuCopy {
  /** The store's version the texture holds. */
  version: number;
  /** The texture's pixels, read back: premultiplied ARGB, row by row. */
  read(): Uint32Array;
  /**
   * `rect` of `source`, within it, put at (dx, dy) in the texture, which it
   * fits, replacing what was there: as a memmove where `source` is this
   * store. False, having done nothing, where `source` can have no texture.
   */
  copy(source: BitmapStore, rect: PixelRect, dx: number, dy: number): boolean;
  /** `rect`, within the store, set to `pixel`, premultiplied ARGB. */
  fill(rect: PixelRect, pixel: number): boolean;
  /** The CPU reconstructed the pixels, so the texture may go idle as after a read. */
  unpin?(): void;
  /** Free the texture. */
  destroy(): void;
}

export class BitmapStore {
  /**
   * Told of each fillRect once done: the rect clipped, the pixel as the store
   * keeps it, and the store's version before it. A renderer keeping bitmaps
   * at the display's resolution follows the fills with it (DisplayBitmaps);
   * null otherwise.
   */
  static fillWatch:
    | ((store: BitmapStore, rect: PixelRect, pixel: number, before: number) => void)
    | null = null;
  private cpu: Uint32Array;
  /** A full fill can defer writing the pixels while no caller has their array. */
  private solid: number | null = null;
  /** A caller could keep a view, even a subarray, through the next fill. */
  private exposed = false;
  /** A bulk input can run a getter partway through a write. */
  private writers = 0;
  /**
   * Shared pixels detach on write. Library pixels come from outside and
   * are already exposed. Private clones must detach before a caller sees
   * the array, even for a read, so later writes still reach that view.
   */
  private shared = false;
  /**
   * Where shared pixels come from again, for a library bitmap that makes
   * them at once and the same each time (a lossless one, inflated from its
   * tag): the store lets go of them once a texture holds them (`uploaded`),
   * so a bitmap shown is held by the GPU alone, and takes them again when
   * they are read. Null for any other.
   */
  private source: ((keep: boolean) => Uint32Array) | null = null;
  /** Whether the shared pixels were let go of, to be taken from `source` when next read. */
  private released = false;
  /** The renderers' copies of the store, one each, for `dispose` to free. */
  readonly copies = new Set<GpuCopy>();
  /** The copy a draw wrote last, which reading `pixels` brings back while it is newer; null for none. */
  gpu: GpuCopy | null = null;
  /** Whether the GPU's copy was written last, so the CPU's is behind until read. */
  private gpuNewer = false;
  /** A full GPU fill can be reproduced on the CPU until another write changes the texture. */
  private gpuFill: number | null = null;
  /** The next bitmap mip level, made on demand and released with the first change. */
  private smaller: BitmapStore | null = null;
  private mipWindow: { x: number; y: number; factor: number; bitmap: BitmapStore } | null = null;
  /** Counts each change, so a texture of the store knows to upload again. */
  version = 0;
  /**
   * Version last read on the CPU by a script, or by an operation only the CPU
   * does, apart from texture uploads (DrawChoice): one that would bring back
   * what the GPU holds.
   */
  lastRead = -1;
  /**
   * Version last taken on the CPU by what would not: an operation the GPU
   * does itself where it holds the pixels (onGpu), or a draw as below.
   */
  lastTaken = -1;
  /**
   * Whether the CPU is drawing into the store what WebGL could, as the
   * automatic drawer chose: no script reads what that does.
   */
  drawnByChoice = false;
  /**
   * An opaque store can hold pixels below alpha 255 after erase, alpha,
   * colorTransform and threshold.
   * Its pixels then read two ways (adl): as they are, by what reads their
   * values (getPixel32, getPixels, getVector, clone, histogram, floodFill,
   * Context3D's upload, a ShaderJob's input, unmultiplied), and opaque,
   * alpha 255 over the premultiplied colour, by the screen, compare,
   * encode and hitTest's alpha (`drawable`). A plain copy between opaque
   * stores and some draws also read stored alpha (composite.ts).
   */
  holdsAlpha = false;
  /** `drawable`'s pixels and the version they are of, while the store holds alpha. */
  private opaqueCopy: Uint32Array | null = null;
  private opaqueVersion = -1;
  disposed = false;
  /** The notice round (`noticeRound`) the views were last told of a change in. */
  private noticed = -1;
  /**
   * The Bitmaps showing the store, told of each change so the renderer
   * looks at them; held weakly, so a Bitmap taken off the display list
   * and dropped is collected though the BitmapData lives on.
   */
  readonly views = new Set<WeakRef<{ pixelsChanged(disposed: boolean): void }>>();

  /**
   * `shared`, where given, is the pixels it holds, its own until written,
   * and `source` what makes them again: see `of`.
   */
  constructor(
    readonly width: number,
    readonly height: number,
    readonly transparent: boolean,
    fill: number,
    shared?: Uint32Array,
    source?: (keep: boolean) => Uint32Array,
  ) {
    if (shared) {
      this.exposed = true;
      this.cpu = shared;
      this.shared = true;
      this.source = source ?? null;
      return;
    }

    this.solid = this.premultiplied(fill);
    this.cpu = NO_PIXELS;
    if (width * height > LAZY_PIXELS) {
      this.made();
    }
  }

  /** The pixels made of the one colour the store is, where they were not. */
  private made(): void {
    if (this.solid !== null) {
      if (!this.cpu.length) {
        this.cpu = takeSpare(this.width * this.height);
      }

      if (!this.cpu.length) {
        this.cpu = new Uint32Array(this.width * this.height);
        if (this.solid !== 0) {
          this.cpu.fill(this.solid);
        }
      } else {
        this.cpu.fill(this.solid);
      }

      this.solid = null;
    }
  }

  /**
   * The premultiplied colour while the whole store is one deferred fill.
   * A newer GPU copy takes precedence over that colour, even for a renderer
   * that has yet to make a texture of its own.
   */
  get solidPixel(): number | null {
    return this.gpuNewer ? null : this.solid;
  }

  /**
   * Premultiplied ARGB, row by row, to read and write. Reading them brings
   * the GPU's copy back first if a draw wrote it last, once: every CPU
   * operation reads them, so each sees the store as the GPU left it. Shared
   * pixels are copied first, as they may be written.
   */
  get pixels(): Uint32Array {
    const pixels = this.writable;
    this.exposed = true;
    return pixels;
  }

  /**
   * `pixels` for a fill, a move or a copy of whole pixels, which the GPU does
   * where it holds the newest (onGpu): no sign that a script reads them.
   */
  get movedPixels(): Uint32Array {
    const pixels = this.fillable;
    this.exposed = true;
    return pixels;
  }

  private get writable(): Uint32Array {
    const pixels = this.current;
    return this.shared ? this.detach(pixels) : pixels;
  }

  private get fillable(): Uint32Array {
    this.lastTaken = this.version;
    const pixels = this.onCpu();
    return this.shared ? this.detach(pixels) : pixels;
  }

  private detach(pixels: Uint32Array): Uint32Array {
    this.cpu = copyOf(pixels);
    this.exposed = false;
    this.own();
    return this.cpu;
  }

  private publish(pixels: Uint32Array): Uint32Array {
    const view = this.shared && !this.exposed ? this.detach(pixels) : pixels;
    this.exposed = true;
    return view;
  }

  set pixels(pixels: Uint32Array) {
    this.exposed = true;
    this.cpu = pixels;
    this.solid = null;
    this.gpuFill = null;
    this.own();
    this.gpuNewer = false;
  }

  /**
   * The pixels the store's own, no longer a library bitmap's: nothing to let
   * go of or make again, and `source`, which holds the bitmap's tag, let go.
   */
  private own(): void {
    this.shared = false;
    this.released = false;
    this.source = null;
  }

  /**
   * A read-only view. Publishing it detaches private clones so that a
   * later write updates the view. A call that writes a store and reads another,
   * which may be the same, takes the one it writes first, so both are one array.
   */
  get readable(): Uint32Array {
    return this.publish(this.current);
  }

  private get current(): Uint32Array {
    if (this.drawnByChoice) {
      this.lastTaken = this.version;
    } else {
      this.lastRead = this.version;
    }

    return this.onCpu();
  }

  private onCpu(): Uint32Array {
    return this.gpuNewer || this.solid !== null || this.released ? this.read(true) : this.cpu;
  }

  /**
   * For a native kernel that only reads its input through `pixels`.
   * Give it the store itself unless that getter would detach shared
   * library pixels. Read them once for the duration of the call.
   */
  get kernelSource(): BitmapSource {
    if (!this.shared) {
      return this;
    }

    return {
      width: this.width,
      height: this.height,
      transparent: this.transparent,
      pixels: this.readable,
    };
  }

  /**
   * `readable` as a renderer reads it to make a texture, again after one
   * went idle or with a lost context: shared pixels made again for it are
   * not kept for being wanted again (timeline.ts' losslessPixels), as a
   * read of them, or a store made of them, keeps them.
   */
  get texels(): Uint32Array {
    return this.publish(this.read(false));
  }

  private read(keep: boolean): Uint32Array {
    if (this.gpuNewer && this.gpu) {
      this.readGpu(this.gpu);
    } else if (this.released && this.source !== null) {
      this.cpu = this.source(keep);
      this.released = false;
    }

    this.gpuNewer = false;
    this.made();
    return this.cpu;
  }

  private readGpu(copy: GpuCopy): void {
    if (this.gpuFill !== null) {
      if (this.shared || this.cpu.length !== this.width * this.height) {
        this.solid = this.gpuFill;
        this.cpu = NO_PIXELS;
        this.exposed = false;
        this.own();
      } else {
        this.solid = null;
        this.cpu.fill(this.gpuFill);
      }

      copy.unpin?.();
      this.gpuFill = null;
      return;
    }

    // A draw wrote the store last: the pixels let go of are not wanted, but where the copy
    // went with a lost context, whose read gives back the store's pixels as they were, which
    // are the library's still where they were shared.
    const read = copy.read();
    if (!(this.shared && read === this.cpu)) {
      this.exposed = true;
      this.cpu = read;
      this.solid = null;
      this.own();
    }
  }

  /**
   * A renderer made a texture of the pixels as they are now: shared ones
   * that `source` makes again are let go of till they are read.
   */
  uploaded(): void {
    if (this.shared && this.source !== null && !this.gpuNewer) {
      this.cpu = NO_PIXELS;
      this.released = true;
    }
  }

  /** Whether the store holds no pixels now, having let go of shared ones `source` makes again. */
  get releasedPixels(): boolean {
    return this.released;
  }

  /** Whether the GPU's copy is newer than the CPU's, which a read of `pixels` would bring back. */
  get newerOnGpu(): boolean {
    return this.gpuNewer;
  }

  /** Whether using the pixels here reads them back from a GPU: one filled whole is known. */
  get needsReadBack(): boolean {
    return this.gpuNewer && this.gpuFill === null;
  }

  /** A draw wrote `copy`: the store changed, and the CPU's pixels and every other copy are behind it until read. */
  drawnOnGpu(copy: GpuCopy): void {
    this.gpuFill = null;
    this.gpu = copy;
    this.gpuNewer = true;
    this.changed();
    copy.version = this.version;
  }

  /**
   * The pixels for `copy` to upload once its context was lost and given
   * back: the CPU's, a draw only the copy held lost with it, not read back
   * from the texture, which is empty now.
   */
  lostOnGpu(copy: GpuCopy): Uint32Array {
    if (this.gpu === copy) {
      if (this.gpuFill !== null) {
        this.readGpu(copy);
      }

      this.gpu = null;
      this.gpuNewer = false;
    }

    return this.texels;
  }

  /**
   * `op` done on the GPU's copy where that is newer, so the pixels stay
   * there: an operation after a draw would otherwise wait for the GPU and
   * bring the whole store back, on every frame of a SWF that draws and then
   * scrolls, fills or copies. Only an operation the GPU does exactly takes
   * this way: moves of whole pixels and fills, never arithmetic. Whether
   * it was done.
   */
  onGpu(op: (copy: GpuCopy) => boolean, fullFill: number | null = null): boolean {
    const copy = this.gpu;
    if (!this.gpuNewer || !copy || !op(copy)) {
      return false;
    }

    this.gpuFill = fullFill;
    // The op may have read the pixels back, for a texture of this store that
    // was behind: the CPU then holds them as they were before it.
    this.gpuNewer = true;
    this.changed();
    copy.version = this.version;
    return true;
  }

  /**
   * A store of its own holding `pixels`, premultiplied already, which are
   * never written: the store shares them until it is. `source`, where
   * given, makes the same pixels again at once, so the store may let go of
   * them while a texture holds them.
   */
  static of(
    pixels: {
      width: number;
      height: number;
      transparent: boolean;
      pixels: Uint32Array;
    },
    source?: (keep: boolean) => Uint32Array,
  ): BitmapStore {
    return new BitmapStore(
      pixels.width,
      pixels.height,
      pixels.transparent,
      0,
      pixels.pixels,
      source,
    );
  }

  /** `argb` as this store keeps it: premultiplied, and opaque where the store is. */
  premultiplied(argb: number): number {
    return premultiply(this.transparent ? argb : argb | 0xff000000);
  }

  /** The rect clipped to the store: null where nothing of it lies within. */
  clip(r: PixelRect): PixelRect | null {
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(this.width, r.x + r.width);
    const y1 = Math.min(this.height, r.y + r.height);
    if (x1 <= x0 || y1 <= y0) {
      return null;
    }

    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  getPixel32(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return 0;
    }

    // Keep an ordinary read to one test of the store and one load.
    // The slow path can still read a solid without materializing it.
    if (!this.gpuNewer && this.solid === null && !this.released) {
      this.lastRead = this.version;
      return this.unmultiplied(this.cpu[y * this.width + x]);
    }

    const solid = this.solidPixel;
    this.lastRead = this.version;
    return this.unmultiplied(solid ?? this.read(true)[y * this.width + x]);
  }

  /** A straight colour for channel operations. Opaque stores keep their alpha here. */
  unmultiplied(p: number): number {
    return this.transparent ? readColor(p) : p;
  }

  /**
   * The pixels as a draw, a copy or the screen reads them, to read only:
   * `readable`, but where an opaque store holds alpha, a copy at alpha 255.
   */
  get drawable(): Uint32Array {
    const pixels = this.readable;
    if (!this.holdsAlpha) {
      return pixels;
    }

    if (this.opaqueCopy === null || this.opaqueVersion !== this.version) {
      const copy =
        this.opaqueCopy?.length === pixels.length
          ? this.opaqueCopy
          : new Uint32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        copy[i] = (pixels[i] | 0xff000000) >>> 0;
      }

      this.opaqueCopy = copy;
      this.opaqueVersion = this.version;
    }

    return this.opaqueCopy;
  }

  getPixel(x: number, y: number): number {
    return this.getPixel32(x, y) & 0xffffff;
  }

  setPixel32(x: number, y: number, argb: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }

    const i = y * this.width + x;
    this.writable[i] = this.transparent ? premultipliedBits(argb, argb >>> 24) : argb | 0xff000000;
    this.changed();
  }

  /** The colour set, the alpha kept as it was. */
  setPixel(x: number, y: number, rgb: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }

    // An opaque store's pixel is the colour at alpha 255; a transparent one's keeps its alpha,
    // which a premultiplied pixel holds as it is.
    const pixels = this.writable;
    const i = y * this.width + x;
    pixels[i] = this.transparent ? premultipliedBits(rgb, pixels[i] >>> 24) : rgb | 0xff000000;
    this.changed();
  }

  fillRect(r: PixelRect, argb: number): void {
    const c = this.clip(r);
    if (!c) {
      return;
    }

    const pixel = this.premultiplied(argb);
    const before = this.version;
    const fullFill = c.width === this.width && c.height === this.height ? pixel : null;
    if (fullFill !== null && !this.gpuNewer && ((!this.exposed && !this.writers) || this.shared)) {
      if (this.shared) {
        // A full overwrite needs none of the library's pixels, even if released.
        this.cpu = NO_PIXELS;
        this.exposed = false;
        this.own();
      }

      this.solid = pixel;
      this.changed();
    } else if (!this.gpuNewer || !this.onGpu((copy) => copy.fill(c, pixel), fullFill)) {
      const pixels = this.fillable;
      const width = this.width;
      if (c.width === width) {
        // Rows as wide as the store follow one another: one range.
        pixels.fill(pixel, c.y * width, (c.y + c.height) * width);
      } else if (c.width <= 64) {
        // On short rows the call to fill costs more than writing the pixels.
        for (let y = c.y; y < c.y + c.height; y++) {
          const start = y * width + c.x;
          const end = Math.trunc(start + c.width);
          for (let i = Math.trunc(start); i < end; i++) {
            pixels[i] = pixel;
          }
        }
      } else {
        for (let y = c.y; y < c.y + c.height; y++) {
          pixels.fill(pixel, y * width + c.x, y * width + c.x + c.width);
        }
      }

      this.changed();
    }

    BitmapStore.fillWatch?.(this, c, pixel, before);
  }

  /**
   * Flash's copyPixels: the source rect's pixels at the destination point,
   * both clipped to their stores. With an alpha bitmap each premultiplied
   * channel is scaled by its alpha at the matching point, k = a, or 256
   * for 255, then shifted down 8, and where the alpha bitmap does not
   * reach, the destination is left as it was; Ruffle's
   * bitmapdata_copypixels_alpha_combine records Flash's 65,536 cases.
   * Without `mergeAlpha` the pixels replace the destination's; with it,
   * and always into an opaque destination, they go source over
   * destination, s + ((d * (256 - sa)) >> 8) a channel (the 160 cases of
   * bitmapdata_copypixels_alpha_merge). In place, a rect reaching past
   * the bitmap's left or top edge may leave a gap (copyGaps).
   */
  copyPixels(
    source: BitmapStore,
    rect: PixelRect,
    dx: number,
    dy: number,
    mergeAlpha: boolean,
    alpha: BitmapStore | null = null,
    ax = 0,
    ay = 0,
  ): void {
    // Flash ignores a nontransparent mask altogether, even its bounds
    // and the lower alpha a colour transform may have stored there.
    if (alpha && !alpha.transparent) {
      alpha = null;
    }

    // A tile stamped through its own alpha needs one read per pixel. A
    // whole tile inside the destination also needs no clipping or scratch.
    if (
      alpha === source &&
      source !== this &&
      mergeAlpha &&
      rect.x === 0 &&
      rect.y === 0 &&
      ax === 0 &&
      ay === 0 &&
      rect.width === source.width &&
      rect.height === source.height &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.width * rect.height < NATIVE_OVER &&
      dx >= 0 &&
      dy >= 0 &&
      dx + rect.width <= this.width &&
      dy + rect.height <= this.height
    ) {
      const into = this.pixels;
      const pixels = source.readable;
      let i = 0;
      for (let y = 0; y < rect.height; y++) {
        let to = (dy + y) * this.width + dx;
        for (let x = 0; x < rect.width; x++, i++, to++) {
          const pixel = pixels[i];
          const a = pixel >>> 24;
          if (a === 255) {
            into[to] = pixel;
          } else if (a !== 0) {
            into[to] = over(scale(pixel, a), into[to]);
          }
        }
      }

      this.changed();
      return;
    }

    const gaps = source === this ? this.copyGaps(rect, dx, dy) : NO_GAPS;
    // The point and alpha point as given, which the gaps are written from.
    const gx = dx;
    const gy = dy;
    const gax = ax;
    const gay = ay;
    const s = source.clip(rect);
    const d =
      s &&
      this.clip({ x: dx + s.x - rect.x, y: dy + s.y - rect.y, width: s.width, height: s.height });
    if (!s || !d) {
      if (gaps.length) {
        this.fillGaps(gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
        this.changed();
      }

      return;
    }

    dx += s.x - rect.x;
    dy += s.y - rect.y;
    ax += s.x - rect.x;
    ay += s.y - rect.y;
    const sx = s.x + (d.x - dx);
    const sy = s.y + (d.y - dy);
    ax += d.x - dx;
    ay += d.y - dy;
    // A plain replacement, where the pixels land as they are: an opaque
    // source's go over anything unchanged, and a gap is empty. In place,
    // all but a move down and left, which Flash's order smears, are a
    // memmove.
    const replaces = !alpha && (!source.transparent || (this.transparent && !mergeAlpha));
    const smears = source === this && d.y > sy && d.x < sx;
    if (
      replaces &&
      !source.holdsAlpha &&
      !smears &&
      this.onGpu(
        (copy) =>
          copy.copy(source, { x: sx, y: sy, width: d.width, height: d.height }, d.x, d.y) &&
          gaps.every((gap) => copy.fill(gap, source.transparent ? 0 : 0xff000000)),
      )
    ) {
      return;
    }

    // In place, in Flash's order, which reads what it already wrote in one
    // direction (Ruffle's bitmapdata_copypixels_self): rows bottom-up when
    // the copy moves down without moving left, columns right to left when
    // it moves right.
    const up = source === this && d.y > sy && d.x >= sx;
    const left = source === this && d.x > sx;
    // Take the destination first so a shared source or mask sees the
    // writable pixels after copy-on-write. A plain copy between
    // opaque stores moves whole words. A mask or a transparent destination
    // reads an opaque source at alpha 255, as a draw does.
    const into = replaces && !source.holdsAlpha && !smears ? this.movedPixels : this.pixels;
    const raw = replaces && !this.transparent && source.holdsAlpha;
    this.holdsAlpha ||= raw;
    const pixels =
      source === this ? into : source.holdsAlpha && !raw ? source.drawable : source.readable;
    const mask = alpha?.readable ?? null;
    const maskWidth = alpha?.width ?? 0;
    const maskHeight = alpha?.height ?? 0;

    if (replaces && !smears) {
      const to = d.y * this.width + d.x;
      const from = sy * source.width + sx;
      if (into !== pixels) {
        transferRows(into, to, this.width, pixels, from, source.width, d.width, d.height);
      } else if (d.width === this.width && d.width === source.width) {
        // An in-place scroll of whole rows is one memmove.
        into.copyWithin(to, from, from + d.width * d.height);
      } else {
        for (let r = 0; r < d.height; r++) {
          const row = up ? d.height - 1 - r : r;
          const start = from + row * source.width;
          into.copyWithin(to + row * this.width, start, start + d.width);
        }
      }

      this.fillGaps(gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
      this.changed();
      return;
    }

    const blend = mergeAlpha || !this.transparent;
    let copied = 0;
    if (source !== this && (mask || blend) && d.width * d.height >= NATIVE_OVER) {
      // Stage whole bands only when every pixel has a mask sample and
      // earlier writes cannot affect the source or mask. Smaller copies
      // cost less in the loops below than the transfer to Wasm.
      const covered =
        !mask ||
        (alpha !== this &&
          ax >= 0 &&
          ay >= 0 &&
          ax + d.width <= maskWidth &&
          ay + d.height <= maskHeight);
      const kernel = covered ? bitmapKernel() : null;
      if (kernel) {
        const op = mask
          ? {
              op: "over" as const,
              mask: { pixels: mask, width: maskWidth, x: ax, y: ay, replace: !blend },
            }
          : OVER;
        copied = kernel.copyBands(
          into,
          this.width,
          pixels,
          source.width,
          d,
          sx,
          sy,
          this.transparent || this.holdsAlpha,
          op,
        ).row;
        if (copied === d.height) {
          this.changed();
          return;
        }
      }
    }

    if (!mask && source !== this && blend) {
      for (let r = copied; r < d.height; r++) {
        const to = (d.y + r) * this.width + d.x;
        const from = (sy + r) * source.width + sx;
        for (let c = 0; c < d.width; c++) {
          const p = pixels[from + c];
          const sa = p >>> 24;
          if (sa === 255) {
            into[to + c] = p;
          } else if (sa !== 0) {
            into[to + c] = over(p, into[to + c]);
          }
        }
      }

      this.changed();
      return;
    }

    // When the destination is also the mask, adl reads each mask row
    // before writing it, top to bottom. Follow the mask's order. Only
    // save source rows where that conflicts with the in-place move.
    const shared = alpha === this;
    const reverse = shared && d.y === ay ? d.x > ax : left;
    const saveRow = source === this && d.y === sy && left !== reverse;
    const shift = d.y - sy;
    const saveRows =
      shared && up && d.y !== ay && d.x - sx < d.width && shift < d.height ? d.height - shift : 0;
    // A row is needed just until the copy passes it. A one-row
    // scroll, for instance, alternates between two rows of scratch.
    const slots = saveRows ? Math.min(shift + 1, saveRows) : Number(saveRow);
    const length = slots * d.width;
    const saved = length <= SCRATCH.length ? SCRATCH : new Uint32Array(length);

    // Distinct source and destination columns need no scratch, but
    // writes can still change a mask row the next iteration will read.
    const bottomUp = up && (!shared || d.y === ay);
    const first = mask ? Math.max(0, -ax) : 0;
    const past = mask ? Math.min(d.width, maskWidth - ax) : d.width;
    const count = past - first;
    const replace = replaces || !blend;
    const forceAlpha = mask && source === this && this.holdsAlpha ? 0xff000000 : 0;
    for (let r = copied; r < d.height; r++) {
      const row = bottomUp ? d.height - 1 - r : r;
      const to = (d.y + row) * this.width + d.x;
      let from = (sy + row) * source.width + sx;
      let read = pixels;
      if (saveRow || row < saveRows) {
        const start = (d.y + row) * source.width + sx;
        transferRows(
          saved,
          (row % slots) * d.width,
          d.width,
          pixels,
          start,
          source.width,
          d.width,
          1,
        );
      }

      if (saveRow || (saveRows && row >= shift)) {
        read = saved;
        from = ((row - shift) % slots) * d.width;
      }

      // Save aliased rows above even when this row falls outside the mask.
      const my = ay + row;
      if (mask && (my < 0 || my >= maskHeight)) {
        continue;
      }

      const maskFrom = my * maskWidth + ax;
      for (let c = 0; c < count; c++) {
        const i = reverse ? past - 1 - c : first + c;
        let p = read[from + i];
        if (mask) {
          const a = mask[maskFrom + i] >>> 24;
          if (a === 0) {
            if (replace) {
              into[to + i] = 0;
            }
            continue;
          }

          p |= forceAlpha;
          if (a !== 255) {
            p = scale(p, a);
          }
        }

        into[to + i] = replace || p >>> 24 === 255 ? p : over(p, into[to + i]);
      }
    }

    this.fillGaps(gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
    this.changed();
  }

  /**
   * The parts of an in-place copy Flash leaves empty: moved right and down
   * by no more than its size, the rect is written whole from (dx, dy), and
   * what of it lies left of or above the bitmap reads as nothing, where any
   * other move (or another source) clips it and moves the point with it.
   * Within the store, and apart; none for any other copy.
   */
  copyGaps(rect: PixelRect, dx: number, dy: number): readonly PixelRect[] {
    // Where the source's (0, 0) lands.
    const kx = dx - rect.x;
    const ky = dy - rect.y;
    if (
      (rect.x >= 0 && rect.y >= 0) ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      kx < 0 ||
      ky < 0 ||
      kx > rect.width ||
      ky > rect.height
    ) {
      return NO_GAPS;
    }

    const right = dx + rect.width;
    const bottom = dy + rect.height;
    const left = this.clip({ x: dx, y: dy, width: Math.min(kx, right) - dx, height: rect.height });
    const x0 = Math.max(dx, kx);
    const top = this.clip({ x: x0, y: dy, width: right - x0, height: Math.min(ky, bottom) - dy });
    return [left, top].filter((r): r is PixelRect => r !== null);
  }

  /**
   * The gaps of an in-place copy written, as an empty pixel copied: a
   * transparent bitmap's are what Flash's memory held there, taken as
   * transparent; an opaque one's Flash reads back as 0, alpha and all, and
   * draws black, which this keeps them, as opaque black.
   */
  private fillGaps(
    gaps: readonly PixelRect[],
    source: BitmapStore,
    dx: number,
    dy: number,
    mergeAlpha: boolean,
    alpha: BitmapStore | null,
    ax: number,
    ay: number,
  ): void {
    const empty = source.transparent ? 0 : 0xff000000;
    for (const gap of gaps) {
      for (let y = gap.y; y < gap.y + gap.height; y++) {
        for (let x = gap.x; x < gap.x + gap.width; x++) {
          let p = empty;
          if (alpha) {
            const mx = ax + x - dx;
            const my = ay + y - dy;
            if (mx < 0 || my < 0 || mx >= alpha.width || my >= alpha.height) {
              continue;
            }

            p = scale(p, alpha.readable[my * alpha.width + mx] >>> 24);
          }

          const i = y * this.width + x;
          this.pixels[i] = this.composite(p, this.pixels[i], mergeAlpha);
        }
      }
    }
  }

  /** A copied pixel `p` on `d`: over it into an opaque store or merging, else in its place. */
  private composite(p: number, d: number, mergeAlpha: boolean): number {
    return !this.transparent || mergeAlpha ? over(p, d) : p;
  }

  /**
   * The rect's pixels, unmultiplied ARGB, row by row, as a Vector.<uint>'s
   * elements; the rect clipped to the store.
   */
  getVector(r: PixelRect): number[] {
    const c = this.clip(r);
    if (!c) {
      return packedDoubles(0);
    }

    const pixels = this.current;
    const count = c.width * c.height;
    const out = packedDoubles(count);
    // Rows as wide as the store follow one another in it: one run.
    const run = c.width === this.width ? count : c.width;
    // Only a transparent store's pixels are worked on: divided in the module, then taken as numbers.
    const kernel = this.transparent ? wordsKernel(run) : null;
    for (let k = 0, row = c.y * this.width + c.x; k < count; k += run, row += this.width) {
      let done = 0;
      while (kernel && done < run) {
        const n = Math.min(SCRATCH.length, run - done);
        const from = bytesOf(pixels, row + done, n);
        const made = kernel.words(bytesOf(SCRATCH, 0, n), from, WORDS_UNMULTIPLY, false) >> 2;
        valuesOf(out, k + done, SCRATCH, 0, made);
        done += made;
        if (made < n) {
          break;
        }
      }

      getRunOf(out, k + done, pixels, row + done, run - done, this.transparent);
    }

    return out;
  }

  /**
   * The rect's pixels, within the store, as unmultiplied ARGB words in the
   * byte order given, row by row, into `bytes` from `at`, which has room
   * for them: getPixels' and copyPixelsToByteArray's write of a ByteArray.
   */
  getWords(r: PixelRect, bytes: Uint8Array, at: number, littleEndian: boolean): void {
    const pixels = this.readable;
    const count = r.width * r.height;
    const run = r.width === this.width ? count : r.width;
    // An opaque store's pixels in the host's order are copied as they are, which the module would not hasten.
    const kernel = this.transparent || !littleEndian ? wordsKernel(run) : null;
    const kind = this.transparent ? WORDS_UNMULTIPLY : WORDS_PLAIN;
    // What is left to the loops here writes words, which a typed array holds at a multiple of four alone.
    const aligned = ((bytes.byteOffset + at) & 3) === 0;
    const swap = littleEndian !== HOST_LITTLE;
    // An opaque store's words in the host's order are its pixels' bytes, copied as bytes wherever
    // they land, with no words made between.
    const plain = !this.transparent && !swap;
    for (let k = 0, row = r.y * this.width + r.x; k < count; k += run, row += this.width) {
      const to = at + k * 4;
      if (plain) {
        bytes.set(bytesOf(pixels, row, run), to);
        continue;
      }

      const into = bytes.subarray(to, to + run * 4);
      const done = kernel
        ? kernel.words(into, bytesOf(pixels, row, run), kind, !littleEndian) >> 2
        : 0;
      if (done === run) {
        continue;
      }

      const left = run - done;
      // Unaligned, the words are made in the scratch row and copied, rather than in a row made for each.
      const words = aligned
        ? new Uint32Array(bytes.buffer, bytes.byteOffset + to + done * 4, left)
        : left <= SCRATCH.length
          ? SCRATCH
          : new Uint32Array(left);
      getRun(words, 0, pixels, row + done, left, swap, this.transparent);
      if (!aligned) {
        into.set(bytesOf(words, 0, left), done * 4);
      }
    }
  }

  /** The rect's pixels set from `values`, unmultiplied ARGB, row by row, as far as they go; how many it took. */
  setVector(r: PixelRect, values: ArrayLike<number>): number {
    const c = this.clip(r);
    if (!c) {
      return 0;
    }

    // As many as there are values, row by row; the rest stay.
    this.writers++;
    try {
      return this.setValues(this.writable, c, values);
    } finally {
      this.writers--;
    }
  }

  private setValues(pixels: Uint32Array, c: PixelRect, values: ArrayLike<number>): number {
    const count = Math.min(values.length, c.width * c.height);
    const run = c.width === this.width ? count : c.width;
    // A transparent store's long runs: the numbers copied as words into the scratch row, which
    // stays in the processor's cache, then premultiplied four at a time in the native module
    // (setVector-transparent in tests/bench/players.ts, 116 to 64 ms in Chrome). An opaque
    // store's loop here costs what that copy alone does, so it stays.
    const kernel = this.transparent ? wordsKernel(run) : null;
    for (let k = 0, row = c.y * this.width + c.x; k < count; k += run, row += this.width) {
      const n = Math.min(run, count - k);
      let done = 0;
      while (kernel && done < n) {
        const m = Math.min(SCRATCH.length, n - done);
        wordsOf(SCRATCH, values, k + done, m);
        const made =
          kernel.words(
            bytesOf(pixels, row + done, m),
            bytesOf(SCRATCH, 0, m),
            WORDS_PREMULTIPLY,
            false,
          ) >> 2;
        done += made;
        if (made < m) {
          break;
        }
      }

      setRunOf(pixels, row + done, values, k + done, n - done, this.transparent);
    }

    this.changed();
    return count;
  }

  /**
   * The rect's first `count` pixels, row by row, set from unmultiplied ARGB
   * words in `bytes` from `at`, in the byte order given: setPixels' read of
   * a ByteArray, with no array of the values between.
   */
  setWords(
    r: PixelRect,
    bytes: Uint8Array,
    at: number,
    count: number,
    littleEndian: boolean,
  ): void {
    const c = this.clip(r);
    if (!c || count === 0) {
      return;
    }

    this.writers++;
    try {
      this.setBytes(this.writable, c, bytes, at, count, littleEndian);
    } finally {
      this.writers--;
    }
  }

  private setBytes(
    pixels: Uint32Array,
    c: PixelRect,
    bytes: Uint8Array,
    at: number,
    count: number,
    littleEndian: boolean,
  ): void {
    // Flash converts a row only after reading all of its words. The last
    // incomplete row still holds the original values when setPixels throws.
    const tail = count % c.width;
    const complete = count - tail;
    const run = c.width === this.width ? complete : c.width;
    const kernel = wordsKernel(run);
    const kind = this.transparent ? WORDS_PREMULTIPLY : WORDS_SOLID;
    const swap = littleEndian !== HOST_LITTLE;
    // What is left to the loops here reads words, which a typed array holds at a multiple
    // of four alone: from elsewhere the bytes are copied to one first.
    let words: Uint32Array | null = null;
    for (let k = 0, row = c.y * this.width + c.x; k < complete; k += run, row += this.width) {
      const from = at + k * 4;
      const done = kernel
        ? kernel.words(
            bytesOf(pixels, row, run),
            bytes.subarray(from, from + run * 4),
            kind,
            !littleEndian,
          ) >> 2
        : 0;
      if (done === run) {
        continue;
      }

      if (!words) {
        const offset = bytes.byteOffset + at;
        words =
          (offset & 3) === 0
            ? new Uint32Array(bytes.buffer, offset, count)
            : new Uint32Array(bytes.slice(at, at + count * 4).buffer);
      }

      setRun(pixels, row + done, words, k + done, run - done, swap, this.transparent);
    }

    if (tail !== 0) {
      const row = (c.y + complete / c.width) * this.width + c.x;
      const last = new DataView(bytes.buffer, bytes.byteOffset + at + complete * 4, tail * 4);
      for (let i = 0; i < tail; i++) {
        pixels[row + i] = last.getUint32(i * 4, littleEndian);
      }

      if (!this.transparent) {
        this.holdsAlpha = true;
      }
    }

    this.changed();
  }

  clone(): BitmapStore {
    const copy = new BitmapStore(this.width, this.height, this.transparent, 0);
    copy.holdsAlpha = this.holdsAlpha;
    if (this.solidPixel !== null) {
      copy.solid = this.solid;
      return copy;
    }

    const pixels = this.current;
    if (copy.solid === null) {
      // The constructor already reserved a large clone's backing store.
      copy.cpu.set(pixels);
    } else if (this.exposed || this.writers) {
      // A caller or an in-progress write can still change this array.
      copy.cpu = copyOf(pixels);
    } else {
      this.shared = true;
      copy.shared = true;
      copy.cpu = pixels;
    }

    copy.solid = null;
    return copy;
  }

  dispose(): void {
    if (
      !this.shared &&
      !this.exposed &&
      !this.writers &&
      this.cpu.length &&
      this.cpu.byteLength <= 1 << 20
    ) {
      spare = this.cpu;
    }

    this.pixels = new Uint32Array(0);
    this.opaqueCopy = null;
    for (const copy of this.copies) {
      copy.destroy();
    }

    this.copies.clear();
    this.gpu = null;
    this.disposed = true;
    this.changed();
  }

  /** A full level already available to a clipped draw. */
  get cachedHalf(): BitmapStore | null {
    return this.smaller;
  }

  halfSize(): BitmapStore {
    if (!this.smaller) {
      this.mipWindow = null;
      this.smaller = this.halve(0, 0, this.width / 2, this.height / 2);
    }

    return this.smaller;
  }

  /** Larger clips benefit from the full native draw on reuse. A write resets the choice. */
  prefersClippedMip(destinationPixels: number): boolean {
    return destinationPixels <= 1024 || this.mipWindow === null;
  }

  /** Only the requested texels of a mip, still rounding at every halving. Keep the last
   * window for repeated draws, releasing it with the same writes as the full levels. */
  clippedMip(factor: number, rect: PixelRect): BitmapStore {
    const kept = this.mipWindow;
    const { x, y, width, height } = rect;
    if (
      kept?.factor === factor &&
      kept.x === x &&
      kept.y === y &&
      kept.bitmap.width === width &&
      kept.bitmap.height === height
    ) {
      return kept.bitmap;
    }

    const half = factor / 2;
    let bitmap = this.halve(x * factor, y * factor, width * half, height * half);
    while (bitmap.width > width) {
      bitmap = bitmap.halfSize();
    }

    this.mipWindow = { x, y, factor, bitmap };
    return bitmap;
  }

  /** Reduce the region starting at (x, y) to width × height premultiplied samples. */
  private halve(x: number, y: number, width: number, height: number): BitmapStore {
    const solid = this.solidPixel;
    if (solid !== null) {
      const bitmap = new BitmapStore(width, height, this.transparent, 0);
      bitmap.solid = this.holdsAlpha ? (solid | 0xff000000) >>> 0 : solid;
      return bitmap;
    }

    // Erase can leave alpha in an opaque source. For drawing, forcing alpha after the
    // average is equivalent to making every input opaque and avoids a whole-source copy.
    const from = this.readable;
    const opaque = this.holdsAlpha ? 0xff000000 : 0;
    const pixels = new Uint32Array(width * height);
    for (let row = 0; row < height; row++) {
      let i = (y + row * 2) * this.width + x;
      const end = (row + 1) * width;
      for (let j = row * width; j < end; j++, i += 2) {
        const a = from[i];
        const b = from[i + 1];
        const c = from[i + this.width];
        const d = from[i + this.width + 1];
        const rb = (a & 0xff00ff) + (b & 0xff00ff) + (c & 0xff00ff) + (d & 0xff00ff);
        const ag =
          ((a >>> 8) & 0xff00ff) +
          ((b >>> 8) & 0xff00ff) +
          ((c >>> 8) & 0xff00ff) +
          ((d >>> 8) & 0xff00ff);
        pixels[j] = opaque | ((rb >>> 2) & 0xff00ff) | (((ag >>> 2) & 0xff00ff) << 8);
      }
    }

    return new BitmapStore(width, height, this.transparent, 0, pixels);
  }

  /** A change: counted, and told to each Bitmap showing the store, but once a round (`noticeRound`). */
  changed(): void {
    this.smaller = null;
    this.mipWindow = null;
    this.version++;
    // Disposed, they are told whatever they were told: what they show is gone.
    if (this.noticed === noticeRound && !this.disposed) {
      return;
    }

    this.noticed = noticeRound;
    for (const ref of this.views) {
      const view = ref.deref();
      if (view) {
        view.pixelsChanged(this.disposed);
      } else {
        this.views.delete(ref);
      }
    }
  }
}

/** A premultiplied pixel's channels scaled by an alpha, as Flash's alpha bitmap scales them. */
function scale(p: number, a: number): number {
  if (a === 255) {
    return p >>> 0;
  }

  return (
    (((((p >>> 24) * a) >> 8) << 24) |
      (((((p >>> 16) & 0xff) * a) >> 8) << 16) |
      (((((p >>> 8) & 0xff) * a) >> 8) << 8) |
      (((p & 0xff) * a) >> 8)) >>>
    0
  );
}

/**
 * Each bitmap's fill store, by its definition for a lossless one and its
 * decoded pixels for an image, which the SWFs that define the bitmap alike share.
 */
const fillStores = new WeakMap<object, BitmapStore>();

/**
 * The store a SWF bitmap's fills draw from, one for all its shapes and for
 * every SWF that defines it alike, so one texture; null until its image is
 * decoded. Nothing writes it.
 */
export function characterStore(character: BitmapCharacter): BitmapStore | null {
  if (character.store) {
    return character.store;
  }

  // A lossless bitmap's store is found by its definition, so another SWF's inflates nothing.
  const definition = character.definition;
  const key = definition.type === "lossless" ? definition : character.pixels;
  if (!key) {
    return null;
  }

  let store = fillStores.get(key);
  if (!store) {
    store = symbolStore(character);
    fillStores.set(key, store);
  }

  character.store = store;
  return store;
}

/**
 * A store of a SWF bitmap's pixels, `pixels` where they are at hand: one
 * that lets go of them while a texture holds them where the bitmap is
 * lossless, to inflate them again when they are read; `transparent` as the
 * store reports itself, where that is not as the bitmap is.
 */
export function symbolStore(
  character: BitmapCharacter,
  pixels: BitmapPixels | null = character.pixels,
  transparent?: boolean,
): BitmapStore {
  const made = pixels ?? INVALID_PIXELS;
  const definition = character.definition;
  const shape = transparent === undefined ? made : { ...made, transparent };
  // What Flash cannot read is 0 by 0, nothing to let go of.
  const count = made.pixels.length;
  if (definition.type !== "lossless" || count === 0) {
    return BitmapStore.of(shape);
  }

  return BitmapStore.of(shape, (keep) => {
    const again = losslessPixels(definition, keep).pixels;
    // Never a store of fewer pixels than its size, whatever went wrong.
    if (again.length !== count) {
      throw new RangeError("swf2es: a bitmap's pixels came back another size");
    }

    return again;
  });
}

/** Whether a word's low byte comes first in memory, as on every machine a browser runs on. */
export const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Premultiplied ARGB as the RGBA bytes a texture holds, still premultiplied. */
export function rgbaOf(pixels: Uint32Array): Uint8Array {
  const out = new Uint8Array(pixels.length * 4);
  rgbaInto(pixels, out);
  return out;
}

/**
 * rgbaOf into `out`, `pixels.length * 4` bytes or more, as a texture
 * uploaded again and again takes it; `opaque`, every alpha 255, as an
 * opaque store holding alpha draws (BitmapStore's drawable). Little-endian,
 * a pixel is a word whose red and blue swap, written whole rather than a
 * byte at a time.
 */
export function rgbaInto(pixels: Uint32Array, out: Uint8Array, opaque = false): void {
  if (out.length < pixels.length * 4) {
    throw new RangeError(`${out.length} bytes hold no ${pixels.length} pixels`);
  }

  const alpha = opaque ? 0xff000000 : 0;
  if (LITTLE_ENDIAN && out.byteOffset % 4 === 0) {
    const words = new Uint32Array(out.buffer, out.byteOffset, pixels.length);
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i] | alpha;
      words[i] = (p & 0xff00ff00) | ((p >>> 16) & 0xff) | ((p & 0xff) << 16);
    }

    return;
  }

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i] | alpha;
    const j = i * 4;
    out[j] = (p >>> 16) & 0xff;
    out[j + 1] = (p >>> 8) & 0xff;
    out[j + 2] = p & 0xff;
    out[j + 3] = p >>> 24;
  }
}

/** RGBA bytes read from a texture as premultiplied ARGB. */
export function argbOf(bytes: Uint8Array | Uint8ClampedArray): Uint32Array {
  const out = new Uint32Array(bytes.length / 4);
  // A readback is a whole store's pixels: swapping red and blue in whole words is several times
  // faster than gathering four bytes for each.
  if (LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, out.length);
    for (let i = 0; i < out.length; i++) {
      const p = words[i];
      out[i] = ((p & 0xff00ff00) | ((p >>> 16) & 0xff) | ((p & 0xff) << 16)) >>> 0;
    }

    return out;
  }

  for (let i = 0; i < out.length; i++) {
    const j = i * 4;
    out[i] = ((bytes[j + 3] << 24) | (bytes[j] << 16) | (bytes[j + 1] << 8) | bytes[j + 2]) >>> 0;
  }

  return out;
}
