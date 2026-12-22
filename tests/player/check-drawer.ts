// The test page's drawer of BitmapData's draws of display objects: the
// drawer a run draws with, wrapped to count its draws, so that run.ts can
// tell which cases draw (CHECK_CASES); and under ?drawer=check
// (docs/cpu-raster.md, section 5) each draw drawn by the CPU's drawer too,
// its pixels compared with the GPU's by the image tests' rule (compare.ts)
// and the GPU's kept, so that a case plays and draws as it does without the
// flag while every draw the CPU takes is held to the GPU's.
// Free of the DOM and of node, so that node's tests can drive it with
// drawers of their own (check-drawer.test.ts).
import type { Drawer } from "@swf2es/player";
import { compareImages } from "./compare.ts";

/**
 * How far a channel of a CPU draw may be from the GPU's, by section 5's
 * table: 0 for solid fills and lines, colour transforms, and bitmap fills
 * nearest and smoothed, which is all the CPU draws yet (smoothed ones were
 * given 1 to begin with, and measured at 0 on SwiftShader, whose sampler
 * the kernel follows). Later slices pick by what a draw uses (blend
 * layers, filters), as the table does.
 */
export const TOLERANCE = 0;

/**
 * How far a channel of a CPU draw within its filtered layers whose chains
 * ran (FILTER, HOLD) may be from the GPU's, how many of those channels may
 * be further, a share of the layers' pixels, and how far those may be
 * (section 5's table); the rest of the draw is held to TOLERANCE. Set from
 * what the cases measure on SwiftShader: a channel 3 apart at most, past
 * the 1 aimed at (filters-draw-quality's inner glows, bevels and gradient
 * filters: the GPU's float formulas against adl's integer steps, which the
 * CPU follows and comes closer to Flash by), and none past 3, within the 1
 * in 1,000 aimed at. tests/player/raster-filters.ts holds random chains to
 * bounds of their own.
 */
export const FILTERED_TOLERANCE = 3;
export const FILTERED_OUTLIERS = 1 / 1000;
export const FILTERED_FURTHEST = 8;

/** How many mismatches of a run keep both drawers' pixels, for a failure to show them. */
const KEPT = 3;

/** The most pixels a mismatch keeps of each drawer's draw: larger ones only say their size. */
export const KEPT_PIXELS = 512 * 512;

type SnapshotArgs = Parameters<Drawer["snapshot"]>;

/** What the CPU's drawer tells of what it left out, as CpuDrawer counts it. */
export interface CpuCounts extends Drawer {
  readonly unsupported: number;
  readonly refused: number;
  /** The pixels of the filtered layers whose chains it ran, of every draw. */
  readonly filteredPixels?: number;
  /** The last draw's filtered layers whose chains it ran, in its pixels: x, y, width, height each. */
  readonly filteredRects?: readonly number[];
  /** The bands of its draws its threads drew, besides the caller's. */
  readonly threadBands?: number;
  destroy(): void;
}

/** A draw the two drawers drew apart, its pixels as `Pixels`: words here, bytes past the page. */
export interface DrawMismatch<Pixels = Uint32Array> {
  /** Which draw of the run, from 1, compared or not. */
  draw: number;
  width: number;
  height: number;
  samples: number;
  /**
   * Channels further apart than their tolerance, TOLERANCE or within the
   * filtered layers FILTERED_TOLERANCE, and the furthest apart.
   */
  outliers: number;
  maxDifference: number;
  /** The pixels of its filtered layers, and the outliers they allow (FILTERED_OUTLIERS). */
  filteredPixels: number;
  allowed: number;
  /** Channels apart outside the filtered layers, or within them past FILTERED_FURTHEST, which none may be. */
  beyond: number;
  /**
   * Both drawers' pixels, premultiplied, for the first few mismatches of no
   * more than KEPT_PIXELS: ARGB words here.
   */
  gpu?: Pixels;
  cpu?: Pixels;
}

/** What a run's draws came to. */
export interface DrawChecks<Pixels = Uint32Array> {
  /** Draws asked of the drawer, a display object drawn into a bitmap each, compared or not. */
  draws: number;
  /** With ?drawer=auto, the view's choices and comparisons. */
  automatic?: NonNullable<import("@swf2es/player/scene").RenderView["drawerCounts"]>;
  /** Draws both drew and compared. */
  compared: number;
  /** Draws the CPU left something out of (CpuDrawer's `unsupported`), not compared. */
  unsupported: number;
  /** Draws the CPU refused as too large, or its kernel could not take, not compared. */
  refused: number;
  /** Under ?threads, the bands of the CPU's draws its threads drew, besides the page's. */
  threadBands?: number;
  /** FNV-1a of every pixel the CPU drew (page.ts), the same whatever the count of threads. */
  cpuDigest?: number;
  mismatches: DrawMismatch<Pixels>[];
  /** What the compared draws with filtered layers came to, mismatched or not. */
  filtered: FilteredChecks;
}

/** The compared draws with filtered layers: the measurement FILTERED_TOLERANCE is set from. */
export interface FilteredChecks {
  draws: number;
  /** Their filtered layers' pixels, and their channels past FILTERED_TOLERANCE. */
  pixels: number;
  outliers: number;
  /** The largest share of a draw's filtered pixels its outliers came to, and its furthest channel. */
  share: number;
  maxDifference: number;
}

/** A draw into a store the drawer refused, which the player asks a snapshot of next. */
interface Refused {
  o: SnapshotArgs[0];
  m: SnapshotArgs[1];
  width: number;
  height: number;
  samples: number;
  /** The drawer's snapshot of it, taken to compare, handed back for that snapshot. */
  pixels: Uint32Array | null;
}

/**
 * A drawer that draws with `drawer` and counts its draws; given `cpu`, the
 * CPU's drawer, it draws each draw with that too and compares, the
 * drawer's pixels given back: what `checks` reports. A draw into a store
 * (drawInto) is compared by both drawers' snapshots first, which is what
 * the drawer then composites; refused, the snapshot the player asks for
 * next is the same draw, counted and compared once, the snapshot already
 * taken handed back.
 */
export class CheckingDrawer implements Drawer {
  readonly checks: DrawChecks = {
    draws: 0,
    compared: 0,
    unsupported: 0,
    refused: 0,
    mismatches: [],
    filtered: { draws: 0, pixels: 0, outliers: 0, share: 0, maxDifference: 0 },
  };

  private readonly drawer: Drawer;
  private readonly cpu: CpuCounts | null;
  /** The last draw into a store, if the drawer refused it and no snapshot came since. */
  private pending: Refused | null = null;

  constructor(drawer: Drawer, cpu: CpuCounts | null = null) {
    this.drawer = drawer;
    this.cpu = cpu;
  }

  get displayDraws(): boolean {
    return this.drawer.displayDraws === true;
  }

  snapshot(...args: SnapshotArgs): Uint32Array {
    const pending = this.pending;
    this.pending = null;
    if (pending && sameDraw(pending, args)) {
      return pending.pixels ?? this.drawer.snapshot(...args);
    }

    // Any other draw is a draw of its own, whatever came before it.
    this.checks.draws++;
    const pixels = this.drawer.snapshot(...args);
    this.compare(pixels, args);

    return pixels;
  }

  drawInto(...args: Parameters<Drawer["drawInto"]>): boolean {
    return this.into(args, null);
  }

  /** As drawInto, the tint left to the drawer: what is compared is what it tints. */
  drawTinted(...args: Parameters<NonNullable<Drawer["drawTinted"]>>): boolean {
    const [store, o, m, x, y, width, height, samples, ct] = args;
    return this.into([store, o, m, x, y, width, height, samples], ct);
  }

  /** As drawTinted, the blend left to the drawer too, whose snapshot the CPU composites otherwise. */
  drawBlended(...args: Parameters<NonNullable<Drawer["drawBlended"]>>): boolean {
    const [store, o, m, x, y, width, height, samples, ct, blend] = args;
    return this.into([store, o, m, x, y, width, height, samples], ct, blend);
  }

  private into(
    args: Parameters<Drawer["drawInto"]>,
    ct: Parameters<NonNullable<Drawer["drawTinted"]>>[8] | null,
    blend = "normal",
  ): boolean {
    const [store, o, m, x, y, width, height, samples] = args;
    this.pending = null;
    this.checks.draws++;
    // Compared before the drawer draws into the store, which what is drawn may show.
    let pixels: Uint32Array | null = null;
    if (this.cpu) {
      pixels = this.drawer.snapshot(o, m, width, height, samples);
      this.compare(pixels, [o, m, width, height, samples]);
    }

    const drawn =
      blend !== "normal"
        ? (this.drawer.drawBlended?.(store, o, m, x, y, width, height, samples, ct, blend) ?? false)
        : ct
          ? (this.drawer.drawTinted?.(store, o, m, x, y, width, height, samples, ct) ?? false)
          : this.drawer.drawInto(store, o, m, x, y, width, height, samples);
    if (!drawn) {
      this.pending = { o, m: { ...m }, width, height, samples, pixels };
    }

    return drawn;
  }

  drawn(...args: Parameters<NonNullable<Drawer["drawn"]>>): void {
    this.drawer.drawn?.(...args);
  }

  frame(): void {
    this.drawer.frame?.();
    this.cpu?.frame?.();
  }

  /** `pixels`, the drawer's of a draw, against the CPU's of the same draw, if it checks. */
  private compare(pixels: Uint32Array, args: SnapshotArgs): void {
    const cpu = this.cpu;
    if (!cpu) {
      return;
    }

    const checks = this.checks;
    const unsupported = cpu.unsupported;
    const refused = cpu.refused;
    const theirs = cpu.snapshot(...args);
    if (cpu.unsupported !== unsupported) {
      checks.unsupported++;
      return;
    }

    if (cpu.refused !== refused) {
      checks.refused++;
      return;
    }

    checks.compared++;
    const [, , width, height, samples] = args;
    const rects = cpu.filteredRects ?? [];
    const d = rects.length > 0 ? compareFiltered(theirs, pixels, width, height, rects) : null;
    const filteredPixels = d ? d.filteredPixels : 0;
    const allowed = Math.floor(filteredPixels * FILTERED_OUTLIERS);
    let outliers: number;
    let maxDifference: number;
    let beyond = 0;
    if (d) {
      const filtered = checks.filtered;
      filtered.draws++;
      filtered.pixels += filteredPixels;
      filtered.outliers += d.outliers;
      // A chain may run on a layer wholly off the draw, which leaves no pixels to share.
      if (filteredPixels > 0) {
        filtered.share = Math.max(filtered.share, d.outliers / filteredPixels);
      }

      filtered.maxDifference = Math.max(filtered.maxDifference, d.filteredMax);
      outliers = d.outliers + d.outside;
      maxDifference = d.maxDifference;
      beyond = d.beyond + d.outside;
    } else {
      // ARGB words compared as bytes: each channel against its own, whatever their order.
      const all = compareImages(
        {
          width,
          height,
          data: new Uint8Array(theirs.buffer, theirs.byteOffset, theirs.byteLength),
        },
        {
          width,
          height,
          data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
        },
        TOLERANCE,
      );
      outliers = all.outliers;
      maxDifference = all.maxDifference;
      beyond = all.outliers;
    }

    if (beyond === 0 && outliers <= allowed) {
      return;
    }

    const keeping = checks.mismatches.filter((mismatch) => mismatch.gpu).length;
    const kept = keeping < KEPT && width * height <= KEPT_PIXELS;
    checks.mismatches.push({
      draw: checks.draws,
      width,
      height,
      samples,
      outliers,
      maxDifference,
      filteredPixels,
      allowed,
      beyond,
      ...(kept ? { gpu: pixels.slice(), cpu: theirs.slice() } : {}),
    });
  }
}

/**
 * The CPU's pixels `cpu` against the GPU's `gpu`, `width` by `height`, by
 * channel: within `rects`, the filtered layers (x, y, width, height each),
 * past FILTERED_TOLERANCE an outlier, and past FILTERED_FURTHEST one beyond
 * any allowance; outside them, past TOLERANCE; the layers' pixels counted
 * once where they nest.
 */
function compareFiltered(
  cpu: Uint32Array,
  gpu: Uint32Array,
  width: number,
  height: number,
  rects: readonly number[],
): {
  filteredPixels: number;
  outliers: number;
  beyond: number;
  outside: number;
  maxDifference: number;
  filteredMax: number;
} {
  const inside = new Uint8Array(width * height);
  for (let r = 0; r < rects.length; r += 4) {
    const x0 = Math.max(0, rects[r]);
    const x1 = Math.min(width, rects[r] + rects[r + 2]);
    const y1 = Math.min(height, rects[r + 1] + rects[r + 3]);
    for (let y = Math.max(0, rects[r + 1]); y < y1; y++) {
      inside.fill(1, y * width + x0, y * width + Math.max(x0, x1));
    }
  }

  let filteredPixels = 0;
  let outliers = 0;
  let beyond = 0;
  let outside = 0;
  let maxDifference = 0;
  let filteredMax = 0;
  for (let i = 0; i < inside.length; i++) {
    const a = cpu[i];
    const b = gpu[i];
    filteredPixels += inside[i];
    for (let shift = 0; shift < 32; shift += 8) {
      const d = Math.abs(((a >>> shift) & 0xff) - ((b >>> shift) & 0xff));
      maxDifference = Math.max(maxDifference, d);
      if (inside[i]) {
        filteredMax = Math.max(filteredMax, d);
        outliers += d > FILTERED_TOLERANCE ? 1 : 0;
        beyond += d > FILTERED_FURTHEST ? 1 : 0;
      } else {
        outside += d > TOLERANCE ? 1 : 0;
      }
    }
  }

  return { filteredPixels, outliers, beyond, outside, maxDifference, filteredMax };
}

/** Whether `args` ask for the draw `refused` names: the same object, matrix, size and samples. */
function sameDraw(refused: Refused, [o, m, width, height, samples]: SnapshotArgs): boolean {
  const r = refused.m;
  return (
    refused.o === o &&
    refused.width === width &&
    refused.height === height &&
    refused.samples === samples &&
    r.a === m.a &&
    r.b === m.b &&
    r.c === m.c &&
    r.d === m.d &&
    r.tx === m.tx &&
    r.ty === m.ty
  );
}
