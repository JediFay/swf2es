import type { RasterThreadHost } from "@swf2es/native/render";
import { CpuBackend } from "@swf2es/render/cpu";
import type { BitmapStore } from "../bitmap/bitmap.js";
import { BitmapOutput } from "../bitmap/output.js";
import type { DisplayObject } from "../display/displayobject.js";
import type { Drawer } from "../hosts.js";
import { RenderView } from "../scene/view.js";

type Affine = { a: number; b: number; c: number; d: number; tx: number; ty: number };

/**
 * How many frames a drawer keeps its kernel's instance without drawing:
 * about 5 seconds at 24 frames a second, so that a SWF drawing every few
 * frames, or in bursts a second apart, keeps it, and one done drawing gives
 * its memory back soon. Counted in frames played (Player.tick), where the
 * draw kernel's DRAW_IDLE_FRAMES counts a host's advance calls, several
 * frames each at times: the same number, not the same rule.
 */
const IDLE_FRAMES = 120;

export interface CpuDrawerOptions {
  /**
   * The widest or tallest draw it takes at full samples, in samples (the
   * CPU backend's `textureLimit`): the raster kernel's 32768 by default,
   * as in node no GPU's limit is there to match. A draw wider than this at
   * its samples takes fewer, as on a GPU.
   */
  textureLimit?: number;
  /**
   * Sub-pixel bits a vertex keeps on the target: 4, as SwiftShader, the GPU
   * path's reference, keeps, by default; 8, as most GPUs do.
   */
  subpixelBits?: 4 | 8;
  /**
   * Threads to draw a large draw's bands on besides the caller's, the same
   * pixels as drawn on one (@swf2es/player-hosts' nodeRasterThreads in
   * node): started as the first such draw comes, ended by `destroy`. None
   * by default.
   */
  threads?: RasterThreadHost;
}

/**
 * BitmapData.draw of display objects on the CPU, for a host with no GPU,
 * such as node or Deno: a RenderView of no canvas over a CpuBackend, which
 * walks and plans each draw as the WebGL view does and draws its commands
 * in native's raster kernel. A host sets it as both scripting's and AVM1's
 * drawer (Scripting.drawer, Avm1.drawer). What the CPU backend does not
 * draw yet is drawn as nothing and counted, as there is no GPU to send it
 * to.
 */
export class CpuDrawer implements Drawer {
  /** Not drawn into stores at the display's resolution: those are a GPU view's own. */
  readonly displayDraws = false;
  private readonly backend: CpuBackend;
  private readonly view: RenderView;
  /** Draws that left something out or were drawn as nothing, for what the CPU does not draw. */
  private undrawn = 0;
  /** Draws wider or taller than the texture limit even at a sample a pixel, drawn as nothing. */
  private tooLarge = 0;
  /**
   * Whether it drew since the last frame, and the frames since it last drew
   * while it held an instance.
   */
  private busy = false;
  private idleFrames = 0;

  constructor(options: CpuDrawerOptions = {}) {
    this.backend = new CpuBackend({
      textureLimit: options.textureLimit,
      subpixelBits: options.subpixelBits,
      threads: options.threads,
    });
    // The stage's size, colour and samples are a stage frame's, which it never draws. Its
    // quality stays HIGH: in a draw only a ShaderFilter's whole-pixel smoothing reads it
    // (WHOLE_ALIASED at LOW), which the CPU does not run.
    this.view = new RenderView({ width: 1, height: 1, backend: this.backend });
  }

  /**
   * Draws that drew less than asked: those that asked for what the CPU
   * backend does not draw yet (masks, layers, filters and the rest),
   * drawn as nothing; and those whose device text was left out,
   * which no canvas rasterizes in node, drawn without it.
   */
  get unsupported(): number {
    return this.undrawn;
  }

  /**
   * Draws drawn as nothing as too large: wider or taller than the texture
   * limit even at a sample a pixel, or what the raster kernel could not
   * take, out of memory or past its own limits.
   */
  get refused(): number {
    return this.tooLarge + this.backend.refused;
  }

  /**
   * The pixels of the filtered layers whose chains it ran, of every draw:
   * the area the checking drawer allows its outliers in.
   */
  get filteredPixels(): number {
    return this.backend.filteredPixels;
  }

  /**
   * The last draw's filtered layers whose chains ran, in its pixels: x, y,
   * width and height of each, where the checking drawer holds the CPU to
   * the filtered tolerance, and to the plain one everywhere else.
   */
  get filteredRects(): readonly number[] {
    return this.backend.filteredRects;
  }

  /** How many bands of its draws the threads drew (`threads`), besides the caller's. */
  get threadBands(): number {
    return this.backend.threadBands;
  }

  /** How many threads draw its large draws' bands besides the caller's: those that have loaded. */
  get threads(): number {
    return this.backend.threads;
  }

  /**
   * Its threads (`threads`) started ahead of its first large draw, which
   * would else start them, it and the next few drawn on the caller's thread
   * alone while they load: resolves with how many loaded.
   */
  startThreads(): Promise<number> {
    return this.backend.startThreads();
  }

  /** Whether the raster kernel holds an instance, with its memory, till idle (`frame`). */
  get held(): boolean {
    return this.backend.held;
  }

  /** `o` through `m` into a `width` by `height` bitmap at `samples` a side: premultiplied ARGB. */
  snapshot(
    o: DisplayObject,
    m: Affine,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array {
    const backend = this.backend;
    // A draw the backend never runs, too large or refused by drawAlone, has no filtered layers:
    // left as they were, the checking drawer would hold it to the last draw's.
    backend.filteredRects.length = 0;
    // As the view's drawAlone refuses it: clear, which it would give back uncounted.
    if (width > 0 && height > 0 && Math.max(width, height) > backend.textureLimit) {
      this.tooLarge++;
      return new Uint32Array(width * height);
    }

    const unsupported = backend.unsupported;
    const texts = this.view.undrawnTexts;
    this.busy = true;
    const pixels = this.view.snapshot(o, m, width, height, samples);
    if (backend.unsupported !== unsupported || this.view.undrawnTexts !== texts) {
      this.undrawn++;
    }

    return pixels;
  }

  /** Plain source over. Larger draws use the usual banded snapshot. */
  drawInto(
    store: BitmapStore,
    o: DisplayObject,
    m: Affine,
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
  ): boolean {
    const backend = this.backend;
    if (
      store.disposed ||
      store.newerOnGpu ||
      store.holdsAlpha ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      x + width > store.width ||
      y + height > store.height ||
      Math.max(width, height) > backend.textureLimit ||
      width * height > 1024 * 1024
    ) {
      return false;
    }
    const unsupported = backend.unsupported;
    const texts = this.view.undrawnTexts;
    this.busy = true;
    // As with snapshot, a refused or unsupported draw is transparent.
    // Count it once, without asking drawObject to retry the same plan.
    this.view.drawOver(backend, o, m, width, height, samples, new BitmapOutput(store, x, y));
    if (backend.unsupported !== unsupported || this.view.undrawnTexts !== texts) {
      this.undrawn++;
    }
    return true;
  }

  /**
   * A frame played: the view's registries end it, letting go of what no draw
   * used lately, and the kernel's instance goes once no draw came for
   * IDLE_FRAMES of them, its memory with it, the next draw making another.
   */
  frame(): void {
    this.view.endFrame();
    if (!this.backend.held) {
      this.idleFrames = 0;
      this.busy = false;
      return;
    }

    this.idleFrames = this.busy ? 0 : this.idleFrames + 1;
    this.busy = false;
    if (this.idleFrames > IDLE_FRAMES) {
      this.backend.release();
      this.idleFrames = 0;
    }
  }

  /** What it holds let go of: the view, its tessellator, the kernel's instance and its threads. */
  destroy(): void {
    this.view.destroy();
  }
}

/**
 * A drawer of display objects into BitmapData on the CPU (CpuDrawer), for
 * a host to set as `scripting.drawer` and `player.avm1.drawer`.
 */
export function cpuDrawer(options: CpuDrawerOptions = {}): CpuDrawer {
  return new CpuDrawer(options);
}
