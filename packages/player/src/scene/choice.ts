// The opt-in choice for BitmapData.draw in a WebGL view. A script may
// draw the same object into a new BitmapData each time. Learn from the
// object, and keep only its counters on each outstanding store write.
import { BitmapStore } from "../bitmap/bitmap.js";
import { drawBitmap } from "../bitmap/composite.js";
import type { DisplayObject } from "../display/displayobject.js";

const READS = 2;
const UPLOADS = 8;
const PRIOR = 12;
// Provisional cap in samples of the whole draw. Calibrate with bench.ts --readback.
const SAMPLE_BUDGET = 1024 * 1024;

interface Mode {
  cpu: boolean;
  last: number;
  consecutive: number;
  scored: boolean;
}

interface Write {
  mode: Mode;
  version: number;
  serial: number;
  /** Which GPU draw wrote the store, or 0 for a CPU draw. */
  gpu: number;
}

export class DrawChoice {
  private readonly modes = new WeakMap<DisplayObject, Mode>();
  private readonly writes = new WeakMap<BitmapStore, Write>();
  private serial = 0;
  /** The last 16 GPU writes, a bit set for each read back, newest first. */
  private history = 0;
  private recent = 0;
  private gpuWrites = 0;
  /** Which stores the walk took as sources, until the plan picks a backend. */
  private readonly sources: BitmapStore[] = [];
  private walking = false;
  private usedCpu = false;

  /** Counts for the player tests and bench.ts. */
  cpu = 0;
  gpu = 0;
  readbacks = 0;
  uploads = 0;
  checked = 0;
  fallbacks = 0;

  /** A snapshot already needs its pixels on the CPU. Only plain draws leave them on the GPU. */
  prefers(o: DisplayObject, store: BitmapStore | null, samples: number): boolean {
    if (!store) {
      return samples <= SAMPLE_BUDGET;
    }

    let mode = this.modes.get(o);
    if (!mode) {
      mode = {
        cpu: !store.newerOnGpu && this.recent >= PRIOR,
        last: 0,
        consecutive: 0,
        scored: false,
      };
      this.modes.set(o, mode);
    }

    return mode.cpu && samples <= SAMPLE_BUDGET;
  }

  /** A successful plain draw, after the store has its new version. */
  wrote(o: DisplayObject, store: BitmapStore, cpu: boolean): void {
    const mode = this.modes.get(o);
    if (!mode) {
      return;
    }

    if (!mode.scored || cpu !== mode.cpu) {
      mode.consecutive = 0;
    }

    mode.scored = false;
    mode.last = ++this.serial;
    if (!cpu) {
      this.recent -= this.history >>> 15;
      this.history = (this.history << 1) & 0xffff;
      this.gpuWrites++;
    }

    let write = this.writes.get(store);
    if (!write) {
      write = { mode, version: 0, serial: 0, gpu: 0 };
      this.writes.set(store, write);
    }

    write.mode = mode;
    write.serial = mode.last;
    write.version = store.version;
    write.gpu = cpu ? 0 : this.gpuWrites;
  }

  /** R: a successful readPixels before the result was shown or changed. */
  read(store: BitmapStore): void {
    const write = this.writes.get(store);
    if (!write?.gpu || write.version !== store.version) {
      return;
    }

    write.version = -1;
    this.readbacks++;
    const age = this.gpuWrites - write.gpu;
    if (age < 16) {
      this.history |= 1 << age;
      this.recent++;
    }

    this.score(write, false, READS);
  }

  private score(write: Write, cpu: boolean, threshold: number): void {
    const mode = write.mode;
    // A delayed read of an older store may count for the prior, but it
    // cannot complete a streak interrupted by a newer draw of this object.
    if (write.serial === mode.last && mode.cpu === cpu) {
      mode.scored = true;
      if (++mode.consecutive >= threshold) {
        mode.cpu = !cpu;
        mode.consecutive = 0;
      }
    }
  }

  /** A store taken for a texture. A bitmap draw may still take it on the CPU. */
  source(store: BitmapStore): void {
    const write = this.writes.get(store);
    if (write?.version === store.version) {
      if (this.walking) {
        this.sources.push(store);
      } else {
        this.shown(store, write);
      }
    }
  }

  private shown(store: BitmapStore, write: Write): void {
    write.version = -1;
    // U: a CPU result uploaded with no intervening read of its pixels.
    if (!write.gpu && store.lastRead !== store.version) {
      this.uploads++;
      this.score(write, true, UPLOADS);
    }
  }

  begin(): void {
    this.walking = true;
    this.usedCpu = false;
  }

  drawnOnCpu(): void {
    this.usedCpu = true;
    this.cpu++;
  }

  end(): void {
    this.walking = false;
    if (!this.usedCpu) {
      this.gpu++;
    }

    for (const store of this.sources) {
      const write = this.writes.get(store);
      if (write?.version === store.version) {
        if (this.usedCpu) {
          write.version = -1;
        } else {
          this.shown(store, write);
        }
      }
    }

    this.sources.length = 0;
  }

  check(
    cpu: Uint32Array,
    gpu: Uint32Array,
    width: number,
    height: number,
    rects: readonly number[],
  ): void {
    checkDraw(cpu, gpu, width, height, rects);
    this.checked++;
  }

  /** The same plain source over as drawObject takes for a snapshot. */
  composite(
    store: BitmapStore,
    pixels: Uint32Array,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    const at = { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
    drawBitmap(
      store,
      new BitmapStore(w, h, true, 0, pixels),
      at,
      null,
      "normal",
      null,
      false,
      false,
      "drawing",
    );
  }
}

/** SwiftShader bounds from check-drawer.ts. A filtered layer only relaxes its own pixels. */
function checkDraw(
  cpu: Uint32Array,
  gpu: Uint32Array,
  width: number,
  height: number,
  rects: readonly number[],
): void {
  if (cpu.length !== width * height || cpu.length !== gpu.length) {
    throw new Error("CPU bitmap draw has a different size from WebGL");
  }

  let inside: Uint8Array | null = null;
  let outliers = 0;
  for (let i = 0; i < cpu.length; i++) {
    if (cpu[i] === gpu[i]) {
      continue;
    }

    if (rects.length && !inside) {
      inside = new Uint8Array(cpu.length);
      for (let r = 0; r < rects.length; r += 4) {
        const left = Math.max(0, rects[r]);
        const right = Math.min(width, rects[r] + rects[r + 2]);
        const bottom = Math.min(height, rects[r + 1] + rects[r + 3]);
        for (let y = Math.max(0, rects[r + 1]); y < bottom && left < right; y++) {
          inside.fill(1, y * width + left, y * width + right);
        }
      }
    }

    for (let shift = 0; shift < 32; shift += 8) {
      const d = Math.abs(((cpu[i] >>> shift) & 255) - ((gpu[i] >>> shift) & 255));
      if (d > (inside?.[i] ? 8 : 0)) {
        throw new Error(
          `CPU bitmap draw differs from WebGL at (${i % width}, ${Math.floor(i / width)}) by ${d}`,
        );
      }
      outliers += d > 3 ? 1 : 0;
    }
  }

  if (inside && outliers && outliers * 1000 > inside.reduce((a, b) => a + b, 0)) {
    throw new Error(`CPU bitmap draw differs from WebGL in ${outliers} filtered channels past 3`);
  }
}
