/** What a registry holds as its owner holds it: its id, and the generation the id had. */
export interface Handle {
  id: number;
  generation: number;
}

/**
 * Ids for what a frame may name, handed out and taken back: a reused id is
 * a new generation, which an old handle does not name; what goes unused
 * for its idle frames is removed; the backend takes what was removed since
 * it last looked. Geometries, textures and kept outputs are each one.
 */
export class Registry {
  private readonly generations: number[] = [];
  private readonly usedAt: number[] = [];
  /** The run each id was last used in (executed). */
  private readonly usedRun: number[] = [];
  private readonly idleFrames: number[] = [];
  private readonly held: boolean[] = [];
  private readonly free: number[] = [];
  /** Removed since the backend last took them. */
  removed: number[] = [];
  frame = 0;
  /** How many times what was named has been drawn: a frame, or a pass drawn alone. */
  private run = 0;

  /** Scratch for long change lists between frames, allocated on first use. */
  private listed: Uint8Array | null = null;

  /**
   * A hidden stage can leave many CPU draws between GPU frames. Keep
   * each kind of change separately, so a reused id still has both its
   * removal and its addition. The backend reads the latest data by id.
   */
  compactChanges(): void {
    this.compact(this.removed);
  }

  /** Amortize the scan over at least as many new changes as can survive it. */
  protected compact(changes: number[]): void {
    if (changes.length <= 256 || changes.length <= 2 * this.size) {
      return;
    }
    if (!this.listed || this.listed.length < this.size) {
      this.listed = new Uint8Array(this.size * 2);
    }
    const seen = this.listed;
    let length = 0;
    for (const id of changes) {
      if (!seen[id]) {
        seen[id] = 1;
        changes[length++] = id;
      }
    }

    changes.length = length;
    for (const id of changes) {
      seen[id] = 0;
    }
  }

  /** A new id, removed once unused for `idle` frames. */
  protected allocate(idle: number): Handle {
    const id = this.free.pop() ?? this.held.length;
    this.held[id] = true;
    this.generations[id] = (this.generations[id] ?? 0) + 1;
    this.usedAt[id] = this.frame;
    this.usedRun[id] = this.run;
    this.idleFrames[id] = idle;
    return { id, generation: this.generations[id] };
  }

  /** Whether `handle` still names what it was given for. */
  alive(handle: Handle): boolean {
    return this.held[handle.id] === true && this.generations[handle.id] === handle.generation;
  }

  /** Whether `id` names anything now. */
  holds(id: number): boolean {
    return this.held[id] === true;
  }

  /** The generation `id` has, or had when it was last let go of; 0 for one never handed out. */
  generation(id: number): number {
    return this.generations[id] ?? 0;
  }

  /** How many ids there have been, the free ones among them. */
  get size(): number {
    return this.held.length;
  }

  /** How many ids name something now. */
  get count(): number {
    return this.held.length - this.free.length;
  }

  /** `id` let go of after `idle` unused frames, where that is fewer than it was given. */
  idleWithin(id: number, idle: number): void {
    if (this.held[id] && idle < this.idleFrames[id]) {
      this.idleFrames[id] = idle;
    }
  }

  /**
   * `id` let go of after `idle` unused frames, more or fewer than before:
   * Infinity keeps it till it is removed, as a texture that alone holds what
   * was drawn into it is kept.
   */
  idleFor(id: number, idle: number): void {
    if (this.held[id]) {
      this.idleFrames[id] = idle;
    }
  }

  /** How many unused frames `id` is let go of after. */
  idleOf(id: number): number {
    return this.idleFrames[id] ?? 0;
  }

  /** The frame `id` was last used in. */
  usedIn(id: number): number {
    return this.usedAt[id] ?? -1;
  }

  /** `id` used this frame. */
  use(id: number): void {
    this.usedAt[id] = this.frame;
    this.usedRun[id] = this.run;
  }

  /**
   * Whether `id` was used since what was named was last drawn: a draw not
   * yet executed may name it. Frames end it, and passes drawn alone between
   * them (executed), which a page drawing no frames, hidden, may run on.
   */
  usedSinceDrawn(id: number): boolean {
    return this.usedRun[id] === this.run;
  }

  /** What was named drawn by a pass alone, outside any frame (usedSinceDrawn). */
  executed(): void {
    this.run++;
  }

  remove(id: number): void {
    if (this.held[id]) {
      this.held[id] = false;
      this.removed.push(id);
      this.free.push(id);
      this.dropped(id);
    }
  }

  /** What `id` held, let go of as it is removed. */
  protected dropped(_id: number): void {}

  /** Everything let go of, as a lost context took it: the owners add it again. */
  lost(): void {
    for (let id = 0; id < this.held.length; id++) {
      this.remove(id);
    }
  }

  /** A frame ends: what went unused too long is let go of. */
  endFrame(): void {
    for (let id = 0; id < this.held.length; id++) {
      if (this.held[id] && this.frame - this.usedAt[id] > this.idleFrames[id]) {
        this.remove(id);
      }
    }

    this.frame++;
    this.run++;
  }
}
