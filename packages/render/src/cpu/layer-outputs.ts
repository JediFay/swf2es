import { BitmapKernel, type RasterKernel, type RasterTexture } from "@swf2es/native/render";
import type { Filters } from "../filters.js";
import type { Keeps } from "../keeps.js";
import type { Textures } from "../textures.js";
import { runChain } from "./filters.js";

/** Limit all the filtered textures retained by a draw to one render arena (arena.zig). */
export const OUTPUT_BYTES = 128 << 20;

/** The input to one 512 × 512 layer at most, reused until the backend goes idle. */
const FILTER_INPUT_BYTES = 1 << 20;

/** Whether the machine keeps a word's low byte first, as a texel's red is in rampOf's swapped words. */
export const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/**
 * A filtered layer or a projected plane becomes a texture. Its copy in
 * the raster kernel, the draw's references and a view's kept pixels can
 * all have different lifetimes. Only the backend walks the commands.
 */
export class LayerOutputs {
  private readonly kernel: RasterKernel;
  /** Filtered layers and planes retained by one view across frames. */
  private owner: Keeps | null = null;
  private readonly kept = new Map<number, RasterTexture | null>();
  private keptBytes = 0;
  /** Outputs for this draw, indexed by held layer or by the matching LAYER_PUSH. */
  readonly held: (RasterTexture | null)[] = [];
  readonly layers = new Map<number, RasterTexture>();
  readonly filterAt = new Map<number, number>();
  /** Texture ids the kernel can drop as soon as the current pass finishes. */
  private readonly named: number[] = [];
  /** Moves on with every output, so that no copy of one is taken for another's. */
  private outputVersion = 0;
  /** native's filter kernels, which applyFilter runs, made as a chain first runs. */
  private bitmaps: BitmapKernel | null = null;
  private filterInput: Uint32Array | null = null;
  /** Scratch for the union of two or more filtered rectangles (coveredPixels). */
  private readonly filterOrder: number[] = [];
  private filterRight: Uint32Array | null = null;

  constructor(kernel: RasterKernel) {
    this.kernel = kernel;
  }

  get hasStorage(): boolean {
    return !!this.bitmaps?.capacity || this.filterInput !== null;
  }

  release(): void {
    this.forgetKept();
    this.filterOrder.length = 0;
    this.filterRight = null;
    this.filterInput = null;
    this.bitmaps?.dispose();
    this.bitmaps = null;
  }

  /** Only a stage frame or a plane can add outputs to a view. */
  use(keeps: Keeps): void {
    if (this.owner !== keeps) {
      this.forgetKept();
      this.owner = keeps;
    }
  }

  /** Even a snapshot can reuse an id since the previous draw. */
  take(keeps: Keeps): void {
    if (this.owner && this.owner !== keeps) {
      this.forgetKept();
    }
    for (const id of keeps.removed) {
      this.dropKept(id);
    }
  }

  get(id: number): RasterTexture | null | undefined {
    return this.kept.get(id);
  }

  forgetKept(): void {
    this.owner?.lost();
    this.owner = null;
    for (const texture of this.kept.values()) {
      if (texture) {
        this.kernel.dropTexture(texture.id);
      }
    }

    this.kept.clear();
    this.keptBytes = 0;
  }

  private dropKept(id: number): void {
    const old = this.kept.get(id);
    if (old) {
      this.kernel.dropTexture(old.id);
      this.keptBytes -= old.width * old.height * 4;
    }

    this.kept.delete(id);
  }

  /** Drop the previous plane before checking the budget for its replacement. */
  beginPlane(keeps: Keeps, id: number, width: number, height: number): boolean {
    this.use(keeps);
    this.dropKept(id);
    return this.keptBytes + width * height * 4 <= OUTPUT_BYTES;
  }

  /** Remember a refused plane so the draw that needs it can report the refusal. */
  setPlane(id: number, pixels: Uint32Array | null, width: number, height: number): void {
    if (pixels === null) {
      this.kept.set(id, null);
    } else {
      this.kept.set(id, this.output(pixels, width, height));
      this.keptBytes += width * height * 4;
    }
  }

  setLayer(push: number, end: number, output: RasterTexture): void {
    this.layers.set(push, output);
    this.filterAt.set(push, end);
  }

  keepLayer(keep: number, push: number): void {
    if (!this.owner?.holds(keep)) {
      return;
    }

    this.dropKept(keep);
    const output = this.layers.get(push);
    const bytes = output ? output.width * output.height * 4 : 0;
    if (output && this.keptBytes + bytes <= OUTPUT_BYTES) {
      this.kept.set(keep, output);
      this.keptBytes += bytes;
    } else {
      // An empty chain runs in the bands themselves. Draw it
      // again, as for a layer that would exceed the cache budget.
      this.owner.remove(keep);
    }
  }

  /** Each pass lets go of its own copies once the kernel has read them. */
  name(id: number): void {
    this.named.push(id);
  }

  /** Also run after a refusal or exception, even if a pass never finished. */
  endDraw(): void {
    this.forgetOutputs();
    this.held.length = 0;
    this.layers.clear();
    this.filterAt.clear();
  }

  /** Resolve the current layer into scratch and run its chain at one texel per pixel. */
  finish(
    filters: Filters,
    chain: number,
    textures: Textures,
    w: number,
    h: number,
  ): RasterTexture | null {
    this.bitmaps ??= new BitmapKernel();
    const bitmaps = this.bitmaps;
    const size = w * h;
    const spare = this.filterInput;
    const buffer = spare && spare.length >= size ? spare : new Uint32Array(size);
    const pixels = buffer.length === size ? buffer : buffer.subarray(0, size);

    // A layer owns the input until we know which pixels its chain returns.
    if (buffer === spare) {
      this.filterInput = null;
    }

    const drawn = this.kernel.finish(pixels);
    this.forgetOutputs();
    if (!drawn) {
      return null;
    }

    let output = runChain(bitmaps, filters, chain, textures, pixels, w, h);
    if (!output) {
      return null;
    }

    // A chain with a missing map may return its input. A kept texture
    // must own its pixels and count the full allocation against its limit.
    if (output.buffer === buffer.buffer && output.byteLength < buffer.byteLength) {
      output = output.slice();
    }

    if (
      this.bitmaps === bitmaps &&
      output.buffer !== buffer.buffer &&
      buffer.byteLength <= FILTER_INPUT_BYTES
    ) {
      this.filterInput = buffer;
    }

    return this.output(output, w, h);
  }

  private output(pixels: Uint32Array, width: number, height: number): RasterTexture {
    // A kept output can be drawn beside one made this frame. Give each
    // its own id, distinct also from the registry's non-negative ids.
    this.outputVersion++;
    return {
      id: -this.outputVersion,
      generation: 0,
      version: this.outputVersion,
      width,
      height,
      pixels: asRgba(pixels),
      fill: 0,
    };
  }

  private forgetOutputs(): void {
    for (const id of this.named) {
      this.kernel.dropTexture(id);
    }

    this.named.length = 0;
  }

  /** Count the pixels covered by one or more filtered layers, including overlaps only once. */
  coveredPixels(rects: readonly number[], width: number, height: number): number {
    if (rects.length === 0) {
      return 0;
    }

    if (rects.length === 4) {
      const x0 = Math.max(0, rects[0]);
      const y0 = Math.max(0, rects[1]);
      const x1 = Math.min(width, rects[0] + rects[2]);
      const y1 = Math.min(height, rects[1] + rects[3]);
      return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    }

    // Visit the layers by left edge. On each row, any earlier layer
    // reaching past this one's start covers the whole interval to its
    // right edge. Only the part past the furthest edge can add pixels.
    const order = this.filterOrder;
    order.length = rects.length / 4;
    for (let i = 0; i < order.length; i++) {
      order[i] = i * 4;
    }
    order.sort((a, b) => rects[a] - rects[b]);

    if (!this.filterRight || this.filterRight.length < height) {
      this.filterRight = new Uint32Array(height);
    } else {
      this.filterRight.fill(0, 0, height);
    }
    const right = this.filterRight;
    let count = 0;
    for (const r of order) {
      const x0 = Math.max(0, rects[r]);
      const x1 = Math.min(width, rects[r] + rects[r + 2]);
      const y1 = Math.min(height, rects[r + 1] + rects[r + 3]);
      for (let y = Math.max(0, rects[r + 1]); y < y1; y++) {
        const start = Math.max(x0, right[y]);
        if (x1 > start) {
          count += x1 - start;
          right[y] = x1;
        }
      }
    }

    return count;
  }
}

/**
 * A snapshot or a filter chain gives us the words to keep, even for a
 * chain that did nothing. Turn them into RGBA bytes in their own buffer.
 */
export function asRgba(words: Uint32Array): Uint8Array {
  if (LITTLE_ENDIAN) {
    for (let i = 0; i < words.length; i++) {
      const p = words[i];
      words[i] = (p & 0xff00ff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff);
    }
  } else {
    for (let i = 0; i < words.length; i++) {
      const p = words[i];
      words[i] = (p << 8) | (p >>> 24);
    }
  }

  return new Uint8Array(words.buffer, words.byteOffset, words.byteLength);
}
