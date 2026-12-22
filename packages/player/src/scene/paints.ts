// The textures a shape's paints sample (RenderView): a bitmap store's
// pixels, uploaded again as they change, and a gradient's ramp, kept by the
// colour transform taken into its stops. A store's texture is also its GPU
// copy (GpuCopy), which BitmapData.draw draws into on the GPU (RenderView's
// drawInto): it then holds the store's pixels alone, is shown as it is and
// never let go of for being idle, till a script reads the pixels back.
import type { ColorTransform } from "@swf2es/format";
import {
  CLAMP,
  IDLE_FRAMES,
  MESH,
  MIRROR,
  RAMP_BYTES,
  REPEAT,
  rampOf,
  SMOOTH,
  type TextureHandle,
  type Textures,
} from "@swf2es/render";
import {
  argbOf,
  BitmapStore,
  characterStore,
  type GpuCopy,
  LITTLE_ENDIAN,
  rgbaInto,
} from "../bitmap/bitmap.js";
import type { PixelRect } from "../bitmap/pixel-rect.js";
import { sameColor } from "../display/color.js";
import { rampRecord } from "../display/gradients.js";
import type { GradientFill } from "../display/shapes.js";
import { moveLast } from "../display/value-lists.js";
import type { DrawChoice } from "./choice.js";
import { type ReadAhead, ReadsAhead, type TextureRead } from "./reads-ahead.js";
import type { BitmapSampling, PartPaint } from "./shapes.js";

/**
 * How many frames a gradient's texture may go undrawn: a morph tweening a
 * gradient makes a new one for each ratio, up to a megabyte each, which
 * the usual idle frames would hold hundreds of.
 */
export const GRADIENT_IDLE_FRAMES = 30;

/** Entries a gradient's ramp has: a line texture's texels (Textures.addLine). */
const RAMP = 256;

/** Colour transforms taken into its stops a gradient's ramps are kept for. */
const GRADIENT_RAMPS = 8;

/** A gradient's ramp, kept by the colour taken into its stops. */
interface KeptGradient {
  ct: ColorTransform | null;
  handle: TextureHandle;
  /** Whether it is a line the backend builds from a record (Textures.addRamp). */
  built: boolean;
}

/** A texture made of pixels that change: a store's, kept as of its version. */
interface Kept {
  handle: TextureHandle;
  version: number;
  /** The texture as the store's GPU copy, once drawn into on the GPU. */
  copy: StoreCopy | null;
  /** Whether it is kept however long it goes undrawn, as it holds what was drawn alone. */
  pinned: boolean;
  /** The store, weakly, in `Paints.pins` while pinned. */
  pin: WeakRef<BitmapStore> | null;
}

/** What a store's GPU copy asks of the renderer, on textures by id; each null or false where it cannot. */
export interface StoreGpu {
  /** Texture `id`'s `width` by `height` texels read back, premultiplied RGBA. */
  read(id: number, width: number, height: number): Uint8Array | null;
  /** Several textures' texels read back in one wait, as `read` does one's; null for none. */
  readAll(reads: readonly TextureRead[]): readonly Uint8Array[] | null;
  /** A rectangle of texture `id` cleared to `pixel`, premultiplied ARGB. */
  fill(id: number, rect: PixelRect, pixel: number): boolean;
  /** A rectangle of texture `from` copied to (dx, dy) of `to`, as a memmove where they are one. */
  copy(from: number, rect: PixelRect, to: number, dx: number, dy: number): boolean;
}

/** A store's texture as its GPU copy: what a draw left there, read back as a script reads the store. */
class StoreCopy implements GpuCopy, ReadAhead {
  version = -1;
  ahead: Uint8Array | null = null;
  aheadOf = -1;
  aheadMs = 0;
  readonly ref: WeakRef<ReadAhead> = new WeakRef<ReadAhead>(this);

  constructor(
    private readonly paints: Paints,
    readonly store: BitmapStore,
    readonly handle: TextureHandle,
  ) {}

  get id(): number | null {
    return this.paints.idOf(this.handle);
  }

  read(): Uint32Array {
    // A read the view makes of its own (readAllBack) is no script's: the automatic drawer learns nothing from it.
    const choice = this.paints.readingAllBack ? null : this.paints.choice;
    const start = choice ? performance.now() : 0;
    const { readsAhead } = this.paints;
    const { taken } = readsAhead;
    const together = readsAhead.take(this);
    const bytes =
      together ?? this.paints.readStore(this.handle, this.store.width, this.store.height);
    // Gone with a lost context: what the CPU held before the draws.
    if (!bytes) {
      return this.store.lostOnGpu(this);
    }

    const read = choice ? performance.now() : 0;
    // Read with others, it is told its share of the wait, as each of them is.
    const readMs = together ? this.aheadMs : read - start;
    this.unpin();
    const pixels = argbOf(bytes);
    if (choice) {
      const totalMs = readMs + performance.now() - read;
      choice.read(this.store, readMs, totalMs, readsAhead.taken === taken);
    }

    return pixels;
  }

  unpin(): void {
    this.paints.readBack(this.store);
  }

  copy(source: BitmapStore, rect: PixelRect, dx: number, dy: number): boolean {
    return this.written(this.paints.copyStore(source, rect, this.handle, dx, dy));
  }

  fill(rect: PixelRect, pixel: number): boolean {
    return this.written(this.paints.fillStore(this.handle, rect, pixel));
  }

  private written(done: boolean): boolean {
    if (done) {
      this.paints.readsAhead.drawn(this);
    }

    return done;
  }

  destroy(): void {
    this.paints.release(this.store, this.handle);
  }
}

/** Bitmaps' and gradients' textures, made as first drawn and kept while they are. */
export class Paints {
  /** Only a WebGL view with the automatic drawer learns from reads and uploads. */
  choice: DrawChoice | null = null;
  private readonly stores = new WeakMap<BitmapStore, Kept>();
  /** The stores whose textures are pinned (drawn), weakly, which readAllBack brings back. */
  private readonly pins = new Set<WeakRef<BitmapStore>>();
  /** @internal The small stores' pixels, fetched with another's. */
  readonly readsAhead = new ReadsAhead((reads) => this.gpu?.readAll(reads) ?? null);
  /** Whether readAllBack is reading, which no script asked for. */
  readingAllBack = false;
  /**
   * Each gradient's ramps, by the colour transform taken into its stops (null for none), the
   * latest used last.
   */
  private readonly gradients = new WeakMap<GradientFill, KeptGradient[]>();
  /** A ramp in ARGB, on a big-endian machine (rampBytes). */
  private readonly colors = new Uint32Array(RAMP);
  /**
   * Each ramp's bytes as words (rampBytes), by the bytes: Textures lends the
   * same ones again once uploaded, so a ramp made each frame makes no view.
   */
  private readonly words = new WeakMap<Uint8Array, Uint32Array>();

  /**
   * A store's texture held for draws alone let go of if the store is collected undisposed, and
   * its pin with it.
   */
  private readonly collected = new FinalizationRegistry<{
    handle: TextureHandle;
    pin: WeakRef<BitmapStore>;
    copy: WeakRef<ReadAhead>;
  }>(({ handle, pin, copy }) => {
    this.pins.delete(pin);
    this.readsAhead.forget(copy);
    if (this.textures.alive(handle)) {
      this.textures.remove(handle.id);
    }
  });

  constructor(
    private readonly textures: Textures,
    private readonly gpu: StoreGpu | null = null,
  ) {}

  /**
   * The texture a part's paint or mesh samples: its bitmap's, else null till
   * it is decoded, or its gradient's, its stops transformed by `stopColor`
   * unless that is null.
   */
  paintTexture(part: PartPaint, stopColor: ColorTransform | null = null): TextureHandle | null {
    if (part.mesh) {
      const store = part.mesh.image;
      return store.disposed ? null : this.storeTexture(store);
    }

    const paint = part.paint as BitmapSampling | GradientFill;
    if (paint.type === "image") {
      const store = paint.image instanceof BitmapStore ? paint.image : characterStore(paint.image);
      return store && !store.disposed ? this.storeTexture(store) : null;
    }

    return this.gradientTexture(paint, stopColor);
  }

  /** A CPU-resident store whose current pixels WebGL would have to upload. */
  needsPixelUpload(store: BitmapStore): boolean {
    if (store.newerOnGpu || store.releasedPixels || store.solidPixel !== null) {
      return false;
    }

    const kept = this.stores.get(store);
    return !kept || kept.version !== store.version || !this.textures.alive(kept.handle);
  }

  /**
   * `store`'s texture, its pixels as drawn (`drawable`) uploaded again if
   * they changed since, converted into the bytes the texture keeps (Textures'
   * `bytes`), so that a store drawn into every frame allocates none. A
   * store still of the one colour it was made (`solidPixel`) is made by
   * clearing the texture to it, with no pixels made, converted or uploaded.
   */
  storeTexture(store: BitmapStore, idle?: number): TextureHandle {
    this.choice?.source(store);
    const kept = this.stores.get(store);
    if (kept && this.textures.alive(kept.handle)) {
      const id = kept.handle.id;
      // What was drawn, filled or copied into the texture is newest there: shown as it is.
      if (kept.copy !== null && store.gpu === kept.copy && store.newerOnGpu) {
        kept.version = store.version;
        return kept.handle;
      }

      if (kept.version !== store.version) {
        // Counted current only once set: pixels that could not be made are asked for again.
        this.textures.set(id, store.width, store.height, this.bytesOf(store, id), idle);
        kept.version = store.version;
        store.uploaded();
      } else if (idle !== undefined) {
        this.textures.idleWithin(id, idle);
      }

      return kept.handle;
    }

    // A texture a draw alone wrote, gone with a lost context: the CPU's pixels are the store's again.
    if (kept?.copy && store.gpu === kept.copy) {
      store.lostOnGpu(kept.copy);
    }

    if (kept?.copy) {
      store.copies.delete(kept.copy);
    }

    if (kept) {
      this.unpin(kept);
      this.collected.unregister(kept);
    }

    const solid = store.holdsAlpha ? null : store.solidPixel;
    const handle =
      solid === null
        ? this.textures.add(store.width, store.height, this.bytesOf(store, -1), idle)
        : this.textures.addFilled(store.width, store.height, solid, idle);
    if (this.textures.shared) {
      this.offerStore(handle.id, new WeakRef(store));
    }

    // The texture holds the pixels now: a library bitmap's go till they are read, made again then.
    store.uploaded();
    this.stores.set(store, {
      handle,
      version: store.version,
      copy: null,
      pinned: false,
      pin: null,
    });
    return handle;
  }

  /**
   * `store` drawn into on the GPU, its texture (`storeTexture`) the newest
   * of its pixels now: kept however long it goes undrawn, till they are
   * read back, the store disposed or collected.
   */
  drawn(store: BitmapStore): void {
    const kept = this.stores.get(store);
    if (!kept) {
      return;
    }

    if (!kept.copy) {
      kept.copy = new StoreCopy(this, store, kept.handle);
      store.copies.add(kept.copy);
    }

    this.textures.written(kept.handle.id);
    store.drawnOnGpu(kept.copy);
    this.readsAhead.drawn(kept.copy);
    kept.version = store.version;
    if (!kept.pinned) {
      kept.pinned = true;
      kept.pin = new WeakRef(store);
      this.pins.add(kept.pin);
      this.textures.idleFor(kept.handle.id, Number.POSITIVE_INFINITY);
      this.collected.register(
        store,
        { handle: kept.handle, pin: kept.pin, copy: kept.copy.ref },
        kept,
      );
    }
  }

  /**
   * `store`'s texture read back: the CPU holds the pixels again, and the
   * texture goes idle as any other.
   */
  readBack(store: BitmapStore): void {
    const kept = this.stores.get(store);
    if (kept?.pinned) {
      kept.pinned = false;
      this.unpin(kept);
      this.collected.unregister(kept);
      if (this.textures.alive(kept.handle)) {
        this.textures.idleFor(kept.handle.id, IDLE_FRAMES);
      }
    }
  }

  /**
   * Every store whose newest pixels only its texture holds read back, as a
   * script reading it would: before the view lets go of its context for
   * another (RenderView.reopenCanvas), which would otherwise lose them as a
   * lost context does.
   */
  readAllBack(): void {
    this.readingAllBack = true;
    try {
      for (const pin of [...this.pins]) {
        const store = pin.deref();
        if (!store) {
          this.pins.delete(pin);
        } else if (!store.disposed && store.newerOnGpu) {
          void store.readable;
        }
      }
    } finally {
      this.readingAllBack = false;
    }
  }

  /** How many stores are pinned, for a test that they are let go of with their stores. */
  get pinCount(): number {
    return this.pins.size;
  }

  /** The id of texture `handle`, null once it is gone. */
  idOf(handle: TextureHandle): number | null {
    return this.textures.alive(handle) ? handle.id : null;
  }

  private unpin(kept: Kept): void {
    if (kept.copy) {
      this.readsAhead.forget(kept.copy.ref);
    }

    if (kept.pin) {
      this.pins.delete(kept.pin);
      kept.pin = null;
    }
  }

  /** Texture `handle`'s pixels read back for a store `width` by `height`; null once it is gone. */
  readStore(handle: TextureHandle, width: number, height: number): Uint8Array | null {
    return this.gpu && this.textures.alive(handle) ? this.gpu.read(handle.id, width, height) : null;
  }

  /** `rect` of texture `handle` cleared to `pixel`: a store's fill on the GPU. */
  fillStore(handle: TextureHandle, rect: PixelRect, pixel: number): boolean {
    if (!this.gpu || !this.textures.alive(handle) || !this.gpu.fill(handle.id, rect, pixel)) {
      return false;
    }

    this.textures.written(handle.id);
    return true;
  }

  /**
   * `rect` of `source` copied to (dx, dy) of texture `handle`, a store's
   * copy on the GPU: the source's texture first made of its pixels where
   * they are newer, as when it is drawn. Not from an opaque store holding
   * alpha, whose texture holds its pixels as drawn, not as they are.
   */
  copyStore(
    source: BitmapStore,
    rect: PixelRect,
    handle: TextureHandle,
    dx: number,
    dy: number,
  ): boolean {
    if (!this.gpu || !this.textures.alive(handle) || source.disposed || source.holdsAlpha) {
      return false;
    }

    const from = this.storeTexture(source);
    if (!this.textures.alive(handle) || !this.gpu.copy(from.id, rect, handle.id, dx, dy)) {
      return false;
    }

    this.textures.written(handle.id);
    return true;
  }

  /** `store`'s texture let go of, as the store is disposed. */
  release(store: BitmapStore, handle: TextureHandle): void {
    const kept = this.stores.get(store);
    if (kept?.handle === handle) {
      this.stores.delete(store);
      this.unpin(kept);
      this.collected.unregister(kept);
    }

    if (this.textures.alive(handle)) {
      this.textures.remove(handle.id);
    }
  }

  /**
   * Reading a store for a CPU draw can bring back its newest GPU pixels.
   * Keep only a weak reference. A GPU-only copy can be pinned until the
   * store is collected, and a source must never keep that store alive.
   */
  private offerStore(id: number, ref: WeakRef<BitmapStore>): void {
    this.textures.provide(id, () => {
      const store = ref.deref();
      if (!store || store.disposed) {
        return null;
      }

      const solid = store.holdsAlpha ? null : store.solidPixel;
      if (solid !== null) {
        return solid;
      }

      const bytes = this.bytesOf(store, -1);
      // A lazy library bitmap stays shared, and can let its pixels go again.
      store.uploaded();
      return bytes;
    });
  }

  /**
   * `store`'s pixels as drawn, in bytes Textures lends for texture `id`: an
   * opaque store holding alpha made opaque as they are converted, rather
   * than through a copy of its own.
   */
  private bytesOf(store: BitmapStore, id: number): Uint8Array {
    const pixels = store.texels;
    const bytes = this.textures.bytes(pixels.length * 4, id);
    rgbaInto(pixels, bytes, store.holdsAlpha);
    return bytes;
  }

  /**
   * A gradient's ramp of 256 colours (display/gradients.ts), its stops
   * transformed by `ct` first, unless null: a line texture
   * (Textures.addLine), which every gradient's share a slot of the fill
   * program in, linear and radial, as a radial one's place is found for
   * each fragment (programs.ts, radialPlace); a texture of its own where
   * the lines are all taken.
   */
  private gradientTexture(fill: GradientFill, ct: ColorTransform | null): TextureHandle {
    let made = this.gradients.get(fill);
    if (!made) {
      made = [];
      this.gradients.set(fill, made);
    }

    // The latest used first: a fill drawn under a few colours keeps a ramp for each.
    let known: KeptGradient | null = null;
    for (let i = made.length - 1; i >= 0; i--) {
      if (sameColor(made[i].ct, ct)) {
        known = i === made.length - 1 ? made[i] : moveLast(made, i);
        break;
      }
    }

    if (known && this.textures.alive(known.handle)) {
      return known.handle;
    }

    // A ramp let go of as makeRoom would let it go, filled again rather than removed for one made
    // anew: instances whose colours change every frame make as many each frame. Refilled without
    // makeRoom, a list past GRADIENT_RAMPS, as a frame of many instances leaves it, keeps its
    // length till its ramps go idle (GRADIENT_IDLE_FRAMES).
    const reused = known ? null : this.reusable(made);
    const record = this.textures.bytes(RAMP_BYTES, reused?.built ? reused.handle.id : -1);
    rampRecord(record, fill.stops, fill.linearRgb, ct);
    if (reused) {
      const id = reused.handle.id;
      const pixels = reused.built ? record : this.rampBytes(record, id);
      this.textures.refill(id, RAMP, 1, pixels, GRADIENT_IDLE_FRAMES);
      // Named now, so that no draw later in the frame takes it as well.
      this.textures.use(id);
      reused.ct = ct && { ...ct };
      moveLast(made, made.indexOf(reused));
      return reused.handle;
    }

    const line = this.textures.addRamp(record, GRADIENT_IDLE_FRAMES);
    const handle =
      line ?? this.textures.add(RAMP, 1, this.rampBytes(record, -1), GRADIENT_IDLE_FRAMES);
    // Made again under its colour, or a new colour's kept: those let go of forgotten, and the
    // least lately used past GRADIENT_RAMPS (makeRoom).
    if (known) {
      known.handle = handle;
      known.built = line !== null;
    } else {
      this.makeRoom(made);
      made.push({ ct: ct && { ...ct }, handle, built: line !== null });
    }

    if (this.textures.shared) {
      // The slot may be refilled under another transform. Read the one
      // currently attached to the slot, never the original upload bytes.
      const slot = known ?? made[made.length - 1];
      this.textures.provide(handle.id, () => {
        const bytes = this.textures.bytes(RAMP_BYTES);
        rampRecord(bytes, fill.stops, fill.linearRgb, slot.ct);
        return slot.built ? bytes : this.rampBytes(bytes, -1);
      });
    }
    return handle;
  }

  /**
   * The ramp `record` holds as RGBA bytes Textures lends for texture `id`,
   * for one of its own where the lines are all taken: built straight into
   * them as words where the machine is little-endian, else through ARGB.
   */
  private rampBytes(record: Uint8Array, id: number): Uint8Array {
    const bytes = this.textures.bytes(RAMP * 4, id);
    if (LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
      let words = this.words.get(bytes);
      if (!words) {
        words = new Uint32Array(bytes.buffer, bytes.byteOffset, RAMP);
        this.words.set(bytes, words);
      }

      rampOf(record, words, true);
      return bytes;
    }

    rgbaInto(rampOf(record, this.colors), bytes);
    return bytes;
  }

  /**
   * Whether texture `id` may not be let go of: named by a draw not yet
   * executed (usedSinceDrawn), whose id a texture made after would take, or
   * by the last frame, whose draws its spans copy.
   */
  private inUse(id: number): boolean {
    const textures = this.textures;
    return textures.usedSinceDrawn(id) || textures.usedIn(id) === textures.frame - 1;
  }

  /** The least lately used of a gradient's ramps that makeRoom would let go of, where the list is full. */
  private reusable(list: KeptGradient[]): KeptGradient | null {
    if (list.length < GRADIENT_RAMPS) {
      return null;
    }

    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (this.textures.alive(e.handle) && !this.inUse(e.handle.id)) {
        return e;
      }
    }

    return null;
  }

  /**
   * Room made in a gradient's `list` for one more: textures let go of
   * forgotten, then the least lately used past GRADIENT_RAMPS removed,
   * but never one in use (inUse). Many instances of a fill under as many
   * colour transforms (transformsStops) so keep a texture each;
   * BitmapData.draw run with no frame drawn, on a hidden page, keeps no more
   * than its own.
   */
  private makeRoom(list: KeptGradient[]): void {
    if (list.length < GRADIENT_RAMPS) {
      return;
    }

    const textures = this.textures;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      if (textures.alive(list[i].handle)) {
        list[kept++] = list[i];
      }
    }

    list.length = kept;

    for (let i = 0; i < list.length && list.length >= GRADIENT_RAMPS; ) {
      const id = list[i].handle.id;
      if (this.inUse(id)) {
        i++;
        continue;
      }

      textures.remove(id);
      list.splice(i, 1);
    }
  }
}

/**
 * How a part's paint is sampled. A bitmap fill, or a mesh's bitmap:
 * smoothed if it asks and `smoothing` (RenderView.smoothing), repeated or
 * clamped. A gradient's ramp: texel by texel, spread as it wraps.
 */
export function paintSampler(part: PartPaint, smoothing: boolean): number {
  const mesh = part.mesh;
  if (mesh) {
    return MESH | (mesh.smooth && smoothing ? SMOOTH : 0) | (mesh.repeat ? REPEAT : CLAMP);
  }

  const paint = part.paint as BitmapSampling | GradientFill;
  if (paint.type === "image") {
    return (paint.smooth && smoothing ? SMOOTH : 0) | (paint.repeat ? REPEAT : CLAMP);
  }

  return paint.spread === 1 ? MIRROR : paint.spread === 2 ? REPEAT : CLAMP;
}
