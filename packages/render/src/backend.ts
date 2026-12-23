// What the player's view asks of whatever executes its commands
// (docs/renderer.md, "The backend"): WebGL 2's backend now, and one that
// draws on the CPU later (the CPU rasterizer's design, #1013). No GPU
// types, no DOM: the view reaches its backend through this alone, so that
// it reads nothing of a context itself.
import type { Commands } from "./commands.js";
import type { Filters } from "./filters.js";
import type { Geometries } from "./geometry.js";
import type { Keeps } from "./keeps.js";
import type { Rows } from "./rows.js";
import type { SceneList } from "./scene.js";
import type { Textures } from "./textures.js";

/** Where a frame is drawn: the target's size in pixels, and how stage pixels map onto it. */
export interface Target {
  width: number;
  height: number;
  /** Target pixels a stage pixel, and where the stage's origin lies on the target. */
  scale: number;
  x: number;
  y: number;
  /** Target pixels a unit of the target's own, which filters read their input's size in. */
  resolution: number;
  /**
   * Target pixels a side of a pixel of Flash's, which a mesh's texture is
   * read once in: a pixel of the screen, or a BitmapData's draw's sample.
   */
  pixel: number;
  /**
   * Target pixels a side of a pixel its filters run at: 1, or a power of
   * two of samples a pixel that are averaged after, a draw's into a bitmap
   * at a texel a pixel or a stage's whose host averages each screen pixel
   * (RenderView's screenScale), whose filtered layers are halved to those
   * pixels before their chains run, as Flash filters them (planChain).
   */
  filterPixel: number;
  /** A 3D object's bitmap runs filters at its samples, this many per pixel of the object. */
  planeUnits?: number;
}

/**
 * A backend: it executes a frame's commands over the registries the view
 * fills, draws them into BitmapData's stores and 3D objects' bitmaps, and
 * reads, fills and copies the stores' textures. The texture ids it takes
 * are the `Textures` registry's.
 */
/**
 * A colour transform as a draw into a bitmap tints what it drew: red, green, blue and alpha's
 * multipliers times 256, then their offsets, each a whole number (BitmapData.draw's, truncated).
 */
export type Tint = readonly [number, number, number, number, number, number, number, number];

/**
 * The most a tint's multiplier or offset may be for a backend's whole-number arithmetic: a byte
 * times it stays well within an int.
 */
const TINT_LIMIT = 1 << 22;

/** Whether a backend can tint by `tint` exactly: each value whole and within TINT_LIMIT. */
export function tintFits(tint: Tint): boolean {
  return tint.every((v) => Number.isInteger(v) && Math.abs(v) <= TINT_LIMIT);
}

export interface Backend {
  /**
   * Samples a pixel the stage and its layers are drawn with, 1 for none:
   * Flash's anti-aliasing by the quality, as the host sets it.
   */
  samples: number;
  /**
   * Whether what it draws on is lost (a WebGL context), till it is
   * restored: nothing is drawn, read or filled meanwhile.
   */
  readonly lost: boolean;
  /**
   * Whether frames wait (resume): what it draws on was lost and is not
   * back yet, or work was given up on as lost before that was known.
   */
  readonly stale: boolean;
  /**
   * The largest texture side it makes, which a draw's bitmap and a
   * filtered layer's padding must fit: 0 for one made lost, till restored.
   */
  readonly textureLimit: number;
  /**
   * The size in pixels the stage's frames are drawn at (execute): a
   * canvas's drawing buffer, which a browser may hold smaller than asked.
   */
  readonly targetWidth: number;
  readonly targetHeight: number;
  /** The stage's frames asked to be drawn `width` by `height` pixels: a canvas's size. */
  resize(width: number, height: number): void;
  /** Whether a stale backend draws again; it may throw the failure it gave up on. */
  resume(): boolean;
  /**
   * What it draws on came back after it was lost: everything made again,
   * and the geometries it lost given back to their registry
   * (Geometries.lost). The textures' registry is the caller's to tell
   * (Textures.lost).
   */
  restore(geometries: Geometries): void;
  /**
   * `listener` called whenever what it draws on comes back after it was
   * lost (a WebGL context restored), for what holds the backend to drop
   * what named the old one and call `restore`. One listener is kept: a
   * second call replaces the first.
   */
  onRestore(listener: () => void): void;
  /** A stage's frame drawn: what the geometries added and removed first, then the commands. */
  execute(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
  ): void;
  /**
   * The commands drawn at `samples` times the size of a `width` by `height`
   * bitmap a side, halved till a sample a pixel, and read back:
   * premultiplied RGBA bytes, a row at a time from the top.
   */
  snapshot(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint8Array;
  /**
   * The commands drawn as `snapshot` draws them, as premultiplied ARGB
   * words, as BitmapData holds its pixels: for a backend that has them so,
   * which spares the swap to RGBA bytes and back. Left out, the caller
   * swaps `snapshot`'s.
   */
  snapshotArgb?(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array;
  /**
   * The commands drawn as `snapshot` draws them, then composited source
   * over into texture `id` at (x, y), where they stay; `opaque` for an
   * opaque store's texture. Drawn `margin` pixels wider each way, only what
   * lies within composited. With a `tint`, what was drawn is tinted as
   * BitmapData.draw's colour transform tints it, then composited; a tint
   * the backend cannot draw exactly (tintFits) is refused. In a blend `mode`
   * other than NORMAL it is composited as BitmapData.draw's is, to the byte;
   * the texture of an opaque store takes neither ERASE nor ALPHA, which
   * leave it alpha. Whether it was drawn.
   */
  drawIntoTexture(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
    id: number,
    x: number,
    y: number,
    opaque: boolean,
    margin?: number,
    tint?: Tint | null,
    mode?: number,
  ): boolean;
  /** Texture `id`'s `width` by `height` texels read back, premultiplied RGBA; null where it cannot. */
  readTexture(id: number, width: number, height: number): Uint8Array | null;
  /** Several textures' texels, each as readTexture gives them, in one wait for all; null where it cannot. */
  readTextures(
    reads: readonly { id: number; width: number; height: number }[],
  ): readonly Uint8Array[] | null;
  /** Texture `id`'s rectangle cleared to `pixel`, premultiplied ARGB; whether it was. */
  fillTexture(
    textures: Textures,
    id: number,
    x: number,
    y: number,
    width: number,
    height: number,
    pixel: number,
  ): boolean;
  /** Texture `from`'s rectangle copied to (dx, dy) of texture `to`; whether it was. */
  copyTexture(
    textures: Textures,
    from: number,
    x: number,
    y: number,
    width: number,
    height: number,
    to: number,
    dx: number,
    dy: number,
  ): boolean;
  /**
   * A 3D object's bitmap drawn (PLANE): the commands drawn as `snapshot`
   * draws them, and kept as kept output `keep` (Keeps).
   */
  drawPlane(
    keep: number,
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): void;
  /** Advanced text's outlines, the first `count` four-float segments of `data`, as of `epoch`. */
  uploadOutlines(data: Float32Array, count: number, epoch: number): void;
  /** What it made, let go of. */
  destroy(): void;
}
