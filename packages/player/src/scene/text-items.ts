// A text's items drawn (RenderView): glyphs as their fills and rectangles
// as the unit quad, placed by rows of their own, and device text as quads
// of its glyphs in their atlas (device-glyphs.ts), or, where its characters
// would not be drawn alike alone, as runs rasterized on a canvas, kept as
// textures while drawn.
import type { ColorTransform } from "@swf2es/format";
import {
  CLAMP,
  type Geometries,
  type GeometryHandle,
  NORMAL,
  type Rows,
  type SceneList,
  SMOOTH,
  SNAP,
  type TextureHandle,
  type Textures,
} from "@swf2es/render";
import { concatColorInto, IDENTITY_COLOR } from "../display/color.js";
import { makeRoom, moveLast, same } from "../display/value-lists.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import { browserFonts, cssFont, type DeviceItem, measurements } from "../text/fonts.js";
import { DeviceGlyphs, GLYPH_MOST, PHASES, plainText } from "./device-glyphs.js";
import type { Parts } from "./parts.js";
import { deviceRasterScale, type TextItem } from "./text.js";

/**
 * Device texts with runs kept, past which those let go of are looked for and
 * forgotten; the next look waits for twice as many as it kept, so that many
 * texts drawn at once do not look on every new run.
 */
const RUN_KEYS = 512;

/** Runs kept of one text, in its styles, sizes and resolutions. */
const TEXT_RUNS = 8;

/**
 * How many frames a run of device text may go undrawn: a counter or a field
 * typed into makes a new one each frame, which the usual idle frames would
 * hold hundreds of.
 */
const TEXT_IDLE_FRAMES = 30;

/** How many frames a run of glyph quads may go undrawn, which costs little to place again. */
const GLYPHS_IDLE_FRAMES = 8;

/** The most texels a run of device text has a side, under every WebGL 2's least texture size. */
const TEXT_MOST = 4096;

const WHITE = 0xffffffff;

/**
 * A device text run drawn: its glyphs' quads in the atlas of its
 * generation, at their pens, or its texture rasterized, with its size and
 * left overhang in texels; and the style, metrics and resolution it was
 * asked for, which find it again among the runs of its text: its glyphs'
 * by the resolution they are placed at, its texture's by the scale it was
 * rasterized at (deviceRasterScale).
 */
interface DeviceRun {
  providerId: number;
  lastDraw: number;
  glyphs: GeometryHandle | null;
  generation: number;
  pens: number[] | null;
  handle: TextureHandle | null;
  width: number;
  height: number;
  left: number;
  /**
   * Texels a text pixel it is drawn at; 0 for a texture drawn a texel a
   * canvas pixel at any resolution its scale is asked for.
   */
  resolution: number;
  family: string;
  rtl?: boolean;
  size: number;
  bold: boolean;
  italic: boolean;
  letterSpacing: number;
  ascent: number;
  descent: number;
  asked: number;
}

export class TextItems {
  /** A text item's colour, and that before its object's, made in place for each item drawn. */
  private readonly itemColor: ColorTransform = { ...IDENTITY_COLOR };
  private readonly itemColored: ColorTransform = { ...IDENTITY_COLOR };
  /** A rectangle item's place in its text, rewritten for each. */
  private readonly rectPlace = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  /** Device text rasterized, by its text; among its runs, by style, metrics and resolution. */
  private readonly runs = new Map<string, DeviceRun[]>();
  /** How many texts' runs are kept before those let go of are next looked for. */
  private sweepAt = RUN_KEYS;
  private browser: DeviceFontProvider | null | undefined;
  private readonly glyphs: DeviceGlyphs;
  /** Providers drawing in turns on one drawer, the latest last. */
  private readonly hosts: number[] = [];
  /** Evicting a run cannot release what earlier quads in the same pass still name. */
  private readonly dropped: DeviceRun[] = [];
  private draw = 0;
  private runsRasterized = 0;
  /** Device text runs the host could not rasterize. */
  private undrawn = 0;

  constructor(
    private readonly geometries: Geometries,
    private readonly textures: Textures,
    private readonly parts: Parts,
  ) {
    this.glyphs = new DeviceGlyphs(textures);
  }

  /** How many device texts' runs it keeps drawn. */
  get runCount(): number {
    return this.runs.size;
  }

  /** How many runs of device text the host could not rasterize. */
  get undrawnRuns(): number {
    return this.undrawn;
  }

  /** A run left out on a full page may fit after this draw releases its cells. */
  retryMissing(undrawn: number): boolean {
    return undrawn > 0 && this.glyphs.full;
  }

  /** How many glyphs and runs of device text it has rasterized. */
  get rasterized(): number {
    return this.glyphs.rasterized + this.runsRasterized;
  }

  endDraw(): void {
    // Bitmap draws can run thousands of times before any device text.
    if (this.hosts.length === 0) {
      return;
    }

    this.draw++;
    if (this.dropped.length) {
      for (const run of this.dropped) {
        this.dropRun(run);
      }

      this.dropped.length = 0;
    }

    this.glyphs.endDraw();
  }

  /**
   * A text's item under the object's transform (a b c d tx ty, read from
   * `places[at]` so that none is boxed passing it) and colour transform: a
   * glyph its fill, a rectangle the unit quad, each placed by its row and
   * coloured by its colour as a multiplier before the object's; a device
   * run its rasterized texture, a texel a canvas pixel at `resolution`
   * canvas pixels a pixel of the text, its corner on a canvas pixel, `unit`
   * canvas pixels a stage pixel, where it is neither turned nor skewed.
   */
  drawTextItem(
    scene: SceneList,
    rows: Rows,
    item: TextItem,
    places: Float64Array,
    at: number,
    color: ColorTransform | null,
    resolution: number,
    unit: number,
    pixel: number,
  ): void {
    // Its colour as a multiplier, and that before the object's, in slots of its own: the row
    // made of them copies them.
    if (item.kind === "highlight") {
      // Flash paints selections in their own colour, even under a tinted parent.
      if (color && color.aMul === 0 && color.aAdd === 0) {
        return;
      }

      color = null;
    }

    const tint = item.color;
    const own = this.itemColor;
    own.rMul = ((tint >>> 16) & 0xff) / 255;
    own.gMul = ((tint >>> 8) & 0xff) / 255;
    own.bMul = (tint & 0xff) / 255;
    own.aMul = (tint >>> 24) / 255;
    const colored = color ? concatColorInto(this.itemColored, color, own) : own;
    if (item.kind === "device") {
      const run = this.deviceRun(item, resolution);
      if (!run) {
        return;
      }

      // A texel a canvas pixel, the run's origin `left` texels in, past its overhang; on a whole
      // canvas pixel, which its texels then each cover, not two halves of two.
      const k = 1 / (run.resolution || resolution);
      const x = item.x - run.left * k;
      const a = places[at];
      const b = places[at + 1];
      const c = places[at + 2];
      const d = places[at + 3];
      const tx = places[at + 4];
      const ty = places[at + 5];
      let x0 = a * x + c * item.top + tx;
      let y0 = b * x + d * item.top + ty;
      if (b === 0 && c === 0 && unit > 0) {
        x0 = Math.round(x0 * unit) / unit;
        y0 = Math.round(y0 * unit) / unit;
      }

      const row = rows.add(a * k, b * k, c * k, d * k, x0, y0, colored);
      // Its glyphs' quads on their atlas, or its texture's quad.
      const texture = run.glyphs ? this.glyphs.texture() : (run.handle as TextureHandle);
      const geometry = run.glyphs ?? this.parts.quad(run.width, run.height);
      this.geometries.use(geometry.id);
      this.textures.use(texture.id);
      scene.draw(geometry.id, row, NORMAL, texture.id, SMOOTH | CLAMP);
      return;
    }

    const geometry =
      item.kind === "glyph" ? this.parts.glyphGeometry(item.glyph) : this.parts.unitQuad();
    if (!geometry) {
      return;
    }

    let row: number;
    if (item.kind === "underline") {
      const a = places[at];
      const b = places[at + 1];
      const c = places[at + 2];
      const d = places[at + 3];
      const det = a * d - b * c;
      if (det === 0) {
        return;
      }

      // Flash snaps a horizontal underline in the target and keeps it one screen
      // pixel thick. Under rotation its short side is normal to the baseline.
      const step = pixel / unit;
      const normal = (Math.sign(det) * step) / Math.hypot(a, b);
      let x = a * item.x + c * item.y + places[at + 4];
      let y = b * item.x + d * item.y + places[at + 5];
      if (b === 0) {
        y = (d > 0 ? Math.floor(y / step) : Math.ceil(y / step)) * step;
      } else if (a === 0) {
        x = (c > 0 ? Math.floor(x / step) : Math.ceil(x / step)) * step;
      }

      row = rows.add(a * item.width, b * item.width, -b * normal, a * normal, x, y, colored);
    } else {
      let m = this.rectPlace;
      if (item.kind === "glyph" || item.kind === "highlight") {
        m = item.m;
      } else {
        m.a = item.width;
        m.d = item.height;
        m.tx = item.x;
        m.ty = item.y;
      }

      row = placedRowAt(rows, places, at, m, colored);
    }

    this.geometries.use(geometry.id);
    // A glyph's outline on quarters of a stage pixel, as Flash places it.
    scene.draw(geometry.id, row, NORMAL, -1, item.kind === "glyph" ? SNAP : 0);
  }

  /**
   * A run of device text placed at `resolution` canvas pixels a pixel of
   * the text: its glyphs' quads, or rasterized white at its scale for that
   * (deviceRasterScale), or less where that would pass TEXT_MOST texels a side: its
   * ink whole, the overhang left of its origin and past its advance too, its
   * top at the ascent above the baseline; premultiplied, and kept while
   * drawn, for every colour it is drawn in. Null for nothing to draw.
   */
  private deviceRun(item: DeviceItem, resolution: number): DeviceRun | null {
    if (!item.provider && this.browser === undefined) {
      this.browser = browserFonts();
    }

    const provider = item.provider ?? this.browser;
    if (!provider) {
      this.undrawn++;
      return null;
    }

    const providerId = measurements(item.provider).id;
    // Unrelated movies should not push each other's fields onto the
    // whole-run fallback. Providers drawing in turns can share a page.
    if (this.visit(providerId) && this.glyphs.reclaimable) {
      this.glyphs.clear();
    }

    // By its text, a string there is already; then its style compared as values, and the pens of
    // glyph quads, which a justified line spreads.
    const raster = deviceRasterScale(item.size, resolution);
    const runs = this.runs.get(item.text);
    for (let i = runs ? runs.length - 1 : -1; i >= 0; i--) {
      const run = (runs as DeviceRun[])[i];
      if (
        run.providerId === providerId &&
        run.family === item.family &&
        run.rtl === item.rtl &&
        same(run.size, item.size) &&
        run.bold === item.bold &&
        run.italic === item.italic &&
        same(run.letterSpacing, item.letterSpacing) &&
        same(run.ascent, item.ascent) &&
        same(run.descent, item.descent) &&
        same(run.asked, run.glyphs ? resolution : raster) &&
        (run.pens === null || samePens(run.pens, item.pens)) &&
        this.runAlive(run)
      ) {
        run.lastDraw = this.draw;
        return i === (runs as DeviceRun[]).length - 1 ? run : moveLast(runs as DeviceRun[], i);
      }
    }

    let glyphed = this.glyphRun(item, resolution, provider, providerId);
    if (this.glyphs.full && this.glyphs.rollover()) {
      // Earlier glyphs of this run still have coordinates on the old page.
      glyphed = this.glyphRun(item, resolution, provider, providerId);
    }

    if (glyphed !== undefined) {
      return glyphed && this.keepRun(item, glyphed);
    }

    let scale = raster;
    let left = 0;
    let width = 0;
    let height = 0;
    let font = "";
    for (let tries = 0; tries < 2; tries++) {
      font = cssFont(item.family, item.size * scale, item.bold, item.italic);
      const m = provider.measureText(font, item.text, item.letterSpacing * scale, item.rtl);
      if (!m) {
        this.undrawn++;
        return null;
      }

      // One texel spare around the ink, including any left overhang.
      left = Math.max(0, Math.ceil(m.actualBoundingBoxLeft)) + 1;
      const right = Math.max(m.width, Math.ceil(m.actualBoundingBoxRight));
      width = Math.ceil(left + right) + 1;
      height = Math.ceil((item.ascent + item.descent) * scale) + 2;
      const most = Math.max(width, height);
      if (most <= TEXT_MOST) {
        break;
      }

      // The two gutters stay one texel each. Allow another texel on
      // each side for rounding the scaled ink outwards.
      scale *= (TEXT_MOST - 4) / (most - 2);
    }

    if (!(width <= TEXT_MOST && height <= TEXT_MOST)) {
      this.undrawn++;
      return null;
    }
    if (!(item.size > 0 && width > 2 && height > 2)) {
      return null;
    }

    const data = provider.rasterize(font, item.text, {
      width,
      height,
      x: left,
      y: item.ascent * scale + 1,
      letterSpacing: item.letterSpacing * scale,
      rtl: item.rtl,
    });
    if (!data || data.length !== width * height * 4) {
      this.undrawn++;
      return null;
    }

    this.runsRasterized++;
    // The browser gives this run its own image. A host may reuse its bytes on the next call.
    const pixels = item.provider
      ? new Uint8Array(data.length)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = data[i + 3];
      pixels[i] = Math.round((data[i] * alpha) / 255);
      pixels[i + 1] = Math.round((data[i + 1] * alpha) / 255);
      pixels[i + 2] = Math.round((data[i + 2] * alpha) / 255);
      pixels[i + 3] = alpha;
    }

    const handle = this.textures.add(width, height, pixels, TEXT_IDLE_FRAMES);
    if (this.textures.shared) {
      // A run too large for the glyph page has its own canvas image.
      this.textures.provide(handle.id, () => pixels);
    }
    return this.keepRun(item, {
      providerId,
      lastDraw: this.draw,
      glyphs: null,
      generation: 0,
      pens: null,
      handle,
      width,
      height,
      left,
      resolution: scale === raster ? 0 : scale,
      family: item.family,
      rtl: item.rtl,
      size: item.size,
      bold: item.bold,
      italic: item.italic,
      letterSpacing: item.letterSpacing,
      ascent: item.ascent,
      descent: item.descent,
      asked: raster,
    });
  }

  /**
   * A run of plain characters as quads of their glyphs in the atlas, each
   * pen where the layout put it at `resolution`, to a quarter texel, its
   * glyphs rasterized at their scale for it: null for nothing to
   * draw; undefined for a run drawn rasterized, of other characters, too
   * large, or past what the atlas holds this frame.
   */
  private glyphRun(
    item: DeviceItem,
    resolution: number,
    provider: DeviceFontProvider,
    providerId: number,
  ): DeviceRun | null | undefined {
    const text = item.text;
    const pens = item.pens;
    if (
      this.glyphs.full ||
      (item.ascent + item.descent) * resolution + 2 > GLYPH_MOST ||
      item.rtl ||
      !plainText(text)
    ) {
      return undefined;
    }

    const font = cssFont(
      item.family,
      item.size * deviceRasterScale(item.size, resolution),
      item.bold,
      item.italic,
    );
    const key = providerId === 0 ? font : `${providerId}:${font}`;
    // On the baseline as the rasterized run has it, a texel below its ascent.
    const baseline = Math.round(item.ascent * resolution) + 1;
    // A quad a character at most, those of no ink left out.
    let positions = new Float32Array(text.length * 8);
    let texels = new Float32Array(text.length * 8);
    let quads = 0;
    for (let i = 0; i < text.length; i++) {
      const pen = pens[i] * resolution;
      let at = Math.floor(pen);
      let phase = Math.round((pen - at) * PHASES);
      if (phase === PHASES) {
        at++;
        phase = 0;
      }

      const cell = this.glyphs.cell(provider, key, font, phase, text[i]);
      if (cell === undefined) {
        return undefined;
      }

      if (cell) {
        const x = at - cell.left;
        const y = baseline - cell.up;
        quad(positions, quads, x, y, cell.width, cell.height);
        quad(texels, quads, cell.x, cell.y, cell.width, cell.height);
        quads++;
      }
    }

    if (quads === 0) {
      return null;
    }

    if (quads < text.length) {
      positions = positions.slice(0, quads * 8);
      texels = texels.slice(0, quads * 8);
    }

    const indices = new Uint32Array(quads * 6);
    for (let q = 0; q < quads; q++) {
      const v = q * 4;
      const at = q * 6;
      indices[at] = v;
      indices[at + 1] = v + 1;
      indices[at + 2] = v + 2;
      indices[at + 3] = v;
      indices[at + 4] = v + 2;
      indices[at + 5] = v + 3;
    }

    const glyphs = this.geometries.add({
      positions,
      colors: new Uint32Array(quads * 4).fill(WHITE),
      texels,
      indices,
    });
    this.geometries.idleWithin(glyphs.id, GLYPHS_IDLE_FRAMES);
    return {
      providerId,
      lastDraw: this.draw,
      glyphs,
      generation: this.glyphs.generation,
      pens,
      handle: null,
      width: 0,
      height: 0,
      left: 0,
      resolution,
      family: item.family,
      rtl: item.rtl,
      size: item.size,
      bold: item.bold,
      italic: item.italic,
      letterSpacing: item.letterSpacing,
      ascent: item.ascent,
      descent: item.descent,
      asked: resolution,
    };
  }

  /** A host outside the working set of runs cannot expect to reuse any of them. */
  private visit(id: number): boolean {
    const hosts = this.hosts;
    if (hosts[hosts.length - 1] === id) {
      return false;
    }

    const i = hosts.indexOf(id);
    if (i >= 0) {
      moveLast(hosts, i);
      return false;
    }

    if (hosts.length >= TEXT_RUNS) {
      hosts.shift();
    }

    hosts.push(id);
    return hosts.length > 1;
  }

  /** Whether a run can still be drawn: its quads, on the atlas they were placed on, or its texture. */
  private runAlive(run: DeviceRun): boolean {
    return run.glyphs
      ? run.generation === this.glyphs.generation && this.geometries.alive(run.glyphs)
      : run.handle !== null && this.textures.alive(run.handle);
  }

  /** `run` kept among its text's runs, the least lately used past TEXT_RUNS let go of. */
  private keepRun(item: DeviceItem, run: DeviceRun): DeviceRun {
    // Those let go of are forgotten, so that text typed and scrolled keeps no lists for them.
    let runs = this.runs.get(item.text);
    if (this.runs.size > this.sweepAt) {
      for (const [text, list] of this.runs) {
        let kept = 0;
        for (const r of list) {
          // A series of standalone snapshots need never advance the
          // stage frame that ages the geometry and texture registries.
          const idle = r.glyphs ? GLYPHS_IDLE_FRAMES : TEXT_IDLE_FRAMES;
          if (this.draw - r.lastDraw <= idle && this.runAlive(r)) {
            list[kept++] = r;
          } else {
            this.dropped.push(r);
          }
        }

        list.length = kept;
        if (kept === 0) {
          this.runs.delete(text);
        }
      }

      this.sweepAt = Math.max(RUN_KEYS, this.runs.size * 2);
      runs = this.runs.get(item.text);
    }

    if (!runs) {
      runs = [];
      this.runs.set(item.text, runs);
    }

    // Its text's runs gone with their textures, and the least lately used past TEXT_RUNS.
    makeRoom(
      runs,
      TEXT_RUNS,
      (r) => !this.runAlive(r),
      (r) => this.dropped.push(r),
    );
    runs.push(run);
    return run;
  }

  /** A run's quads or texture let go of, where they are still its own. */
  private dropRun(run: DeviceRun): void {
    if (run.glyphs && this.geometries.alive(run.glyphs)) {
      this.geometries.remove(run.glyphs.id);
    } else if (run.handle && this.textures.alive(run.handle)) {
      this.textures.remove(run.handle.id);
    }
  }
}

function samePens(a: number[], b: number[]): boolean {
  // An unchanged field gives the pens it gave as the run was kept (scene/text.ts, deviceRun).
  if (a === b) {
    return true;
  }

  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/** Quad `q`'s corners in `to`, clockwise from its top left at x y, w by h. */
function quad(to: Float32Array, q: number, x: number, y: number, w: number, h: number): void {
  const at = q * 8;
  to[at] = x;
  to[at + 1] = y;
  to[at + 2] = x + w;
  to[at + 3] = y;
  to[at + 4] = x + w;
  to[at + 5] = y + h;
  to[at + 6] = x;
  to[at + 7] = y + h;
}

/** A row for what `m` places within an object under the transform at `places[at]`. */
export function placedRowAt(
  rows: Rows,
  places: Float64Array,
  at: number,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  color: ColorTransform | null,
): number {
  const a = places[at];
  const b = places[at + 1];
  const c = places[at + 2];
  const d = places[at + 3];
  return rows.add(
    a * m.a + c * m.b,
    b * m.a + d * m.b,
    a * m.c + c * m.d,
    b * m.c + d * m.d,
    a * m.tx + c * m.ty + places[at + 4],
    b * m.tx + d * m.ty + places[at + 5],
    color,
  );
}

/** A row for what `m` places within an object under the transform (a b c d tx ty). */
export function placedRow(
  rows: Rows,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  color: ColorTransform | null,
): number {
  return rows.add(
    a * m.a + c * m.b,
    b * m.a + d * m.b,
    a * m.c + c * m.d,
    b * m.c + d * m.d,
    a * m.tx + c * m.ty + tx,
    b * m.tx + d * m.ty + ty,
    color,
  );
}
