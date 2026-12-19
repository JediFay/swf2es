// A player shown in its element: the renderer and its canvas, sized to
// the element and the device's pixels, the pointer, the keys and the
// focus, and the loop that plays and draws, all of which destroy lets go.

import {
  bindActivation,
  bindKeyboard,
  bindTextInput,
  type Player,
  type Scripting,
  type TextInput,
} from "@swf2es/player";
import type { RenderView } from "@swf2es/player/scene";
import { configuration } from "./config.js";
import {
  type Placement,
  place,
  type ScaleMode,
  sourceViewport,
  type Viewport,
  viewport,
} from "./layout.js";
import type { Stage3DSession } from "./stage3d.js";

// A display timestamp may fall just short of the half-frame boundary.
// Allow for rounding in presentation only, never in the movie's clock.
const PRESENTATION_SLOP = 0.5;

/** How the element shows its player, read again as the page changes them. */
export interface Look {
  scale: ScaleMode;
  salign: string | null;
  /** "transparent" leaves the stage's background out, so the page shows through. */
  wmode: string;
  /** The background the page gives, 0xRRGGBB, in place of the SWF's. */
  bgcolor: number | null;
}

/**
 * What the player did in one call of its loop, as a frame listener hears it
 * (`Swf2esPlayerElement.frameListener`): a call each animation frame, or
 * from the timer that plays a hidden page's frames.
 */
export interface FrameStats {
  /** The call's time, by performance.now()'s clock: the animation frame's, or the timer's. */
  time: number;
  /** The SWF's frames it played: none where the display's frame fell between two of the SWF's. */
  frames: number;
  /** The SWF's frame rate as it played them, which a script may change. */
  frameRate: number;
  /** The ms the frames took: their scripts, events, timeline and sound, the SWF's own work. */
  play: number;
  /**
   * The ms the rest of the call took on the CPU where it drew: drawing the stage, the GPU's own
   * work aside, and the little before it (the text input's focus kept, the samples chosen anew
   * for a changed quality); 0 where it did not draw.
   */
  draw: number;
  /** Whether it drew the stage: a coarse clock may time a short drawing as 0 ms. */
  drew: boolean;
  /** Whether it was an animation frame, which draws, rather than the timer, which never does. */
  shown: boolean;
  /** An extra presentation of a move that began on the previous movie tick. */
  extraFrame?: boolean;
}

/** Hears what the player did in each call of its loop, given the same object each time. */
export type FrameListener = (stats: FrameStats) => void;

export class Playback {
  /**
   * Told after every call of the loop, while set: one listener, which
   * another replaces; unset, the loop measures nothing for it. Its time is
   * not the player's: the frames' pacing counts only the frames' own.
   */
  onFrame: FrameListener | null = null;
  /** Told when the stage moved onto a new canvas and context (overlay), for what watches `gl`. */
  onContext: (() => void) | null = null;
  /** What onFrame hears, filled anew for each call. */
  private readonly stats: FrameStats = {
    time: 0,
    frames: 0,
    frameRate: 0,
    play: 0,
    draw: 0,
    drew: false,
    shown: false,
  };
  private frame = 0;
  private last: number | null = null;
  /**
   * The ms the last call to advance took, by which the player tells frames
   * that overran. Drawing is left out: it costs the same however many frames
   * a call plays, and counted with one it would keep the player at one a call.
   */
  private busy = 0;
  private drawn = -1;
  /** Something the host changed, a size or a look, which the next frame draws though the player has not. */
  private dirty = true;
  /** Time to present the exact positions, even if the movie has stopped moving. */
  private smoothing: { finishAt: number } | null = null;
  private dpr = 0;
  private readonly resize: ResizeObserver;
  private readonly unbind: (() => void)[] = [];
  /** The hidden textarea that takes an IME's text, focused while an input field has focus. */
  private readonly textInput: TextInput;
  private destroyed = false;
  /** The stage's quality it last drew by. */
  private quality = "";
  /** The last animation frame's time. */
  private frameTime: number | null = null;
  /**
   * performance.now() as the last animation frame that came in time ended, by which the timer
   * tells that they stopped: a minimized window's come a second apart, which is not in time.
   */
  private framed = Number.NEGATIVE_INFINITY;
  /** The timer that plays on while no animation frame comes. */
  private pump: ReturnType<typeof setTimeout> | undefined;
  /** The pointer's binding to the canvas, made again with it (overlay). */
  private unbindPointer: () => void;
  /** Whether the browser refused the overlay's canvas: the stage draws on opaque, as before. */
  private overlayRefused = false;

  private constructor(
    private readonly box: HTMLElement,
    private readonly player: Player,
    private readonly scripting: Scripting | null,
    private readonly view: RenderView,
    private readonly look: () => Look,
    private readonly report: (error: unknown) => void,
    private readonly stage3D: Stage3DSession | null,
  ) {
    const canvas = view.canvas;
    canvas.style.position = "absolute";
    canvas.style.display = "block";
    box.append(canvas);
    if (scripting) {
      scripting.drawer = view;
      scripting.onStageLayout = this.stageLayout;
    }

    // An AVM1 movie's BitmapData draws display objects by it too.
    if (player.avm1) {
      player.avm1.drawer = view;
    }

    this.unbindPointer = this.view.bindPointer(player);
    this.unbind.push(() => this.unbindPointer());
    // The element's keys alone, as a plug-in had them only while focused.
    const host = (box.getRootNode() as ShadowRoot).host ?? box;
    this.unbind.push(bindKeyboard(player, host));
    this.textInput = bindTextInput(player, host as HTMLElement, box);
    this.unbind.push(() => this.textInput.destroy());
    // Its keys' releases are lost when the window or the element loses focus: the player lets them go.
    this.unbind.push(bindActivation(player, window, host as HTMLElement));
    // Shown again, the stage is drawn anew rather than trusted to the canvas a hidden page kept.
    document.addEventListener("visibilitychange", this.shown);
    this.unbind.push(() => document.removeEventListener("visibilitychange", this.shown));
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(box);
    this.layout();
  }

  /**
   * A renderer for `player` in `box` (docs/renderer.md), which takes WebGL 2.
   * The canvas is not multisampled: the stage is drawn into buffers that
   * are, but at low quality, which Flash draws aliased. It keeps alpha for a
   * transparent wmode; Stage3D's layers below get a canvas that keeps it
   * once the SWF's first context is made (overlay), so that a SWF that
   * never asks for one draws on an opaque canvas, as with Stage3D off.
   */
  static async create(
    box: HTMLElement,
    player: Player,
    scripting: Scripting | null,
    look: () => Look,
    report: (error: unknown) => void,
    stage3D: Stage3DSession | null = null,
  ): Promise<Playback> {
    // The view makes its own tessellator, and throws where the page cannot run the render module.
    const { RenderView } = await import("@swf2es/player/scene");
    const view = new RenderView({
      width: player.width,
      height: player.height,
      resolution: 1,
      background: player.background,
      transparent: look().wmode === "transparent",
      bitmapResolution: configuration().bitmapResolution,
      drawer: configuration().drawer,
    });

    if (view.drawerReady) {
      await view.drawerReady;
    }

    return new Playback(box, player, scripting, view, look, report, stage3D);
  }

  /** The renderer's WebGL context, null once destroyed. */
  get gl(): WebGL2RenderingContext | null {
    if (this.destroyed) {
      return null;
    }

    return this.view.gl;
  }

  /** Play and draw on every animation frame, from now; play on by a timer while none comes. */
  run(): void {
    if (!this.destroyed && !this.frame) {
      this.frame = requestAnimationFrame(this.tick);
      this.pump = setTimeout(this.idle, STALL_MS);
    }
  }

  /** Something the host shows differently: draw again on the next frame. */
  changed(): void {
    this.dirty = true;
    this.layout();
  }

  /** A host layer changed composition without changing stage placement. */
  invalidate(): void {
    this.dirty = true;
  }

  private readonly shown = () => {
    if (document.visibilityState === "visible") {
      this.dirty = true;
    }
  };

  private readonly tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const steady = this.frameTime !== null && now - this.frameTime < STALL_MS;
    this.frameTime = now;
    this.step(now, true);
    if (steady) {
      this.framed = performance.now();
    }
  };

  /**
   * A hidden page gets no animation frames: a minimized window's, or on Windows one another
   * window covers, Electron's included, and an Electron window that is never throttled gets
   * one a second while minimized. Played only by them, the player stopped dead: no timer
   * fired, nothing went out, and what its sockets received piled up, all of it handled, and
   * answered, in the first frame once shown, a burst a server may take for a flood, after a
   * silence it may take for a lost client. Flash kept a hidden SWF playing; here a timer plays
   * the frames while they do not come in time, at the SWF's rate as far as the page's timers
   * may run (a browser slows a hidden page's to one a second), and draws nothing.
   */
  private readonly idle = () => {
    const now = performance.now();
    const stalled = now - this.framed >= STALL_MS;
    // Set before the step, as tick asks for its next frame first: a destroy inside clears it.
    this.pump = setTimeout(this.idle, stalled ? 1000 / (this.player.frameRate || 24) : STALL_MS);
    if (stalled) {
      this.step(now, false);
    }
  };

  private step(at: number, show: boolean): void {
    // The timer reads performance.now() as it runs; an animation frame's time is when the frame
    // began, which may be before a timer's call just ahead of it. Its time so goes no further back
    // than the last call's, and the player is never handed time going backwards.
    const now = this.last === null ? at : Math.max(at, this.last);
    const dt = this.last === null ? 0 : now - this.last;
    this.last = now;
    // Moved to a display of another density, or zoomed: drawn anew for its pixels.
    if (devicePixelRatio !== this.dpr) {
      this.layout();
    }

    const start = performance.now();
    let played = 0;
    try {
      played = this.player.advance(dt, this.busy);
    } catch (error) {
      this.report(error);
    }

    this.busy = performance.now() - start;

    // A frame listener may have unloaded the element or stopped its
    // Player directly. In the latter case the view is still running.
    if (this.destroyed || this.player.destroyed) {
      this.destroy();
      return;
    }

    // The frame's clicks, Tabs and scripts may have moved the SWF's focus into or out of a field.
    this.textInput.sync();

    if (this.player.quality !== this.quality) {
      this.requality();
    }

    const enabled =
      configuration().interpolate === true &&
      show &&
      this.player.frameRate > 0 &&
      this.player.frameRate <= 30 &&
      !this.stage3D?.active &&
      document.visibilityState === "visible";
    if (enabled !== !!this.smoothing) {
      this.smoothing = enabled ? { finishAt: Infinity } : null;
      this.dirty = true;
    }

    let drew = false;
    this.stats.extraFrame = false;
    const smooth = this.smoothing;
    if (
      show &&
      (this.player.changes !== this.drawn ||
        this.dirty ||
        (smooth && now + PRESENTATION_SLOP >= smooth.finishAt))
    ) {
      // Reported as a frame's error is: a bitmap whose pixels cannot be made again for want of
      // memory throws from the draw that uploads it.
      try {
        if (smooth) {
          this.drawMotion(smooth, now, dt, played);
        } else {
          this.draw();
        }
      } catch (error) {
        this.report(error);
      }

      drew = true;
    }

    // A frame played and not drawn still settles what a draw would for its scripts.
    if (!drew && played > 0) {
      this.player.undrawn();
    }

    // A frame's script may have destroyed the player: there is nothing left to tell of.
    if (this.onFrame && !this.destroyed) {
      this.told(this.onFrame, now, played, start, drew, show);
    }
  }

  /** Tell `listener` of the call that began at `start`, its frames' part `this.busy`. */
  private told(
    listener: FrameListener,
    now: number,
    frames: number,
    start: number,
    drew: boolean,
    shown: boolean,
  ): void {
    const end = performance.now();
    const stats = this.stats;
    stats.time = now;
    stats.frames = frames;
    stats.frameRate = this.player.frameRate;
    stats.play = this.busy;
    stats.draw = drew ? end - start - this.busy : 0;
    stats.drew = drew;
    stats.shown = shown;
    // A listener that throws is the page's error, not the loop's: the loop goes on.
    try {
      listener(stats);
    } catch (error) {
      reportError(error);
    }
  }

  /**
   * Drawn by the stage's quality as a script or the page changes it:
   * Flash's low draws edges aliased and smooths no bitmap; medium, high and
   * best anti-alias the edges, as the GPU's multisampling does.
   */
  private requality(): void {
    this.quality = this.player.quality;
    this.resample();
    this.dirty = true;
  }

  /**
   * The samples the stage and the filter layers take, by the quality and the
   * canvas's pixels: 4 at medium, 8 at high and 16 at best. Flash covers an
   * edge with 16 at high, but 8 look alike but on the longest, shallowest
   * edges, and cost half the memory; best takes Flash's 16. Every
   * sample costs its pixels' 4 bytes of colour and 4 of depth and stencil, so
   * a large canvas takes fewer: at most what fits STAGE_BYTES, and 4 at least,
   * as before samples could be chosen. Those are a stage pixel's: a canvas
   * finer than the stage, as at a device pixel ratio of 2 or 3, takes fewer
   * for each of its pixels (denseSamples). Only as fine as the screen makes
   * it, though: a stage zoomed into a large window on a screen of ratio 1
   * shows each canvas pixel at its full size, where 4 levels of coverage
   * show as rough edges.
   */
  private resample(): void {
    const canvas = this.view.canvas;
    const quality = this.player.quality;
    this.view.quality = quality;
    this.view.samples = stageSamples(
      quality,
      canvas.width * canvas.height,
      this.view.canvasResolution,
      devicePixelRatio || 1,
    );
  }

  private drawMotion(smooth: { finishAt: number }, now: number, dt: number, played: number): void {
    const pending = smooth.finishAt !== Infinity;
    const half = 500 / this.player.frameRate;
    // Use the movie's time grid so the rounding to display frames doesn't
    // accumulate. A late tick or a batch of ticks goes straight to the end.
    const halfway =
      !this.dirty &&
      !pending &&
      played === 1 &&
      dt > 0 &&
      dt <= half + PRESENTATION_SLOP &&
      this.busy < half &&
      this.player.frameElapsed < half - PRESENTATION_SLOP;
    smooth.finishAt = Infinity;
    if (this.draw(halfway ? "midpoint" : "sample")) {
      smooth.finishAt = now + half - this.player.frameElapsed;
    }

    this.stats.extraFrame = pending && played === 0;
  }

  private draw(positions?: "sample" | "midpoint"): boolean {
    const look = this.look();
    // A script may set Stage.color, which moves `changes`: read it as it draws.
    const color = look.bgcolor ?? this.player.background;
    const transparent = look.wmode === "transparent";
    let overlay = this.stage3D?.active ?? false;
    if (overlay && !this.view.canvasAlpha && !this.overlayRefused) {
      this.overlay();
    }

    // Without a canvas that keeps alpha, the stage is drawn opaque over Stage3D's layer.
    overlay &&= this.view.canvasAlpha;

    // A transparent clear must contain no RGB for the browser's premultiplied
    // compositor; the stage color belongs below the opaque Stage3D viewports.
    const background = overlay ? 0 : color;
    const clear = transparent || overlay;
    // What showAll leaves around the stage is the stage's colour, as in Flash.
    this.box.style.background = transparent ? "" : `#${color.toString(16).padStart(6, "0")}`;
    const forced = this.dirty;
    this.drawn = this.player.changes;
    this.dirty = false;
    this.view.background = background;
    this.view.transparent = clear;
    this.view.highlight = this.player.focusHighlight();
    // A frame played that changed nothing drawn is left as it shows: no frame for the browser to
    // composite, as Flash repaints nothing of a still stage. What the host changed draws anew.
    if (forced || !this.view.unchanged(this.player.stage)) {
      if (positions) {
        return this.view.renderPositions(this.player.stage, positions);
      }

      this.view.render(this.player.stage);
    }

    return false;
  }

  /**
   * The SWF's first Stage3D context was made: the stage moves onto a canvas
   * that keeps alpha, above the context's layer, as a context's attributes
   * are fixed. Called as a frame draws, so that the new canvas takes the old
   * one's place with this frame drawn on it, in one task: the browser
   * composites neither the old canvas, whose context is lost, nor a blank one.
   */
  private overlay(): void {
    const old = this.view.canvas;
    let canvas: HTMLCanvasElement;
    try {
      canvas = this.view.reopenCanvas(true);
    } catch (error) {
      // No new context: the view and its canvas are as they were, the pointer still bound to it.
      this.overlayRefused = true;
      this.report(error);
      return;
    }

    this.unbindPointer();
    canvas.style.cssText = old.style.cssText;
    canvas.style.zIndex = "1";
    old.replaceWith(canvas);
    this.unbindPointer = this.view.bindPointer(this.player);
    this.onContext?.();
  }

  /**
   * The SWF set its stage's scaleMode or align, or began: placed again, and
   * the page told by a stagelayout event, once the script that set it
   * returns, so that no listener runs inside it.
   */
  private readonly stageLayout = () => {
    this.layout();
    const scripting = this.scripting;
    if (!scripting) {
      return;
    }

    queueMicrotask(() => {
      if (this.destroyed) {
        return;
      }

      const detail = { scaleMode: scripting.stageScaleMode, align: scripting.stageAlign };
      this.box.dispatchEvent(
        new CustomEvent("stagelayout", { bubbles: true, composed: true, detail }),
      );
    });
  };

  /** The canvas placed in the box by the look, and drawn at the device's pixels. */
  private layout(): void {
    if (this.destroyed) {
      return;
    }

    const look = this.look();
    const scripting = this.scripting;
    scripting?.setStageDefaults(look.scale, look.salign ?? "");
    const mode = scripting?.stageScaleMode ?? look.scale;
    const align = scripting?.stageAlign ?? look.salign;
    // In full screen with a fullScreenSourceRect, that part of the stage alone is shown.
    const rect = scripting?.fullScreen.rect ?? null;
    // Live noScale makes the stage the box's size, or the source rect's; every other mode keeps the SWF's.
    const noScale = !!scripting && mode === "noScale";
    const stageWidth = noScale ? (rect?.width ?? this.box.clientWidth) : this.player.width;
    const stageHeight = noScale ? (rect?.height ?? this.box.clientHeight) : this.player.height;
    this.dpr = devicePixelRatio || 1;
    const placed = place(
      this.player.width || 1,
      this.player.height || 1,
      this.box.clientWidth,
      this.box.clientHeight,
      mode,
      align,
      this.dpr,
    );
    const view = rect
      ? sourceViewport(rect, this.box.clientWidth, this.box.clientHeight, this.dpr)
      : viewport(
          this.player.width || 1,
          this.player.height || 1,
          this.box.clientWidth,
          this.box.clientHeight,
          mode,
          placed,
          this.player.originX,
          this.player.originY,
        );
    const canvas = this.view.canvas;
    canvas.style.left = `${view.css.x}px`;
    canvas.style.top = `${view.css.y}px`;
    canvas.style.width = `${view.css.width}px`;
    canvas.style.height = `${view.css.height}px`;
    const screenWidth = Math.max(1, view.width);
    const screenHeight = Math.max(1, view.height);
    // Compared in the canvas's pixels, which resize rounds the screen to: a fractional
    // screen would otherwise never compare equal and resize on every layout.
    if (
      view.resolution !== this.view.canvasResolution ||
      canvas.width !== Math.round(screenWidth * view.resolution) ||
      canvas.height !== Math.round(screenHeight * view.resolution)
    ) {
      this.view.resize(screenWidth, screenHeight, view.resolution);
      this.resample();
    }

    // AVM1's _xmouse is measured in the screen's pixels, as Flash Player measures it.
    if (this.player.avm1) {
      this.player.avm1.pixelRatio = placed.resolution;
    }

    // Flash takes the pointer in the margins too, at stage coordinates past its edges.
    if (this.scripting) {
      this.scripting.stageViewportX = view.x;
      this.scripting.stageViewportY = view.y;
      this.scripting.stageViewportWidth = screenWidth;
      this.scripting.stageViewportHeight = screenHeight;
    }

    this.view.setViewport(view.x, view.y, screenWidth, screenHeight);
    // The browser's zoom is in the ratio too, which Flash kept apart as browserZoomFactor: a
    // back buffer configured for best resolution follows both.
    scripting?.setContentsScaleFactor(this.dpr);
    this.stage3D?.layout(
      rect ? stageAround(rect, view, this.player.width, this.player.height) : placed,
      this.player.width,
      this.player.height,
    );
    this.dirty = true;
    // Dispatch only after placement is current: a resize listener may set
    // another layout or reconfigure its Stage3D back buffer synchronously.
    scripting?.resizeStage(stageWidth, stageHeight);
  }

  /** Stop the loop and let go of the renderer, its GL context, the canvas and the input. */
  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.pump);
    this.resize.disconnect();
    for (const unbind of this.unbind.splice(0)) {
      unbind();
    }

    if (this.scripting?.drawer === this.view) {
      this.scripting.drawer = null;
    }
    if (this.scripting?.onStageLayout === this.stageLayout) {
      this.scripting.onStageLayout = null;
    }

    if (this.player.avm1?.drawer === this.view) {
      this.player.avm1.drawer = null;
    }

    this.view.destroy();
    this.view.canvas.remove();
  }
}

/** Where the whole stage lies in the box when `view` shows `rect` of it: Stage3D's layers are placed by the stage. */
function stageAround(
  rect: { x: number; y: number; width: number },
  view: Viewport,
  stageWidth: number,
  stageHeight: number,
): Placement {
  const scale = view.css.width / rect.width;
  return {
    x: view.css.x - rect.x * scale,
    y: view.css.y - rect.y * scale,
    width: stageWidth * scale,
    height: stageHeight * scale,
    resolution: view.resolution,
  };
}

/**
 * How long without an animation frame, in ms, before the timer plays one: well past a frame
 * at any display's rate or a slow one's draw, so that it never plays between frames that come.
 */
const STALL_MS = 250;

/** The most a canvas's multisampled buffers may take, colour and depth-stencil together. */
const STAGE_BYTES = 256 * 1024 * 1024;

/**
 * The samples a canvas of `pixels` takes at `quality`, at `resolution` of its
 * pixels to a stage pixel on a screen of `ratio` device pixels to a CSS pixel.
 */
export function stageSamples(
  quality: string,
  pixels: number,
  resolution: number,
  ratio: number,
): number {
  const samples = quality === "MEDIUM" ? 4 : quality === "HIGH" ? 8 : 16;
  // Fewer where a stage pixel spans several of the screen's, not where it is only zoomed.
  return denseSamples(Math.min(samples, fittingSamples(pixels)), Math.min(resolution, ratio));
}

/**
 * The samples a pixel of the canvas takes for `samples` a stage pixel, at
 * `resolution` of the canvas's pixels to a stage pixel, at most the
 * screen's pixels to a CSS pixel: where a stage pixel
 * spans several, as many as cover it with as many samples as at one, a
 * power of two, 4 at least and `samples` at most. At three device pixels a
 * stage pixel, 4 samples each are 36 a stage pixel, more than best's 16 at
 * one; 8 would double the multisampled canvas's memory traffic for edges a
 * third of a stage pixel wide.
 */
export function denseSamples(samples: number, resolution: number): number {
  const wanted = samples / Math.max(1, resolution * resolution);
  let dense = 4;
  while (dense < wanted) {
    dense *= 2;
  }

  return Math.min(samples, dense);
}

/** The most samples, a power of two and 4 at least, whose buffers for `pixels` fit STAGE_BYTES. */
export function fittingSamples(pixels: number): number {
  let samples = 16;
  while (samples > 4 && pixels * samples * 8 > STAGE_BYTES) {
    samples /= 2;
  }

  return samples;
}
