import type { RasterTexture } from "./raster-kernel.js";
import type { RasterPool } from "./raster-pool.js";

/** The widest and tallest texture the module reads (raster.zig's max_texture). */
const TEXTURE_SIDE = 32767;

/** Offsets are relative to the start of the bytes kept across draws. */
interface Held {
  id: number;
  generation: number;
  version: number;
  width: number;
  height: number;
  /** Draws that have used this copy, including its initial upload. */
  uses: number;
  /** Whether it is of one colour, and its copy the one texel; and then the colour. */
  solid: boolean;
  fill: number;
  offset: number;
  bytes: number;
}

type Named = ReadonlyMap<number, RasterTexture>;

/**
 * One raster instance keeps its texture copies in increasing address order.
 * Only their description survives a draw. The caller owns the source pixels.
 */
export class TextureCopies {
  private ordered: Held[] = [];
  private readonly byId = new Map<number, Held>();
  /** Even a draw without textures must reclaim space after a drop or failed load. */
  gaps = false;

  reset(): void {
    this.ordered = [];
    this.byId.clear();
    this.gaps = false;
  }

  get(id: number): Readonly<Held> | undefined {
    return this.byId.get(id);
  }

  /** Live bytes can be smaller than the space reserved until the next draw. */
  get bytes(): number {
    let bytes = 0;
    for (const held of this.ordered) {
      bytes += held.bytes;
    }

    return bytes;
  }

  holds(id: number, generation: number, version: number): boolean {
    const held = this.byId.get(id);
    return held !== undefined && held.generation === generation && held.version === version;
  }

  /** The pool may still have the texture even when this instance has lost it. */
  drop(id: number, pool: RasterPool | null): void {
    const held = this.byId.get(id);
    if (held) {
      this.byId.delete(id);
      this.ordered.splice(this.ordered.indexOf(held), 1);
      this.gaps = true;
    }

    pool?.drop(id);
  }

  /** Only amortize a shared upload after every pixel texture has seen this many uses. */
  previousUses(named: Named): number {
    let uses = Number.POSITIVE_INFINITY;
    for (const texture of named.values()) {
      if (texture.pixels) {
        const held = this.byId.get(texture.id);
        if (!held || !copied(held, texture)) {
          return 0;
        }

        uses = Math.min(uses, held.uses);
      }
    }

    return uses;
  }

  /** A retry under memory pressure can omit textures unused by this draw. */
  idle(named: Named): boolean {
    for (const held of this.ordered) {
      if (!named.has(held.id)) {
        return true;
      }
    }

    return false;
  }

  dropIdle(named: Named, pool: RasterPool | null): void {
    let keep = 0;
    for (const held of this.ordered) {
      if (named.has(held.id)) {
        this.ordered[keep++] = held;
      } else {
        this.byId.delete(held.id);
        this.gaps = true;
        pool?.drop(held.id);
      }
    }

    this.ordered.length = keep;
  }

  /** Estimate before choosing the instance. Its idle copies can still be let go. */
  needed(named: Named): number {
    let bytes = 0;
    for (const texture of named.values()) {
      bytes += copyBytes(texture);
    }

    for (const held of this.ordered) {
      bytes += named.has(held.id) ? 0 : held.bytes;
    }

    return bytes;
  }

  /** Null if the existing layout can be used as is. An empty list still needs compaction. */
  changes(named: Named, pool: RasterPool | null): RasterTexture[] | null {
    let stale: RasterTexture[] | null = null;
    for (const texture of named.values()) {
      const held = this.byId.get(texture.id);
      if (held && copied(held, texture)) {
        held.uses++;
        continue;
      }

      // An equal-sized replacement can overwrite the old copy in place.
      if (held && held.bytes !== copyBytes(texture)) {
        this.drop(texture.id, pool);
      }

      stale ??= [];
      stale.push(texture);
    }

    return stale ?? (this.gaps ? [] : null);
  }

  /**
   * Close holes before shrinking the allocation. Choosing a smaller instance
   * can discard every copy after the estimate, so count the bytes again.
   */
  pack(stale: readonly RasterTexture[], memory: WebAssembly.Memory, base: number): number {
    const all = this.gaps ? new Uint8Array(memory.buffer) : null;
    let needed = 0;
    for (const held of this.ordered) {
      if (all && held.offset !== needed) {
        all.copyWithin(base + needed, base + held.offset, base + held.offset + held.bytes);
        held.offset = needed;
      }

      needed += held.bytes;
    }

    for (const texture of stale) {
      if (!this.byId.has(texture.id)) {
        needed += copyBytes(texture);
      }
    }

    return needed;
  }

  /** Publish each version only after its source is available. */
  upload(
    stale: readonly RasterTexture[],
    base: number,
    words: Uint32Array,
    stats: { textureCopies: number },
  ): boolean {
    // Only a successful reservation closes the last gap. Otherwise
    // even an untextured draw must retry shrinking the kept region.
    this.gaps = false;
    const all = new Uint8Array(words.buffer);
    const last = this.ordered[this.ordered.length - 1];
    let end = last ? last.offset + last.bytes : 0;

    for (const texture of stale) {
      let pixels = texture.pixels;
      if (!pixels && texture.load) {
        pixels = texture.load(texture.id);
        if (!pixels || pixels.length < texture.width * texture.height * 4) {
          // Reclaim the room reserved for this and subsequent copies
          // before the next draw, even one that names no textures.
          this.gaps = true;
          return false;
        }
      }

      let held = this.byId.get(texture.id);
      if (!held) {
        const bytes = copyBytes(texture);
        held = {
          id: texture.id,
          generation: texture.generation,
          version: texture.version,
          width: texture.width,
          height: texture.height,
          uses: 1,
          solid: pixels === null,
          fill: 0,
          offset: end,
          bytes,
        };
        end += bytes;
        this.ordered.push(held);
        this.byId.set(texture.id, held);
      } else {
        held.generation = texture.generation;
        held.version = texture.version;
        held.width = texture.width;
        held.height = texture.height;
        held.uses = 1;
        held.solid = pixels === null;
      }

      held.fill = held.solid ? texture.fill : 0;
      stats.textureCopies++;
      const at = base + held.offset;
      if (pixels) {
        all.set(pixels.subarray(0, held.bytes), at);
      } else {
        // Premultiplied ARGB as a word of RGBA bytes, red lowest.
        const fill = texture.fill;
        words[at >> 2] = (fill & 0xff00ff00) | ((fill >>> 16) & 0xff) | ((fill & 0xff) << 16);
      }
    }

    return true;
  }
}

/** The module takes whole dimensions within its limits and enough bytes for every texel. */
export function validTexture(texture: RasterTexture): boolean {
  const { width, height, pixels } = texture;
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= TEXTURE_SIDE &&
    height <= TEXTURE_SIDE &&
    (pixels === null || pixels.length >= width * height * 4)
  );
}

/** Even a smoothed sample of a solid colour needs only one texel. */
function copyBytes(texture: RasterTexture): number {
  return solid(texture) ? 4 : texture.width * texture.height * 4;
}

function solid(texture: RasterTexture): boolean {
  return texture.pixels === null && !texture.load;
}

/** Check the same properties as `sameTexture` against the stored description. */
function copied(held: Held, texture: RasterTexture): boolean {
  const one = solid(texture);

  return (
    held.generation === texture.generation &&
    held.version === texture.version &&
    held.width === texture.width &&
    held.height === texture.height &&
    held.solid === one &&
    (!one || held.fill === texture.fill)
  );
}

/** A draw cannot give two different meanings to the same texture id. */
export function sameTexture(a: RasterTexture, b: RasterTexture): boolean {
  return (
    a.generation === b.generation &&
    a.version === b.version &&
    a.width === b.width &&
    a.height === b.height &&
    solid(a) === solid(b) &&
    (!solid(a) || a.fill === b.fill)
  );
}
