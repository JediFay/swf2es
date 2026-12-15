// Random draws through the raster kernel (raster.zig, by RasterKernel) against what is known of
// them without it. Meshes whose triangles share edges, a triangle split again and again at points
// near its edges and corners, and jittered grids, under rows that scale, turn and mirror them,
// snapped or not: where a mesh lies within the target, each sample is covered as a sample-by-sample
// reading of the top-left rule covers it, in whole numbers on the sub-pixel grid, so once by a mesh
// that is still one on that grid, and by a split triangle's parts as by the triangle whole. Where
// it crosses the target's sides or lies far past them, the triangles cut by a side are drawn as
// SwiftShader draws them, from the cut's corners rounded to the grid anew, which moves an edge by
// up to a sub-pixel unit: a sample is covered as the rule covers it by the triangles uncut unless
// it lies within one and a half units of an edge that a side cut, where a sliver between two
// triangles may turn over and leave the sample to both, and none well within the mesh and not
// by such an edge is left out. Flat fills over one another, of triangles that are no slivers,
// are the whole-number source over of their bytes. Scenes of several fills, of one colour and of
// three, through colour transforms, halved from 2 and 4 samples a side are the same scene's
// samples halved here; and every draw is the same with each sample shaded on its own (the
// kernel's `exact`), at 4 sub-pixel bits and at 8; some of their fills read textures, of any
// size and bytes, smoothed or not and wrapped each way, at texels within them, far past them or
// the stage's pixel, textures held from draws before, changed and let go of; a texture of one
// colour draws as one of that colour's bytes, and a draw that names one id as two textures is
// refused; some are gradients', read on their rows' lines and about focal points, of rows that
// are no gradient's too. Gradients' fills whose vertices all lie at one place, the middle of an
// entry along a ramp or as many 256ths out from a focal point toward any point of the circle,
// are that entry's colour, wrapped as the fill's flags say and no lower than the row's least,
// read on the row's line. Masks, pushed and popped among flat fills within the target, are held
// to counts kept here a sample at a time, as a stencil's are: a mask's triangles raise by one
// the samples the rule covers that hold the count of the masks before it, once however they
// overlap, and lower them as it is popped, and a fill is drawn where the samples hold the count
// of the masks it lies within; masks one within another to the 255 a sample counts, masks popped
// by other triangles than pushed them or never, and masks and fills at counts no planner writes.
// The scenes have masks among their fills too, of any of their fills' triangles, clipped or
// not, at any count. Last, numbers that are none, positions and texels past any target or
// texture, indices past the vertices, and params of random words given to the module itself,
// its fills masks' at any count, its textures' addresses within what it keeps or anywhere:
// refused or drawn a band at a time, each band's rows the next of the target's, never a trap.
// Layers too: opaque fills in layers nested at any depth, over rectangles of the samples within,
// across or past the target, composited source over, are those fills drawn on the target cut
// to each layer's rectangle, and a layer never composited draws nothing; a composite of no
// layer, a layer past the 4095 the kernel takes, or past the memory, is refused; and layers of
// any blend, mode, masks, block and rectangle, balanced or not, are refused or drawn, never a
// trap, the module's own params' layer words random too.
// Run with: node tests/fuzz/raster.ts [cases, 2000] [seed, 1]
import assert from "node:assert/strict";
import {
  RASTER_GL_ALPHA_MASK,
  RASTER_GL_OVER,
  RASTER_MESH,
  RASTER_MIRROR,
  RASTER_PLANE,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  RasterKernel,
  type RasterRect,
  type RasterTarget,
  type RasterTexture,
} from "../../packages/native/dist/render/index.js";
import { renderInstance } from "../../packages/native/dist/render/module.js";

const cases = Number(process.argv[2] ?? 2000);
const seed = Number(process.argv[3] ?? 1);
let state = seed;
function random(): number {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

  return state / 2 ** 32;
}

function below(n: number): number {
  return Math.floor(random() * n);
}

const f = Math.fround;
function roundEven(x: number): number {
  const r = Math.round(x);

  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

interface Fill {
  positions: Float32Array;
  colors: Uint32Array;
  indices: Uint32Array;
  row: Float32Array;
  flags: number;
  texels?: Float32Array;
  texture?: RasterTexture;
  /** The masks it lies within, or for a mask's fill those pushed before it. */
  masks?: number;
  /** A mask's fill, pushed or popped: its triangles alone are read. */
  mask?: "push" | "pop";
}

const kernels = [
  { bits: 4, plain: new RasterKernel(), exact: new RasterKernel({ exact: true }) },
  {
    bits: 8,
    plain: new RasterKernel({ subpixelBits: 8 }),
    exact: new RasterKernel({ subpixelBits: 8, exact: true }),
  },
];

function submit(kernel: RasterKernel, target: RasterTarget, fills: Fill[]): void {
  kernel.begin(target);
  for (const fill of fills) {
    if (fill.mask) {
      const snap = fill.flags & RASTER_SNAP;
      const push = fill.mask === "push";
      kernel.mask(fill.positions, fill.indices, fill.row, 0, snap, fill.masks ?? 0, push);
      continue;
    }

    kernel.fill(
      fill.positions,
      fill.colors,
      fill.indices,
      fill.row,
      0,
      fill.flags,
      fill.texels ?? null,
      fill.texture ?? null,
      fill.masks ?? 0,
    );
  }
}

function draw(kernel: RasterKernel, target: RasterTarget, fills: Fill[]): Uint32Array {
  const out = new Uint32Array(target.width * target.height);
  submit(kernel, target, fills);
  assert.ok(kernel.finish(out), "the kernel refused a draw");

  return out;
}

/** A target of a `w` by `h` bitmap's samples themselves, `n` a side of a pixel, not halved. */
function samplesOf(w: number, h: number, n: number, clear = 0): RasterTarget {
  return {
    width: w * n,
    height: h * n,
    samples: 1,
    view: [2 / w, 2 / h, -1, -1],
    unit: 1,
    clear,
  };
}

function identity(): Float32Array {
  const row = new Float32Array(16);
  row[0] = 1;
  row[3] = 1;
  row.fill(1, 8, 12);

  return row;
}

/** A row that scales, turns, moves and, at times, mirrors. */
function turned(): Float32Array {
  const row = identity();
  const turn = random() * Math.PI * 2;
  const sx = (0.5 + random() * 1.5) * (random() < 0.3 ? -1 : 1);
  const sy = 0.5 + random() * 1.5;
  row[0] = Math.cos(turn) * sx;
  row[1] = Math.sin(turn) * sx;
  row[2] = -Math.sin(turn) * sy;
  row[3] = Math.cos(turn) * sy;
  row[4] = (random() - 0.5) * 20;
  row[5] = (random() - 0.5) * 20;

  return row;
}

/** Stage points as the positions that the row takes to them. */
function under(row: Float32Array, points: number[]): Float32Array {
  const [a, b, c, d, tx, ty] = row;
  const det = a * d - b * c;
  const out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i] - tx;
    const y = points[i + 1] - ty;
    out[i] = (d * x - c * y) / det;
    out[i + 1] = (a * y - b * x) / det;
  }

  return out;
}

/**
 * A fill's vertices as the fill program and the rasterizer place them, in f32: on the stage,
 * and on the target in sub-pixel units from its first sample's centre; and whether all lie
 * within the target, so that no triangle of them is clipped.
 */
function place(target: RasterTarget, bits: number, fill: Fill) {
  const count = fill.colors.length;
  const stage = new Float64Array(count * 2);
  const at = new Float64Array(count * 2);
  const m = fill.row;
  const unit = f(target.unit);
  const view = Float32Array.from(target.view);
  const size = [target.width * target.samples, target.height * target.samples];
  const units = 2 ** bits;
  let inside = true;
  for (let i = 0; i < count * 2; i++) {
    const k = i & 1;
    const x = fill.positions[i - k];
    const y = fill.positions[i - k + 1];
    let p = f(f(f(m[k] * x) + f(m[2 + k] * y)) + m[4 + k]);
    if (fill.flags & RASTER_SNAP) {
      p = f(roundEven(f(f(p * unit) * 4)) / f(unit * 4));
    }

    const clip = f(f(p * view[k]) + view[2 + k]);
    inside &&= clip >= -1 && clip <= 1;
    const half = f(f(0.5 * size[k]) * units);
    stage[i] = p;
    at[i] = roundEven(f(f(half - units / 2) + f(clip * half)));
  }

  return { stage, at, inside };
}

/** Twice a triangle's area on the sub-pixel grid, signed, in whole numbers. */
function area(at: Float64Array, a: number, b: number, c: number): number {
  const [x0, y0, x1, y1, x2, y2] = [
    at[a * 2],
    at[a * 2 + 1],
    at[b * 2],
    at[b * 2 + 1],
    at[c * 2],
    at[c * 2 + 1],
  ];

  return (y0 - y2) * x1 + (y2 - y1) * x0 + (y1 - y0) * x2;
}

/** Whether the rasterizer, which finds it in f32, takes a triangle for the way round it is. */
function oriented(at: Float64Array, a: number, b: number, c: number): boolean {
  const [x0, y0, x1, y1, x2, y2] = [
    at[a * 2],
    at[a * 2 + 1],
    at[b * 2],
    at[b * 2 + 1],
    at[c * 2],
    at[c * 2 + 1],
  ];
  const single = f(f(f(f(y0 - y2) * x1) + f(f(y2 - y1) * x0)) + f(f(y1 - y0) * x2));

  return single > 0 === area(at, a, b, c) > 0;
}

/**
 * The samples a triangle covers by the top-left rule, read a sample at a time: a sample's
 * centre is covered where its row crosses two of the edges, each taken from its upper end down
 * to, not at, its lower one, and it lies at or past the left crossing and before the right one.
 * All in whole numbers. A triangle the rasterizer takes for the other way round, one too thin
 * for f32 to tell, covers nothing, as it draws nothing of it.
 */
function cover(
  counts: Uint8Array,
  width: number,
  height: number,
  bits: number,
  at: Float64Array,
  a: number,
  b: number,
  c: number,
): void {
  if (area(at, a, b, c) === 0 || !oriented(at, a, b, c)) {
    return;
  }

  const units = 2 ** bits;
  const corners = [a, b, c];
  const ys = corners.map((v) => at[v * 2 + 1]);
  const xs = corners.map((v) => at[v * 2]);
  const top = Math.max(0, Math.floor(Math.min(...ys) / units));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...ys) / units));
  const first = Math.max(0, Math.floor(Math.min(...xs) / units));
  const last = Math.min(width - 1, Math.ceil(Math.max(...xs) / units));
  for (let y = top; y <= bottom; y++) {
    const py = y * units;
    // Each crossing's x as a fraction: its numerator and its denominator, which is above 0.
    const crossings: number[] = [];
    for (let e = 0; e < 3; e++) {
      const from = corners[e];
      const to = corners[(e + 1) % 3];
      const down = at[from * 2 + 1] < at[to * 2 + 1];
      const upper = down ? from : to;
      const lower = down ? to : from;
      const y0 = at[upper * 2 + 1];
      const y1 = at[lower * 2 + 1];
      if (py < y0 || py >= y1) {
        continue;
      }

      const x0 = at[upper * 2];
      crossings.push(x0 * (y1 - y0) + (at[lower * 2] - x0) * (py - y0), y1 - y0);
    }

    if (crossings.length !== 4) {
      assert.equal(crossings.length, 0, "a row crosses two of a triangle's edges, or none");
      continue;
    }

    const swap = crossings[0] * crossings[3] > crossings[2] * crossings[1];
    const [ln, ld, rn, rd] = swap
      ? [crossings[2], crossings[3], crossings[0], crossings[1]]
      : crossings;
    for (let x = first; x <= last; x++) {
      const px = x * units;
      if (ln <= px * ld && px * rd < rn) {
        counts[y * width + x]++;
      }
    }
  }
}

/** A triangle split at points within its parts, often by an edge or a corner: thin parts that share edges. */
function split(points: number[], corners: number[]): number[] {
  const triangles = [0, 1, 2];
  points.push(...corners);
  const splits = [0, 1, 2, 3, 4, 6, 10][below(7)];
  for (let s = 0; s < splits; s++) {
    const t = below(triangles.length / 3) * 3;
    const [a, b, c] = triangles.slice(t, t + 3);
    const weights = [random(), random(), random()];
    for (let k = 0; k < 3; k++) {
      if (random() < 0.15) {
        weights[k] *= 10 ** -(1 + below(3));
      }
    }

    const sum = weights[0] + weights[1] + weights[2];
    const p = points.length / 2;
    for (let k = 0; k < 2; k++) {
      points.push(
        (points[a * 2 + k] * weights[0] +
          points[b * 2 + k] * weights[1] +
          points[c * 2 + k] * weights[2]) /
          sum,
      );
    }

    triangles.splice(t, 3, a, b, p, b, c, p, c, a, p);
  }

  return triangles;
}

/** A grid of points each moved within its cell, its cells cut one diagonal or the other. */
function grid(points: number[], x: number, y: number, w: number, h: number): number[] {
  const cols = 1 + below(5);
  const rows = 1 + below(5);
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      // Less than a quarter of a cell each way, which leaves every cell convex.
      points.push(
        x + ((i + (random() - 0.5) * 0.4) * w) / cols,
        y + ((j + (random() - 0.5) * 0.4) * h) / rows,
      );
    }
  }

  const triangles: number[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      const [b, c, d] = [a + 1, a + cols + 2, a + cols + 1];
      triangles.push(...(random() < 0.5 ? [a, b, c, a, c, d] : [a, b, d, b, c, d]));
    }
  }

  return triangles;
}

/** A translucent white, and what that many layers of it are, each a pixel no other count is. */
const LAYER = 0x55ffffff;
const LAYERS = [0];
for (let k = 1; k <= 12; k++) {
  const channel = Math.round((255 * 0x55 + (LAYERS[k - 1] & 0xff) * (255 - 0x55)) / 255);
  LAYERS.push((channel * 0x01010101) >>> 0);
}

const stats = {
  within: 0,
  sound: 0,
  whole: 0,
  crossing: 0,
  crossingSound: 0,
  once: 0,
  deep: 0,
  moved: 0,
  twice: 0,
  blends: 0,
  blended: 0,
  scenes: 0,
  halved: 0,
  odd: 0,
  gradients: 0,
  radial: 0,
  entries: 0,
  solid: 0,
  clashes: 0,
  masked: 0,
  masks: 0,
  kept: 0,
  chains: 0,
  miscounted: 0,
  stencilled: 0,
  words: 0,
  taken: 0,
  layered: 0,
  layers: 0,
  unpopped: 0,
  deepest: 0,
  refusedLayers: 0,
  wild: 0,
  wildDrawn: 0,
};

function mesh(round: number): void {
  const { bits, plain } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 4 + below(Math.floor(44 / n));
  const h = 4 + below(Math.floor(44 / n));
  const target = samplesOf(w, h, n);
  const width = w * n;
  const height = h * n;

  // Within the target, across its sides, or far past them.
  const reach = [0, 0, 0, 1, 20][below(5)];
  const spot = (size: number) => (random() * (1 + 2 * reach) - reach) * size;
  const points: number[] = [];
  const whole = random() < 0.7;
  let triangles: number[];
  if (whole) {
    const corners = [spot(w), spot(h), spot(w), spot(h), spot(w), spot(h)];
    if (random() < 0.2) {
      // On the sub-pixel grid, or on pixels' corners and centres, where edges meet samples.
      const step = [1, 2, 16, 64][below(4)];
      corners.forEach((v, i) => {
        corners[i] = Math.round(v * step) / step;
      });
    }

    triangles = split(points, corners);
  } else {
    const [x, y] = [spot(w), spot(h)];
    const across = reach ? w * (1 + reach) : w - x;
    const down = reach ? h * (1 + reach) : h - y;
    triangles = grid(points, x, y, random() * across, random() * down);
  }

  const row = random() < 0.5 ? identity() : turned();
  const fill: Fill = {
    positions: under(row, points),
    colors: new Uint32Array(points.length / 2).fill(LAYER),
    indices: Uint32Array.from(triangles),
    row,
    flags: random() < 0.25 ? RASTER_SNAP : 0,
  };
  const out = draw(plain, target, [fill]);
  const placed = place(target, bits, fill);
  const { at } = placed;

  // Still a mesh on the sub-pixel grid: no triangle turned over by its vertices' rounding, and
  // none that the rasterizer takes for turned over.
  let sound = true;
  let sign = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = triangles.slice(t, t + 3);
    const twice = area(at, a, b, c);
    if (twice !== 0) {
      sound &&= oriented(at, a, b, c) && (sign === 0 || sign === Math.sign(twice));
      sign = Math.sign(twice);
    }
  }

  if (placed.inside) {
    stats.within++;
    const counts = new Uint8Array(width * height);
    for (let t = 0; t < triangles.length; t += 3) {
      cover(counts, width, height, bits, at, triangles[t], triangles[t + 1], triangles[t + 2]);
    }

    for (let i = 0; i < counts.length; i++) {
      if (sound) {
        assert.ok(counts[i] <= 1, `round ${round}: the rule covers sample ${i} twice`);
      }

      assert.equal(out[i], LAYERS[counts[i]], `round ${round}: sample ${i} of ${counts[i]} layers`);
      stats.once += counts[i] === 1 ? 1 : 0;
    }

    if (sound) {
      stats.sound++;
    }

    if (sound && whole) {
      // The parts together are the triangle they were split from.
      const all = new Uint8Array(width * height);
      cover(all, width, height, bits, at, 0, 1, 2);
      assert.deepEqual(counts, all, `round ${round}: a split triangle's parts`);
      stats.whole++;
    }

    return;
  }

  // Across the target's sides: the triangles with a vertex on a side or past it are cut by it,
  // and the cut's corners rounded anew, so their edges lie up to a unit from where the vertices'
  // own rounding has them.
  stats.crossing++;
  const units = 2 ** bits;
  const past = (v: number) =>
    at[v * 2] <= -units / 2 ||
    at[v * 2] >= (width - 0.5) * units ||
    at[v * 2 + 1] <= -units / 2 ||
    at[v * 2 + 1] >= (height - 0.5) * units;
  const cut: number[] = [];
  const counts = new Uint8Array(width * height);
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = triangles.slice(t, t + 3);
    cover(counts, width, height, bits, at, a, b, c);
    // An edge between two vertices within the target is the polygon's too, where it was.
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if (past(from) || past(to)) {
        cut.push(from, to);
      }
    }
  }

  /** Whether a sample's centre lies within one and a half sub-pixel units of an edge that a side cut. */
  const byCut = (x: number, y: number) => {
    const [px, py] = [x * units, y * units];
    for (let e = 0; e < cut.length; e += 2) {
      const [ax, ay] = [at[cut[e] * 2], at[cut[e] * 2 + 1]];
      const [dx, dy] = [at[cut[e + 1] * 2] - ax, at[cut[e + 1] * 2 + 1] - ay];
      const length = dx * dx + dy * dy;
      const along = length
        ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length))
        : 0;
      if (Math.hypot(ax + dx * along - px, ay + dy * along - py) <= 1.5) {
        return true;
      }
    }

    return false;
  };

  const { stage } = placed;
  const turn = Math.sign(
    (stage[2] - stage[0]) * (stage[5] - stage[1]) - (stage[4] - stage[0]) * (stage[3] - stage[1]),
  );
  stats.crossingSound += sound ? 1 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const pixel = out[i];
      const layers = LAYERS.indexOf(pixel);
      assert.ok(layers >= 0, `round ${round}: sample ${x},${y} is no layers of the fill`);
      if (sound) {
        assert.ok(counts[i] <= 1, `round ${round}: the rule covers sample ${x},${y} twice`);
      }

      if (layers !== counts[i]) {
        assert.ok(byCut(x, y), `round ${round}: sample ${x},${y} of ${counts[i]} layers`);
        stats.moved++;
        stats.twice += layers > 1 && counts[i] <= 1 ? 1 : 0;
      }

      stats.once += layers === 1 ? 1 : 0;
      if (!sound || !whole || turn === 0) {
        continue;
      }

      // A sample a sample or more within each of the triangle's edges is covered.
      const px = (x + 0.5) / n;
      const py = (y + 0.5) / n;
      let deep = true;
      for (let e = 0; e < 3; e++) {
        const [ax, ay] = [stage[e * 2], stage[e * 2 + 1]];
        const [bx, by] = [stage[((e + 1) % 3) * 2], stage[((e + 1) % 3) * 2 + 1]];
        const distance =
          (turn * ((bx - ax) * (py - ay) - (px - ax) * (by - ay))) / Math.hypot(bx - ax, by - ay);
        deep &&= distance >= 1 / n;
      }

      // Unless by an edge a side cut: two vertices that round to one point leave the mesh one on
      // the grid, but the cut is made of them as they were, and its parts lie apart by it.
      if (deep && !byCut(x, y)) {
        assert.ok(layers > 0, `round ${round}: sample ${x},${y} within the mesh left out`);
        stats.deep++;
      }
    }
  }
}

/** The most a triangle's longest edge's square is of twice its area, for it to be no sliver. */
const THIN = 8;

/** Flat fills over one another without a colour transform: source over in whole numbers. */
function blends(round: number): void {
  const { bits, plain, exact } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 4 + below(Math.floor(40 / n));
  const h = 4 + below(Math.floor(40 / n));
  const width = w * n;
  const height = h * n;
  const translucent = () => {
    const alpha = below(256);
    const part = () => below(alpha + 1);

    return ((alpha << 24) | (part() << 16) | (part() << 8) | part()) >>> 0;
  };
  const clear = [0, 0xff000000 | below(1 << 24), translucent()][below(3)] >>> 0;
  const target = samplesOf(w, h, n, clear);
  const expected = new Uint32Array(width * height).fill(clear);
  const fills: Fill[] = [];
  for (let k = 1 + below(4); k > 0; k--) {
    // Within the target's samples' centres, so that none is clipped.
    const spot = (size: number) => 0.5 + random() * (size - 1);
    const points: number[] = [];
    for (let i = 0; i < 9; i++) {
      points.push(spot(w), spot(h));
    }

    const alpha = [255, 255, 128, below(256)][below(4)];
    const color = ((alpha << 24) | below(1 << 24)) >>> 0;
    const fill: Fill = {
      positions: Float32Array.from(points),
      colors: new Uint32Array(9).fill(color),
      indices: new Uint32Array(0),
      row: identity(),
      flags: 0,
    };
    fills.push(fill);
    const { at, inside } = place(target, bits, fill);
    assert.ok(inside);

    // No slivers: a colour is interpolated between a triangle's vertices even where they are one
    // colour, further from it the thinner the triangle, and a blend lies as near a half as a
    // 510th. In 800,000 of these stacks with slivers the kernel was one off, as SwiftShader is,
    // in two, on triangles whose longest edge's square was 300 times twice their area and more.
    const wide: number[] = [];
    for (let t = 0; t < 9; t += 3) {
      let longest = 0;
      for (let e = 0; e < 3; e++) {
        const [from, to] = [t + e, t + ((e + 1) % 3)];
        longest = Math.max(
          longest,
          (at[from * 2] - at[to * 2]) ** 2 + (at[from * 2 + 1] - at[to * 2 + 1]) ** 2,
        );
      }

      if (longest <= THIN * Math.abs(area(at, t, t + 1, t + 2))) {
        wide.push(t, t + 1, t + 2);
      }
    }

    fill.indices = Uint32Array.from(wide);
    for (let i = 0; i < wide.length; i += 3) {
      const t = wide[i];
      const counts = new Uint8Array(width * height);
      cover(counts, width, height, bits, at, t, t + 1, t + 2);
      for (let i = 0; i < counts.length; i++) {
        if (!counts[i]) {
          continue;
        }

        // The colour's red is its lowest byte, the pixel's blue; the sum over 255 is never a half.
        const d = expected[i];
        const over = (c: number, shift: number) =>
          Math.round((c * alpha + ((d >>> shift) & 0xff) * (255 - alpha)) / 255) << shift;
        expected[i] =
          (over(255, 24) |
            over(color & 0xff, 16) |
            over((color >>> 8) & 0xff, 8) |
            over((color >>> 16) & 0xff, 0)) >>>
          0;
        stats.blended++;
      }
    }
  }

  assert.deepEqual(draw(plain, target, fills), expected, `round ${round}: flat fills blended`);
  assert.deepEqual(draw(exact, target, fills), expected, `round ${round}: sample by sample`);
  stats.blends++;
}

/**
 * Masks and flat fills within the target, against a stencil kept here: each sample's count of
 * the masks that cover it, raised, lowered and compared as GL's is, the samples a triangle
 * covers read by the top-left rule a sample at a time.
 */
function masked(round: number): void {
  const { bits, plain, exact } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 4 + below(Math.floor(40 / n));
  const h = 4 + below(Math.floor(40 / n));
  const width = w * n;
  const height = h * n;
  const clear = [0, 0xff000000 | below(1 << 24)][below(2)] >>> 0;
  const target = samplesOf(w, h, n, clear);
  const expected = new Uint32Array(width * height).fill(clear);
  const counts = new Uint8Array(width * height);
  const covered = new Uint8Array(width * height);
  const steps: Fill[] = [];

  /** Triangles within the target: any three, rectangles as scroll rectangles are, or all of it. */
  const shape = (kind: number, masking: boolean): Fill => {
    const points: number[] = [];
    const indices: number[] = [];
    switch (kind) {
      case 0: {
        // Within the samples' centres; a mask's may be slivers, which cover as any triangle.
        const spot = (size: number) => 0.5 + random() * (size - 1);
        for (let i = 0; i < 9; i++) {
          points.push(spot(w), spot(h));
          indices.push(i);
        }

        break;
      }

      case 1:
        points.push(0, 0, w, 0, w, h, 0, h);
        indices.push(0, 1, 2, 0, 2, 3);
        break;
      default: {
        // One rectangle or two that may overlap, on whole pixels, on samples' edges and
        // centres, or anywhere.
        const step = [1, 1, 2, 4, 8, 0][below(6)];
        const on = (v: number) => (step ? Math.round(v * step) / step : v);
        for (let k = kind === 2 ? 1 : 2; k > 0; k--) {
          const [x0, y0] = [on(random() * (w - 1)), on(random() * (h - 1))];
          const [x1, y1] = [on(x0 + random() * (w - x0)), on(y0 + random() * (h - y0))];
          const at = points.length / 2;
          points.push(x0, y0, x1, y0, x1, y1, x0, y1);
          indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
        }
      }
    }

    const alpha = [255, 255, 128, below(256)][below(4)];
    return {
      positions: Float32Array.from(points),
      colors: new Uint32Array(points.length / 2).fill(((alpha << 24) | below(1 << 24)) >>> 0),
      indices: Uint32Array.from(indices),
      row: identity(),
      flags: masking && random() < 0.25 ? RASTER_SNAP : 0,
    };
  };

  /** Each triangle of `fill` in turn, its samples marked in `covered`, given to `each`. */
  const triangles = (fill: Fill, each: () => void) => {
    const { at, inside } = place(target, bits, fill);
    assert.ok(inside);
    const kept: number[] = [];
    for (let t = 0; t + 3 <= fill.indices.length; t += 3) {
      const [a, b, c] = fill.indices.subarray(t, t + 3);
      if (!fill.mask) {
        // No slivers among fills, as in `blends`: their colour is not the vertices' to a byte.
        let longest = 0;
        for (const [from, to] of [
          [a, b],
          [b, c],
          [c, a],
        ]) {
          longest = Math.max(
            longest,
            (at[from * 2] - at[to * 2]) ** 2 + (at[from * 2 + 1] - at[to * 2 + 1]) ** 2,
          );
        }

        if (longest > THIN * Math.abs(area(at, a, b, c))) {
          continue;
        }
      }

      kept.push(a, b, c);
      covered.fill(0);
      cover(covered, width, height, bits, at, a, b, c);
      each();
    }

    fill.indices = Uint32Array.from(kept);
  };

  /** A step taken here as a stencil takes it, and named for the kernel. */
  const step = (fill: Fill, masks: number, mask?: "push" | "pop") => {
    fill.masks = masks;
    fill.mask = mask;
    steps.push(fill);
    if (mask) {
      // Pushed, the samples at the count before it are raised; popped, those at the count with it
      // lowered. Raised or lowered, a sample is no longer at that count for the next triangle.
      const from = mask === "push" ? masks : masks + 1;
      const to = mask === "push" ? masks + 1 : masks;
      triangles(fill, () => {
        for (let i = 0; i < counts.length; i++) {
          if (covered[i] && counts[i] === from) {
            counts[i] = to;
            stats.masks++;
          }
        }
      });

      return;
    }

    const color = fill.colors[0];
    const alpha = color >>> 24;
    triangles(fill, () => {
      for (let i = 0; i < counts.length; i++) {
        if (!covered[i]) {
          continue;
        }

        if (masks !== 0 && counts[i] !== masks) {
          stats.kept++;
          continue;
        }

        const d = expected[i];
        const over = (c: number, shift: number) =>
          Math.round((c * alpha + ((d >>> shift) & 0xff) * (255 - alpha)) / 255) << shift;
        expected[i] =
          (over(255, 24) |
            over(color & 0xff, 16) |
            over((color >>> 8) & 0xff, 8) |
            over((color >>> 16) & 0xff, 0)) >>>
          0;
      }
    });
  };

  // One round in four begins within masks of the whole target up to the last counts a byte
  // holds, where the masks after them reach 255, which is as far as a mask is pushed.
  let depth = 0;
  const open: Fill[] = [];
  if (round % 32 === 6) {
    for (let k = 250 + below(5); k > 0; k--) {
      open.push(shape(1, true));
      step(open[depth], depth++, "push");
    }

    stats.chains++;
  }

  for (let k = 6 + below(9); k > 0; k--) {
    const kind = random();
    if (kind < 0.4) {
      step(shape(below(4), false), depth);
    } else if (kind < 0.65 && depth < 255) {
      open.push(shape(below(4), true));
      step(open[depth], depth++, "push");
    } else if (kind < 0.85 && depth > 0) {
      // Popped by the triangles that pushed it, or by others, which leaves counts behind.
      const own = open.pop() as Fill;
      step(random() < 0.8 ? { ...own } : shape(below(4), true), --depth, "pop");
    } else {
      // At a count that is not the masks pushed: a fill within others, a mask over others, a
      // pop of none.
      const masks = Math.max(0, Math.min(254, depth - 2 + below(5)));
      const mask = ([undefined, "push", "pop"] as const)[below(3)];
      step(shape(below(4), mask !== undefined), masks, mask);
      stats.miscounted++;
    }
  }

  assert.deepEqual(draw(plain, target, steps), expected, `round ${round}: masks counted`);
  assert.deepEqual(draw(exact, target, steps), expected, `round ${round}: sample by sample`);
  stats.masked++;
}

/**
 * A scene's fills with masks among them: some of the fills masks pushed, of their triangles
 * alone, the fills after them within, and popped later, by theirs or by another's, or never;
 * and in an odd scene at counts of any sort.
 */
function stencilled(fills: Fill[], odd: boolean): Fill[] {
  const out: Fill[] = [];
  const open: Fill[] = [];
  for (const fill of fills) {
    const kind = random();
    if (kind < 0.3 && open.length < 6) {
      out.push({ ...fill, mask: "push", masks: open.length });
      open.push(fill);
    } else if (kind < 0.45 && open.length > 0) {
      const own = open.pop() as Fill;
      out.push({ ...(random() < 0.8 ? own : fill), mask: "pop", masks: open.length });
    } else {
      out.push({ ...fill, masks: open.length });
    }
  }

  while (open.length > 0 && random() < 0.6) {
    out.push({ ...(open.pop() as Fill), mask: "pop", masks: open.length });
  }

  for (const fill of out) {
    if (odd && random() < 0.3) {
      // A mask is pushed after 254 at most; a fill lies within 255.
      fill.masks = [0, 1, 254, below(255), fill.mask ? 254 : 255][below(5)];
    }
  }

  stats.stencilled++;

  return out;
}

/** Fills of every kind: triangles within, across and along the target, colours and rows of all sorts. */
function scene(w: number, h: number, odd: boolean): Fill[] {
  const fills: Fill[] = [];
  const named = new Map<number, RasterTexture>();
  const most = 3.4028234663852886e38;
  const oddities = [Number.NaN, Infinity, -Infinity, most, -most, 1e20, -1e20, 1e-40, 0, 2 ** 31];
  for (let k = 1 + below(3); k > 0; k--) {
    const triangles = 1 + below(5);
    const positions = new Float32Array(triangles * 6);
    const reach = [0, 1, 1, 10][below(4)];
    for (let i = 0; i < positions.length; i++) {
      const size = i & 1 ? h : w;
      positions[i] = (random() * (1 + 2 * reach) - reach) * size;
      if (random() < 0.2) {
        positions[i] = Math.round(positions[i] * 4) / 4;
      }
    }

    // The last fill's triangles are slivers: a third vertex by the line of the first two.
    for (let t = 0; t < positions.length && k === 1; t += 6) {
      const along = random() * 1.4 - 0.2;
      for (let c = 0; c < 2; c++) {
        const from = positions[t + c];
        positions[t + 4 + c] =
          from + (positions[t + 2 + c] - from) * along + (random() - 0.5) * 0.3;
      }
    }

    for (let i = 0; i < positions.length && odd; i++) {
      if (random() < 0.1) {
        positions[i] = oddities[below(oddities.length)];
      }
    }

    const kind = below(4);
    const colors = new Uint32Array(triangles * 3);
    for (let i = 0; i < colors.length; i += 3) {
      const alpha = [255, 128, below(256), below(256)][kind];
      const color = ((alpha << 24) | below(1 << 24)) >>> 0;
      colors[i] = color;
      colors[i + 1] = kind === 3 ? (random() * 2 ** 32) >>> 0 : color;
      colors[i + 2] = kind === 3 ? (random() * 2 ** 32) >>> 0 : color;
    }

    const indices = Uint32Array.from(colors, (_, i) => i);
    if (odd) {
      for (let i = 0; i < indices.length; i++) {
        if (random() < 0.1) {
          indices[i] = random() < 0.5 ? below(colors.length) : (random() * 2 ** 32) >>> 0;
        }
      }
    }

    const row = random() < 0.3 ? turned() : identity();
    switch (below(4)) {
      case 0:
        break;
      case 1:
        // Half alpha, where a blend lies on a rounding's turn again and again.
        row[11] = 0.5;
        break;
      default:
        for (let i = 8; i < 12; i++) {
          row[i] = random() * 2;
          row[i + 4] = (random() - 0.5) * 0.6;
        }
    }

    if (odd) {
      for (let i = 0; i < 16; i++) {
        if (random() < 0.08) {
          row[i] = random() < 0.5 ? oddities[below(oddities.length)] : (random() - 0.5) * 1e6;
        }
      }
    }

    const fill: Fill = {
      positions,
      colors,
      indices: odd && random() < 0.3 ? indices.subarray(0, below(indices.length + 1)) : indices,
      row,
      flags: random() < 0.25 ? RASTER_SNAP : 0,
    };
    if (random() < 0.4) {
      textured(fill, odd, oddities, named);
    }

    fills.push(fill);
  }

  return fills;
}

/** The textures' ids, few, so that a scene's are often ones the kernels hold; and versions given. */
const TEXTURE_IDS = 5;
let versions = 0;
const sampling = [0, RASTER_REPEAT, RASTER_MIRROR, RASTER_REPEAT | RASTER_MIRROR];

/**
 * `fill` given a texture, of bytes of any sort or of one colour, read at
 * texels within it, far past it, at the stage's pixel or, odd, at numbers
 * that are none. An id is one texture throughout a scene, `named` its
 * textures so far: the same object, or another that says the same.
 */
function textured(
  fill: Fill,
  odd: boolean,
  oddities: number[],
  named: Map<number, RasterTexture>,
): void {
  const id = below(TEXTURE_IDS);
  let texture = named.get(id);
  if (!texture) {
    const width = 1 + below(random() < 0.9 ? 9 : 300);
    const height = 1 + below(9);
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = random() < 0.3 ? [0, 255][below(2)] : below(256);
    }

    texture = {
      id,
      generation: below(2),
      version: versions++,
      width,
      height,
      pixels: random() < 0.85 ? pixels : null,
      fill: (random() * 2 ** 32) >>> 0,
    };
    named.set(id, texture);
  }

  const { width, height } = texture;
  fill.texture = random() < 0.5 ? texture : { ...texture };
  fill.flags |= sampling[below(4)] | (random() < 0.5 ? RASTER_SMOOTH : 0);
  // A gradient's row, or one with a line or a focal point that is none: read on a line within
  // the texture or past it, about a focal point and from a least entry of any sort.
  const gradient = random() < 0.35;
  const radial = gradient && random() < 0.7;
  if (gradient) {
    fill.row[6] = [0.5, below(height) + 0.5, (random() - 0.5) * 40, -1][below(4)];
    fill.row[7] = [0, 0.5, random() * 2 + 1 + below(80) * 4, (random() - 0.5) * 4000][below(4)];
    fill.flags |= random() < 0.8 === radial ? RASTER_RADIAL : 0;
  }

  if (random() < 0.1) {
    return;
  }

  const texels = new Float32Array(fill.positions.length);
  const reach = [1, 1, 3, 1e4, 1e9][below(5)];
  const onStage = random() < 0.15;
  const places = radial && random() < 0.7;
  for (let i = 0; i < texels.length; i += 2) {
    texels[i] = (random() * 2 - 0.5) * reach * width;
    texels[i + 1] = (random() * 2 - 0.5) * reach * height;
    if (places) {
      // A radial gradient's places, some radii about its circle.
      texels[i] = random() * 6 - 3;
      texels[i + 1] = random() * 6 - 3;
    }

    if (onStage && random() < 0.8) {
      texels[i] = -1e30;
    }

    if (odd && random() < 0.1) {
      texels[i + below(2)] = oddities[below(oddities.length)];
    }
  }

  fill.texels = texels;
}

/** `n` samples a side of each of `w` by `h` pixels halved, and halved again, each mean a half up. */
function halve(samples: Uint32Array, w: number, h: number, n: number): Uint32Array {
  let from = samples;
  for (let side = n; side > 1; side /= 2) {
    const width = (w * side) / 2;
    const into = new Uint32Array(width * ((h * side) / 2));
    for (let i = 0; i < into.length; i++) {
      const at = Math.floor(i / width) * 4 * width + (i % width) * 2;
      let pixel = 0;
      for (let shift = 0; shift < 32; shift += 8) {
        const sum =
          ((from[at] >>> shift) & 0xff) +
          ((from[at + 1] >>> shift) & 0xff) +
          ((from[at + 2 * width] >>> shift) & 0xff) +
          ((from[at + 2 * width + 1] >>> shift) & 0xff);
        pixel |= ((sum + 2) >> 2) << shift;
      }

      into[i] = pixel >>> 0;
    }

    from = into;
  }

  return from;
}

/** Compare the composited draw, padding included, to the snapshot
 * put over the same words with Flash's per-channel integer rule. */
function checkOver(
  kernel: RasterKernel,
  target: RasterTarget,
  fills: Fill[],
  snapshot: Uint32Array,
  round: number,
): void {
  const { width, height } = target;
  const stride = width + (round % 3);
  const first = round % 5;
  const opaque = round % 2 === 0;
  const into = new Uint32Array(first + height * stride + 3);
  for (let i = 0; i < into.length; i++) {
    into[i] = Math.imul(i + round, 0x9e3779b9);
  }
  const expected = into.slice();
  let wrote = false;
  for (let i = 0; i < snapshot.length; i++) {
    const s = snapshot[i];
    const alpha = s >>> 24;
    if (alpha === 0) {
      continue;
    }
    wrote = true;
    const at = first + Math.floor(i / width) * stride + (i % width);
    const d = expected[at];
    let word = opaque ? 0xff000000 : 0;
    for (let shift = 0; shift < 32; shift += 8) {
      const under = ((d >>> shift) & 255) * (256 - alpha);
      word |= Math.min(255, ((s >>> shift) & 255) + (under >>> 8)) << shift;
    }
    expected[at] = word;
  }
  submit(kernel, target, fills);
  assert.equal(
    kernel.tryOver({ readable: into, pixels: into, offset: first, stride, opaque }),
    wrote,
    `round ${round}: wrote`,
  );
  assert.deepEqual(into, expected, `round ${round}: source over`);
}

function scenes(round: number, odd: boolean): void {
  const { plain, exact } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 1 + below(Math.floor(64 / n));
  const h = 1 + below(Math.floor(48 / n));
  const clear = [0, 0xff336699, 0x80402010][below(3)];
  const drawn = scene(w, h, odd);
  const fills = random() < 0.5 ? stencilled(drawn, odd) : drawn;
  const target: RasterTarget = {
    width: w,
    height: h,
    samples: n,
    view: [2 / w, 2 / h, -1, -1],
    unit: 1,
    clear,
  };
  if (odd && random() < 0.2) {
    const values = [Number.NaN, Infinity, 0, -1, 1e30, 1e-30];
    target.unit = values[below(values.length)];
    (target.view as number[])[below(4)] = values[below(values.length)];
  }

  if (random() < 0.3) {
    target.stage = [random() * 8 - 4, random() * 8 - 4, 1, [1, 0.5, random() * 2][below(3)]];
    if (odd && random() < 0.3) {
      (target.stage as number[])[below(4)] = [Number.NaN, Infinity, -1e30, 0][below(4)];
    }
  }

  // A texture let go of now and then: the next scene to name its id copies it in anew.
  if (random() < 0.2) {
    plain.dropTexture(below(TEXTURE_IDS));
  }

  const samples = { ...target, width: w * n, height: h * n, samples: 1 };
  const out = draw(plain, target, fills);
  assert.deepEqual(out, halve(draw(plain, samples, fills), w, h, n), `round ${round}: halved`);
  assert.deepEqual(out, draw(exact, target, fills), `round ${round}: sample by sample`);
  checkOver(plain, target, fills, out, round);
  assert.ok(plain.held && exact.held, `round ${round}: a trap`);
  if (fills.some((fill) => fill.texture?.pixels === null)) {
    // The kernel holds a texture of one colour as one texel: as its size of that colour's bytes.
    assert.deepEqual(out, draw(exact, target, fills.map(spelled)), `round ${round}: one colour`);
    stats.solid++;
  }

  const clashing = fills.find((fill) => fill.texture);
  if (clashing && random() < 0.3) {
    // One id as two textures in a draw: refused whole, and nothing written.
    const texture = clashing.texture as RasterTexture;
    const others: Partial<RasterTexture>[] = [
      { generation: texture.generation + 1 },
      { version: texture.version + 1 },
      { width: texture.width + 1, pixels: null },
      { height: texture.height + 1, pixels: null },
      texture.pixels ? { pixels: null } : { fill: (texture.fill ^ 1) >>> 0 },
    ];
    const other = { ...clashing, texture: { ...texture, ...others[below(others.length)] } };
    const untouched = out.slice();
    plain.begin(target);
    for (const fill of random() < 0.5 ? [...fills, other] : [other, ...fills]) {
      plain.fill(
        fill.positions,
        fill.colors,
        fill.indices,
        fill.row,
        0,
        fill.flags,
        fill.texels ?? null,
        fill.texture ?? null,
      );
    }

    assert.ok(!plain.finish(out), `round ${round}: one id as two textures drawn`);
    assert.deepEqual(out, untouched, `round ${round}: a refused draw wrote pixels`);
    assert.ok(plain.held, `round ${round}: a refusal let the instance go`);
    stats.clashes++;
  }
  if (odd) {
    stats.odd++;
  } else {
    stats.scenes++;
    stats.halved += n > 1 ? 1 : 0;
  }
}

/** Ids past the scenes' textures: a ramp's, and those of its entries as textures of a texel. */
const RAMP_ID = 2 * TEXTURE_IDS;

/** Entry `k` of a ramp of 256 as a fill's `flags` wrap it: repeated first, as the GPU's sampler is. */
function wrapped(k: number, flags: number): number {
  if (flags & RASTER_REPEAT) {
    return ((k % 256) + 256) % 256;
  }

  if (flags & RASTER_MIRROR) {
    const turn = ((k % 512) + 512) % 512;
    return turn < 256 ? turn : 511 - turn;
  }

  return Math.min(255, Math.max(0, k));
}

/**
 * Gradients' fills, each with all its vertices at one place of its ramp,
 * a texture of 256 texels by a few lines of any bytes: a linear one's
 * within the middle half of an entry before, on or past the ramp, a radial
 * one's as many 256ths of the way from its focal point to any point of the
 * circle, or the focal point itself. Each is drawn as the same fill of a
 * texture of one texel, the entry's: wrapped as its flags say, no lower
 * than the row's least for a radial one, on the row's line or, with none,
 * the line of the texels themselves or a radial one's first.
 */
function gradients(round: number): void {
  const { plain, exact } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 2 + below(Math.floor(48 / n));
  const h = 2 + below(Math.floor(40 / n));
  const lines = 1 + below(4);
  const pixels = new Uint8Array(256 * lines * 4);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = random() < 0.3 ? [0, 255][below(2)] : below(256);
  }

  const ramp: RasterTexture = {
    id: RAMP_ID,
    generation: 1,
    version: versions++,
    width: 256,
    height: lines,
    pixels,
    fill: 0,
  };
  const fills: Fill[] = [];
  const twins: Fill[] = [];
  for (let k = 1 + below(3); k > 0; k--) {
    // Triangles about the target that are no slivers, whose texels' planes are steep.
    const positions = new Float32Array((1 + below(3)) * 6);
    for (let t = 0; t < positions.length; t += 6) {
      let twice = 0;
      while (Math.abs(twice) < (w * h) / 8) {
        for (let i = 0; i < 6; i++) {
          positions[t + i] = (random() * 2 - 0.5) * (i & 1 ? h : w);
        }

        const [ax, ay, bx, by, cx, cy] = positions.subarray(t, t + 6);
        twice = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      }
    }

    const colors = new Uint32Array(positions.length / 2);
    for (let i = 0; i < colors.length; i++) {
      colors[i] = random() < 0.5 ? 0xffffffff : (random() * 2 ** 32) >>> 0;
    }

    const turn = random() < 0.3;
    const row = turn ? turned() : identity();
    if (random() < 0.4) {
      for (let i = 8; i < 12; i++) {
        row[i] = random() * 2;
        row[i + 4] = (random() - 0.5) * 0.6;
      }
    }

    const radial = random() < 0.5;
    const wrap = sampling[below(4)];
    const snap = random() < 0.25 ? RASTER_SNAP : 0;
    const line = below(lines);
    const lined = radial ? lines > 1 || random() < 0.5 : random() < 0.6;
    const texels = new Float32Array(positions.length);
    let entry: number;
    if (radial) {
      const least = [0, 0, 8, below(300)][below(4)];
      // The focal point as the row holds it, a float beside its least entry.
      row[7] = [0, 0, random() * 1.8 - 0.9, 0.5, -0.75][below(5)] + 2 + least * 4;
      const focal = f(f(row[7] - 2) - least * 4);
      // The focal point itself off the centre only under a row that keeps the texels' planes
      // exact: under a turned one a sample's place is a rounding's width off it, toward any side,
      // where the ramp's every entry lies.
      const atFocal = random() < 0.1 && (!turn || focal === 0);
      const out = atFocal ? 0 : below(900);
      const toward = random() * Math.PI * 2;
      const place = out / 256;
      texels.fill(focal + place * (Math.cos(toward) - focal));
      for (let i = 1; i < texels.length; i += 2) {
        texels[i] = place * Math.sin(toward);
      }

      // The focal point itself is the ramp's end off the centre, its start on it.
      entry = Math.max(least, out === 0 && focal !== 0 ? 256 : out);
      stats.radial++;
    } else {
      entry = below(1200) - 400;
      texels.fill(entry + 0.25 + random() * 0.5);
      for (let i = 1; i < texels.length; i += 2) {
        texels[i] = lined ? (random() - 0.5) * 1e6 : line + 0.25 + random() * 0.5;
      }

      // A focal point in a row whose fill is no radial gradient's says nothing.
      row[7] = random() < 0.3 ? random() * 2 + 1 : 0;
    }

    row[6] = lined ? line + 0.5 : 0;
    const read = lined || !radial ? line : 0;
    const at = (read * 256 + wrapped(entry, wrap)) * 4;
    const indices = Uint32Array.from(colors, (_, i) => i);
    fills.push({
      positions,
      colors,
      indices,
      row,
      flags: snap | wrap | (radial ? RASTER_RADIAL : 0),
      texels,
      texture: ramp,
    });
    const plainRow = row.slice();
    plainRow[6] = 0;
    plainRow[7] = 0;
    twins.push({
      positions,
      colors,
      indices,
      row: plainRow,
      flags: snap,
      texture: {
        id: RAMP_ID + k,
        generation: 1,
        version: versions++,
        width: 1,
        height: 1,
        pixels: pixels.slice(at, at + 4),
        fill: 0,
      },
    });
  }

  const target: RasterTarget = {
    width: w,
    height: h,
    samples: n,
    view: [2 / w, 2 / h, -1, -1],
    unit: 1,
    clear: [0, 0xff336699, 0x80402010][below(3)],
  };
  const out = draw(plain, target, fills);
  assert.deepEqual(out, draw(plain, target, twins), `round ${round}: a gradient's entries`);
  assert.deepEqual(out, draw(exact, target, fills), `round ${round}: sample by sample`);
  stats.gradients++;
  stats.entries += out.reduce((count, pixel) => count + (pixel !== target.clear ? 1 : 0), 0);
}

/**
 * `fill` with a texture of one colour spelled out as its size of that
 * colour's bytes, under an id of its own.
 */
function spelled(fill: Fill): Fill {
  const texture = fill.texture;
  if (!texture || texture.pixels !== null) {
    return fill;
  }

  const color = texture.fill;
  const pixels = new Uint8Array(texture.width * texture.height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = (color >>> 16) & 0xff;
    pixels[i + 1] = (color >>> 8) & 0xff;
    pixels[i + 2] = color & 0xff;
    pixels[i + 3] = color >>> 24;
  }

  return { ...fill, texture: { ...texture, id: texture.id + TEXTURE_IDS, pixels } };
}

/**
 * The draw begun on `kernel`, finished without the catch `finish` keeps a
 * trap in, so that a trap fails the fuzz.
 */
function untrapped(kernel: RasterKernel, into: Uint32Array): boolean {
  const open = kernel as unknown as { run(into: Uint32Array): boolean; forget(): void };
  try {
    return open.run(into);
  } finally {
    open.forget();
  }
}

/** The fill program's view and the stage's for a layer over `rect` of a target of `n` samples a side. */
function layerAt(kernel: RasterKernel, rect: RasterRect, n: number): void {
  const { x, y, width: w, height: h } = rect;
  kernel.layer(
    rect,
    [(2 * n) / w, (2 * n) / h, -1 - (2 * x) / w, -1 - (2 * y) / h],
    [x, y, 1, 1 / n],
  );
}

const OVER: RasterBlend = {
  gl: RASTER_GL_OVER,
  mode: 0,
  fresh: false,
  solid: false,
  below: 0,
  rows: null,
  row: 0,
};

type LayerStep = { fill: Fill } | { push: RasterRect } | { pop: true };

/** A rectangle's fill on whole samples, `n` a side of a pixel, of one opaque colour or a clear one. */
function sampleRect(x0: number, y0: number, x1: number, y1: number, n: number): Fill {
  const positions = Float32Array.of(x0 / n, y0 / n, x1 / n, y0 / n, x1 / n, y1 / n, x0 / n, y1 / n);
  const color = random() < 0.1 ? 0 : (0xff000000 | (random() * 2 ** 24)) >>> 0;
  return {
    positions,
    colors: new Uint32Array(4).fill(color),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    row: identity(),
    flags: 0,
  };
}

/** `steps` drawn by `kernel`, or false where it refused them. */
function drawSteps(
  kernel: RasterKernel,
  target: RasterTarget,
  steps: LayerStep[],
  out: Uint32Array,
) {
  kernel.begin(target);
  for (const step of steps) {
    if ("fill" in step) {
      const { positions, colors, indices, row, flags } = step.fill;
      kernel.fill(positions, colors, indices, row, 0, flags);
    } else if ("push" in step) {
      layerAt(kernel, step.push, target.samples);
    } else {
      kernel.composite(OVER);
    }
  }

  return untrapped(kernel, out);
}

/**
 * Opaque fills, on whole samples, in layers nested at random over
 * rectangles of samples within, across or past the target, composited
 * source over or never: the fills each layer holds drawn on the target, cut
 * to the rectangles of the layers about them, those of a layer never
 * composited left out. Then layers as deep as the kernel takes and one
 * past, a layer past the memory, a composite of none; and random layers of
 * any blend, drawn or refused, never a trap.
 */
function layers(round: number): void {
  const { plain, exact } = kernels[round % 3 === 0 ? 1 : 0];
  const n = 1 << below(3);
  const w = 1 + below(Math.floor(40 / n));
  const h = 1 + below(Math.floor(32 / n));
  const W = w * n;
  const H = h * n;
  const target: RasterTarget = {
    width: w,
    height: h,
    samples: n,
    view: [2 / w, 2 / h, -1, -1],
    unit: 1,
    clear: [0, 0xff336699, 0x80402010][below(3)],
  };
  const steps: LayerStep[] = [];
  // The fills each open layer holds, cut to its rectangle and those about it; the target's first.
  const open: { rect: RasterRect; fills: Fill[] }[] = [
    { rect: { x: 0, y: 0, width: W, height: H }, fills: [] },
  ];
  const cut = (x0: number, y0: number, x1: number, y1: number) => {
    for (const { rect } of open) {
      x0 = Math.max(x0, rect.x);
      y0 = Math.max(y0, rect.y);
      x1 = Math.min(x1, rect.x + rect.width);
      y1 = Math.min(y1, rect.y + rect.height);
    }

    return [x0, y0, x1, y1];
  };
  const span = (side: number) => {
    const a = below(side + 8) - 4;
    return [a, a + 1 + below(side + 4)];
  };
  for (let k = 4 + below(20); k > 0; k--) {
    const choice = random();
    if (choice < 0.5) {
      const [x0, x1] = span(W);
      const [y0, y1] = span(H);
      const fill = sampleRect(x0, y0, x1, y1, n);
      steps.push({ fill });
      const [cx0, cy0, cx1, cy1] = cut(x0, y0, x1, y1);
      if (cx0 < cx1 && cy0 < cy1) {
        const kept = sampleRect(cx0, cy0, cx1, cy1, n);
        kept.colors = fill.colors;
        open[open.length - 1].fills.push(kept);
      }
    } else if (choice < 0.75 || open.length === 1) {
      // Far past the target now and then: the kernel takes offsets of 2^24 samples.
      const [x0, x1] = random() < 0.05 ? [100000, 100004] : span(W);
      const [y0, y1] = span(H);
      const rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      steps.push({ push: rect });
      open.push({ rect, fills: [] });
      stats.layers++;
    } else {
      steps.push({ pop: true });
      const { fills } = open.pop() as { fills: Fill[] };
      open[open.length - 1].fills.push(...fills);
    }
  }

  // A layer left open draws nothing of what it holds.
  stats.unpopped += open.length - 1;
  stats.deepest = Math.max(stats.deepest, open.length - 1);
  const out = new Uint32Array(w * h);
  assert.ok(drawSteps(plain, target, steps, out), `round ${round}: layers refused`);
  assert.deepEqual(out, draw(plain, target, open[0].fills), `round ${round}: layers' fills`);
  const exactOut = new Uint32Array(w * h);
  assert.ok(drawSteps(exact, target, steps, exactOut));
  assert.deepEqual(exactOut, out, `round ${round}: layers sample by sample`);
  stats.layered++;

  // A composite of no layer is refused, and the pixels left as they were.
  const before = out.slice();
  const none: LayerStep[] = [{ fill: sampleRect(0, 0, W, H, n) }, { pop: true }];
  assert.ok(!drawSteps(plain, target, none, out), `round ${round}: a composite of no layer`);
  assert.deepEqual(out, before, `round ${round}: a refused draw's pixels`);
  stats.refusedLayers++;

  if (round % 40 === 1) {
    // Layers as deep as the kernel takes, which a band at a time for each may not fit in the
    // memory; and one past, refused before any memory is asked for.
    for (const depth of [64 + below(512), 4095, 4096]) {
      const deep: LayerStep[] = [];
      for (let k = 0; k < depth; k++) {
        deep.push({ push: { x: 0, y: 0, width: W, height: H } });
      }

      const fill = sampleRect(0, 0, W, H, n);
      deep.push({ fill });
      for (let k = 0; k < depth; k++) {
        deep.push({ pop: true });
      }

      const drawn = drawSteps(plain, target, deep, out);
      if (depth > 4095) {
        assert.ok(!drawn, `round ${round}: ${depth} layers drawn`);
      } else if (drawn) {
        assert.deepEqual(out, draw(plain, target, [fill]), `round ${round}: ${depth} layers`);
        stats.deepest = Math.max(stats.deepest, depth);
      }

      if (!drawn) {
        stats.refusedLayers++;
      }
    }

    // Layers of the largest side over a target as large: past what the memory holds, or drawn.
    const big: RasterTarget = {
      ...target,
      width: 32768 / n,
      height: 64,
      view: [2 / (32768 / n), 2 / 64, -1, -1],
    };
    const wide: LayerStep[] = [];
    for (let k = 0; k < 8; k++) {
      wide.push({ push: { x: 0, y: 0, width: 32768, height: 32768 } });
    }

    wide.push({ fill: sampleRect(0, 0, 8, 8, n) });
    for (let k = 0; k < 8; k++) {
      wide.push({ pop: true });
    }

    if (!drawSteps(plain, big, wide, new Uint32Array(big.width * big.height))) {
      stats.refusedLayers++;
    }
  }

  // Layers of any blend, masks, block and rectangle, balanced or not: drawn or refused.
  const wildOut = new Uint32Array(w * h);
  plain.begin(target);
  let depth = 0;
  for (let k = 2 + below(24); k > 0; k--) {
    const choice = random();
    const masks = random() < 0.8 ? 0 : [1, 254, 255, below(300)][below(4)];
    if (choice < 0.35) {
      const fill = sampleRect(below(W + 4) - 2, below(H + 4) - 2, W, H, n);
      const blend =
        random() < 0.2
          ? {
              ...OVER,
              gl: below(RASTER_GL_ALPHA_MASK + 2),
              mode: below(16),
            }
          : null;
      const scissor = blend
        ? { x: below(W) - 1, y: below(H), width: below(W + 2), height: 1 + below(H) }
        : null;
      plain.fill(
        fill.positions,
        fill.colors,
        fill.indices,
        fill.row,
        0,
        0,
        null,
        null,
        masks,
        blend,
        scissor,
      );
    } else if (choice < 0.45) {
      plain.mask(
        Float32Array.of(0, 0, w, 0, 0, h),
        Uint32Array.of(0, 1, 2),
        identity(),
        0,
        0,
        masks,
        random() < 0.6,
      );
    } else if (choice < 0.75) {
      const odd = random() < 0.1;
      const rect = {
        x: odd ? [0.5, -(2 ** 25), 2 ** 25, Number.NaN][below(4)] : below(W + 8) - 4,
        y: below(H + 8) - 4,
        width: odd ? [0, -1, 40000][below(3)] : 1 + below(W + 4),
        height: 1 + below(H + 4),
      };
      layerAt(plain, rect, n);
      depth++;
    } else {
      const blend: RasterBlend = {
        gl: random() < 0.97 ? below(RASTER_GL_ALPHA_MASK + 1) : below(10) - 2,
        mode: random() < 0.97 ? below(14) : below(80) - 8,
        fresh: random() < 0.3,
        solid: random() < 0.3,
        below: random() < 0.97 ? below(4) : below(9) - 2,
        rows: random() < 0.3 ? identity() : null,
        row: random() < 0.97 ? 0 : below(3) - 1,
      };
      const coarse = random() < 0.8 ? 1 : [2, 4, 3, 0][below(4)];
      // Now and then one of no layer.
      if (depth > 0 || random() < 0.2) {
        plain.composite(blend, masks, coarse);
        depth--;
      }
    }
  }

  stats.wild++;
  if (untrapped(plain, wildOut)) {
    stats.wildDrawn++;
  }
}

/** What is no draw is refused, and the instance kept: nothing of it reached the module's memory. */
function refusals(): void {
  const kernel = kernels[0].plain;
  const out = new Uint32Array(64);
  const good: RasterTarget = {
    width: 8,
    height: 8,
    samples: 1,
    view: [0.25, 0.25, -1, -1],
    unit: 1,
    clear: 0,
  };
  const triangle: Fill = {
    positions: Float32Array.of(0, 0, 8, 0, 0, 8),
    colors: new Uint32Array(3).fill(0xffffffff),
    indices: Uint32Array.of(0, 1, 2),
    row: identity(),
    flags: 0,
  };
  const attempt = (target: RasterTarget, fill: Fill, row = 0, into = out) => {
    kernel.begin(target);
    kernel.fill(
      fill.positions,
      fill.colors,
      fill.indices,
      fill.row,
      row,
      fill.flags,
      fill.texels ?? null,
      fill.texture ?? null,
    );

    return kernel.finish(into);
  };
  assert.ok(attempt(good, triangle));
  assert.ok(out[0] === 0xffffffff && out[63] === 0);
  out.fill(7);
  for (const target of [
    { ...good, samples: 3 },
    { ...good, samples: 0 },
    { ...good, width: 0 },
    { ...good, height: -8 },
    { ...good, width: 8.5 },
    { ...good, width: 40000, height: 1 },
    { ...good, width: Number.NaN },
  ]) {
    assert.ok(!attempt(target, triangle, 0, new Uint32Array(40000)), JSON.stringify(target));
  }

  assert.ok(!attempt(good, { ...triangle, positions: new Float32Array(5) }));
  assert.ok(!attempt(good, { ...triangle, flags: 32 }));
  assert.ok(!attempt(good, { ...triangle, flags: RASTER_RADIAL | 64 }));
  const texture: RasterTexture = {
    id: 99,
    generation: 1,
    version: 1,
    width: 2,
    height: 2,
    pixels: new Uint8Array(16),
    fill: 0,
  };
  const texels = new Float32Array(6);
  assert.ok(attempt(good, { ...triangle, texels, texture }));
  out.fill(7);
  assert.ok(!attempt(good, { ...triangle, texels: new Float32Array(4), texture }));
  for (const other of [
    { width: 0 },
    { height: -1 },
    { width: 2.5 },
    { width: 3 },
    { width: 32768, height: 1, pixels: null },
    { width: Number.NaN },
  ]) {
    assert.ok(
      !attempt(good, { ...triangle, texels, texture: { ...texture, ...other } }),
      JSON.stringify(other),
    );
  }

  assert.ok(!attempt(good, triangle, 1));
  assert.ok(!attempt(good, triangle, -1));
  assert.ok(!attempt(good, triangle, 0, new Uint32Array(63)));

  // A count of masks is a whole number a byte holds, and a mask is pushed after 254 at most.
  const counted = (masks: number, mask?: "push" | "pop", other: Partial<Fill> = {}, row = 0) => {
    const fill = { ...triangle, ...other };
    kernel.begin(good);
    if (mask) {
      kernel.mask(fill.positions, fill.indices, fill.row, row, fill.flags, masks, mask === "push");
    } else {
      kernel.fill(fill.positions, fill.colors, fill.indices, fill.row, 0, 0, null, null, masks);
    }

    return kernel.finish(out);
  };
  for (const masks of [-1, 256, 0.5, 1e10, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.ok(!counted(masks), `a fill within ${masks} masks`);
    assert.ok(!counted(masks, "push"), `a mask pushed after ${masks}`);
    assert.ok(!counted(masks, "pop"), `a mask popped after ${masks}`);
  }

  assert.ok(!counted(255, "push") && !counted(255, "pop"));
  assert.ok(!counted(0, "push", { positions: new Float32Array(5) }));
  assert.ok(!counted(0, "push", { flags: 32 }));
  assert.ok(!counted(0, "push", {}, 1));
  assert.ok(!counted(0, "pop", {}, -1));
  assert.ok(out.every((pixel) => pixel === 7));
  // A fill within 255, a mask after 254 and one popped with none pushed are drawn: nothing.
  assert.ok(counted(255) && counted(254, "push") && counted(254, "pop") && counted(0, "pop"));
  assert.ok(out.every((pixel) => pixel === 0));
  out.fill(7);
  assert.ok(out.every((pixel) => pixel === 7));
  assert.ok(kernel.held, "a refusal let the instance go");

  // A draw begun and not finished is dropped by the next.
  kernel.begin(good);
  kernel.fill(triangle.positions, triangle.colors, triangle.indices, triangle.row, 0, 0);
  kernel.begin(good);
  assert.ok(kernel.finish(out));
  assert.ok(out.every((pixel) => pixel === 0));
}

interface Module {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  rasterDraw(params: number): number;
  rasterBand(): number;
  rasterDestination(): number;
  rasterOver(opaque: number): number;
  rasterKeep(bytes: number): number;
}

const module = renderInstance(() => {
  throw new Error("the raster kernel takes no tessellator");
}) as unknown as Module;

/**
 * Params and blocks of random words, their addresses within the input or
 * anywhere, their textures' within the bytes the instance keeps, past them
 * or anywhere: no trap, and a draw the module takes hands its bands back,
 * rows within the memory, each the next of the target's till its last. No
 * band comes of a draw refused, of one all drawn, or of one whose input a
 * reset has let go of since. With `textured`, keep the layout intact so
 * that a triangle with arbitrary depth and UV bits must actually draw.
 */
function words(textured = false): void {
  const length = 256 + below(400);
  const keeping = textured ? 256 : [0, 256, below(4096)][below(3)];
  const kept = module.rasterKeep(keeping);
  assert.ok(kept);
  const input = module.resetArena(length * 4);
  assert.ok(input);
  assert.equal(module.rasterBand(), 0, "a band of a draw before the reset");
  assert.equal(module.rasterDestination(), 0, "a destination after reset");
  assert.equal(module.rasterOver(0), 0, "a draw after reset");
  const memory = new Uint32Array(module.memory.buffer);
  const floats = new Float32Array(module.memory.buffer);
  const base = input >> 2;
  const word = () => (random() * 2 ** 32) >>> 0;
  // An address within the input, on a word or not, or anywhere at all.
  const address = () => {
    const kind = random();
    if (kind < 0.95) {
      return input + below(length - 100) * 4;
    }

    return kind < 0.98 ? input + below(length * 4) : word();
  };
  for (let i = 0; i < length; i++) {
    memory[base + i] = random() < 0.5 ? word() : below(64);
    if (random() < 0.3) {
      floats[base + i] = (random() - 0.5) * 100;
    }
  }

  // A single fill tests its random fields without another fill rejecting
  // the entire draw. Keep the empty, multiple and out-of-range counts too.
  const fills = textured ? 1 : random() < 0.9 ? [0, 1, 1, 1, 2, 3][below(6)] : word();
  if (textured || random() < 0.95) {
    const params = 18;
    memory[base] = 1 + below(40);
    memory[base + 1] = 1 + below(40);
    memory[base + 2] = textured || random() < 0.97 ? 1 << below(3) : below(8);
    memory[base + 3] = textured || random() < 0.97 ? 4 << below(2) : below(16);
    floats[base + 4] = 2 / memory[base];
    floats[base + 5] = 2 / memory[base + 1];
    floats[base + 6] = -1;
    floats[base + 7] = -1;
    floats[base + 8] = 1;
    memory[base + 10] = textured || random() < 0.97 ? below(2) : word();
    memory[base + 11] = textured || random() < 0.97 ? input + params * 4 : address();
    memory[base + 12] = fills;
    for (let i = 13; i < 17; i++) {
      floats[base + i] = random() < 0.9 ? [0, 1, 0.5][below(3)] : (random() - 0.5) * 1e9;
    }

    floats[base + 17] =
      textured || random() < 0.9 ? 1 << below(3) : [0, -1, NaN, Infinity][below(4)];
    for (let k = 0; k < fills && k < 4; k++) {
      const at = base + params + k * 19;
      if (textured) {
        // The vertices' positions, depths, indices, row and texels in order.
        const vertices = at + 19;
        const flag =
          random() < 0.5
            ? RASTER_MESH | (below(8) & (RASTER_SMOOTH | RASTER_REPEAT))
            : RASTER_PLANE;
        const ptr = (offset: number) => (vertices + offset) * 4;
        memory.set([ptr(0), ptr(6), ptr(9), ptr(12), 3, 3, flag, ptr(28)], at);
        memory.set([kept, 1 + below(8), 1 + below(8)], at + 8);
        memory.fill(0, at + 11, vertices);
        floats.set([0, 0, memory[base], 0, 0, memory[base + 1]], vertices);
        memory.set([0, 1, 2], vertices + 9);
        floats.set([1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0], vertices + 12);
        memory.set(memory.subarray(base + 100, base + 164), kept >> 2);
        continue;
      }

      for (let i = 0; i < 4; i++) {
        memory[at + i] = address();
      }

      memory[at + 4] = random() < 0.97 ? below(12) : word();
      memory[at + 5] = random() < 0.97 ? below(24) : word();
      const mesh = random() < 0.3;
      memory[at + 6] = mesh
        ? random() < 0.4
          ? RASTER_PLANE
          : RASTER_MESH | (below(8) & (RASTER_SMOOTH | RASTER_REPEAT))
        : random() < 0.97
          ? below(32)
          : word();
      // Texels in the input or none, and a texture within what is kept, across its end or
      // anywhere, of a size that fits there or not.
      memory[at + 7] = mesh || random() < 0.5 ? address() : 0;
      const side = () => (random() < 0.9 ? 1 + below(8) : random() < 0.5 ? 0 : word());
      const where = random();
      let texture = 0;
      if (where > 0.95) {
        texture = random() < 0.5 ? address() : word();
      } else if (mesh || where > 0.7) {
        texture = kept + below(keeping + 8);
      }

      memory[at + 8] = texture;
      memory[at + 9] = side();
      memory[at + 10] = side();
      // What it is to the stencil: a fill, a mask pushed or popped, or neither, at any count,
      // the last a byte holds and none among them.
      const kind = random();
      const masks = [0, 1, 254, 255, below(256)][below(5)];
      memory[at + 11] = kind < 0.4 ? 0 : kind < 0.95 ? (below(3) << 8) | masks : word();
      // What it is to the layers: mostly a plain fill; else a layer pushed or popped, in blocks
      // of any size, over a rectangle of any place and size, by a blend of any word, under a row
      // or none.
      const layered = random() < 0.25;
      const op = layered ? below(3) : 0;
      const coarse = random() < 0.9 ? [1, 1, 2, 4][below(4)] : below(256);
      memory[at + 12] = !layered || random() < 0.97 ? op | (coarse << 4) : word();
      for (let i = 13; i < 17; i++) {
        memory[at + i] = random() < 0.9 ? below(48) - (i < 15 ? 8 : 0) : word();
      }

      const blend = below(7) | (below(16) << 4) | (below(16) << 12);
      memory[at + 17] = !layered ? 0 : random() < 0.9 ? blend : word();
      memory[at + 18] = !layered || random() < 0.5 ? 0 : address();
    }
  }

  const [width, height] = [memory[base], memory[base + 1]];
  const answer = module.rasterDraw(textured || random() < 0.95 ? input : address());
  if (textured) {
    assert.equal(answer, 2, "a textured triangle of random depths and UVs");
  } else {
    stats.words++;
  }

  if (answer !== 2) {
    assert.ok(answer === 0 || answer === 1, `rasterDraw answered ${answer}`);
    assert.equal(module.rasterBand(), 0, "a band of a draw refused");
    assert.equal(module.rasterDestination(), 0);
    assert.equal(module.rasterOver(1), 0);
    return;
  }

  assert.equal(module.rasterOver(0), 0, "no destination reserved");
  // A reserved destination does not prevent taking the bands instead.
  if (stats.taken % 2 === 0) {
    const dst = module.rasterDestination();
    assert.equal(module.rasterDestination(), dst);
    if (dst) {
      assert.ok(dst + width * height * 4 <= module.memory.buffer.byteLength);
    }
  }

  // Now and then left part drawn, as a draw dropped is: the next reset lets go of it.
  const taking = textured || random() < 0.9 ? height : below(height);
  const bytes = module.memory.buffer.byteLength;
  const drawn = new Uint32Array(module.memory.buffer);
  let rows = 0;
  while (rows < taking) {
    const band = module.rasterBand();
    assert.ok(band !== 0 && band + 12 <= bytes, "no band of a draw not all drawn");
    const [pixels, first, many] = drawn.subarray(band >> 2, (band >> 2) + 3);
    assert.equal(first, rows, "a band that is not the next");
    assert.ok(many > 0 && rows + many <= height, "a band past the target");
    assert.ok(pixels + many * width * 4 <= bytes, "pixels past the memory");
    rows += many;
    assert.equal(module.rasterDestination(), 0, "destination after taking a band");
    assert.equal(module.rasterOver(0), 0, "composited after taking a band");
  }

  if (taking === height) {
    assert.equal(module.rasterBand(), 0, "a band past the last");
  }

  if (!textured) {
    stats.taken++;
  }
}

refusals();
for (let round = 0; round < cases; round++) {
  switch (round % 8) {
    case 4:
      scenes(round, false);
      break;
    case 5:
      scenes(round, false);
      gradients(round);
      break;
    case 6:
      blends(round);
      masked(round);
      layers(round);
      break;
    case 1:
      mesh(round);
      layers(round);
      break;
    case 7:
      scenes(round, true);
      words();
      if (round % 32 === 7) {
        words(true);
      }

      break;
    default:
      mesh(round);
  }
}

// Enough of each, that none of the above holds of nothing.
assert.ok(stats.sound * 2 > stats.within, `${stats.sound} of ${stats.within} meshes sound`);
assert.ok(stats.crossingSound * 2 > stats.crossing);
assert.ok(stats.taken * 4 > stats.words, `${stats.taken} of ${stats.words} random params taken`);
assert.ok(
  cases < 200 || (stats.solid > 0 && stats.clashes > 0),
  "no texture of one colour, or no clash",
);
assert.ok(
  cases < 200 || (stats.kept > 20 * stats.masked && stats.masks > 100 * stats.masked),
  `${stats.masks} samples counted and ${stats.kept} kept from fills in ${stats.masked} scenes of masks`,
);
assert.ok(cases < 200 || (stats.chains > 0 && stats.miscounted > 0 && stats.stencilled > 0));
assert.ok(
  cases < 200 || (stats.radial * 4 > stats.gradients && stats.entries > 50 * stats.gradients),
  `${stats.radial} radial fills and ${stats.entries} samples in ${stats.gradients} scenes of gradients`,
);
assert.ok(
  cases < 200 ||
    (stats.layers > 3 * stats.layered &&
      stats.unpopped > 0 &&
      stats.deepest >= 64 &&
      stats.refusedLayers > stats.layered &&
      stats.wildDrawn > 0 &&
      stats.wildDrawn < stats.wild),
  `${stats.layers} layers in ${stats.layered} scenes, ${stats.unpopped} never composited, ${stats.deepest} deep at most; ${stats.wildDrawn} of ${stats.wild} random ones drawn`,
);
console.log(
  `fuzz raster: ${stats.within} meshes within the target, ${stats.sound} of them still meshes on the sub-pixel grid, each sample covered once or not at all, as the top-left rule read sample by sample covers it, and ${stats.whole} split triangles' parts as the triangle whole; ${stats.crossing} meshes across or past its sides covered as the rule covers them uncut, but for ${stats.moved} samples within one and a half sub-pixel units of an edge a side cut, ${stats.twice} of them covered twice, and ${stats.deep} samples well within all covered; ${stats.once} samples covered once; ${stats.blends} stacks of flat fills the whole-number source over, over ${stats.blended} samples; ${stats.scenes} scenes checked sample by sample and composited over other pixels, ${stats.halved} halved, ${stats.solid} with textures of one colour as with their bytes, ${stats.clashes} more that name one id as two textures refused; ${stats.gradients} scenes of gradients' fills at one place each, ${stats.radial} of the fills radial, their entries' colours over ${stats.entries} samples; ${stats.masked} scenes of masks and flat fills as a stencil kept sample by sample has them, ${stats.masks} samples counted up or down and ${stats.kept} kept from a fill, ${stats.chains} of the scenes within masks up to 255 and ${stats.miscounted} steps at counts that are not the masks pushed, and ${stats.stencilled} of the scenes above with masks among their fills; ${stats.odd} scenes of numbers that are none or past any target and ${stats.words} params of random words, ${stats.taken} drawn a band at a time; ${stats.layered} scenes of ${stats.layers} layers as their fills cut to them, ${stats.unpopped} never composited, ${stats.deepest} deep at most, ${stats.refusedLayers} draws of layers refused and ${stats.wildDrawn} of ${stats.wild} of random ones drawn; without a trap`,
);
