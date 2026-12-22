// A raster kernel's draws shared among threads (raster-pool.ts): random
// scenes large enough to be shared, of flat and three-colour fills,
// bitmaps read each way, gradients' ramps, masks, layers in blend modes and
// layers begun holding a texture, drawn alone and on 2, 4 and 8 threads,
// byte for byte the same, as textures change, are let go of and come back;
// the bands a thread fails or never takes drawn by the caller; and the
// threads' lifetime, from the first large draw to `dispose`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  RASTER_GL_ADD,
  RASTER_GL_MULTIPLY,
  RASTER_GL_OFF,
  RASTER_GL_OVER,
  RASTER_MIRROR,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  RasterKernel,
  type RasterTarget,
  type RasterTexture,
  type RasterThread,
  type RasterThreadHost,
  serveRasterThread,
} from "@swf2es/native/render";
import { nodeRasterThreads } from "@swf2es/player-hosts/node";

let seed = 1;
function random(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 2 ** 32;
}

function below(n: number): number {
  return Math.floor(random() * n);
}

function identityRow(): Float32Array {
  const floats = new Float32Array(16);
  floats[0] = 1;
  floats[3] = 1;
  floats.fill(1, 8, 12);
  return floats;
}

/** A row that turns and scales about the origin, and moves, its colour transform random. */
function randomRow(): Float32Array {
  const floats = identityRow();
  const turn = random() * Math.PI * 2;
  const scale = 0.5 + random();
  floats[0] = Math.cos(turn) * scale;
  floats[1] = Math.sin(turn) * scale;
  floats[2] = -Math.sin(turn) * scale;
  floats[3] = Math.cos(turn) * scale;
  floats[4] = random() * 40 - 20;
  floats[5] = random() * 40 - 20;
  if (random() < 0.3) {
    floats[8] = random() * 1.5;
    floats[11] = random();
    floats[12] = random() * 0.2;
  }

  return floats;
}

interface Shape {
  positions: Float32Array;
  colors: Uint32Array;
  indices: Uint32Array;
  texels: Float32Array;
}

/** A fan of `points` about a centre within `w` by `h`, its colours one or each its own. */
function fan(w: number, h: number, points: number): Shape {
  const cx = random() * w;
  const cy = random() * h;
  const r = 10 + random() * Math.min(w, h) * 0.4;
  const positions = [cx, cy];
  const texels = [random() * 8, random() * 8];
  const one = (random() * 2 ** 32) >>> 0;
  const each = random() < 0.4;
  const colors = [one];
  const indices: number[] = [];
  for (let i = 0; i <= points; i++) {
    const t = (i / points) * Math.PI * 2;
    const wobble = 0.6 + 0.4 * Math.sin(t * 3 + cx);
    positions.push(cx + Math.cos(t) * r * wobble, cy + Math.sin(t) * r * wobble);
    texels.push(random() * 16 - 4, random() * 16 - 4);
    colors.push(each ? (random() * 2 ** 32) >>> 0 : one);
    if (i > 0) {
      indices.push(0, i, i + 1);
    }
  }

  return {
    positions: Float32Array.from(positions),
    colors: Uint32Array.from(colors),
    indices: Uint32Array.from(indices),
    texels: Float32Array.from(texels),
  };
}

/** The scenes' bitmaps, by id: each a version a change of its pixels, some of one colour. */
const bitmaps = new Map<number, RasterTexture>();

function bitmap(id: number): RasterTexture {
  let texture = bitmaps.get(id);
  if (!texture || random() < 0.15) {
    const width = 1 + below(40);
    const height = 1 + below(40);
    const solid = random() < 0.2;
    const pixels = solid ? null : new Uint8Array(width * height * 4);
    if (pixels) {
      for (let i = 0; i < pixels.length; i += 4) {
        const a = below(256);
        pixels[i] = below(a + 1);
        pixels[i + 1] = below(a + 1);
        pixels[i + 2] = below(a + 1);
        pixels[i + 3] = a;
      }
    }

    texture = {
      id,
      generation: 1,
      version: (texture?.version ?? 0) + 1,
      width,
      height,
      pixels,
      fill: 0xff336699,
    };
    bitmaps.set(id, texture);
  }

  return texture;
}

/** A gradient's ramp, 256 by 1, read on the row's line. */
function ramp(id: number): RasterTexture {
  const pixels = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) {
    pixels.set([i, 255 - i, (i * 7) & 255, 255], i * 4);
  }

  return { id, generation: 1, version: 1, width: 256, height: 1, pixels, fill: 0 };
}

const RAMP = ramp(100);
const GLS = [RASTER_GL_OFF, RASTER_GL_OVER, RASTER_GL_ADD, RASTER_GL_MULTIPLY];

function blend(): RasterBlend {
  return {
    gl: GLS[below(GLS.length)] as number,
    mode: below(14),
    fresh: random() < 0.5,
    solid: random() < 0.3,
    below: below(4),
    rows: null,
    row: 0,
  };
}

/** One step of a scene: what it names of the kernel, in order. */
type Step = (kernel: RasterKernel) => void;

/** A random scene over a `w` by `h` target at `n` samples a side: its steps. */
function scene(w: number, h: number, n: number): Step[] {
  const steps: Step[] = [];
  // Each changed or not as the scene begins: one id is one texture throughout a draw.
  const textures = [0, 1, 2, 3].map(bitmap);
  const fills = (count: number, masks: number) => {
    for (let k = 0; k < count; k++) {
      const shape = fan(w, h, 6 + below(30));
      const row = random() < 0.5 ? identityRow() : randomRow();
      const kind = below(4);
      const snap = random() < 0.3 ? RASTER_SNAP : 0;
      if (kind === 0) {
        const texture = textures[below(4)] as RasterTexture;
        const flags = [0, RASTER_SMOOTH, RASTER_REPEAT, RASTER_MIRROR | RASTER_SMOOTH][below(4)];
        steps.push((kernel) =>
          kernel.fill(
            shape.positions,
            shape.colors,
            shape.indices,
            row,
            0,
            (flags as number) | snap,
            shape.texels,
            texture,
            masks,
          ),
        );
      } else if (kind === 1) {
        const line = identityRow();
        line[6] = 0.5;
        steps.push((kernel) =>
          kernel.fill(
            shape.positions,
            shape.colors,
            shape.indices,
            line,
            0,
            snap,
            shape.texels,
            RAMP,
            masks,
          ),
        );
      } else {
        steps.push((kernel) =>
          kernel.fill(
            shape.positions,
            shape.colors,
            shape.indices,
            row,
            0,
            snap,
            null,
            null,
            masks,
          ),
        );
      }
    }
  };

  fills(8 + below(12), 0);
  if (random() < 0.6) {
    const mask = fan(w, h, 12);
    steps.push((kernel) => kernel.mask(mask.positions, mask.indices, identityRow(), 0, 0, 0, true));
    fills(4 + below(6), 1);
    steps.push((kernel) =>
      kernel.mask(mask.positions, mask.indices, identityRow(), 0, 0, 0, false),
    );
  }

  for (let layers = below(3); layers > 0; layers--) {
    // A layer on whole blocks of `coarse` samples, within or across the target's samples.
    // Halved to blocks of the target's samples, as a filtered layer of no filters is.
    const coarse = n > 1 && random() < 0.5 ? n : 1;
    const block = n;
    const x = (below(w) - 10) * n;
    const y = (below(h) - 10) * n;
    const rect = {
      x: Math.floor(x / block) * block,
      y: Math.floor(y / block) * block,
      width: (1 + below(w / 2)) * block,
      height: (1 + below(h / 2)) * block,
    };
    const view = [
      (2 * n) / rect.width,
      (2 * n) / rect.height,
      -1 - (2 * rect.x) / rect.width,
      -1 - (2 * rect.y) / rect.height,
    ];
    const stage = [rect.x, rect.y, 1, 1 / n];
    let held: RasterTexture | null = null;
    if (coarse > 1 && random() < 0.5) {
      const width = rect.width / n;
      const height = rect.height / n;
      const pixels = new Uint8Array(width * height * 4);
      for (let i = 0; i < pixels.length; i += 4) {
        const a = below(256);
        pixels.set([below(a + 1), below(a + 1), below(a + 1), a], i);
      }

      // A filtered layer's output: a texture of its own each draw, let go of after it.
      held = { id: 1000 + below(1000), generation: 1, version: 1, width, height, pixels, fill: 0 };
    }

    const b = blend();
    steps.push((kernel) => kernel.layer(rect, view, stage, held, held ? n : 1));
    fills(2 + below(6), 0);
    steps.push((kernel) => {
      kernel.composite(b, 0, coarse);
      if (held) {
        kernel.dropTexture(held.id);
      }
    });
  }

  return steps;
}

function drawScene(kernel: RasterKernel, target: RasterTarget, steps: Step[]): Uint32Array {
  const out = new Uint32Array(target.width * target.height);
  kernel.begin(target);
  for (const step of steps) {
    step(kernel);
  }

  assert.ok(kernel.finish(out), "a draw refused");
  return out;
}

/** A target of about a million samples or more, so that the draw is shared. */
function bigTarget(): RasterTarget {
  const n = [1, 2, 4][below(3)] as number;
  const side = Math.ceil(1024 / n) + below(200);
  const width = side + below(100);
  const height = side;
  return {
    width,
    height,
    samples: n,
    view: [2 / width, 2 / height, -1, -1],
    unit: 1,
    clear: random() < 0.5 ? 0 : 0x80402010,
  };
}

async function untilThreads(kernel: RasterKernel, count: number): Promise<void> {
  for (let tries = 0; kernel.threads < count; tries++) {
    assert.ok(tries < 500, `only ${kernel.threads} of ${count} threads loaded`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a draw is the same alone and shared among 2, 4 and 8 threads", async () => {
  const alone = new RasterKernel();
  const shared = [1, 3, 7].map((threads) => ({
    threads,
    kernel: new RasterKernel({ threads: nodeRasterThreads({ threads, minSamples: 0 }) }),
  }));
  try {
    // The first large draw starts the threads, which draw from a draw after they have loaded.
    const warm = bigTarget();
    const steps = scene(warm.width, warm.height, warm.samples);
    for (const { threads, kernel } of shared) {
      drawScene(kernel, warm, steps);
      await untilThreads(kernel, threads);
    }

    const before = shared.map(({ kernel }) => kernel.threadBands);

    for (let round = 0; round < 10; round++) {
      const target = bigTarget();
      const steps = scene(target.width, target.height, target.samples);
      const expected = drawScene(alone, target, steps);
      for (const { threads, kernel } of shared) {
        const drawn = drawScene(kernel, target, steps);
        assert.ok(
          drawn.every((pixel, i) => pixel === expected[i]),
          `round ${round}, ${threads + 1} threads`,
        );
      }

      // A bitmap let go of now and then, which the next scene to name copies in anew.
      if (random() < 0.3) {
        const id = below(4);
        alone.dropTexture(id);
        for (const { kernel } of shared) {
          kernel.dropTexture(id);
        }
      }
    }

    // Over the rounds, not each: a busy machine may leave a thread no band of a draw.
    shared.forEach(({ threads, kernel }, i) => {
      assert.ok(kernel.threadBands > (before[i] as number), `no band drawn on ${threads} threads`);
    });

    // Let go of as idle, then drawn again: the threads' instances made anew, the same pixels.
    const target = bigTarget();
    const again = scene(target.width, target.height, target.samples);
    const expected = drawScene(alone, target, again);
    for (const { kernel } of shared) {
      kernel.release();
      assert.deepEqual(drawScene(kernel, target, again), expected);
    }
  } finally {
    for (const { kernel } of shared) {
      kernel.dispose();
    }
  }
});

/**
 * Threads that run in this one: each draw posted is drawn there at once by
 * `draw`, before the caller claims a band.
 */
function inline(count: number, draw: (message: unknown, kernel: RasterKernel) => void) {
  const started: { posted: number; ended: boolean }[] = [];
  const host: RasterThreadHost = {
    threads: count,
    start(receive) {
      const kernel = new RasterKernel();
      const state = { posted: 0, ended: false };
      started.push(state);
      const thread: RasterThread = {
        post(message) {
          state.posted++;
          if (message === "ping") {
            receive("ready");
          } else if (message === "release") {
            kernel.release();
          } else {
            draw(message, kernel);
          }
        },
        terminate() {
          state.ended = true;
        },
      };
      return thread;
    },
  };

  return { host, started };
}

const onePixel: RasterTarget = {
  width: 1,
  height: 1,
  samples: 1,
  view: [2, 2, -1, -1],
  unit: 1,
  clear: 0xff336699,
};

function texturedPixel(
  fill: number,
  version: number,
  id = 1,
  pixels: Uint8Array | null = null,
  side = 1,
): Step {
  const quad = Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1);
  const texture: RasterTexture = {
    id,
    generation: 1,
    version,
    width: side,
    height: side,
    pixels,
    fill,
  };
  return (kernel) =>
    kernel.fill(
      quad,
      new Uint32Array(4).fill(~0),
      Uint32Array.of(0, 1, 2, 0, 2, 3),
      identityRow(),
      0,
      0,
      quad,
      texture,
    );
}

function overtaken(recycle: boolean): void {
  type Draw = Parameters<RasterKernel["drawShared"]>[0];
  const draws: Draw[] = [];
  const worker = new RasterKernel();
  const late = inline(1, (message) => {
    const draw = message as Draw;
    draws.push(draw);
    if (draws.length === 3) {
      worker.drawShared(draws[1] as Draw);
      worker.drawShared(draw);
    }
  });
  const kernel = new RasterKernel({ threads: { ...late.host, minSamples: 0 } });
  const red = [texturedPixel(0, 1, 1, Uint8Array.of(255, 0, 0, 255))];
  const blue = [texturedPixel(0, 2, recycle ? 3 : 1, Uint8Array.of(0, 0, 255, 255))];
  const steady = texturedPixel(0, 1, 2, Uint8Array.of(0, 255, 0, 255));
  try {
    drawScene(worker, onePixel, [steady]);
    assert.equal(drawScene(kernel, onePixel, [...red, steady])[0], 0xff00ff00);
    const first = draws[0] as Draw;
    const texture = first.textures[0];
    assert.ok(texture?.pixels);

    // The caller has closed the claims. Let the worker check the first
    // draw's sequence, then post the next just before it reads the pixels.
    let replaced = false;
    worker.drawShared({
      ...first,
      textures: [
        {
          ...texture,
          get pixels() {
            if (!replaced) {
              replaced = true;
              if (recycle) {
                kernel.dropTexture(1);
              }

              assert.equal(drawScene(kernel, onePixel, blue)[0], 0xff0000ff);
            }

            return texture.pixels;
          },
        },
        ...first.textures.slice(1),
      ],
    });

    // Check before the second message can drop the stale copy itself.
    assert.equal(worker.holdsTexture(1, 1, 1), false);
    assert.ok(worker.holdsTexture(2, 1, 1));
    assert.equal(draws[1]?.textures[0].pixels, texture.pixels);

    if (recycle) {
      assert.deepEqual(draws[1]?.drops, [1]);
      kernel.dropTexture(3);
    }

    // The second draw is stale by the time the worker gets to it.
    // Revisit the first version. Only the worker draws this pixel.
    assert.equal(drawScene(kernel, onePixel, red)[0], 0xffff0000);
    assert.equal(kernel.threadBands, 1);
    assert.equal(draws[2]?.textures[0].pixels, texture.pixels);
  } finally {
    kernel.dispose();
    worker.dispose();
  }
}

test("a worker overtaken while copying a reused texture cannot keep the wrong version", () => {
  overtaken(false);
});

test("a worker overtaken while copying a dropped texture cannot keep another id's pixels", () => {
  overtaken(true);
});

function recordedDraws() {
  type Draw = Parameters<RasterKernel["drawShared"]>[0];
  const draws: Draw[] = [];
  const threads = inline(1, (message, worker) => {
    draws.push(message as Draw);
    worker.drawShared(message as Draw);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });

  return { draws, kernel };
}

test("a bitmap only the caller's instance still holds is shared from there", () => {
  const { draws, kernel } = recordedDraws();
  const quad = Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1);
  const texture: RasterTexture = {
    id: 1,
    generation: 1,
    version: 1,
    width: 1,
    height: 1,
    pixels: Uint8Array.of(255, 0, 0, 255),
    fill: 0,
  };
  const lazy: Step = (kernel) =>
    kernel.fill(
      quad,
      new Uint32Array(4).fill(~0),
      Uint32Array.of(0, 1, 2, 0, 2, 3),
      identityRow(),
      0,
      0,
      quad,
      texture,
    );
  try {
    assert.equal(drawScene(kernel, onePixel, [lazy])[0], 0xffff0000);
    // As the CPU backend leaves a bitmap whose bytes only its owner can make again. A shared
    // copy that is current is used as it is, and one let go of is made from the instance's.
    texture.pixels = null;
    texture.load = () => assert.fail("asked the owner for pixels the instance holds");
    assert.equal(drawScene(kernel, onePixel, [lazy])[0], 0xffff0000);
    assert.equal(draws[1]?.textures[0].pixels, draws[0]?.textures[0].pixels);

    // The pool's copy goes, the instance's stays.
    (kernel as unknown as { pool: { drop(id: number): void } }).pool.drop(1);
    assert.equal(drawScene(kernel, onePixel, [lazy])[0], 0xffff0000);
    assert.deepEqual(
      new Uint8Array(draws[2]?.textures[0].pixels as SharedArrayBuffer),
      Uint8Array.of(255, 0, 0, 255),
    );
    assert.equal(kernel.threadBands, 3);

    // Changed, it is read from the owner once, by the caller.
    let loads = 0;
    texture.version = 2;
    texture.load = () => {
      loads++;
      return Uint8Array.of(0, 0, 255, 255);
    };
    assert.equal(drawScene(kernel, onePixel, [lazy])[0], 0xff0000ff);
    assert.equal(loads, 1);
    assert.equal(kernel.threadBands, 4);
  } finally {
    kernel.dispose();
  }
});

test("spare uploads are bounded, counted, released and reused only at the same size", () => {
  const { draws, kernel } = recordedDraws();
  const part = (id: number, side: number) =>
    texturedPixel(0, 1, id, new Uint8Array(side * side * 4).fill(255), side);
  try {
    drawScene(kernel, onePixel, [texturedPixel(0xff0000ff, 1, 0)]);
    const base = kernel.sharedBytes;
    const ids = [1, 2, 3, 4, 5];
    drawScene(
      kernel,
      onePixel,
      ids.map((id) => part(id, 1)),
    );
    assert.equal(kernel.sharedBytes, base + 5 * 4);
    for (const id of ids) {
      kernel.dropTexture(id);
    }

    assert.equal(kernel.sharedBytes, base + 4 * 4);
    drawScene(kernel, onePixel, [part(6, 200), part(7, 200)]);
    assert.equal(kernel.sharedBytes, base + 4 * 4 + 2 * 160000);
    kernel.dropTexture(6);
    kernel.dropTexture(7);
    assert.equal(kernel.sharedBytes, base + 160000);
    drawScene(kernel, onePixel, [part(8, 200)]);
    assert.equal(draws[3]?.textures[0].pixels, draws[2]?.textures[1].pixels);
    kernel.dropTexture(8);
    kernel.release();
    assert.equal(kernel.sharedBytes, 0);
    drawScene(kernel, onePixel, [part(9, 200)]);
    assert.notEqual(draws[4]?.textures[0].pixels, draws[3]?.textures[0].pixels);
  } finally {
    kernel.dispose();
  }
});

test("resizing an upload leaves its old buffer available to another texture", () => {
  const { draws, kernel } = recordedDraws();
  try {
    const red = texturedPixel(0, 1, 1, Uint8Array.of(255, 0, 0, 255));
    const large = texturedPixel(0, 2, 1, new Uint8Array(16).fill(255), 2);
    const blue = texturedPixel(0, 1, 2, Uint8Array.of(0, 0, 255, 255));
    assert.equal(drawScene(kernel, onePixel, [red])[0], 0xffff0000);
    assert.equal(drawScene(kernel, onePixel, [large, blue])[0], 0xff0000ff);
    assert.equal(draws[1]?.textures[1].pixels, draws[0]?.textures[0].pixels);
    assert.equal(drawScene(kernel, onePixel, [large])[0], 0xffffffff);
  } finally {
    kernel.dispose();
  }
});

test("spare uploads give way to live textures within the shared budget", () => {
  type Draw = Parameters<RasterKernel["drawShared"]>[0];
  const threads = inline(1, (message, worker) => {
    const draw = message as Draw;
    worker.drawShared(draw);
    const large = draw.textures.find((texture) => texture.id === 2);
    if (large?.pixels) {
      Object.defineProperty(large.pixels, "byteLength", { value: 32 << 20 });
    }
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  const red = texturedPixel(0, 1, 1, Uint8Array.of(255, 0, 0, 255));
  const blue = texturedPixel(0, 1, 2, Uint8Array.of(0, 0, 255, 255));
  try {
    drawScene(kernel, onePixel, [red, blue]);
    const full = kernel.sharedBytes - 4;
    kernel.dropTexture(1);
    assert.equal(drawScene(kernel, onePixel, [blue])[0], 0xff0000ff);
    assert.equal(kernel.sharedBytes, full);
    kernel.dropTexture(2);
    assert.equal(kernel.sharedBytes, full - (32 << 20));
  } finally {
    kernel.dispose();
  }
});

test("trimming a shared texture drops the worker's copy with it", () => {
  const held: boolean[] = [];
  const threads = inline(1, (message, worker) => {
    const draw = message as Parameters<RasterKernel["drawShared"]>[0];
    worker.drawShared(draw);
    if (!held.length) {
      // Make the first copy count as the entire shared budget without
      // allocating that many bytes in each of the three memories.
      const bytes = draw.textures[0].pixels;
      assert.ok(bytes);
      Object.defineProperty(bytes, "byteLength", { value: 32 << 20 });
    }
    held.push(worker.holdsTexture(1, 1, 1));
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  const red = [texturedPixel(0, 1, 1, Uint8Array.of(255, 0, 0, 255))];
  const blue = [texturedPixel(0, 1, 2, Uint8Array.of(0, 0, 255, 255))];
  assert.equal(drawScene(kernel, onePixel, red)[0], 0xffff0000);
  assert.equal(drawScene(kernel, onePixel, blue)[0], 0xff0000ff);
  kernel.dropTexture(1);
  assert.equal(drawScene(kernel, onePixel, blue)[0], 0xff0000ff);
  assert.equal(drawScene(kernel, onePixel, red)[0], 0xffff0000);
  assert.deepEqual(held, [true, false, false, true]);
  kernel.dispose();
});

test("a worker delayed through a wrap of the claim tag cannot draw the new bands", () => {
  for (const failOnce of [false, true]) {
    type Draw = Parameters<RasterKernel["drawShared"]>[0];
    let pending: Draw | undefined;
    let delivered = false;
    const late = inline(1, (message, worker) => {
      const draw = message as Draw;
      if (!pending) {
        pending = draw;
      } else if (pending.seq === draw.seq) {
        // The input is shared, but the delayed message still names the red texture.
        worker.drawShared(pending);
        delivered = true;
      }
    });
    const kernel = new RasterKernel({ threads: { ...late.host, minSamples: 0 } });
    assert.equal(drawScene(kernel, onePixel, [texturedPixel(0xffff0000, 1)])[0], 0xffff0000);
    for (let i = 1; i < 0x7fff; i++) {
      drawScene(kernel, onePixel, []);
    }

    if (failOnce) {
      // Refuse the new control block at the wrap. The retry still has to replace it.
      const original = globalThis.SharedArrayBuffer;
      try {
        globalThis.SharedArrayBuffer = new Proxy(original, {
          construct() {
            throw new RangeError("Out of memory");
          },
        });
        kernel.begin(onePixel);
        assert.equal(kernel.finish(new Uint32Array(1)), false);
      } finally {
        globalThis.SharedArrayBuffer = original;
      }
    }

    const green = [texturedPixel(0xff00ff00, 2)];
    assert.equal(drawScene(kernel, onePixel, green)[0], 0xff00ff00);
    const pixel = drawScene(kernel, onePixel, green);
    assert.ok(delivered);
    assert.equal(pixel[0], 0xff00ff00);
    assert.equal(kernel.threadBands, 0);
    kernel.dispose();
  }
});

test("a shared draw carries immutable triangles even when the caller can keep a copy", () => {
  const target: RasterTarget = {
    width: 256,
    height: 256,
    samples: 4,
    view: [1 / 128, 1 / 128, -1, -1],
    unit: 1,
    clear: 0,
  };
  const positions = new Float32Array(4096);
  positions.set([1, 0, 200, 0, 200, 256, 1, 256]);
  const colors = new Uint32Array(2048).fill(0xff0000ff);
  const indices = Uint32Array.of(0, 1, 2, 0, 2, 3);
  const key = {};
  const steps: Step[] = [
    (k) => k.fill(positions, colors, indices, identityRow(), 0, 0, null, null, 0, null, null, key),
  ];
  const alone = new RasterKernel();
  const expected = drawScene(alone, target, steps);
  assert.deepEqual(drawScene(alone, target, steps), expected);
  assert.equal(alone.geometryHits, 1);
  assert.equal(expected[1], 0xffff0000);
  const all = inline(1, (message, kernel) =>
    kernel.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
  );
  const shared = new RasterKernel({ threads: all.host });
  drawScene(shared, target, steps);
  const before = shared.threadBands;
  assert.deepEqual(drawScene(shared, target, steps), expected);
  assert.ok(shared.threadBands > before);
  assert.equal(shared.geometryHits, 0);

  // With only 300 KB for input, samples and setup, the two fills
  // have to share their geometry even in the workers' input.
  limitArena(shared, 300_000);
  const shifted = identityRow();
  shifted[4] = 50;
  const again: Step = (k) =>
    k.fill(positions, colors, indices, shifted, 0, 0, null, null, 0, null, null, key);
  const bands = shared.threadBands;
  const both = [...steps, again];
  assert.deepEqual(drawScene(shared, target, both), drawScene(alone, target, both));
  assert.ok(shared.threadBands > bands);
  assert.equal(shared.geometryHits, 1);
  assert.deepEqual(drawScene(shared, target, steps), expected);
  shared.dispose();
});

test("a repeated large draw skips the workers only while all its input is unchanged", () => {
  const target: RasterTarget = {
    ...onePixel,
    width: 256,
    height: 256,
    samples: 4,
    view: [1 / 128, 1 / 128, -1, -1],
  };
  const threads = inline(1, (message, worker) =>
    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
  );
  const kernel = new RasterKernel({ threads: threads.host });
  const positions = new Float32Array(16384);
  positions.set([1, 0, 200, 0, 200, 256, 1, 256]);
  const colors = new Uint32Array(8192).fill(~0);
  const indices = Uint32Array.of(0, 1, 2, 0, 2, 3);
  const rows = new Float32Array(32);
  rows.set(identityRow(), 16);
  const texture: RasterTexture = {
    id: 1,
    generation: 1,
    version: 1,
    width: 1,
    height: 1,
    pixels: Uint8Array.of(255, 0, 0, 255),
    fill: 0,
  };
  const fill: Step = (k) => k.fill(positions, colors, indices, rows, 1, 0, null, texture);
  function repeated(): Uint32Array {
    const expected = drawScene(new RasterKernel(), target, [fill]);
    const before = kernel.threadBands;
    assert.deepEqual(drawScene(kernel, target, [fill]), expected);
    assert.ok(kernel.threadBands > before);
    const out = drawScene(kernel, target, [fill]);
    assert.deepEqual(out, expected);
    const drawn = kernel.threadBands;
    out.fill(0);
    assert.deepEqual(drawScene(kernel, target, [fill]), expected);
    assert.equal(kernel.threadBands, drawn);

    return expected;
  }

  assert.equal(repeated()[1], 0xffff0000);
  // Only a retained texel changes. The address in the commands stays the same.
  texture.version++;
  texture.pixels = Uint8Array.of(0, 0, 255, 255);
  assert.equal(repeated()[1], 0xff0000ff);
  rows[20] = 4;
  assert.equal(repeated()[1], target.clear);
  target.clear = 0xff336600;
  assert.equal(repeated()[1], target.clear);
  positions[0] = 19;
  assert.equal(repeated()[5], target.clear);

  // The result cannot stand in for a lost texture or keep the worker's old copy alive.
  kernel.dropTexture(texture.id);
  texture.pixels = null;
  texture.load = () => null;
  kernel.begin(target);
  fill(kernel);
  assert.equal(kernel.finish(new Uint32Array(256 * 256)), false);
  const green = Uint8Array.of(0, 255, 0, 255);
  texture.load = () => green;
  assert.equal(drawScene(kernel, target, [fill])[25], 0xff00ff00);
  texture.pixels = green;
  delete texture.load;
  assert.equal(repeated()[25], 0xff00ff00);
  kernel.release();
  assert.equal(repeated()[25], 0xff00ff00);

  // The drawing plus its result cross 4 MiB even though each fits separately.
  target.stageFrame = true;
  target.width = target.height = 512;
  target.view = [1 / 256, 1 / 256, -1, -1];
  texture.width = 1024;
  texture.height = 768;
  texture.version++;
  texture.pixels = new Uint8Array(texture.width * texture.height * 4).fill(255);
  for (let i = 0; i < 4; i++) {
    const before = kernel.threadBands;
    assert.equal(drawScene(kernel, target, [fill])[25], 0xffffffff);
    assert.ok(kernel.threadBands > before);
  }

  kernel.dispose();
});

test("a worker draws both outlines of a glyph run, packed across the bands", () => {
  const target: RasterTarget = {
    width: 256,
    height: 256,
    samples: 4,
    view: [1 / 128, 1 / 128, -1, -1],
    unit: 1,
    clear: 0,
  };
  // Square and triangle. The first segment is unused and falls out of the copy.
  const outlines = Float32Array.of(
    0,
    0,
    0,
    0,
    0,
    0,
    8,
    0,
    8,
    0,
    8,
    8,
    8,
    8,
    0,
    8,
    0,
    8,
    0,
    0,
    0,
    0,
    8,
    0,
    8,
    0,
    0,
    8,
    0,
    8,
    0,
    0,
  );
  const vertices = new Float32Array(8 * 18);
  for (let i = 0; i < 8; i++) {
    const right = i % 4 === 1 || i % 4 === 2;
    const bottom = i % 4 >= 2;
    vertices.set(
      [
        0,
        0,
        i < 4 ? 8 : 136,
        80,
        64,
        64,
        right ? 8 : 0,
        bottom ? 8 : 0,
        right ? 1 : -1,
        bottom ? 1 : -1,
        i < 4 ? 1 : 5,
        i < 4 ? 4 : 3,
        12,
        96,
        1,
        0,
        0,
        1,
      ],
      i * 18,
    );
  }

  const glyphs = { vertices, mode: new Float32Array(4), table: new Float32Array(48 * 4) };
  const indices = Uint32Array.of(0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7);
  const steps: Step[] = [(kernel) => kernel.glyphs(glyphs, indices, identityRow(), 0, outlines, 8)];
  const expected = drawScene(new RasterKernel(), target, steps);
  assert.equal(expected[150 * 256 + 90], 0xffff0000);
  assert.equal(expected[100 * 256 + 150], 0xffff0000);
  assert.equal(expected[150 * 256 + 220], 0);
  const all = inline(1, (message, kernel) =>
    kernel.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
  );
  const shared = new RasterKernel({ threads: all.host });
  // Keep a texture on the caller alone. Its input now lies at a different
  // address from the worker's, so missing relocation cannot pass by chance.
  const quad = Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1);
  const texture: RasterTexture = {
    id: 1,
    generation: 1,
    version: 1,
    width: 8,
    height: 8,
    pixels: new Uint8Array(256),
    fill: 0,
  };
  drawScene(shared, { ...target, width: 1, height: 1 }, [
    (k) =>
      k.fill(quad, new Uint32Array(4), indices.subarray(0, 6), identityRow(), 0, 0, quad, texture),
  ]);
  assert.equal(shared.textureBytes, 256);
  drawScene(shared, target, steps);
  const before = shared.threadBands;
  assert.deepEqual(drawScene(shared, target, steps), expected);
  assert.ok(shared.threadBands > before);
  shared.dispose();
});

test("bands a thread draws are taken from it, and those it fails drawn by the caller", () => {
  const target = bigTarget();
  const steps = scene(target.width, target.height, target.samples);
  const expected = drawScene(new RasterKernel(), target, steps);

  // A thread that draws every band before the caller claims one.
  const all = inline(1, (message, kernel) =>
    kernel.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
  );
  const greedy = new RasterKernel({ threads: all.host });
  drawScene(greedy, target, steps);
  const before = greedy.threadBands;
  assert.deepEqual(drawScene(greedy, target, steps), expected);
  assert.ok(greedy.threadBands > before);

  // One that claims a band and fails it: the caller draws it.
  const failing = inline(1, (message) => {
    const draw = message as { seq: number; control: SharedArrayBuffer; states: SharedArrayBuffer };
    const control = new Int32Array(draw.control);
    const word = Atomics.load(control, 0);
    if (Atomics.compareExchange(control, 0, word, word + 1) === word) {
      Atomics.store(new Int32Array(draw.states), (word & 0xffff) * 3, 2);
      Atomics.add(control, 1, 1);
    }
  });
  const failed = new RasterKernel({ threads: failing.host });
  drawScene(failed, target, steps);
  assert.deepEqual(drawScene(failed, target, steps), expected);
  assert.equal(failed.threadBands, 0);

  // Disposed, the threads are ended, and the next draw is drawn alone.
  greedy.dispose();
  failed.dispose();
  assert.ok(all.started.every((thread) => thread.ended));
  assert.ok(failing.started.every((thread) => thread.ended));
  const posted = all.started[0]?.posted;
  assert.deepEqual(drawScene(greedy, target, steps), expected);
  assert.equal(all.started[0]?.posted, posted);
  assert.equal(greedy.threads, 0);
});

test("a small draw is drawn alone, and no thread starts till a large one comes", () => {
  const threads = inline(2, () => assert.fail("a small draw was posted"));
  const kernel = new RasterKernel({ threads: threads.host });
  const small: RasterTarget = {
    width: 64,
    height: 64,
    samples: 4,
    view: [1 / 32, 1 / 32, -1, -1],
    unit: 1,
    clear: 0,
  };
  drawScene(kernel, small, scene(64, 64, 4));
  assert.equal(threads.started.length, 0);
  kernel.dispose();
});

test("where memory is not shared between threads, none starts and the draw is drawn alone", () => {
  const scope = globalThis as { crossOriginIsolated?: boolean };
  const was = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  scope.crossOriginIsolated = false;
  try {
    const threads = inline(2, () => assert.fail("a draw was posted"));
    const kernel = new RasterKernel({ threads: threads.host });
    const target = bigTarget();
    const steps = scene(target.width, target.height, target.samples);
    assert.deepEqual(
      drawScene(kernel, target, steps),
      drawScene(new RasterKernel(), target, steps),
    );
    assert.equal(threads.started.length, 0);
    kernel.dispose();
  } finally {
    if (was) {
      Object.defineProperty(globalThis, "crossOriginIsolated", was);
    } else {
      delete scope.crossOriginIsolated;
    }
  }
});

test("node stays up to load the threads and exits with them idle", () => {
  const script = `
    import { RasterKernel } from "@swf2es/native/render";
    import { nodeRasterThreads } from "@swf2es/player-hosts/node";
    const kernel = new RasterKernel({ threads: nodeRasterThreads({ threads: 1 }) });
    console.log(await kernel.startThreads());
  `;
  function check(flags: string[], env = process.env) {
    const child = spawnSync(process.execPath, [...flags, "-e", script], {
      cwd: new URL(".", import.meta.url),
      env,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), "1");
  }

  check([]);
  check(["--expose-gc"]);
  check(["--input-type=module", "--expose-gc"]);
  check(["--input_type=module"]);
  check([], { ...process.env, NODE_OPTIONS: "--input-type=module" });
  // A preload may post to the main thread before the kernel is ready.
  const preload = `
    import { parentPort } from "node:worker_threads";
    if (parentPort) {
      parentPort.postMessage("preloading");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  `;
  check([`--import=data:text/javascript,${encodeURIComponent(preload)}`]);
});

test("threads started ahead load, and exit as their kernel is disposed", async () => {
  const exits: Promise<void>[] = [];
  const node = nodeRasterThreads({ threads: 2 });
  const host: RasterThreadHost = {
    threads: node.threads,
    start(receive, failed) {
      let exited!: () => void;
      exits.push(new Promise((resolve) => (exited = resolve)));
      return node.start(receive, () => {
        failed();
        exited();
      });
    },
  };
  const kernel = new RasterKernel({ threads: host });
  // Started ahead of any draw.
  assert.equal(await kernel.startThreads(), 2);
  assert.equal(kernel.threads, 2);
  kernel.dispose();
  await Promise.all(exits);
  assert.equal(kernel.threads, 0);
});

/** The kernel's instance's exports, as a test replaces one of them. */
function exportsOf(kernel: RasterKernel): Record<string, unknown> {
  return (kernel as unknown as { wasm: Record<string, unknown> }).wasm;
}

test("a band the caller fails ends the draw at once, and the threads draw the next", () => {
  const target = bigTarget();
  const steps = scene(target.width, target.height, target.samples);
  const expected = drawScene(new RasterKernel(), target, steps);
  // A thread that takes no band, so that the caller claims every one.
  const idle = inline(1, () => {});
  const kernel = new RasterKernel({ threads: idle.host });
  drawScene(kernel, target, steps);

  for (const fail of [
    () => 0,
    // As a trap throws: the test's lib has no WebAssembly.RuntimeError type.
    () => {
      throw new Error("unreachable");
    },
  ]) {
    const wasm = exportsOf(kernel);
    (kernel as unknown as { wasm: Record<string, unknown> }).wasm = { ...wasm, rasterBandAt: fail };
    const started = Date.now();
    kernel.begin(target);
    for (const step of steps) {
      step(kernel);
    }

    assert.equal(kernel.finish(new Uint32Array(target.width * target.height)), false);
    assert.ok(Date.now() - started < 1000, "the caller waited for a band it had claimed");
    (kernel as unknown as { wasm: Record<string, unknown> | null }).wasm = kernel.held
      ? wasm
      : null;
    assert.equal(kernel.threads, 1, "sharing ended");
    assert.deepEqual(drawScene(kernel, target, steps), expected);
  }

  kernel.dispose();
});

test("a failed post leaves the earlier worker's bands and later draws intact", () => {
  let posts = 0;
  const threads = inline(2, (message, worker) => {
    if (++posts === 2) {
      throw new Error("Cannot post the draw");
    }

    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  for (const version of [1, 2]) {
    const color = 0xff000000 + version;
    assert.equal(drawScene(kernel, onePixel, [texturedPixel(color, version)])[0], color);
    assert.equal(kernel.threads, 1);
    assert.equal(kernel.threadBands, version);
    assert.ok(threads.started[1]?.ended);
  }

  kernel.dispose();
  assert.ok(threads.started.every((thread) => thread.ended));
});

test("a failed release or termination cannot strand a thread or pending startup", {
  timeout: 2000,
}, async () => {
  let started = 0;
  let ended = 0;
  const host: RasterThreadHost = {
    threads: 3,
    start(receive) {
      const id = started++;
      return {
        post(message) {
          if (message === "ping" && id === 0) {
            receive("ready");
          } else if (message === "release") {
            throw new Error("Cannot post the release");
          }
        },
        terminate() {
          ended++;
          if (id !== 1) {
            throw new Error("Already ended");
          }
        },
      };
    },
  };
  const kernel = new RasterKernel({ threads: host });
  const loading = kernel.startThreads();
  assert.equal(kernel.threads, 1);
  kernel.release();
  assert.equal(kernel.threads, 0);
  assert.equal(ended, 1);
  kernel.dispose();
  assert.equal(ended, 3);
  assert.equal(await loading, 0);
});

test("a thread count that cannot count down starts none", { timeout: 2000 }, async () => {
  for (const threads of [Number.NaN, Number.POSITIVE_INFINITY, 1e30]) {
    let attempts = 0;
    const kernel = new RasterKernel({
      threads: {
        threads,
        start() {
          attempts++;
          throw new Error("unexpected worker");
        },
      },
    });
    assert.equal(await kernel.startThreads(), 0);
    assert.equal(attempts, 0);
    kernel.dispose();
  }
});

test("disposing a thread before its first reply settles startup", { timeout: 2000 }, async () => {
  const kernel = new RasterKernel({
    threads: { threads: 1, start: () => ({ post() {}, terminate() {} }) },
  });
  const loading = kernel.startThreads();
  kernel.dispose();
  assert.equal(await loading, 0);
});

/** Set the space available after the module's own data. */
function limitArena(kernel: RasterKernel, bytes: number): void {
  const wasm = exportsOf(kernel);
  const base = (wasm.resetArena as (n: number) => number)(0);
  (wasm.setLimit as (n: number) => void)(base + bytes);
}

/** At this width each 64K band holds one pixel row, each 256K band four. */
function sliverTarget(height: number): RasterTarget {
  const width = 4096;
  return { ...onePixel, width, height, samples: 4, view: [2 / width, 2 / height, -1, -1] };
}

/** A reference to each triangle in every band but very little ink. */
function slivers(
  target: RasterTarget,
  count: number,
  key: object | null = null,
  texture: RasterTexture | null = null,
): Step {
  const positions = Float32Array.of(0, 0, 0.25, 0, 0, target.height);
  const colors = new Uint32Array(3).fill(~0);
  const indices = Uint32Array.from({ length: 3 * count }, (_, i) => i % 3);
  return (k) =>
    k.fill(positions, colors, indices, identityRow(), 0, 0, null, texture, 0, null, null, key);
}

test("tall triangles fit with workers and with idle texture copies as they do alone", () => {
  const target = sliverTarget(64);
  const single = slivers(target, 8000);
  const repeat = slivers(target, 4000, {});

  function draw(shared: boolean, warm: boolean, twice: boolean): Uint32Array {
    // Let the worker finish before the caller runs out of memory setting up.
    const threads = inline(1, (message, worker) =>
      worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
    );
    const kernel = new RasterKernel(shared ? { threads: threads.host } : {});
    kernel.prepare();
    // The second limit leaves space for one copy of the repeated triangles.
    (exportsOf(kernel).setLimit as (bytes: number) => void)(twice ? 2_600_000 : 3_000_000);

    if (warm) {
      drawScene(kernel, onePixel, [texturedPixel(0, 1, 1, new Uint8Array(1 << 20), 512)]);
      assert.equal(kernel.textureBytes, 1 << 20);
    }

    const out = drawScene(kernel, target, twice ? [repeat, repeat] : [single]);
    if (shared) {
      // The worker still takes bands of the next draw that fits.
      assert.ok((threads.started[0]?.posted ?? 0) >= 2);
      const bands = kernel.threadBands;
      drawScene(kernel, target, []);
      assert.ok(kernel.threadBands > bands);
    }

    kernel.dispose();
    return out;
  }

  const expected = draw(false, false, false);
  assert.notEqual(expected[0], target.clear);
  assert.deepEqual(draw(false, false, true), expected);
  for (const twice of [false, true]) {
    assert.deepEqual(draw(true, false, twice), expected);
    assert.deepEqual(draw(false, true, twice), expected);
    assert.deepEqual(draw(true, true, twice), expected);
  }
});

test("the last 16 bytes of space can depend on where the geometry lies", () => {
  const target = sliverTarget(64);
  const white: RasterTexture = {
    id: 2,
    generation: 1,
    version: 1,
    width: 1,
    height: 1,
    pixels: null,
    fill: 0xffffffff,
  };

  // At these two limits only a short or a tall band fits, respectively.
  // Both need the geometry to use the space after the four texture bytes.
  for (const [count, bytes] of [
    [1367, 1_132_864],
    [3999, 2_057_536],
  ] as const) {
    const fill = slivers(target, count, {}, white);
    const expected = drawScene(new RasterKernel(), target, [fill, fill]);
    for (const shared of [false, true]) {
      const threads = inline(1, (message, worker) =>
        worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
      );
      const kernel = new RasterKernel(shared ? { threads: threads.host } : {});
      kernel.prepare();
      limitArena(kernel, bytes);
      if (!shared) {
        drawScene(kernel, onePixel, [texturedPixel(0, 1, 1, new Uint8Array(256 * 256 * 4), 256)]);
      }

      assert.deepEqual(drawScene(kernel, target, [fill, fill]), expected);
      if (shared) {
        // With room to share again, the worker gets the full geometry.
        limitArena(kernel, 8 << 20);
        const bands = kernel.threadBands;
        assert.deepEqual(drawScene(kernel, target, [fill, fill]), expected);
        assert.ok(kernel.threadBands > bands);
      }

      kernel.dispose();
    }
  }
});

test("a shared retry keeps both layouts of a geometry drawn with and without its texels", () => {
  const size = 140000;
  const positions = new Float32Array(2 * size);
  positions.set([0, 0, 50, 0, 0, 256]);
  const colors = new Uint32Array(size).fill(~0);
  const indices = Uint32Array.of(0, 1, 2);
  const texels = new Float32Array(2 * size);
  const green: RasterTexture = {
    id: 1,
    generation: 1,
    version: 1,
    width: 2,
    height: 2,
    pixels: Uint8Array.from({ length: 16 }, (_, i) => (i % 2 ? 255 : 0)),
    fill: 0,
  };
  const key = {};
  const fill = (x: number, texture: RasterTexture | null): Step => {
    const row = identityRow();
    row[4] = x;
    return (k) =>
      k.fill(positions, colors, indices, row, 0, 0, texels, texture, 0, null, null, key);
  };
  const target: RasterTarget = {
    ...onePixel,
    width: 256,
    height: 256,
    samples: 4,
    view: [1 / 128, 1 / 128, -1, -1],
  };
  const steps = [fill(0, null), fill(64, green), fill(128, null)];
  const threads = inline(1, (message, worker) =>
    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]),
  );

  // The two layouts total over 4 MiB. The retry has room for both,
  // provided the third fill finds the first block again.
  const shared = new RasterKernel({ threads: threads.host });
  for (const kernel of [new RasterKernel(), shared]) {
    kernel.prepare();
    limitArena(kernel, 7_470_000);
    const out = drawScene(kernel, target, steps);
    assert.deepEqual([out[0], out[64], out[128]], [0xffffffff, 0xff00ff00, 0xffffffff]);
    kernel.dispose();
  }
  assert.ok(shared.threadBands > 0);
});

test("the instance can shrink between attempts and still retry the tall bands", () => {
  const kernel = new RasterKernel();
  kernel.prepare();
  (exportsOf(kernel).setLimit as (bytes: number) => void)(39_000_000);
  drawScene(kernel, onePixel, [texturedPixel(0, 1, 1, new Uint8Array(1 << 20), 512)]);

  // The idle texture leaves the first attempt just short of room,
  // after growing the instance past 16 MiB. The next attempt lets
  // both go. Its short bands need 125 MiB for references alone.
  const target = sliverTarget(512);
  const out = drawScene(kernel, target, [slivers(target, 64000)]);
  assert.notEqual(out[0], target.clear);
  assert.equal(out[1], target.clear);
  kernel.dispose();
});

test("a stalled thread never sees the retry after the caller runs out of memory", (t) => {
  let posts = 0;
  const threads = inline(1, (message) => {
    if (++posts === 2) {
      // Hold the first band of the failing attempt indefinitely.
      Atomics.add(new Int32Array((message as { control: SharedArrayBuffer }).control), 0, 1);
    }
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  drawScene(kernel, onePixel, [texturedPixel(0xffff0000, 1)]);

  // The spare texture makes the caller retry on OUT_OF_MEMORY.
  const wasm = exportsOf(kernel);
  const draw = wasm.rasterDraw as (input: number) => number;
  let retry = false;
  (kernel as unknown as { wasm: Record<string, unknown> }).wasm = {
    ...wasm,
    rasterDraw(input: number) {
      if (!retry) {
        retry = true;
        return 1;
      }

      return draw(input);
    },
  };
  let now = 0;
  t.mock.method(Date, "now", () => (now += 6000));
  const result = drawScene(kernel, onePixel, []);
  assert.equal(result[0], onePixel.clear);
  assert.equal(posts, 2);
  assert.equal(kernel.threads, 0);
  assert.deepEqual(drawScene(kernel, onePixel, []), result);
  assert.ok(threads.started[0]?.ended);
  kernel.dispose();
});

test("a thread that dies with a band holds a page's caller up half a second, once", (t) => {
  const threads = inline(1, (message) => {
    // Claims the first band and is never heard of again, no error telling of it.
    Atomics.add(new Int32Array((message as { control: SharedArrayBuffer }).control), 0, 1);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  // As a browser's page, whose thread may not sleep.
  t.mock.method(Atomics, "wait", () => {
    throw new TypeError("Atomics.wait cannot be called in this context");
  });
  const warned = t.mock.method(console, "warn", () => {});
  try {
    const started = performance.now();
    assert.equal(drawScene(kernel, onePixel, [texturedPixel(0xffff0000, 1)])[0], 0xffff0000);
    const held = performance.now() - started;
    assert.ok(held < 2000, `held up ${held} ms`);
    assert.equal(kernel.threads, 0);
    assert.equal(drawScene(kernel, onePixel, [texturedPixel(0xff0000ff, 2)])[0], 0xff0000ff);
    assert.equal(warned.mock.callCount(), 1);
    // The ping, the one draw and the release as it is ended.
    assert.equal(threads.started[0]?.posted, 3, "posted a draw to a stalled thread");
    assert.ok(threads.started[0]?.ended);
  } finally {
    kernel.dispose();
  }
});

test("a caller stopped while it waits for a band keeps its threads", (t) => {
  let control: Int32Array | null = null;
  const threads = inline(1, (message, worker) => {
    const draw = message as Parameters<RasterKernel["drawShared"]>[0];
    worker.drawShared(draw);
    // Its band drawn, which the caller hears of only after some looks.
    control = new Int32Array(draw.control);
    assert.equal(Atomics.exchange(control, 1, 0), 1);
  });
  // The whole process is stopped for two seconds between looks, and its clock then set back.
  let now = 1e6;
  let looks = 0;
  t.mock.method(Date, "now", () => {
    now += looks === 3 ? -9000 : 2000;
    if (control && ++looks === 5) {
      Atomics.store(control, 1, 1);
    }

    return now;
  });
  t.mock.method(Atomics, "wait", () => {
    throw new TypeError("Atomics.wait cannot be called in this context");
  });
  const warned = t.mock.method(console, "warn", () => {});
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 0 } });
  try {
    assert.equal(drawScene(kernel, onePixel, [texturedPixel(0xffff0000, 1)])[0], 0xffff0000);
    assert.equal(looks, 5);
    assert.equal(kernel.threads, 1);
    assert.equal(kernel.threadBands, 1);
    assert.equal(warned.mock.callCount(), 0);
  } finally {
    kernel.dispose();
  }
});

test("a host that cannot start a thread leaves the kernel drawing alone", async () => {
  const target = bigTarget();
  const steps = scene(target.width, target.height, target.samples);
  const expected = drawScene(new RasterKernel(), target, steps);
  const host: RasterThreadHost = {
    threads: 2,
    start() {
      throw new Error("Worker is not defined");
    },
  };
  const kernel = new RasterKernel({ threads: host });
  assert.deepEqual(drawScene(kernel, target, steps), expected);
  assert.deepEqual(drawScene(kernel, target, steps), expected);
  assert.equal(await kernel.startThreads(), 0);
  kernel.dispose();
});

test("a supersampled draw shares a larger texture only after two uses of the same pixels", () => {
  let posted = 0;
  const threads = inline(1, (message, worker) => {
    posted++;
    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 1 } });
  const alone = new RasterKernel();
  const check = (samples: number, side: number, version: number, share: boolean) => {
    const target = { ...onePixel, samples };
    const pixels = new Uint8Array(side * side * 4).fill(255);
    pixels[0] = version * 32 + side;
    const steps = [texturedPixel(0, version, 1, pixels, side)];
    const expected = drawScene(alone, target, steps);
    const before = posted;

    for (let i = 0; i < 3; i++) {
      assert.deepEqual(drawScene(kernel, target, steps), expected);
      assert.equal(posted, before + Number(share && i === 2));
    }
  };

  // Two copies of four bytes a texel. At eight bytes per sample the
  // third draw fits only at the higher qualities.
  check(1, 1, 1, false);
  check(2, 2, 1, true);
  check(4, 4, 1, true);
  check(4, 4, 2, true);
  check(4, 5, 2, true);
  check(4, 6, 2, false); // 18 bytes per sample, even after reuse.
  kernel.dispose();
});

test("a repeated upload uses the workers it fits and still drops textures on the others", async () => {
  const waiting: { ready(): void; failed(): void }[] = [];
  const posts: number[] = [];
  const host: RasterThreadHost = {
    threads: 4,
    minSamples: 1,
    start(receive, failed) {
      const id = waiting.length;
      let deliver: (message: unknown) => void;
      serveRasterThread({
        listen(handler) {
          deliver = handler;
        },
        post(reply) {
          waiting.push({ ready: () => receive(reply), failed });
        },
      });

      return {
        post(message) {
          if (typeof message === "object" && message !== null && "seq" in message) {
            posts.push(id);
          }

          deliver(message);
        },
        terminate() {},
      };
    },
  };
  const kernel = new RasterKernel({ threads: host });
  const target = { ...onePixel, samples: 4 };
  const big = [texturedPixel(0, 1, 2, new Uint8Array(64).fill(255), 4)];
  const drawBig = (expected: number[]) => {
    assert.equal(drawScene(kernel, target, big)[0], 0xffffffff);
    assert.deepEqual(posts.splice(0), expected);
  };
  const drawSmall = (rgba: Uint8Array, color: number) => {
    const steps = [texturedPixel(0, 1, 1, rgba)];
    assert.equal(drawScene(kernel, { ...target, width: 2 }, steps)[0], color);
  };

  try {
    const loading = kernel.startThreads();
    waiting[2]?.ready();
    drawBig([]);
    drawBig([]);
    drawBig([2]);

    // The 256-byte budget fits three copies besides the shared one.
    // Threads still starting can take the other slots in readiness order.
    waiting[1]?.ready();
    waiting[3]?.ready();
    waiting[0]?.ready();
    assert.equal(await loading, 4);
    drawBig([2, 1, 3]);

    drawSmall(Uint8Array.of(255, 0, 0, 255), 0xffff0000);
    assert.deepEqual(posts.splice(0), [2, 1, 3, 0]);
    kernel.dropTexture(1);
    drawBig([2, 1, 3]);

    // Only the skipped worker remains. If it missed the drop, reusing
    // the same id, generation and version would draw red again.
    waiting[2]?.failed();
    drawBig([1, 3, 0]);
    waiting[1]?.failed();
    waiting[3]?.failed();
    drawSmall(Uint8Array.of(0, 0, 255, 255), 0xff0000ff);
    assert.deepEqual(posts, [0]);
  } finally {
    kernel.dispose();
  }
});

test("a larger draw can afford more copies of a partially shared texture", () => {
  let posts = 0;
  const threads = inline(3, (message, worker) => {
    posts++;
    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 1 } });
  const steps = [texturedPixel(0, 1, 1, new Uint8Array(100).fill(255), 5)];
  const draw = (width: number, expected: number, fills = steps) => {
    const before = posts;
    assert.equal(drawScene(kernel, { ...onePixel, width, samples: 4 }, fills)[0], 0xffffffff);
    assert.equal(posts - before, expected);
  };

  try {
    draw(1, 0);
    draw(1, 0);
    draw(1, 1);
    draw(1, 1); // The next two copies fit 256 bytes but all four do not.
    draw(2, 3); // At 512 bytes all four fit.
    draw(1, 3); // All copies are now current.

    // The fully shared texture costs nothing when the second grows.
    const second = [texturedPixel(0, 1, 2, new Uint8Array(100).fill(255), 5)];
    draw(1, 0, second);
    draw(1, 0, second);
    draw(1, 1, second);
    draw(2, 3, [...steps, ...second]);
    draw(1, 3, second);
  } finally {
    kernel.dispose();
  }
});

test("a short-lived partial upload delays the next one until its pixels settle", () => {
  let posts = 0;
  const threads = inline(3, (message, worker) => {
    posts++;
    worker.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]);
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 1 } });
  const target = { ...onePixel, samples: 4 };
  const draws = (version: number, count: number, expected: number) => {
    const pixels = new Uint8Array(100).fill(255);
    pixels.fill(version, 0, 3);
    const steps = [texturedPixel(0, version, 1, pixels, 5)];
    const before = posts;
    for (let i = 0; i < count; i++) {
      assert.equal(drawScene(kernel, target, steps)[0], 0xff000000 + version * 0x010101);
    }

    assert.equal(posts - before, expected);
  };

  try {
    // At 100 bytes per copy the 256-byte budget fits one worker.
    draws(1, 3, 1);
    draws(2, 3, 0);
    draws(3, 4, 1);
    draws(4, 6, 0);
    draws(4, 1, 1);

    // Eight previous uses suffice even after repeated replacements.
    // Once reused, the next upload is back to the usual two uses.
    draws(5, 8, 0);
    draws(5, 9, 9);
    draws(6, 3, 1);
  } finally {
    kernel.dispose();
  }
});

test("a larger upload for reuse waits for recently used textures to go idle", async () => {
  let posted = 0;
  const dropped: number[] = [];
  const threads = inline(1, (message, worker) => {
    const draw = message as Parameters<RasterKernel["drawShared"]>[0];
    worker.drawShared(draw);
    dropped.push(...draw.drops);
    posted++;
    if (posted <= 2) {
      // Fill the pool without allocating 16 MiB for each copy.
      Object.defineProperty(draw.textures[0].pixels, "byteLength", { value: 16 << 20 });
    }
  });
  const kernel = new RasterKernel({ threads: { ...threads.host, minSamples: 1 } });
  await kernel.startThreads();
  const target = { ...onePixel, samples: 4 };
  const red = [texturedPixel(0, 1, 1, Uint8Array.of(255, 0, 0, 255))];
  const blue = [texturedPixel(0, 1, 2, Uint8Array.of(0, 0, 255, 255))];
  const white = [texturedPixel(0, 1, 3, new Uint8Array(64).fill(255), 4)];

  for (let i = 0; i < 8; i++) {
    assert.equal(drawScene(kernel, target, white)[0], 0xffffffff);
    assert.equal(drawScene(kernel, target, red)[0], 0xffff0000);
    assert.equal(drawScene(kernel, target, blue)[0], 0xff0000ff);
  }

  // Only red and blue shared. Stop drawing blue. Red is older but
  // still in use, so it must stay when white finally takes blue's room.
  assert.equal(posted, 16);
  for (let i = 0; i < 4; i++) {
    assert.equal(drawScene(kernel, target, red)[0], 0xffff0000);
    assert.equal(drawScene(kernel, target, white)[0], 0xffffffff);
  }

  assert.equal(posted, 20);
  assert.equal(drawScene(kernel, target, white)[0], 0xffffffff);
  assert.equal(posted, 21);
  assert.deepEqual(dropped, [2]);
  kernel.dispose();
});

test("a draw whose textures cost more to copy than its bands save is drawn alone", () => {
  let posted = 0;
  const threads = inline(1, (message, kernel) => {
    posted++;
    kernel.drawShared(message as Parameters<RasterKernel["drawShared"]>[0]);
  });
  const kernel = new RasterKernel({ threads: threads.host });
  const alone = new RasterKernel();
  // 512 by 512 at one sample, the least shared; a bitmap of 1024 by 512, 2 MB, to copy twice.
  const target: RasterTarget = {
    width: 512,
    height: 512,
    samples: 1,
    view: [2 / 512, 2 / 512, -1, -1],
    unit: 1,
    clear: 0,
  };
  const pixels = new Uint8Array(1024 * 512 * 4);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = i % 4 === 3 ? 255 : below(256);
  }

  const texture: RasterTexture = {
    id: 9,
    generation: 1,
    version: 1,
    width: 1024,
    height: 512,
    pixels,
    fill: 0,
  };
  const square = {
    positions: Float32Array.from([0, 0, 512, 0, 512, 512, 0, 512]),
    colors: Uint32Array.from([~0, ~0, ~0, ~0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    texels: Float32Array.from([0, 0, 1024, 0, 1024, 512, 0, 512]),
  };
  const steps: Step[] = [
    (k) =>
      k.fill(
        square.positions,
        square.colors,
        square.indices,
        identityRow(),
        0,
        RASTER_SMOOTH,
        square.texels,
        texture,
      ),
  ];

  // The first draw starts the thread; the second would copy the bitmap: drawn alone.
  drawScene(kernel, target, steps);
  const expected = drawScene(alone, target, steps);
  assert.deepEqual(drawScene(kernel, target, steps), expected);
  assert.equal(posted, 0);

  // The stage can amortize those 16 bytes a sample over repeated
  // frames. Changing the bitmap makes that too much to share again.
  const stage = { ...target, stageFrame: true };
  assert.deepEqual(drawScene(kernel, stage, steps), expected);
  assert.equal(posted, 1);
  texture.version++;
  pixels.fill(255);
  assert.deepEqual(drawScene(kernel, stage, steps), drawScene(alone, stage, steps));
  assert.equal(posted, 1);

  // Four bytes a sample fit even on the first frame with new pixels.
  texture.version++;
  texture.width = 512;
  texture.height = 256;
  square.texels.set([0, 0, 512, 0, 512, 256, 0, 256]);
  assert.deepEqual(drawScene(kernel, stage, steps), drawScene(alone, stage, steps));
  assert.equal(posted, 2);

  // One of 128 by 128, 64 KB copied twice, is worth the copy.
  texture.version++;
  texture.width = 128;
  texture.height = 128;
  square.texels.set([0, 0, 128, 0, 128, 128, 0, 128]);
  assert.deepEqual(drawScene(kernel, target, steps), drawScene(alone, target, steps));
  assert.equal(posted, 3);
  kernel.dispose();
});
