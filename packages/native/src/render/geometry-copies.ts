// The raster instance keeps large immutable geometries after its textures.
// Repartitioning for textures, or running out of room for new geometry,
// costs a fresh copy. A draw's rows and commands always travel with it.
export const MIN_COPY = 16 << 10;
export const MAX_COPY = 4 << 20;

interface Block {
  offset: number;
  bytes: number;
  ready: boolean;
}

export class GeometryCopies {
  private held = new WeakMap<object, Block>();
  size = 0;
  readonly blocks: Block[] = [];
  private readonly fills: number[] = [];
  private readonly keys: object[] = [];
  private readonly sizes: number[] = [];

  offer(fill: number, key: object, bytes: number): void {
    this.fills.push(fill);
    this.keys.push(key);
    this.sizes.push(bytes);
  }

  /** After the draw, let go of every key, keeping only the weak references. */
  forget(): void {
    this.blocks.length = 0;
    this.fills.length = this.keys.length = this.sizes.length = 0;
  }

  /** The instance or its kept geometry is gone. Keep this draw's offers for a retry. */
  reset(): void {
    this.blocks.length = 0;
    this.held = new WeakMap();
    this.size = 0;
  }

  /** The bytes to leave out of the input, none on the last try for memory. */
  plan(alone: boolean): number {
    if (alone) {
      this.reset();
      return 0;
    }

    const retry = this.size !== 0;
    let saved = 0;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i] as object;
      const bytes = this.sizes[i] as number;
      let block = this.held.get(key);
      if (!block || block.bytes !== bytes) {
        if (this.size + bytes > MAX_COPY) {
          if (retry) {
            this.reset();
            return this.plan(false);
          }
          continue;
        }
        block = { offset: this.size, bytes, ready: false };
        this.size += bytes;
        this.held.set(key, block);
      }
      this.blocks[this.fills[i] as number] = block;
      saved += bytes;
    }
    return saved;
  }
}
