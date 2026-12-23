// The performance meter the element shows over its player, off until the
// viewer turns it on (the context menu's "Show stats", or the page,
// through `performanceMeter`): twice a second, the SWF's frames played a
// second against its frame rate, those of them shown (a call of the loop
// may play several and show only its last), the player's ms in a frame
// (its scripts and its drawing, as the frame listener tells them), the
// draws of a frame the player drew and the WebGL calls that made them, the
// readbacks since it showed (each waits for the GPU's queue, a stall on
// some systems; bitmaps read back together are one), the JS heap where the browser tells it
// (Chromium's performance.memory), and the WebAssembly memories behind the
// player. Off, it costs nothing: it is
// not even made until first shown, and once hidden it hears no frames,
// keeps no timer and leaves the context its own functions.
import type { FrameStats } from "./playback.js";

interface MemoryInfo {
  usedJSHeapSize: number;
}

type GL = WebGLRenderingContext | WebGL2RenderingContext;

/**
 * Its look, which a page may give its own through custom properties on the
 * element (font, color, background, border, muted, the labels' colour, and
 * opacity, the background's, 0.7 by default, which multiplies a background's
 * own alpha), as the demo site gives its
 * theme's; by default the browser's light or dark colours, as the context
 * menu's. The background lets the SWF show through; a halo of it around
 * each figure keeps the figures readable over white text or busy content.
 * No backdrop blur: blurring a canvas that changes every frame costs the
 * GPU every frame.
 */
export const METER_STYLE =
  " .meter { --swf2es-meter-fill: var(--swf2es-meter-background, Canvas);" +
  " position: absolute; top: 6px; left: 6px; z-index: 3; display: grid;" +
  " grid-template-columns: max-content max-content; gap: 0 8px; box-sizing: border-box;" +
  " max-width: calc(100% - 12px); max-height: calc(100% - 12px); overflow: hidden;" +
  " margin: 0; padding: 3px 7px;" +
  " font: var(--swf2es-meter-font, 11px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);" +
  " font-variant-numeric: tabular-nums; color-scheme: light dark;" +
  " color: var(--swf2es-meter-color, CanvasText);" +
  " background: color-mix(in srgb, var(--swf2es-meter-fill)" +
  " clamp(0%, calc(var(--swf2es-meter-opacity, 0.7) * 100%), 100%), transparent);" +
  " border: 1px solid color-mix(in srgb, var(--swf2es-meter-border, GrayText) 50%, transparent);" +
  " border-radius: 4px;" +
  " text-shadow: 1px 0 0 var(--swf2es-meter-fill), -1px 0 0 var(--swf2es-meter-fill)," +
  " 0 1px 0 var(--swf2es-meter-fill), 0 -1px 0 var(--swf2es-meter-fill)," +
  " 0 0 2px var(--swf2es-meter-fill);" +
  " pointer-events: none; user-select: none }" +
  " .meter[data-corner$=right] { left: auto; right: 6px }" +
  " .meter[data-corner^=bottom] { top: auto; bottom: 6px }" +
  " .meter[hidden], .meter > div[hidden] { display: none }" +
  " .meter > div { display: contents }" +
  " .meter dt { color: var(--swf2es-meter-muted, color-mix(in srgb, CanvasText 70%, Canvas)) }" +
  " .meter dd { margin: 0; text-align: right }" +
  // High contrast drops text-shadow, the halo the figures need over a box the SWF shows through.
  " @media (forced-colors: active) { .meter { --swf2es-meter-opacity: 1 } }";

/** Each figure's name, in the dd's `data-figure`, and its label. */
const FIGURES = [
  ["fps", "fps"],
  ["shown", "shown"],
  ["frame", "frame"],
  ["sub-draws", "sub-draws"],
  ["gl-calls", "GL calls"],
  ["readbacks", "readbacks"],
  ["heap", "JS heap"],
  ["codegen", "codegen"],
  ["native", "native"],
] as const;

/**
 * The draw functions counted, each with where its count of draws is: -1 for
 * one, else the index of its last argument, a multi-draw's drawcount.
 */
const DRAWS: [string, number][] = [
  ["drawArrays", -1],
  ["drawElements", -1],
  ["drawArraysInstanced", -1],
  ["drawElementsInstanced", -1],
];
const MULTI_DRAWS: [string, number][] = [
  ["multiDrawArraysWEBGL", 5],
  ["multiDrawElementsWEBGL", 6],
  ["multiDrawArraysInstancedWEBGL", 7],
  ["multiDrawElementsInstancedWEBGL", 8],
];

/** The calls of the loop kept: a second's at 500 a second, more than any display's rate. */
const KEPT = 512;
/** The span the figures cover, and how often they are shown, in ms. */
const SPAN = 1000;
const EVERY = 500;
const MB = 1024 * 1024;
/** Where the viewer's choice is kept for every element of the origin, "1" for on. */
const STORED = "swf2es.performanceMeter";
/** Where the viewer's choice of corner is kept, likewise. */
const STORED_CORNER = "swf2es.performanceMeterCorner";

/** The element's corners the meter may sit in, in the order the context menu moves it through. */
export const METER_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type MeterCorner = (typeof METER_CORNERS)[number];

export function isMeterCorner(value: unknown): value is MeterCorner {
  return METER_CORNERS.includes(value as MeterCorner);
}

/** The corner after `corner`, the first after the last. */
export function nextCorner(corner: MeterCorner): MeterCorner {
  return METER_CORNERS[(METER_CORNERS.indexOf(corner) + 1) % METER_CORNERS.length];
}

/** The viewer's corner as last kept: top-left where none is, or storage is refused. */
export function storedCorner(): MeterCorner {
  try {
    const corner = localStorage.getItem(STORED_CORNER);
    return isMeterCorner(corner) ? corner : "top-left";
  } catch {
    return "top-left";
  }
}

export function storeCorner(corner: MeterCorner): void {
  try {
    if (corner === "top-left") {
      localStorage.removeItem(STORED_CORNER);
    } else {
      localStorage.setItem(STORED_CORNER, corner);
    }
  } catch {
    // Kept for this page alone.
  }
}

/** The viewer's choice as last kept: off where none is, or storage is refused. */
export function storedMeter(): boolean {
  try {
    return localStorage.getItem(STORED) === "1";
  } catch {
    return false;
  }
}

export function storeMeter(on: boolean): void {
  try {
    if (on) {
      localStorage.setItem(STORED, "1");
    } else {
      localStorage.removeItem(STORED);
    }
  } catch {
    // Kept for this page alone.
  }
}

/**
 * The draw calls made on a context, counted by wrapping its draw functions
 * only while the meter shows: off, and before a context is given, the
 * context has its own functions back, its canvas none of the counter's
 * listeners, and the count costs nothing. A multi-draw is one call and the
 * draws it makes, as the GPU sees them. The renderer counts neither itself.
 * Its reads are counted and timed the same way: the time is the wait for the
 * GPU to finish what was queued before the read. Several textures read
 * together, into a buffer and from there at once, are one read.
 */
class DrawCounter {
  draws = 0;
  calls = 0;
  reads = 0;
  readMs = 0;
  readWorst = 0;
  private gl: GL | null = null;
  private shown = false;
  private readonly restores: (() => void)[] = [];

  /** Count `gl`'s draws, while shown; null for none. */
  attach(gl: GL | null): void {
    if (gl === this.gl) {
      return;
    }

    this.listen(false);
    this.unwrap();
    this.gl = gl;
    if (this.shown) {
      this.listen(true);
      this.wrap();
    }
  }

  show(shown: boolean): void {
    if (shown === this.shown) {
      return;
    }

    this.shown = shown;
    this.listen(shown);
    if (shown) {
      this.wrap();
    } else {
      this.unwrap();
    }
  }

  /** Hear the context lost and given back, or no longer. */
  private listen(on: boolean): void {
    const canvas = this.gl?.canvas;
    if (!canvas) {
      return;
    }

    if (on) {
      canvas.addEventListener("webglcontextlost", this.lost);
      canvas.addEventListener("webglcontextrestored", this.restored);
    } else {
      canvas.removeEventListener("webglcontextlost", this.lost);
      canvas.removeEventListener("webglcontextrestored", this.restored);
    }
  }

  private readonly lost = () => this.unwrap();
  // The renderer's own listener, added before this one, has fetched the extensions anew.
  private readonly restored = () => this.wrap();

  private wrap(): void {
    const gl = this.gl;
    this.unwrap();
    if (!gl || !this.shown || gl.isContextLost()) {
      return;
    }

    for (const [name, drawcount] of DRAWS) {
      this.patch(gl, name, drawcount);
    }

    this.patchRead(gl, "readPixels");
    this.patchRead(gl, "getBufferSubData");

    const multi = gl.getExtension("WEBGL_multi_draw");
    if (multi) {
      for (const [name, drawcount] of MULTI_DRAWS) {
        this.patch(multi, name, drawcount);
      }
    }
  }

  /**
   * Wrap `gl[name]` to count and time each call that waits for the GPU: a
   * read into an array, and of a buffer read into before. One into a
   * buffer waits for nothing. Called with the arguments it was given and no
   * more, as WebGL 2 tells readPixels' forms apart by their number.
   */
  private patchRead(gl: GL, name: "readPixels" | "getBufferSubData"): void {
    const functions = gl as unknown as Record<string, unknown>;
    const original = functions[name] as (...args: unknown[]) => unknown;
    if (typeof original !== "function") {
      return;
    }

    const own = Object.getOwnPropertyDescriptor(gl, name);
    functions[name] = (...args: unknown[]) => {
      if (name === "readPixels" && typeof args[6] === "number") {
        return original.apply(gl, args);
      }

      const start = performance.now();
      const result = original.apply(gl, args);
      const ms = performance.now() - start;
      this.reads++;
      this.readMs += ms;
      this.readWorst = Math.max(this.readWorst, ms);
      return result;
    };
    this.restores.push(() => {
      if (own) {
        Object.defineProperty(gl, name, own);
      } else {
        delete functions[name];
      }
    });
  }

  private unwrap(): void {
    for (const restore of this.restores.splice(0)) {
      restore();
    }
  }

  /**
   * Wrap `target[name]`, to be put back as it was, a property of its own or
   * its prototype's: with as many arguments as the widest multi-draw takes,
   * the rest undefined, which WebGL ignores, so that a draw allocates no
   * array of its arguments.
   */
  private patch(target: object, name: string, drawcount: number): void {
    const functions = target as Record<string, unknown>;
    const original = functions[name] as (...args: unknown[]) => unknown;
    if (typeof original !== "function") {
      return;
    }

    const own = Object.getOwnPropertyDescriptor(target, name);
    functions[name] = (
      a: unknown,
      b: unknown,
      c: unknown,
      d: unknown,
      e: unknown,
      f: unknown,
      g: unknown,
      h: unknown,
      i: unknown,
    ) => {
      this.calls++;
      this.draws +=
        drawcount === 5
          ? (f as number)
          : drawcount === 6
            ? (g as number)
            : drawcount === 7
              ? (h as number)
              : drawcount === 8
                ? (i as number)
                : 1;
      return original.call(target, a, b, c, d, e, f, g, h, i);
    };
    this.restores.push(() => {
      if (own) {
        Object.defineProperty(target, name, own);
      } else {
        delete functions[name];
      }
    });
  }
}

export class PerformanceMeter {
  private readonly root: HTMLDListElement;
  private readonly cells = new Map<string, HTMLElement>();
  private shown = false;
  /** Whether a player plays, whose frames the meter hears. */
  private playing = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly counter = new DrawCounter();
  /**
   * The loop's last KEPT calls, a ring: each one's time, frames played, whether it showed one of
   * them, and ms (-1 for no work).
   */
  private readonly times = new Float64Array(KEPT);
  private readonly frames = new Float64Array(KEPT);
  private readonly showed = new Uint8Array(KEPT);
  private readonly costs = new Float64Array(KEPT);
  private readonly sorted = new Float64Array(KEPT);
  private next = 0;
  private count = 0;
  /** When the calls counted began: shown, or a SWF started, whichever came last. */
  private since = 0;
  /** The SWF's frame rate as of the last call, 0 before one. */
  private rate = 0;
  /** The draws, and the calls that made them, of the frames that drew since the last showing. */
  private draws = 0;
  private calls = 0;
  private drawnFrames = 0;

  /** Shown in `parent`, the element's shadow root; `memory` is the element's wasmMemory. */
  constructor(
    parent: Node,
    private readonly memory: () => { codegen: number; native: number },
  ) {
    this.root = document.createElement("dl");
    this.root.className = "meter";
    this.root.dataset.corner = "top-left";
    this.root.hidden = true;
    this.root.setAttribute("aria-label", "Performance");
    for (const [name, label] of FIGURES) {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.dataset.figure = name;
      dd.textContent = "–";
      row.append(dt, dd);
      this.root.append(row);
      this.cells.set(name, dd);
    }

    parent.appendChild(this.root);
  }

  /** Put the meter in `corner` of the element. */
  place(corner: MeterCorner): void {
    this.root.dataset.corner = corner;
  }

  /** Show the meter and measure, or hide it and stop. */
  show(on: boolean): void {
    if (on === this.shown) {
      return;
    }

    this.shown = on;
    this.root.hidden = !on;
    this.counter.show(on);
    if (on) {
      this.reset();
    }

    this.tick();
  }

  /** The player moved onto another context, `gl` (Stage3D's overlay): its draws counted on. */
  context(gl: GL | null): void {
    this.counter.attach(gl);
  }

  /** A player begun, drawing with `gl`, or none playing: what was counted before is let go. */
  attach(gl: GL | null, playing: boolean): void {
    this.counter.attach(gl);
    this.playing = playing;
    this.reset();
    this.tick();
  }

  /** The timer runs while the meter shows a player's figures; it shows them at once as it starts. */
  private tick(): void {
    const run = this.shown && this.playing;
    if (run && this.timer === undefined) {
      this.timer = setInterval(this.update, EVERY);
    } else if (!run && this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }

    if (this.shown) {
      this.update();
    }
  }

  private reset(): void {
    this.next = this.count = 0;
    this.since = performance.now();
    this.rate = 0;
    this.counter.draws = this.counter.calls = 0;
    this.counter.reads = this.counter.readMs = this.counter.readWorst = 0;
    this.draws = this.calls = this.drawnFrames = 0;
    this.text("sub-draws", "–");
    this.text("gl-calls", "–");
  }

  /** Each call of the player's loop, kept in the ring without allocating. */
  readonly heard = (stats: FrameStats): void => {
    const i = this.next;
    this.next = i + 1 === KEPT ? 0 : i + 1;
    if (this.count < KEPT) {
      this.count++;
    }

    this.times[i] = stats.time;
    this.frames[i] = stats.frames;
    // A call shows the last frame it played, whether it drew it or the stage was as it showed:
    // the others it played, a fast SWF's on a slower display, a lagging host's, a stream's catch-up,
    // were never seen. Count a second presentation of an interpolated move
    // too. A timer's call, a hidden page's, shows none.
    this.showed[i] = stats.shown && (stats.frames > 0 || stats.extraFrame) ? 1 : 0;
    this.costs[i] = stats.frames > 0 || stats.drew ? stats.play + stats.draw : -1;
    this.rate = stats.frameRate;
    // What the context was asked since the last call belongs to the frame this one drew.
    if (stats.drew && this.counter.calls > 0) {
      this.draws += this.counter.draws;
      this.calls += this.counter.calls;
      this.drawnFrames++;
    }

    this.counter.draws = this.counter.calls = 0;
  };

  private readonly update = () => {
    const now = performance.now();
    const from = Math.max(now - SPAN, this.since);
    let played = 0;
    let shown = 0;
    let working = 0;
    // From the newest back, to the span's start.
    for (let k = 0, i = this.next; k < this.count; k++) {
      i = i === 0 ? KEPT - 1 : i - 1;
      if (this.times[i] < from) {
        break;
      }

      played += this.frames[i];
      shown += this.showed[i];
      if (this.costs[i] >= 0) {
        this.insert(working++, this.costs[i]);
      }
    }

    const span = now - from;
    const playing = this.playing && this.rate > 0;
    const measured = playing && span >= EVERY / 2;
    this.text(
      "fps",
      measured ? `${((played * 1000) / span).toFixed(1)} / ${rateText(this.rate)}` : "–",
    );
    this.text("shown", measured ? `${((shown * 1000) / span).toFixed(1)} fps` : "–");
    this.text(
      "frame",
      playing && working > 0
        ? `${median(this.sorted, working).toFixed(1)} ms, max ${this.sorted[working - 1].toFixed(1)}`
        : "–",
    );
    // A still stage draws nothing: the last frame drawn stands.
    if (this.drawnFrames > 0) {
      this.text("sub-draws", String(Math.round(this.draws / this.drawnFrames)));
      this.text("gl-calls", String(Math.round(this.calls / this.drawnFrames)));
    }

    // Since shown: a read is rare, but each may stall a frame, and the worst is what one feels.
    const counter = this.counter;
    this.text(
      "readbacks",
      counter.reads === 0
        ? "none"
        : `${counter.reads}, ${counter.readMs.toFixed(0)} ms, max ${counter.readWorst.toFixed(1)}`,
    );

    const heap = (performance as { memory?: MemoryInfo }).memory;
    const heapRow = this.cells.get("heap")?.parentElement;
    if (heapRow) {
      heapRow.hidden = !heap;
    }

    if (heap) {
      this.text("heap", megabytes(heap.usedJSHeapSize));
    }

    const wasm = this.memory();
    this.text("codegen", wasm.codegen > 0 ? megabytes(wasm.codegen) : "–");
    this.text("native", megabytes(wasm.native));
    this.draws = this.calls = this.drawnFrames = 0;
  };

  private text(figure: string, text: string): void {
    const cell = this.cells.get(figure);
    if (cell && cell.textContent !== text) {
      cell.textContent = text;
    }
  }

  /** Put `cost` among the first `n` sorted, by insertion: a second's few hundred, twice a second. */
  private insert(n: number, cost: number): void {
    const sorted = this.sorted;
    let j = n;
    while (j > 0 && sorted[j - 1] > cost) {
      sorted[j] = sorted[j - 1];
      j--;
    }

    sorted[j] = cost;
  }
}

function median(sorted: Float64Array, n: number): number {
  const middle = n >> 1;
  return n % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** A frame rate as a SWF declares it, whole or to the hundredth: its 8.8 fixed point. */
function rateText(rate: number): string {
  return `${Number.isInteger(rate) ? rate : Number(rate.toFixed(2))} fps`;
}

function megabytes(bytes: number): string {
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
}
