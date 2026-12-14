// The outline store can be 16 MiB, of which a short field reads a few
// hundred segments. Copy each outline the draw names once and rewrite
// the starts in the quads' copy. The input then travels to workers as it
// does for plain fills, without keeping the store or a copy of it there.

/** Op 3 of raster.zig's FillParams, a run of advanced text. */
export const GLYPHS = 3;
/** GeometryData.glyphs, as the player's text/saffron.ts writes it. */
export interface RasterGlyphs {
  vertices: Float32Array;
  mode: Float32Array;
  table: Float32Array;
}

const STRIDE = 18;
const QUAD = STRIDE * 4;
const MOST = 1 << 20;
const PER_GLYPH = 2048;

export class GlyphInput {
  /** The glyphs of each fill that names any. */
  private readonly runs = new Map<number, RasterGlyphs>();
  private outlines: Float32Array | null = null;
  private readonly starts = new Map<number, number>();
  private count = 0;
  private address = 0;

  /** The bytes to reserve besides the vertices, indices and row, or -1 on a bad run. */
  add(i: number, glyphs: RasterGlyphs, outlines: Float32Array, count: number): number {
    const { vertices, mode, table } = glyphs;
    if (
      vertices.length === 0 ||
      vertices.length % QUAD !== 0 ||
      mode.length !== 4 ||
      table.length !== 48 * 4 ||
      (this.outlines !== null && outlines !== this.outlines) ||
      !Number.isInteger(count) ||
      count > MOST ||
      count * 4 > outlines.length
    ) {
      return -1;
    }

    this.outlines = outlines;
    this.runs.set(i, glyphs);
    const before = this.count;
    for (let at = 10; at < vertices.length; at += QUAD) {
      const start = vertices[at] as number;
      const n = vertices[at + 1] as number;
      if (
        !Number.isInteger(start) ||
        start < 0 ||
        !Number.isInteger(n) ||
        n < 1 ||
        n > PER_GLYPH ||
        start + n > count
      ) {
        return -1;
      }

      const key = start * (PER_GLYPH + 1) + n;
      if (!this.starts.has(key)) {
        this.starts.set(key, this.count);
        this.count += n;
        if (this.count > MOST) {
          return -1;
        }
      }
    }

    return (this.count - before) * 16 + mode.byteLength + table.byteLength;
  }

  /** The draw's segments first, where every run's texels point. */
  writeSegments(floats: Float32Array, block: number): number {
    const outlines = this.outlines;
    if (!outlines) {
      return block;
    }

    this.address = block;
    for (const [key, index] of this.starts) {
      const count = key % (PER_GLYPH + 1);
      const from = ((key - count) / (PER_GLYPH + 1)) * 4;
      const to = (block >> 2) + index * 4;
      for (let j = 0; j < count * 4; j++) {
        floats[to + j] = outlines[from + j] as number;
      }
    }

    return block + this.count * 16;
  }

  /** The blocks of fill i after its vertices have been written. */
  write(i: number, words: Uint32Array, floats: Float32Array, f: number, block: number): number {
    const { mode, table, vertices } = this.runs.get(i) as RasterGlyphs;
    const base = (words[f] as number) >> 2;
    for (let at = 10; at < vertices.length; at += QUAD) {
      const key = (vertices[at] as number) * (PER_GLYPH + 1) + (vertices[at + 1] as number);
      const start = this.starts.get(key) as number;
      for (let j = at; j < at + QUAD; j += STRIDE) {
        floats[base + j] = start;
      }
    }

    words[f + 1] = block;
    floats.set(mode, block >> 2);
    floats.set(table, (block >> 2) + mode.length);
    words[f + 4] = vertices.length / STRIDE;
    words[f + 7] = this.address;
    words[f + 9] = this.count;
    return block + mode.byteLength + table.byteLength;
  }

  clear(): void {
    if (!this.outlines) {
      return;
    }

    this.runs.clear();
    this.starts.clear();
    this.outlines = null;
    this.count = 0;
  }
}
