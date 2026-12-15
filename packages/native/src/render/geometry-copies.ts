// The raster instance keeps large immutable geometries after its textures.
// Repartitioning for textures, or running out of room for new geometry,
// costs a fresh copy. A draw's rows and commands always travel with it.
export const MIN_COPY = 16 << 10;
export const MAX_COPY = 4 << 20;

interface Block {
  offset: number;
  bytes: number;
  ready: boolean;
  /** A fill without a texture omits the same geometry's texels. */
  other?: Block;
}

/** The arena rounds the kept region and the input to 16 bytes each. */
function aligned(bytes: number): number {
  return (bytes + 15) & ~15;
}

export class GeometryCopies {
  private held = new WeakMap<object, Block>();
  size = 0;
  /** Bytes placed in the input itself on a retry without kept copies. */
  inputBytes = 0;
  readonly blocks: Block[] = [];
  private readonly fills: number[] = [];
  private readonly keys: object[] = [];
  private readonly sizes: number[] = [];

  offer(fill: number, key: object, bytes: number): void {
    this.fills.push(fill);
    this.keys.push(key);
    this.sizes.push(bytes);
  }

  /** Whether the draw has blocks whose layout a retry can change. */
  get offered(): boolean {
    return this.keys.length > 0;
  }

  /** After the draw, let go of every key, keeping only the weak references. */
  forget(): void {
    this.inputBytes = 0;
    this.blocks.length = 0;
    this.fills.length = this.keys.length = this.sizes.length = 0;
  }

  /** The instance or its kept geometry is gone. Keep this draw's offers for a retry. */
  reset(): void {
    this.inputBytes = 0;
    this.blocks.length = 0;
    this.held = new WeakMap();
    this.size = 0;
  }

  /** Bytes to leave out of the input. Worker inputs must be self-contained. */
  plan(threads: boolean, retry: boolean, kept: number, bytes: number): number {
    if (this.inputBytes || (this.size && (threads || retry))) {
      this.reset();
    }

    if (!retry || !this.offered) {
      return threads ? 0 : this.layout(false);
    }

    // Pack repeated blocks once in the input. If padding costs a whole
    // extra alignment unit, the caller's cold layout may still be smaller.
    const packed = this.layout(true);
    const total = aligned(kept) + aligned(bytes - packed);
    if (total === aligned(kept + bytes - packed)) {
      return packed;
    }

    this.reset();
    const cached = this.layout(false);
    if (aligned(kept + this.size) + aligned(bytes - cached) < total) {
      return cached;
    }

    this.reset();
    return this.layout(true);
  }

  private layout(inInput: boolean): number {
    if (inInput && this.keys.length < 2) {
      return 0;
    }

    const blocks = inInput ? new Map<object, Block>() : this.held;
    let size = this.size;
    let saved = 0;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i] as object;
      const bytes = this.sizes[i] as number;
      const first = blocks.get(key);
      let block = first;
      while (block && block.bytes !== bytes) {
        block = block.other;
      }

      if (!block) {
        if (!inInput && size + bytes > MAX_COPY) {
          if (this.size) {
            this.reset();
            return this.layout(false);
          }
          continue;
        }
        block = { offset: size, bytes, ready: false };
        if (first) {
          block.other = first;
        }
        size += bytes;
        blocks.set(key, block);
      }
      this.blocks[this.fills[i] as number] = block;
      saved += bytes;
    }

    if (inInput) {
      this.inputBytes = size;
      return saved - size;
    }

    this.size = size;
    return saved;
  }
}
