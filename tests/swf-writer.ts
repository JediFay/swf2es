// Writes small SWFs for the tests: the tags the player reads first, laid
// out as the SWF specification lays them out, so that a test can say what
// it places and draws without a Flash authoring tool.
export class BitWriter {
  private bytes: number[] = [];
  private bits = 0;
  private current = 0;

  ub(n: number, v: number): this {
    for (let i = n - 1; i >= 0; i--) {
      this.current = (this.current << 1) | (Math.floor(v / 2 ** i) & 1);
      this.bits++;
      if (this.bits === 8) {
        this.bytes.push(this.current);
        this.bits = 0;
        this.current = 0;
      }
    }

    return this;
  }

  sb(n: number, v: number): this {
    return this.ub(n, v < 0 ? v + 2 ** n : v);
  }

  align(): this {
    if (this.bits) {
      this.ub(8 - this.bits, 0);
    }

    return this;
  }

  u8(v: number): this {
    this.align();
    this.bytes.push(v & 0xff);
    return this;
  }

  u16(v: number): this {
    return this.u8(v).u8(v >> 8);
  }

  u32(v: number): this {
    return this.u16(v & 0xffff).u16(v >>> 16);
  }

  raw(bytes: Uint8Array | number[]): this {
    this.align();
    // One at a time: spread as arguments, a large ABC overflows the stack.
    for (let i = 0; i < bytes.length; i++) {
      this.bytes.push(bytes[i]);
    }

    return this;
  }

  string(s: string): this {
    return this.raw([...Buffer.from(s, "utf8"), 0]);
  }

  done(): Uint8Array {
    this.align();
    return new Uint8Array(this.bytes);
  }
}

/** Bits for a signed value in SB[n]. */
function sbits(...values: number[]): number {
  let n = 1;
  for (const v of values) {
    while (v < -(2 ** (n - 1)) || v >= 2 ** (n - 1)) {
      n++;
    }
  }

  return n;
}

/** Bits for an unsigned value in UB[n]. */
function ubits(v: number): number {
  let n = 0;
  while (v >= 2 ** n) {
    n++;
  }

  return n;
}

export function rect(w: BitWriter, xMin: number, xMax: number, yMin: number, yMax: number): void {
  const n = sbits(xMin, xMax, yMin, yMax);
  w.align().ub(5, n).sb(n, xMin).sb(n, xMax).sb(n, yMin).sb(n, yMax).align();
}

/** A MATRIX: scale and rotate as numbers (16.16 fixed), translate in twips. */
export function matrix(
  w: BitWriter,
  m: { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number },
): void {
  w.align();
  const a = Math.round((m.a ?? 1) * 65536);
  const d = Math.round((m.d ?? 1) * 65536);
  const b = Math.round((m.b ?? 0) * 65536);
  const c = Math.round((m.c ?? 0) * 65536);
  const scale = a !== 65536 || d !== 65536;
  w.ub(1, scale ? 1 : 0);
  if (scale) {
    const n = sbits(a, d);
    w.ub(5, n).sb(n, a).sb(n, d);
  }

  const rotate = b !== 0 || c !== 0;
  w.ub(1, rotate ? 1 : 0);
  if (rotate) {
    const n = sbits(b, c);
    w.ub(5, n).sb(n, b).sb(n, c);
  }

  const tx = m.tx ?? 0;
  const ty = m.ty ?? 0;
  const n = tx || ty ? sbits(tx, ty) : 0;
  w.ub(5, n).sb(n, tx).sb(n, ty).align();
}

/** A tag; `long` writes the long header even for a short body, as Flash requires of bitmap tags. */
export function tag(code: number, body: Uint8Array, long = false): Uint8Array {
  const w = new BitWriter();
  if (body.length < 0x3f && !long) {
    w.u16((code << 6) | body.length);
  } else {
    w.u16((code << 6) | 0x3f).u32(body.length);
  }

  return concat([w.done(), body]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }

  return out;
}

/** An edge path for a shape: moves, straight lines and curves, in twips, absolute. */
export type PathCommand =
  | { move: [number, number] }
  | { line: [number, number] }
  | { curve: [number, number, number, number] };

export interface ShapeSpec {
  id: number;
  bounds: [number, number, number, number];
  /** Solid fills, 0xRRGGBB (DefineShape) or 0xAARRGGBB (DefineShape3), or bitmap fills. */
  fills: (number | BitmapFill | GradientFillSpec)[];
  /**
   * Lines: width in twips and colour; in a DefineShape4, LINESTYLE2 with
   * round caps and joins, filled with `fill` where it is given.
   */
  lines?: { width: number; color: number; fill?: number | BitmapFill | GradientFillSpec }[];
  /**
   * Paths, each with the fill it has on its right (fill1) and its line; 1-based, 0 for none. A
   * path with `styles` starts a new set of styles, in a style change of its own (DefineShape2
   * and later), which its own and later paths' indices then name.
   */
  paths: {
    fill1: number;
    fill0?: number;
    line?: number;
    commands: PathCommand[];
    styles?: { fills: ShapeSpec["fills"]; lines?: ShapeSpec["lines"] };
  }[];
  /**
   * 1 DefineShape (RGB), 2 DefineShape2 (RGB, extended style counts),
   * 3 DefineShape3 (RGBA), 4 DefineShape4 (RGBA, LINESTYLE2).
   */
  version?: 1 | 2 | 3 | 4;
  /**
   * The styles brought by a style change at the records' start, the
   * shape's own lists empty, as some tools write even a DefineShape though
   * SWF 19 gives new styles to DefineShape2 and later only.
   */
  newStyles?: boolean;
}

/**
 * A bitmap fill: 0x40 repeating and smoothed, 0x41 clipped and smoothed,
 * 0x42 repeating, 0x43 clipped; its matrix maps the bitmap's pixels to
 * the shape's twips.
 */
export interface BitmapFill {
  bitmap: number;
  type: 0x40 | 0x41 | 0x42 | 0x43;
  matrix?: { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number };
}

/**
 * A gradient fill: 0x10 linear, 0x12 radial, 0x13 focal; its matrix maps
 * the gradient square, -16384 to 16384 twips, to the shape's twips.
 */
export interface GradientFillSpec {
  type: 0x10 | 0x12 | 0x13;
  matrix?: { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number };
  /** 0 pad, 1 reflect, 2 repeat. */
  spread?: number;
  /** 0 RGB, 1 linear RGB. */
  interpolation?: number;
  /** Ratio 0 to 255 and colour, as the shape's fills are. */
  stops: [number, number][];
  /** A focal gradient's focal point, -1 to 1. */
  focal?: number;
}

/** A DefineShape, DefineShape2, DefineShape3 or DefineShape4 tag. */
export function shape(spec: ShapeSpec): Uint8Array {
  const version = spec.version ?? 1;
  const alpha = version >= 3;
  const lines = spec.lines ?? [];
  const w = new BitWriter();
  w.u16(spec.id);
  rect(w, ...spec.bounds);
  if (version === 4) {
    // Its edges' bounds the shape's, and scaling strokes where there are lines.
    rect(w, ...spec.bounds);
    w.u8(lines.length ? 1 : 0);
  }

  const color = (c: number) => {
    w.u8(c >> 16)
      .u8(c >> 8)
      .u8(c);
    if (alpha) {
      w.u8(c >>> 24);
    }
  };
  const fillStyle = (f: number | BitmapFill | GradientFillSpec) => {
    if (typeof f === "number") {
      w.u8(0);
      color(f);
    } else if ("bitmap" in f) {
      w.u8(f.type).u16(f.bitmap);
      matrix(w, f.matrix ?? {});
    } else {
      w.u8(f.type);
      matrix(w, f.matrix ?? {});
      w.ub(2, f.spread ?? 0)
        .ub(2, f.interpolation ?? 0)
        .ub(4, f.stops.length);
      for (const [ratio, c] of f.stops) {
        w.u8(ratio);
        color(c);
      }

      if (f.type === 0x13) {
        w.u16(Math.round((f.focal ?? 0) * 256) & 0xffff);
      }
    }
  };
  // From DefineShape2, 255 or more styles take an extended count.
  const count = (n: number) => (n >= 0xff && version >= 2 ? w.u8(0xff).u16(n) : w.u8(n));
  const styles = (fills = spec.fills, lines = spec.lines ?? []) => {
    w.align();
    count(fills.length);
    for (const f of fills) {
      fillStyle(f);
    }

    count(lines.length);
    for (const l of lines) {
      w.u16(l.width);
      if (version === 4) {
        // Round caps and joins, scaled, closed: only HasFillFlag set, where there is a fill.
        w.u8(l.fill === undefined ? 0 : 0x08).u8(0);
        if (l.fill === undefined) {
          color(l.color);
        } else {
          fillStyle(l.fill);
        }

        continue;
      }

      color(l.color);
    }
  };

  if (spec.newStyles) {
    // No styles and no bits for their indices, then a style change with only new styles.
    w.u8(0).u8(0).u8(0).ub(1, 0).ub(5, 16);
  }

  styles();
  const fillBits = sbits(spec.fills.length);
  const lineBits = sbits(lines.length);
  w.ub(4, fillBits).ub(4, lineBits);
  edges(w, spec.paths, fillBits, lineBits, (next) => {
    const nextLines = next.lines ?? [];
    styles(next.fills, nextLines);
    const bits: [number, number] = [sbits(next.fills.length), sbits(nextLines.length)];
    w.ub(4, bits[0]).ub(4, bits[1]);
    return bits;
  });
  return tag(version === 4 ? 83 : version === 3 ? 32 : version === 2 ? 22 : 2, w.done());
}

type MatrixSpec = { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number };

/** A morph fill: a solid colour, or a linear or radial gradient, at both ends; colours 0xAARRGGBB. */
export type MorphFillSpec =
  | { start: number; end: number }
  | {
      type: 0x10 | 0x12;
      startMatrix?: MatrixSpec;
      endMatrix?: MatrixSpec;
      /** Each stop's start ratio and colour, then its end ratio and colour. */
      stops: [number, number, number, number][];
    }
  | {
      type: 0x40 | 0x41 | 0x42 | 0x43;
      bitmap: number;
      startMatrix?: MatrixSpec;
      endMatrix?: MatrixSpec;
    };

export interface MorphShapeSpec {
  id: number;
  startBounds: [number, number, number, number];
  endBounds: [number, number, number, number];
  fills: MorphFillSpec[];
  /** Widths in twips, colours 0xAARRGGBB; in a DefineMorphShape2, filled with `fill` where given. */
  lines?: {
    startWidth: number;
    endWidth: number;
    startColor: number;
    endColor: number;
    fill?: MorphFillSpec;
  }[];
  /** The start's paths, with their styles. */
  start: { fill1?: number; fill0?: number; line?: number; commands: PathCommand[] }[];
  /** The end's: the start's edges in order, its moves where the start has them. */
  end: PathCommand[][];
  /** 1 DefineMorphShape, 2 DefineMorphShape2. */
  version?: 1 | 2;
}

/** A DefineMorphShape or DefineMorphShape2 tag. */
export function morphShape(spec: MorphShapeSpec): Uint8Array {
  const version = spec.version ?? 1;
  const lines = spec.lines ?? [];
  const color = (w: BitWriter, c: number) =>
    w
      .u8(c >> 16)
      .u8(c >> 8)
      .u8(c)
      .u8(c >>> 24);

  // The styles and the start's records, which the offset before them spans.
  const body = new BitWriter();
  const fillStyle = (f: MorphFillSpec) => {
    if ("start" in f) {
      body.u8(0);
      color(body, f.start);
      color(body, f.end);
      return;
    }

    body.u8(f.type);
    if ("bitmap" in f) {
      body.u16(f.bitmap);
      matrix(body, f.startMatrix ?? {});
      matrix(body, f.endMatrix ?? {});
      return;
    }

    matrix(body, f.startMatrix ?? {});
    matrix(body, f.endMatrix ?? {});
    body.u8(f.stops.length);
    for (const [startRatio, startColor, endRatio, endColor] of f.stops) {
      body.u8(startRatio);
      color(body, startColor);
      body.u8(endRatio);
      color(body, endColor);
    }
  };
  body.u8(spec.fills.length);
  for (const f of spec.fills) {
    fillStyle(f);
  }

  body.u8(lines.length);
  for (const l of lines) {
    body.u16(l.startWidth).u16(l.endWidth);
    if (version === 2) {
      // Round caps and joins, scaled: LINESTYLE2's flags zero but HasFillFlag where it has a fill.
      body.u8(l.fill ? 0x08 : 0).u8(0);
      if (l.fill) {
        fillStyle(l.fill);
        continue;
      }
    }

    color(body, l.startColor);
    color(body, l.endColor);
  }

  const fillBits = ubits(spec.fills.length);
  const lineBits = ubits(lines.length);
  body.ub(4, fillBits).ub(4, lineBits);
  edges(body, spec.start, fillBits, lineBits);
  const startPart = body.done();

  const end = new BitWriter();
  end.ub(4, 0).ub(4, 0);
  edges(
    end,
    spec.end.map((commands) => ({ commands })),
    0,
    0,
  );

  const w = new BitWriter();
  w.u16(spec.id);
  rect(w, ...spec.startBounds);
  rect(w, ...spec.endBounds);
  if (version === 2) {
    rect(w, ...spec.startBounds);
    rect(w, ...spec.endBounds);
    // UsesScalingStrokes where there are lines.
    w.u8(lines.length ? 1 : 0);
  }

  w.u32(startPart.length).raw(startPart).raw(end.done());
  return tag(version === 2 ? 84 : 46, w.done());
}

/**
 * A shape's records from the pen at (0, 0), to and with the end record:
 * each path's first move sets its styles, given `fillBits` and `lineBits`
 * (0 and 0 for a morph's end, whose moves set none).
 */
function edges<S>(
  w: BitWriter,
  paths: { fill1?: number; fill0?: number; line?: number; commands: PathCommand[]; styles?: S }[],
  fillBits: number,
  lineBits: number,
  restyle?: (styles: S) => [number, number],
): void {
  let styled = fillBits > 0 || lineBits > 0;
  let x = 0;
  let y = 0;
  for (const path of paths) {
    if (path.styles && restyle) {
      // A style change of new styles alone, then the path's own as ever.
      w.ub(1, 0).ub(5, 16);
      [fillBits, lineBits] = restyle(path.styles);
      styled = fillBits > 0 || lineBits > 0;
    }

    for (const [k, cmd] of path.commands.entries()) {
      if ("move" in cmd) {
        const [mx, my] = cmd.move;
        // A style change: move, and at a path's start its styles.
        const setStyles = k === 0 && styled;
        const flags = 1 | (setStyles ? 2 | 4 | 8 : 0);
        w.ub(1, 0).ub(5, flags);
        const n = sbits(mx, my);
        w.ub(5, n).sb(n, mx).sb(n, my);
        if (setStyles) {
          w.ub(fillBits, path.fill0 ?? 0)
            .ub(fillBits, path.fill1 ?? 0)
            .ub(lineBits, path.line ?? 0);
        }

        x = mx;
        y = my;
      } else if ("line" in cmd) {
        const dx = cmd.line[0] - x;
        const dy = cmd.line[1] - y;
        const n = Math.max(2, sbits(dx, dy));
        w.ub(1, 1)
          .ub(1, 1)
          .ub(4, n - 2)
          .ub(1, 1)
          .sb(n, dx)
          .sb(n, dy);
        x = cmd.line[0];
        y = cmd.line[1];
      } else {
        const [cx, cy, ax, ay] = cmd.curve;
        const d = [cx - x, cy - y, ax - cx, ay - cy];
        const n = Math.max(2, sbits(...d));
        w.ub(1, 1)
          .ub(1, 0)
          .ub(4, n - 2);
        for (const v of d) {
          w.sb(n, v);
        }

        x = ax;
        y = ay;
      }
    }
  }

  w.ub(1, 0).ub(5, 0);
}

export interface PlaceSpec {
  depth: number;
  character?: number;
  move?: boolean;
  matrix?: { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number };
  /** A CXFORMWITHALPHA: multipliers as numbers, offsets as -255 to 255, red, green, blue, alpha. */
  colorTransform?: { mult?: number[]; add?: number[] };
  /** A morph shape's ratio, 0 to 65535. */
  ratio?: number;
  name?: string;
  /** The last depth this object masks, as a mask layer does. */
  clipDepth?: number;
  /** PlaceObject3's fields; any of them makes the tag one. */
  className?: string;
  hasImage?: boolean;
  /** Blur filters, each blurring as much both ways, in `quality` passes; [] clears. */
  blurs?: number[];
  /** Glow filters after the blurs, in `quality` passes: 0xRRGGBB, blur both ways (or `blurY` down) and strength. */
  glows?: { color: number; blur: number; blurY?: number; strength: number }[];
  /**
   * Drop shadows after the glows, in `quality` passes, black: blur both ways, `distance` at
   * `angle` degrees; `hide`, its object hidden (no composite source).
   */
  shadows?: { blur: number; distance: number; angle: number; hide?: boolean }[];
  /** The passes of each of its filters, 1 to 31; 1 by default. */
  quality?: number;
  /** A blend mode by its number, 1 normal to 14 hard light. */
  blendMode?: number;
  cacheAsBitmap?: boolean;
  visible?: boolean;
  /** 0xAARRGGBB. */
  opaqueBackground?: number;
  /** CLIPACTIONS' bytes, as clipActions() writes them. */
  clipActions?: Uint8Array;
  /** PlaceObject4's trailing AMF3 value; an empty array writes the tag without a value. */
  metaData?: Uint8Array;
}

/** A CXFORMWITHALPHA, its multipliers in 8.8 fixed. */
function colorTransform(w: BitWriter, cx: { mult?: number[]; add?: number[] }): void {
  const mult = cx.mult?.map((v) => Math.round(v * 256));
  const add = cx.add;
  const n = sbits(...(mult ?? []), ...(add ?? []));
  w.align()
    .ub(1, add ? 1 : 0)
    .ub(1, mult ? 1 : 0)
    .ub(4, n);
  for (const v of [...(mult ?? []), ...(add ?? [])]) {
    w.sb(n, v);
  }

  w.align();
}

/** A 16.16 fixed-point number's bits. */
const fixed = (v: number) => Math.round(v * 65536) >>> 0;

/** A PlaceObject2, 3 or 4 tag, according to the fields the spec holds. */
export function place(spec: PlaceSpec): Uint8Array {
  const w = new BitWriter();
  let flags = 0;
  let flags2 = 0;
  if (spec.move) {
    flags |= 0x01;
  }

  if (spec.character !== undefined) {
    flags |= 0x02;
  }

  if (spec.matrix) {
    flags |= 0x04;
  }

  if (spec.colorTransform) {
    flags |= 0x08;
  }

  if (spec.ratio !== undefined) {
    flags |= 0x10;
  }

  if (spec.name !== undefined) {
    flags |= 0x20;
  }

  if (spec.clipDepth !== undefined) {
    flags |= 0x40;
  }

  if (spec.clipActions !== undefined) {
    flags |= 0x80;
  }

  // With HasImage and no character Flash reads a class name anyway, so the
  // flag stays off then, which is what exercises that path in the reader.
  const impliedClass = spec.hasImage && spec.character === undefined;
  if (spec.className !== undefined && !impliedClass) {
    flags2 |= 0x08;
  }

  if (spec.hasImage) {
    flags2 |= 0x10;
  }

  const filters =
    (spec.blurs?.length ?? 0) + (spec.glows?.length ?? 0) + (spec.shadows?.length ?? 0);
  if (spec.blurs !== undefined || filters > 0) {
    flags2 |= 0x01;
  }

  if (spec.blendMode !== undefined) {
    flags2 |= 0x02;
  }

  if (spec.cacheAsBitmap !== undefined) {
    flags2 |= 0x04;
  }

  if (spec.visible !== undefined) {
    flags2 |= 0x20;
  }

  if (spec.opaqueBackground !== undefined) {
    flags2 |= 0x40;
  }

  const v3 = flags2 !== 0 || spec.metaData !== undefined;
  w.u8(flags);
  if (v3) {
    w.u8(flags2);
  }

  w.u16(spec.depth);
  if (spec.className !== undefined) {
    w.string(spec.className);
  }

  if (spec.character !== undefined) {
    w.u16(spec.character);
  }

  if (spec.matrix) {
    matrix(w, spec.matrix);
  }

  if (spec.colorTransform) {
    colorTransform(w, spec.colorTransform);
  }

  if (spec.ratio !== undefined) {
    w.u16(spec.ratio);
  }

  if (spec.name !== undefined) {
    w.string(spec.name);
  }

  if (spec.clipDepth !== undefined) {
    w.u16(spec.clipDepth);
  }

  if (flags2 & 0x01) {
    const passes = spec.quality ?? 1;
    w.u8(filters);
    for (const blur of spec.blurs ?? []) {
      // BLURFILTER: its id, blurX and blurY in 16.16, then passes in five bits.
      w.u8(1)
        .u32(fixed(blur))
        .u32(fixed(blur))
        .u8(passes << 3);
    }

    // GLOWFILTER and DROPSHADOWFILTER: RGBA, blurs, the shadow's angle in radians and distance,
    // strength in 8.8, then composite source and one pass.
    for (const glow of spec.glows ?? []) {
      w.u8(2)
        .u8(glow.color >> 16)
        .u8(glow.color >> 8)
        .u8(glow.color)
        .u8(255)
        .u32(fixed(glow.blur))
        .u32(fixed(glow.blurY ?? glow.blur))
        .u16(Math.round(glow.strength * 256))
        .u8(0x20 | passes);
    }

    for (const shadow of spec.shadows ?? []) {
      w.u8(0)
        .u8(0)
        .u8(0)
        .u8(0)
        .u8(255)
        .u32(fixed(shadow.blur))
        .u32(fixed(shadow.blur))
        .u32(fixed((shadow.angle * Math.PI) / 180))
        .u32(fixed(shadow.distance))
        .u16(256)
        .u8((shadow.hide ? 0 : 0x20) | passes);
    }
  }

  if (spec.blendMode !== undefined) {
    w.u8(spec.blendMode);
  }

  if (spec.cacheAsBitmap !== undefined) {
    w.u8(spec.cacheAsBitmap ? 1 : 0);
  }

  if (spec.visible !== undefined) {
    w.u8(spec.visible ? 1 : 0);
  }

  if (spec.opaqueBackground !== undefined) {
    const c = spec.opaqueBackground;
    w.u8(c >>> 24)
      .u8(c >> 16)
      .u8(c >> 8)
      .u8(c);
  }

  if (spec.clipActions !== undefined) {
    w.raw(spec.clipActions);
  }

  if (spec.metaData !== undefined) {
    w.raw(spec.metaData);
  }

  return tag(spec.metaData !== undefined ? 94 : v3 ? 70 : 26, w.done());
}

/** A clip action: its CLIPEVENTFLAGS, keyPress's key code, and its actions' bytes. */
export interface ClipActionSpec {
  events: number;
  key?: number;
  actions: number[];
}

/**
 * CLIPACTIONS for a SWF of `version`, whose flags are 16 bits up to 5 and 32
 * from 6, ending in a record of no events.
 */
export function clipActions(version: number, records: ClipActionSpec[]): Uint8Array {
  const w = new BitWriter().u16(0);
  const flags = (v: number) => (version >= 6 ? w.u32(v) : w.u16(v));
  flags(records.reduce((all, r) => all | r.events, 0));
  for (const record of records) {
    flags(record.events);
    const keyed = record.key !== undefined;
    w.u32(record.actions.length + (keyed ? 1 : 0));
    if (keyed) {
      w.u8(record.key ?? 0);
    }

    w.raw(record.actions);
  }

  flags(0);
  return w.done();
}

export function doAction(actions: number[]): Uint8Array {
  return tag(12, new Uint8Array(actions));
}

/** ExportAssets: each character's id with the name AVM1's attachMovie finds it by. */
export function exportAssets(exports: [number, string][]): Uint8Array {
  const w = new BitWriter().u16(exports.length);
  for (const [id, name] of exports) {
    w.u16(id).string(name);
  }

  return tag(56, w.done());
}

/** ImportAssets2: the characters named, from the SWF at `url`, under the ids given. */
export function importAssets(url: string, assets: [number, string][]): Uint8Array {
  const w = new BitWriter().string(url).u8(1).u8(0).u16(assets.length);
  for (const [id, name] of assets) {
    w.u16(id).string(name);
  }

  return tag(71, w.done());
}

/** DoInitAction: `sprite`'s #initclip actions. */
export function doInitAction(sprite: number, actions: number[]): Uint8Array {
  return tag(59, new BitWriter().u16(sprite).raw(actions).done());
}

export function remove(depth: number): Uint8Array {
  return tag(28, new BitWriter().u16(depth).done());
}

export const showFrame = (): Uint8Array => tag(1, new Uint8Array(0));
export const end = (): Uint8Array => tag(0, new Uint8Array(0));

export function backgroundColor(rgb: number): Uint8Array {
  return tag(
    9,
    new BitWriter()
      .u8(rgb >> 16)
      .u8(rgb >> 8)
      .u8(rgb)
      .done(),
  );
}

/** FrameLabel: a name for the frame it is in. */
export function frameLabel(name: string): Uint8Array {
  return tag(43, new BitWriter().string(name).done());
}

/** An EncodedU32: seven bits a byte, low first, the top bit set on all but the last. */
function encodedU32(w: BitWriter, v: number): BitWriter {
  let rest = v >>> 0;
  while (rest >= 0x80) {
    w.u8((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }

  return w.u8(rest);
}

/** DefineSceneAndFrameLabelData: scenes by their first frame, 0 the first, and labels by frame, 0 the first. */
export function sceneData(scenes: [number, string][], labels: [number, string][]): Uint8Array {
  const w = new BitWriter();
  encodedU32(w, scenes.length);
  for (const [offset, name] of scenes) {
    encodedU32(w, offset).string(name);
  }

  encodedU32(w, labels.length);
  for (const [frame, name] of labels) {
    encodedU32(w, frame).string(name);
  }

  return tag(86, w.done());
}

/** FileAttributes: ActionScript 3, as a SWF with a DoABC needs; UseNetwork, for a local SWF's sandbox. */
export function fileAttributes(as3: boolean, useNetwork = false): Uint8Array {
  return tag(69, new BitWriter().u32((as3 ? 0x08 : 0) | (useNetwork ? 0x01 : 0)).done());
}

/** A DoABC (code 82) tag, run at once, or, `lazy`, when something first looks up what it defines. */
export function doAbc(abc: Uint8Array, name = "", lazy = false): Uint8Array {
  return tag(
    82,
    new BitWriter()
      .u32(lazy ? 1 : 0)
      .string(name)
      .raw(abc)
      .done(),
  );
}

export function symbolClass(symbols: [number, string][]): Uint8Array {
  const w = new BitWriter().u16(symbols.length);
  for (const [id, name] of symbols) {
    w.u16(id).string(name);
  }

  return tag(76, w.done());
}

/** DefineBinaryData: bytes for a ByteArray subclass that symbolClass binds to `id`. */
export function binaryData(id: number, data: Uint8Array): Uint8Array {
  return tag(87, concat([new BitWriter().u16(id).u32(0).done(), data]), true);
}

/** A DefineSprite with its own tags; they should end with showFrame()s and end(). */
export function sprite(id: number, frameCount: number, tags: Uint8Array[]): Uint8Array {
  return tag(39, concat([new BitWriter().u16(id).u16(frameCount).done(), ...tags]));
}

/** An empty DefineVideoStream, for displaying a live source. */
export function videoStream(id: number, width: number, height: number, flags = 0): Uint8Array {
  const w = new BitWriter().u16(id).u16(0).u16(width).u16(height).u8(flags).u8(0);
  return tag(60, w.done());
}

/** A DefineScalingGrid: the 9-slice grid of sprite or button `id`, in twips. */
export function scalingGrid(
  id: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): Uint8Array {
  const w = new BitWriter().u16(id);
  rect(w, xMin, xMax, yMin, yMax);
  return tag(78, w.done());
}

/**
 * A DefineEditText: its initial text, its size in twips and alignment (0
 * left, 1 right, 2 center), and optionally HTML text, multiline, a colour
 * (0xRRGGBB), a font by id with its height in twips, wrapping, the
 * font's outlines, margins, indent and leading in twips, and read-only,
 * which makes it a dynamic field rather than an input one.
 */
export function editText(
  id: number,
  text: string,
  width = 2000,
  height = 400,
  align = 0,
  options: {
    html?: boolean;
    multiline?: boolean;
    color?: number;
    font?: number;
    /** The class of a font, which HasFontClass names in place of an id. */
    fontClass?: string;
    fontHeight?: number;
    /** The bounds' corner, in twips; (0, 0) by default. */
    at?: [number, number];
    wordWrap?: boolean;
    useOutlines?: boolean;
    readOnly?: boolean;
    wasStatic?: boolean;
    /** In twips; the indent may be negative, as the tag's 16 bits hold it. */
    layout?: { leftMargin: number; rightMargin: number; indent: number; leading: number };
    /** The AVM1 variable the field shows. */
    variable?: string;
  } = {},
): Uint8Array {
  const w = new BitWriter().u16(id);
  const [left, top] = options.at ?? [0, 0];
  rect(w, left, left + width, top, top + height);
  const font = options.font !== undefined;
  w.u8(
    0x80 |
      (options.wordWrap ? 0x40 : 0) |
      (options.multiline ? 0x20 : 0) |
      (options.readOnly ? 0x08 : 0) |
      (options.color !== undefined ? 0x04 : 0) |
      (font ? 0x01 : 0),
  );
  const layout = options.layout;
  const fontClass = options.fontClass;
  w.u8(
    (fontClass !== undefined ? 0x80 : 0) |
      (align || layout ? 0x20 : 0) |
      (options.wasStatic ? 0x04 : 0) |
      (options.html ? 0x02 : 0) |
      (options.useOutlines ? 0x01 : 0),
  );
  if (font) {
    w.u16(options.font ?? 0);
  }

  if (fontClass !== undefined) {
    for (const c of fontClass) {
      w.u8(c.charCodeAt(0));
    }

    w.u8(0);
  }

  if (font || fontClass !== undefined) {
    w.u16(options.fontHeight ?? 240);
  }

  if (options.color !== undefined) {
    w.u8(options.color >> 16)
      .u8(options.color >> 8)
      .u8(options.color)
      .u8(0xff);
  }

  if (align || layout) {
    w.u8(align)
      .u16(layout?.leftMargin ?? 0)
      .u16(layout?.rightMargin ?? 0)
      .u16((layout?.indent ?? 0) & 0xffff)
      .u16((layout?.leading ?? 0) & 0xffff);
  }

  w.string(options.variable ?? "").string(text);
  return tag(37, w.done());
}

/** A DefineFont2 of a name and no glyphs: what a field names to show its text in. */
export function fontName(id: number, name: string, bold = false, italic = false): Uint8Array {
  const w = new BitWriter().u16(id);
  w.u8((bold ? 0x01 : 0) | (italic ? 0x02 : 0))
    .u8(0)
    .u8(name.length);
  for (const c of name) {
    w.u8(c.charCodeAt(0));
  }

  w.u16(0);
  return tag(48, w.done());
}

/** A glyph of a test font: a character, its advance and its outline's rectangles and contours, in em units of 1024, y down from the baseline. */
export interface GlyphSpec {
  char: string;
  advance: number;
  boxes: [number, number, number, number][];
  /** Further contours, each its corners in order, closed back to its first. */
  contours?: [number, number][][];
}

export interface FontSpec {
  id: number;
  name: string;
  bold?: boolean;
  italic?: boolean;
  /** In em units of 1024. */
  ascent: number;
  descent: number;
  leading?: number;
  glyphs: GlyphSpec[];
  /** Pairs of characters and the adjustment between them, in em units. */
  kerning?: [string, string, number][];
}

/** A DefineText's record: what it sets, and its glyphs as index into the font and advance, in twips. */
export interface TextRecordSpec {
  font?: number;
  /** In twips, with the font. */
  height?: number;
  /** 0xRRGGBB (DefineText) or 0xAARRGGBB (DefineText2). */
  color?: number;
  x?: number;
  y?: number;
  glyphs: [number, number][];
}

/** A DefineText (version 1, RGB) or DefineText2 (2, RGBA). */
export function staticText(spec: {
  id: number;
  bounds: [number, number, number, number];
  matrix?: MatrixSpec;
  records: TextRecordSpec[];
  version?: 1 | 2;
}): Uint8Array {
  const version = spec.version ?? 1;
  const glyphs = spec.records.flatMap((r) => r.glyphs);
  const glyphBits = Math.max(1, ubits(Math.max(0, ...glyphs.map(([index]) => index))));
  const advanceBits = Math.max(1, sbits(...glyphs.map(([, advance]) => advance)));
  const w = new BitWriter();
  w.u16(spec.id);
  rect(w, ...spec.bounds);
  matrix(w, spec.matrix ?? {});
  w.u8(glyphBits).u8(advanceBits);
  for (const r of spec.records) {
    const font = r.font !== undefined;
    const color = r.color !== undefined;
    w.u8(
      0x80 |
        (font ? 0x08 : 0) |
        (color ? 0x04 : 0) |
        (r.y !== undefined ? 0x02 : 0) |
        (r.x !== undefined ? 0x01 : 0),
    );
    if (font) {
      w.u16(r.font ?? 0);
    }

    if (color) {
      const c = r.color ?? 0;
      w.u8(c >> 16)
        .u8(c >> 8)
        .u8(c);
      if (version === 2) {
        w.u8(c >>> 24);
      }
    }

    if (r.x !== undefined) {
      w.u16(r.x & 0xffff);
    }

    if (r.y !== undefined) {
      w.u16(r.y & 0xffff);
    }

    if (font) {
      w.u16(r.height ?? 0);
    }

    w.u8(r.glyphs.length);
    for (const [index, advance] of r.glyphs) {
      w.ub(glyphBits, index).sb(advanceBits, advance);
    }

    w.align();
  }

  w.u8(0);
  return tag(version === 2 ? 33 : 11, w.done());
}

/**
 * DefineFontAlignZones for a font of `glyphs` glyphs: its CSM hint (0 thin,
 * 1 medium, 2 thick) and, for each glyph, two zones of nothing that align
 * neither way.
 */
export function fontAlignZones(id: number, hint: number, glyphs: number): Uint8Array {
  const w = new BitWriter().u16(id).u8(hint << 6);
  for (let i = 0; i < glyphs; i++) {
    w.u8(2).u16(0).u16(0).u16(0).u16(0).u8(0);
  }

  return tag(73, w.done(), true);
}

function glyphShapes(glyphs: GlyphSpec[], scale: number, fill0 = false): Uint8Array[] {
  return glyphs.map((g) => {
    const w = new BitWriter();
    w.ub(4, 1).ub(4, 0);
    let x = 0;
    let y = 0;
    const edge = (dx: number, dy: number) => {
      const n = Math.max(2, sbits(dx, dy));
      w.ub(1, 1)
        .ub(1, 1)
        .ub(4, n - 2)
        .ub(1, 1)
        .sb(n, dx)
        .sb(n, dy);
    };
    // A box is a contour clockwise from its top left corner.
    const contours = [
      ...g.boxes.map(([l, t, r, b]): [number, number][] => [
        [l, t],
        [r, t],
        [r, b],
        [l, b],
      ]),
      ...(g.contours ?? []),
    ];
    for (const [k, points] of contours.entries()) {
      const [l, t] = points[0].map((v) => v * scale);
      // Move, with the fill at the path's start.
      w.ub(1, 0).ub(5, k === 0 ? 1 | (fill0 ? 2 : 4) : 1);
      const n = sbits(l, t);
      w.ub(5, n).sb(n, l).sb(n, t);
      if (k === 0) {
        w.ub(1, 1);
      }

      x = l;
      y = t;
      for (const [px, py] of [...points.slice(1), points[0]].map(([a, b]) => [
        a * scale,
        b * scale,
      ])) {
        edge(px - x, py - y);
        x = px;
        y = py;
      }
    }

    w.ub(1, 0).ub(5, 0);
    return w.done();
  });
}

/** DefineFont's offsets and outlines, in code order; its name and codes are a separate tag. */
export function font1(id: number, glyphs: GlyphSpec[]): Uint8Array {
  const sorted = [...glyphs].sort((a, b) => a.char.charCodeAt(0) - b.char.charCodeAt(0));
  const shapes = glyphShapes(sorted, 1, true);
  const w = new BitWriter().u16(id);
  let offset = shapes.length * 2;
  for (const shape of shapes) {
    w.u16(offset);
    offset += shape.length;
  }

  for (const shape of shapes) {
    w.raw(shape);
  }

  return tag(10, w.done(), true);
}

/** DefineFontInfo or DefineFontInfo2, whose language byte must precede its wide codes. */
export function fontInfo(
  id: number,
  name: string,
  codes: number[],
  options: { version?: 1 | 2; wide?: boolean; bold?: boolean; italic?: boolean } = {},
): Uint8Array {
  const version = options.version ?? 2;
  const wide = version === 2 || options.wide;
  const encoded = new TextEncoder().encode(name);
  const w = new BitWriter().u16(id).u8(encoded.length).raw(encoded);
  w.u8((wide ? 1 : 0) | (options.bold ? 2 : 0) | (options.italic ? 4 : 0));
  if (version === 2) {
    w.u8(1);
  }

  for (const code of codes) {
    if (wide) {
      w.u16(code);
    } else {
      w.u8(code);
    }
  }

  return tag(version === 2 ? 62 : 13, w.done());
}

/**
 * A DefineFont3: glyphs of rectangles, with the layout (ascent, descent,
 * leading, advances, bounds and kerning). Its coordinates are twentieths
 * of DefineFont2's, 20480 to the em.
 */
export function font3(spec: FontSpec): Uint8Array {
  const scale = 20;
  // Flash finds a character by a binary search of the codes: they go in order.
  const sorted = [...spec.glyphs].sort((a, b) => a.char.charCodeAt(0) - b.char.charCodeAt(0));
  const glyphs = glyphShapes(sorted, scale);

  const w = new BitWriter().u16(spec.id);
  // HasLayout, WideOffsets, WideCodes, italic, bold.
  w.u8(0x80 | 0x08 | 0x04 | (spec.italic ? 0x02 : 0) | (spec.bold ? 0x01 : 0)).u8(0);
  w.u8(spec.name.length);
  for (const c of spec.name) {
    w.u8(c.charCodeAt(0));
  }

  w.u16(glyphs.length);
  // Offsets from the offset table's start, 4 bytes each, then the code table's.
  let at = (glyphs.length + 1) * 4;
  for (const g of glyphs) {
    w.u32(at);
    at += g.length;
  }

  w.u32(at);
  for (const g of glyphs) {
    w.raw(g);
  }

  for (const g of sorted) {
    w.u16(g.char.charCodeAt(0));
  }

  w.u16(spec.ascent * scale)
    .u16(spec.descent * scale)
    .u16((spec.leading ?? 0) * scale);
  for (const g of sorted) {
    w.u16((g.advance * scale) & 0xffff);
  }

  for (const g of sorted) {
    const points = (g.contours ?? []).flat();
    const xs = [...g.boxes.flatMap((b) => [b[0], b[2]]), ...points.map((p) => p[0])];
    const ys = [...g.boxes.flatMap((b) => [b[1], b[3]]), ...points.map((p) => p[1])];
    const [x0, x1, y0, y1] = xs.length
      ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => v * scale)
      : [0, 0, 0, 0];
    rect(w, x0, x1, y0, y1);
  }

  const kerning = spec.kerning ?? [];
  w.u16(kerning.length);
  for (const [a, b, adjust] of kerning) {
    w.u16(a.charCodeAt(0))
      .u16(b.charCodeAt(0))
      .u16((adjust * scale) & 0xffff);
  }

  return tag(75, w.done(), true);
}

/**
 * A whole uncompressed SWF: the header, the frame size and rate, then the
 * tags. The frame's rectangle starts at (`x`, `y`), in pixels, where a
 * SWF's starts at (0, 0) as a rule.
 */
export function swf(options: {
  version?: number;
  width: number;
  height: number;
  x?: number;
  y?: number;
  frameRate?: number;
  frameCount: number;
  tags: Uint8Array[];
}): Uint8Array {
  const head = new BitWriter();
  const left = (options.x ?? 0) * 20;
  const top = (options.y ?? 0) * 20;
  rect(head, left, left + options.width * 20, top, top + options.height * 20);
  head.u16(Math.round((options.frameRate ?? 24) * 256)).u16(options.frameCount);
  const body = concat([head.done(), ...options.tags]);
  const out = new Uint8Array(8 + body.length);
  out.set([0x46, 0x57, 0x53, options.version ?? 10]);
  new DataView(out.buffer).setUint32(4, out.length, true);
  out.set(body, 8);
  return out;
}

/** SOUNDINFO: levels in an envelope point are 0 to 32768; points and in and out at 44.1 kHz. */
export interface SoundInfoSpec {
  stop?: boolean;
  noMultiple?: boolean;
  inPoint?: number;
  outPoint?: number;
  loops?: number;
  envelope?: { sample: number; left: number; right: number }[];
}

function soundInfo(w: BitWriter, spec: SoundInfoSpec): BitWriter {
  w.u8(
    (spec.stop ? 0x20 : 0) |
      (spec.noMultiple ? 0x10 : 0) |
      (spec.envelope ? 0x08 : 0) |
      (spec.loops !== undefined ? 0x04 : 0) |
      (spec.outPoint !== undefined ? 0x02 : 0) |
      (spec.inPoint !== undefined ? 0x01 : 0),
  );
  if (spec.inPoint !== undefined) {
    w.u32(spec.inPoint);
  }

  if (spec.outPoint !== undefined) {
    w.u32(spec.outPoint);
  }

  if (spec.loops !== undefined) {
    w.u16(spec.loops);
  }

  if (spec.envelope) {
    w.u8(spec.envelope.length);
    for (const point of spec.envelope) {
      w.u32(point.sample).u16(point.left).u16(point.right);
    }
  }

  return w;
}

/** The format byte DefineSound and SoundStreamHead share: format, rate index 0 to 3 (5.5 to 44 kHz), size, channels. */
function soundFormat(format: number, rate: number, sixteen: boolean, stereo: boolean): number {
  return (format << 4) | (rate << 2) | (sixteen ? 2 : 0) | (stereo ? 1 : 0);
}

/** DefineSound of uncompressed (format 3) or other samples, as given. */
export function defineSound(
  id: number,
  spec: { format?: number; rate: number; sixteen?: boolean; stereo?: boolean; samples: number },
  data: Uint8Array,
): Uint8Array {
  const w = new BitWriter()
    .u16(id)
    .u8(soundFormat(spec.format ?? 3, spec.rate, !!spec.sixteen, !!spec.stereo))
    .u32(spec.samples);
  return tag(14, w.raw(data).done(), true);
}

/** StartSound of the sound `id`. */
export function startSound(id: number, spec: SoundInfoSpec = {}): Uint8Array {
  return tag(15, soundInfo(new BitWriter().u16(id), spec).done());
}

/** StartSound2 of the sound bound to `className`. */
export function startSound2(className: string, spec: SoundInfoSpec = {}): Uint8Array {
  return tag(89, soundInfo(new BitWriter().string(className), spec).done());
}

/** SoundStreamHead2: the stream's format, as for DefineSound, and its samples a frame. */
export function soundStreamHead(spec: {
  format?: number;
  rate: number;
  sixteen?: boolean;
  stereo?: boolean;
  samplesPerBlock: number;
}): Uint8Array {
  const format = soundFormat(spec.format ?? 3, spec.rate, !!spec.sixteen, !!spec.stereo);
  return tag(
    45,
    new BitWriter()
      .u8(format & 0x0f)
      .u8(format)
      .u16(spec.samplesPerBlock)
      .done(),
  );
}

/** A SoundStreamBlock's bytes, as its format has them. */
export function soundStreamBlock(data: Uint8Array): Uint8Array {
  return tag(19, data, true);
}

/** DefineButtonSound: over to up, up to over, over to down, down to over; null for none. */
export function buttonSound(
  button: number,
  sounds: ({ id: number; info?: SoundInfoSpec } | null)[],
): Uint8Array {
  const w = new BitWriter().u16(button);
  for (let i = 0; i < 4; i++) {
    const sound = sounds[i] ?? null;
    w.u16(sound?.id ?? 0);
    if (sound) {
      soundInfo(w, sound.info ?? {});
    }
  }

  return tag(17, w.done());
}

/**
 * DefineButton2 of one character in every state, at depth 1, untransformed,
 * with BUTTONCONDACTIONs: each its conditions (the key code in their top 7
 * bits) and its actions' bytes; `trackAsMenu` sets the tag's flag.
 */
export function button2(
  id: number,
  character: number,
  conditions: { conditions: number; actions: number[] }[] = [],
  trackAsMenu = false,
): Uint8Array {
  const records = new BitWriter();
  records.u8(0x0f).u16(character).u16(1);
  // An identity MATRIX, then a CXFORMWITHALPHA of no terms.
  records.ub(1, 0).ub(1, 0).ub(5, 0).align();
  records.ub(1, 0).ub(1, 0).ub(4, 0).align();
  const head = records.u8(0).done();

  // The action offset counts from its own field, which is 2 bytes long.
  const w = new BitWriter()
    .u16(id)
    .u8(trackAsMenu ? 1 : 0)
    .u16(conditions.length > 0 ? head.length + 2 : 0);
  w.raw(head);
  conditions.forEach((c, i) => {
    const last = i === conditions.length - 1;
    w.u16(last ? 0 : c.actions.length + 4)
      .u16(c.conditions)
      .raw(c.actions);
  });

  return tag(34, w.done());
}

/**
 * DefineButton2 of records without actions: each the states it is in (up 1,
 * over 2, down 4, hit test 8), its character, at a depth of its own, moved
 * by (tx, ty) in twips.
 */
export function button2Records(
  id: number,
  records: { states: number; character: number; tx?: number; ty?: number }[],
): Uint8Array {
  const w = new BitWriter().u16(id).u8(0).u16(0);
  records.forEach((r, i) => {
    w.u8(r.states)
      .u16(r.character)
      .u16(i + 1);
    matrix(w, { tx: r.tx, ty: r.ty });
    // A CXFORMWITHALPHA of no terms.
    w.ub(1, 0).ub(1, 0).ub(4, 0).align();
  });

  return tag(34, w.u8(0).done());
}

/** DefineButton of one character in every state, at depth 1, with its actions' bytes. */
export function button(id: number, character: number, actions: number[]): Uint8Array {
  const w = new BitWriter().u16(id);
  w.u8(0x0f).u16(character).u16(1);
  w.ub(1, 0).ub(1, 0).ub(5, 0).align();
  return tag(7, w.u8(0).raw(actions).done());
}
