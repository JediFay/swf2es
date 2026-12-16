import type { RasterThreadHost } from "@swf2es/native/render";
import { CpuBackend } from "@swf2es/render/cpu";
import type { BitmapStore } from "../bitmap/bitmap.js";
import { stageSamples } from "../bitmap/draw.js";
import { BitmapOutput } from "../bitmap/output.js";
import { encodePngRows } from "../bitmap/png.js";
import type { DisplayObject } from "../display/displayobject.js";
import type { Drawer } from "../hosts.js";
import type { Player } from "../player.js";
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
const EMPTY = new Uint32Array(0);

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

export interface CpuStageOptions {
  /** Output pixels per stage pixel, 1 by default. Each side rounds to the nearest pixel. */
  scale?: number;
  /** Draw over transparent black instead of the SWF's stage colour. */
  transparent?: boolean;
  /** Override the player's current quality for this frame alone. */
  quality?: "LOW" | "MEDIUM" | "HIGH" | "BEST";
}

/** A stage image the caller owns, independent of later frames and the drawer. */
export class CpuFrame {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly transparent: boolean,
    /** The view encountered device text it could not rasterize on this frame. */
    readonly missingDeviceText: boolean,
    /** Premultiplied 0xAARRGGBB words, left to right from the top row. */
    readonly pixels: Uint32Array,
  ) {}

  /**
   * The frame as a PNG, with alpha where the stage was transparent.
   * As in PNGEncoderOptions, fastCompression skips row filtering and
   * uses the fastest deflate level. This can produce larger files.
   */
  png(options?: { fastCompression?: boolean }): Uint8Array {
    return encodePngRows(
      this.pixels,
      this.width,
      this.height,
      this.transparent,
      options?.fastCompression ?? false,
    );
  }
}

/**
 * Stage frames and BitmapData.draw on the CPU, for a host with no GPU,
 * such as node or Deno: a RenderView of no canvas over a CpuBackend, which
 * walks and plans each draw as the WebGL view does and draws its commands
 * in native's raster kernel. A host sets it as both scripting's and AVM1's
 * drawer (Scripting.drawer, Avm1.drawer). Unsupported commands count
 * in `unsupported` and give a transparent bitmap draw or a null stage frame.
 */
export class CpuDrawer implements Drawer {
  /** Not drawn into stores at the display's resolution: those are a GPU view's own. */
  readonly displayDraws = false;
  private readonly backend: CpuBackend;
  private view: RenderView | null = null;
  /** Draws that left something out or were drawn as nothing, for what the CPU does not draw. */
  private undrawn = 0;
  /** Draws wider or taller than the texture limit even at a sample a pixel, drawn as nothing. */
  private tooLarge = 0;
  /**
   * Whether it drew since the last frame, and the frames since it last drew
   * while it held an instance.
   */
  private busy = false;
  private rendered = false;
  private idleFrames = 0;
  private scratch: Uint32Array = EMPTY;

  constructor(options: CpuDrawerOptions = {}) {
    this.backend = new CpuBackend({
      textureLimit: options.textureLimit,
      subpixelBits: options.subpixelBits,
      threads: options.threads,
    });
    this.openView();
  }

  private openView(): RenderView {
    // BitmapData draws supply their own size. Only a stage render needs the player's.
    this.view ??= new RenderView({ width: 1, height: 1, backend: this.backend });
    return this.view;
  }

  /**
   * Draws that needed an unsupported command such as a shader fill,
   * and draws that omitted device text because the host could not draw it.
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

  /** Whether the drawer holds kernel or shared memory till idle (`frame`). */
  get held(): boolean {
    return this.backend.held;
  }

  /**
   * Draw the current stage without advancing the player. A draw past the
   * rasterizer's limits or needing an unsupported command returns null.
   * Missing device text is counted in unsupported and the rest is drawn.
   */
  render(player: Player, options: CpuStageOptions = {}): CpuFrame | null {
    const { originX, originY, background } = player;
    const scale = options.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new RangeError("Stage scale must be finite and positive");
    }

    const width = Math.max(1, Math.round(player.width * scale));
    const height = Math.max(1, Math.round(player.height * scale));
    const side = Math.max(width, height);
    const backend = this.backend;
    if (player.width < 1 || player.height < 1 || side > backend.textureLimit) {
      backend.filteredRects.length = 0;
      this.tooLarge++;
      return null;
    }

    const view = this.openView();
    const quality = options.quality ?? player.quality;
    let grid = stageSamples(quality);
    while (grid > 1 && side * grid > backend.textureLimit) {
      grid /= 2;
    }

    view.resize(width, height, grid);
    view.quality = quality;
    view.background = background;
    view.transparent = options.transparent ?? false;
    view.highlight = player.focusHighlight();
    view.setViewport(originX, originY, player.width, player.height);
    view.scale = scale;
    view.screenScale = scale;
    const unsupported = backend.unsupported;
    const texts = view.undrawnTexts;
    this.busy = true;
    view.render(player.stage);
    this.rendered = true;
    const missingDeviceText = view.undrawnTexts !== texts;
    if (backend.unsupported !== unsupported || missingDeviceText) {
      this.undrawn++;
    }

    const pixels = backend.takeFrame(!view.transparent);
    return pixels && new CpuFrame(width, height, view.transparent, missingDeviceText, pixels);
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
    const view = this.openView();
    const texts = view.undrawnTexts;
    this.busy = true;
    const pixels = view.snapshot(o, m, width, height, samples);
    if (backend.unsupported !== unsupported || view.undrawnTexts !== texts) {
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
    const output = new BitmapOutput(store, x, y);
    if (
      !output.fits(width, height) ||
      Math.max(width, height) > backend.textureLimit ||
      width * height > 1024 * 1024
    ) {
      return false;
    }
    const unsupported = backend.unsupported;
    const view = this.openView();
    const texts = view.undrawnTexts;
    this.busy = true;
    // Threaded draws composite a snapshot. Lend up to 4 MiB until
    // composition ends, even if the destination asks for another draw.
    output.scratch = this.scratch;
    this.scratch = EMPTY;

    // As with snapshot, a refused or unsupported draw is transparent.
    // Count it once, without asking drawObject to retry the same plan.
    view.drawOver(backend, o, m, width, height, samples, output);
    if (this.view === view) {
      this.scratch = output.scratch;
    }

    if (backend.unsupported !== unsupported || view.undrawnTexts !== texts) {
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
    // A stage render already ended its registries' frame.
    if (!this.rendered) {
      this.view?.endFrame();
    }

    this.rendered = false;
    if (!this.backend.held) {
      this.scratch = EMPTY;
      this.idleFrames = 0;
      this.busy = false;
      return;
    }

    this.idleFrames = this.busy ? 0 : this.idleFrames + 1;
    this.busy = false;
    if (this.idleFrames > IDLE_FRAMES) {
      this.backend.release();
      this.scratch = EMPTY;
      this.idleFrames = 0;
    }
  }

  /**
   * Release the view with its registries, including every texture's pixels.
   * As for the kernel, a later draw starts fresh on the caller's thread.
   */
  destroy(): void {
    const view = this.view;
    this.view = null;
    this.scratch = EMPTY;
    this.rendered = false;
    view?.destroy();
  }
}

/**
 * A CPU drawer for stage frames and BitmapData, for a host to set
 * as `scripting.drawer` and `player.avm1.drawer`.
 */
export function cpuDrawer(options: CpuDrawerOptions = {}): CpuDrawer {
  return new CpuDrawer(options);
}
