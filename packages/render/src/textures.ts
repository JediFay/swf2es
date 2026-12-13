import { IDLE_FRAMES } from "./geometry.js";
import { type Handle, Registry } from "./registry.js";

/** A texture as its owner holds it: its id, and the generation the id had. */
export type TextureHandle = Handle;

/**
 * A texture's size, and its pixels while they wait to be uploaded:
 * premultiplied RGBA bytes, or RGBA floats, which only a kernel reads, a
 * texel at a time; or, with no pixels, the one colour every texel is,
 * premultiplied ARGB, which the backend clears the texture to rather than
 * uploading as many bytes.
 */
export interface TextureData {
  width: number;
  height: number;
  pixels: Uint8Array | Float32Array | null;
  fill: number | null;
  /** Pixels, or one ARGB colour, to borrow after upload in a view with a CPU drawer. */
  recover?: () => Uint8Array | number | null;
  /** Host image, interpreted only by the backend; core has no DOM dependency. */
  source?: object | null;
  /** Its line of the lines' texture where it is a line (addLine). */
  line?: number;
  /** Whether its pixels are a ramp's record, which the backend builds the line from (addRamp). */
  ramp?: boolean;
  /**
   * The rows [rowsFrom, rowsTo) that changed since the last upload, which
   * the backend uploads alone where it can (setRows); absent, the whole
   * texture is uploaded. Every other way of setting a texture clears them.
   */
  rowsFrom?: number;
  rowsTo?: number;
}

/**
 * Texels a line texture has (addLine): a gradient's ramp's, 256 across. The
 * lines' texture is as wide, so that a ramp wraps across it as across a
 * texture of its own.
 */
export const LINE_TEXELS = 256;

/** The most lines there are at once: the lines' texture's height, which every WebGL 2 allows. */
const LINES_MOST = 2048;

/**
 * How many frames a texture keeps the bytes it was last set from without
 * being set again, and spare bytes wait for another texture: a texture set
 * every frame, as a BitmapData drawn into every frame is, is converted into
 * the same bytes each time; one that stops changing lets them go a couple
 * of seconds later.
 */
export const KEEP_FRAMES = 60;

/** The spare bytes kept at most, the least lately spared let go of first. */
const SPARE_BYTES = 32 << 20;

/**
 * Every texture a scene list may name, by id. An owner adds a texture's
 * pixels, and sets them again as they change; the backend uploads what is
 * pending in its next render and lets the pixels go, keeping no hold on
 * them. What goes undrawn for its idle frames, IDLE_FRAMES unless it was
 * given fewer, is let go of, as geometries are.
 *
 * The bytes an owner fills to add or set a texture come from `bytes`, and
 * stay this registry's: filled, they are passed to add or set at once and
 * left be after, as they are lent again, to the same texture to be set again
 * or, once it let them go, to another. A texture set again keeps the bytes it
 * was last set from for KEEP_FRAMES; then, or once uploaded for one only
 * added, or when it is removed, idle or with a lost context, they are spare
 * for as long, for the next texture of their length.
 */
export class Textures extends Registry {
  private readonly data: (TextureData | null)[] = [];
  /** Count writes independently of the GPU taking the pending list. */
  private readonly revisions: number[] = [];
  private onDrop: ((id: number) => void) | null = null;
  /** What a CPU draw borrowed. Never appears in the GPU's upload list. */
  private readonly borrowed: (TextureData | null)[] = [];
  private readonly reads: number[] = [];
  /** The bytes each texture was last added or set from, where `bytes` lent them, and the frame. */
  private readonly kept: (Uint8Array | null)[] = [];
  private readonly setAt: number[] = [];
  /** Whether each texture was set again since it was added, which keeps its bytes for a while. */
  private readonly changing: boolean[] = [];
  /** Bytes no texture keeps, by length, the least lately spared first. */
  private readonly spare = new Map<number, { bytes: Uint8Array; at: number }[]>();
  private spareBytes = 0;
  private readonly lent = new WeakSet<Uint8Array>();
  /** Added or set again since the backend last took them. */
  pending: number[] = [];
  /** Lines let go of, to give again, and how many have been given (addLine). */
  private readonly freeLines: number[] = [];
  private lineTop = 0;

  /**
   * `length` bytes to fill and add or set a texture from: those texture `id`
   * keeps where they are as long, else spare ones, else new.
   */
  bytes(length: number, id = -1): Uint8Array {
    const own = id >= 0 && this.holds(id) ? this.kept[id] : null;
    if (own?.length === length) {
      return own;
    }

    const spare = this.spare.get(length)?.pop();
    if (spare) {
      this.spareBytes -= length;
      return spare.bytes;
    }

    const bytes = new Uint8Array(length);
    this.lent.add(bytes);
    return bytes;
  }

  /** A texture of `pixels`, let go of once undrawn for `idle` frames. */
  add(
    width: number,
    height: number,
    pixels: Uint8Array | Float32Array,
    idle = IDLE_FRAMES,
  ): TextureHandle {
    const handle = this.allocate(idle);
    this.data[handle.id] = { width, height, pixels, fill: null };
    this.keep(handle.id, pixels);
    this.changing[handle.id] = false;
    this.pending.push(handle.id);
    return handle;
  }

  /**
   * A texture of `pixels`, LINE_TEXELS by 1, kept by the backend as a line of
   * one texture of many (lineOf): drawn on that line by its row (Rows.line),
   * all of them take one of the fill program's slots, and those a frame
   * added or set are uploaded together, where many textures of their own, as
   * a gradient's ramps under many colour transforms are, each took a slot,
   * ending a run as they ran out, and an upload. Null where there are as
   * many lines as there may be. It is set again as any other, at its size.
   */
  addLine(pixels: Uint8Array, idle = IDLE_FRAMES): TextureHandle | null {
    const line = this.freeLines.pop() ?? (this.lineTop < LINES_MOST ? this.lineTop++ : -1);
    if (line < 0) {
      return null;
    }

    const handle = this.add(LINE_TEXELS, 1, pixels, idle);
    (this.data[handle.id] as TextureData).line = line;
    return handle;
  }

  /**
   * A line texture (addLine) whose texels the backend builds from `record`,
   * a ramp's stops (ramps.ts), rather than uploads: RAMP_BYTES set in its
   * place, and no span of a ramp in script. Set again, refilled, from
   * another record. Null where there are as many lines as there may be.
   */
  addRamp(record: Uint8Array, idle = IDLE_FRAMES): TextureHandle | null {
    const handle = this.addLine(record, idle);
    if (handle) {
      (this.data[handle.id] as TextureData).ramp = true;
    }

    return handle;
  }

  /** `id`'s line of the lines' texture, or -1 for a texture of its own. */
  lineOf(id: number): number {
    return this.data[id]?.line ?? -1;
  }

  /** How many lines the lines' texture has room for at least: those given, the free among them. */
  get lines(): number {
    return this.lineTop;
  }

  /**
   * A texture every texel of which is `pixel`, premultiplied ARGB, as a
   * BitmapData is made: cleared to it on the GPU, with no bytes to fill
   * or upload. Let go of once undrawn for `idle` frames.
   */
  addFilled(width: number, height: number, pixel: number, idle = IDLE_FRAMES): TextureHandle {
    const handle = this.allocate(idle);
    this.data[handle.id] = { width, height, pixels: null, fill: pixel >>> 0 };
    this.keep(handle.id, null);
    this.changing[handle.id] = false;
    this.pending.push(handle.id);
    return handle;
  }

  /**
   * `id`'s pixels changed, its size with them perhaps; with `idle`, it is
   * let go of after as many undrawn frames where that is fewer.
   */
  set(id: number, width: number, height: number, pixels: Uint8Array, idle?: number): void {
    this.setAs(id, width, height, pixels, idle, true);
  }

  /**
   * As set, at the size it has, where only rows [from, to) of `pixels`
   * changed since they were last set, as a glyph atlas's do when a glyph is
   * drawn into it: the backend may upload those rows alone. A band still
   * waiting to be uploaded widens to take this one in; an upload of the
   * whole texture still waiting stays whole.
   */
  setRows(id: number, pixels: Uint8Array, from: number, to: number): void {
    const data = this.data[id];
    if (!data) {
      return;
    }

    const pending = data.pixels !== null;
    const whole = pending && data.rowsFrom === undefined;
    const before = pending ? data.rowsFrom : undefined;
    const beforeTo = pending ? data.rowsTo : undefined;
    this.setAs(id, data.width, data.height, pixels, undefined, true);
    if (!whole) {
      data.rowsFrom = before === undefined ? from : Math.min(before, from);
      data.rowsTo = beforeTo === undefined ? to : Math.max(beforeTo, to);
    }
  }

  /**
   * As set, for pixels made anew whole each time, as a gradient's are for
   * each colour transform taken into its stops: their bytes are spared once
   * uploaded, as an added texture's are, not kept for KEEP_FRAMES, so that
   * textures refilled every frame hold no more than the spare bytes' cap.
   */
  refill(id: number, width: number, height: number, pixels: Uint8Array, idle?: number): void {
    this.setAs(id, width, height, pixels, idle, false);
  }

  /** A host image uploaded directly, without making a CPU copy for the renderer. */
  addSource(width: number, height: number, source: object): TextureHandle {
    const handle = this.allocate(IDLE_FRAMES);
    this.data[handle.id] = { width, height, source, pixels: null, fill: null };
    this.keep(handle.id, null);
    this.changing[handle.id] = false;
    this.pending.push(handle.id);
    return handle;
  }

  setSource(id: number, width: number, height: number, source: object): void {
    const data = this.data[id];
    if (data) {
      data.width = width;
      data.height = height;
      data.source = source;
      data.recover = undefined;
      data.pixels = null;
      data.fill = null;
      data.rowsFrom = undefined;
      data.rowsTo = undefined;
      this.keep(id, null);
      this.pending.push(id);
    }
  }

  get(id: number): TextureData | null {
    return this.data[id] ?? null;
  }

  override compactChanges(): void {
    super.compactChanges();
    this.compact(this.pending);
  }

  /** Let the second backend evict its own copy even after the GPU drained the lists. */
  share(onDrop: (id: number) => void): void {
    this.onDrop = onDrop;
  }

  get shared(): boolean {
    return this.onDrop !== null;
  }

  /** Offer the owner as a source once the GPU has let the upload bytes go. */
  provide(id: number, recover: () => Uint8Array | number | null): void {
    const data = this.data[id];
    if (data) {
      if (this.borrowed[id]) {
        this.giveBack(id);
        this.borrowed[id] = null;
      }
      data.recover = recover;
    }
  }

  /** A change to the pixels, including a GPU write with no pending upload. */
  written(id: number): void {
    this.revisions[id] = (this.revisions[id] ?? 0) + 1;
    if (this.borrowed[id]) {
      this.giveBack(id);
      this.borrowed[id] = null;
    }
  }

  version(id: number): number {
    return this.revisions[id] ?? 0;
  }

  /**
   * As get, with the CPU's pixels for the duration of a draw. Keep the
   * upload record untouched, even when recovering pixels needs a read
   * from the GPU. A missing source stays unreadable, as a video does.
   */
  read(id: number): TextureData | null {
    const data = this.get(id);
    if (!data || data.pixels || data.fill !== null || !data.recover) {
      return data;
    }

    let copy = this.borrowed[id];
    if (!copy || (!copy.pixels && copy.fill === null)) {
      const pixels = data.recover();
      if (pixels === null) {
        return data;
      }
      copy ??= { ...data };
      if (typeof pixels === "number") {
        copy.fill = pixels;
      } else {
        copy.pixels = pixels;
      }

      this.borrowed[id] = copy;
      this.reads.push(id);
    }

    return copy;
  }

  /** Return the bytes borrowed during this draw, including on refusal. */
  endReads(): void {
    for (const id of this.reads) {
      this.giveBack(id);
    }
    this.reads.length = 0;
  }

  private giveBack(id: number): void {
    const copy = this.borrowed[id];
    if (!copy) {
      return;
    }
    const pixels = copy.pixels;
    if (pixels instanceof Uint8Array && this.lent.has(pixels) && this.kept[id] !== pixels) {
      this.spareOf(pixels);
    }

    copy.fill = null;
    copy.pixels = null;
  }

  /** The bytes held on the CPU: those textures keep, and spare ones. */
  get heldBytes(): number {
    let held = this.spareBytes;
    for (const bytes of this.kept) {
      held += bytes?.length ?? 0;
    }

    return held;
  }

  /** A frame ends: what went unused too long is let go of, and bytes kept no longer needed spared. */
  override endFrame(): void {
    if (this.reads.length) {
      this.endReads();
    }
    super.endFrame();
    for (let id = 0; id < this.kept.length; id++) {
      const bytes = this.kept[id];
      const done = !this.changing[id] || this.frame - this.setAt[id] > KEEP_FRAMES;
      // Never while they wait to be uploaded, as they may where the backend drew no frame.
      if (bytes && done && this.data[id]?.pixels !== bytes) {
        this.kept[id] = null;
        this.spareOf(bytes);
      }
    }

    for (const [length, list] of this.spare) {
      while (list.length && this.frame - list[0].at > KEEP_FRAMES) {
        list.shift();
        this.spareBytes -= length;
      }
    }
  }

  protected override dropped(id: number): void {
    this.onDrop?.(id);
    if (this.borrowed[id]) {
      this.giveBack(id);
      this.borrowed[id] = null;
    }
    const line = this.data[id]?.line;
    if (line !== undefined) {
      this.freeLines.push(line);
    }

    this.data[id] = null;
    const bytes = this.kept[id];
    this.kept[id] = null;
    if (bytes) {
      this.spareOf(bytes);
    }
  }

  private setAs(
    id: number,
    width: number,
    height: number,
    pixels: Uint8Array,
    idle: number | undefined,
    changing: boolean,
  ): void {
    const data = this.data[id];
    if (data) {
      data.width = width;
      data.height = height;
      data.pixels = pixels;
      data.source = null;
      data.fill = null;
      data.rowsFrom = undefined;
      data.rowsTo = undefined;
      this.keep(id, pixels);
      this.changing[id] = changing;
      this.pending.push(id);
      if (idle !== undefined) {
        this.idleWithin(id, idle);
      }
    }
  }

  /** `pixels` kept for `id` where `bytes` lent them; those it kept before spared. */
  private keep(id: number, pixels: Uint8Array | Float32Array | null): void {
    this.written(id);
    const before = this.kept[id];
    const own = pixels instanceof Uint8Array && this.lent.has(pixels) ? pixels : null;
    if (before && before !== own) {
      this.spareOf(before);
    }

    this.kept[id] = own;
    this.setAt[id] = this.frame;
  }

  private spareOf(bytes: Uint8Array): void {
    if (bytes.length > SPARE_BYTES) {
      return;
    }

    let list = this.spare.get(bytes.length);
    if (!list) {
      list = [];
      this.spare.set(bytes.length, list);
    }

    list.push({ bytes, at: this.frame });
    this.spareBytes += bytes.length;
    // Past the cap, the least lately spared go, whatever their length.
    while (this.spareBytes > SPARE_BYTES) {
      let oldest = -1;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [length, entries] of this.spare) {
        if (entries.length && entries[0].at < oldestAt) {
          oldestAt = entries[0].at;
          oldest = length;
        }
      }

      this.spare.get(oldest)?.shift();
      this.spareBytes -= oldest;
    }
  }
}
