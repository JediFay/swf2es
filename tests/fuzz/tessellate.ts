// Independent ray crossings check both fill rules, including self-intersecting contours and
// convex ones, some far larger, which the module fills by a fan within libtess2's range, small
// concave stars, crescents and combs, contours that almost cross or touch themselves, and many
// small ones scattered, which the module fills a group that touches at a time (apart.zig); and
// every eight fills tessellated as a layer must give each what it gave alone: by libtess2, and
// by the bands the module fills by where libtess2 fails (bands.zig). Then curved fills:
// the layer call's flattening must match a JS one, as the player's was, the same points where
// the two take a curve in as many chords, and within the flatness where a bend at a whole
// number of chords rounds the other way; the same fills drawn and the same refused. Last, decks of
// many wobbly contours that cross densely, which the module gives lyon rather than libtess2
// (crossings.zig), half of them converging to within thousandths of a pixel far from the origin:
// whichever filler took each, lyon or libtess2 where lyon's triangles failed the module's check,
// it must have libtess2's area and cover every sample once where its rule fills it and not at all
// elsewhere, and lyon must have taken most; and a few of 80 to 100 converging contours, right
// whichever filler took them.
// Run with: node tests/fuzz/tessellate.ts [cases, 2000] [seed, 1]
import assert from "node:assert/strict";
import { binary } from "../../packages/native/dist/render/binary.js";
import {
  type FillGeometry,
  PATH_CUBIC,
  PATH_CURVE,
  PATH_LINE,
  PATH_MOVE,
  Tessellator,
} from "../../packages/native/dist/render/index.js";

const cases = Number(process.argv[2] ?? 2000);
const seed = Number(process.argv[3] ?? 1);
let state = seed;
function random(): number {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

  return state / 2 ** 32;
}

function winding(contours: number[][], x: number, y: number): number {
  let n = 0;
  for (const points of contours) {
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const ax = points[j];
      const ay = points[j + 1];
      const bx = points[i];
      const by = points[i + 1];
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (ay <= y && by > y && cross > 0) {
        n++;
      }
      if (ay > y && by <= y && cross < 0) {
        n--;
      }
    }
  }

  return n;
}

function boundary(contours: number[][], x: number, y: number): boolean {
  for (const points of contours) {
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const ax = points[j];
      const ay = points[j + 1];
      const bx = points[i];
      const by = points[i + 1];
      if (
        x >= Math.min(ax, bx) - 1e-6 &&
        x <= Math.max(ax, bx) + 1e-6 &&
        y >= Math.min(ay, by) - 1e-6 &&
        y <= Math.max(ay, by) + 1e-6 &&
        Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 1e-5
      ) {
        return true;
      }
    }
  }

  return false;
}

const tessellator = new Tessellator();
const banded = new Tessellator({ bands: true });
let checked = 0;
let layered = 0;
const pending: { contours: number[][]; nonZero: boolean; alone: FillGeometry }[] = [];

/** A polygon as path commands: a move to its first point, then lines. */
function path(points: readonly number[]): number[] {
  const commands = [PATH_MOVE, points[0], points[1]];
  for (let i = 2; i < points.length; i += 2) {
    commands.push(PATH_LINE, points[i], points[i + 1]);
  }

  return commands;
}

/** The pending fills as a layer, each as it was alone, bit for bit. */
function checkLayer(by: Tessellator): void {
  const layer = by.tessellate.layer(
    pending.map(({ contours }) => contours.map(path)),
    pending.map(({ nonZero }) => nonZero),
  );
  assert.ok(layer, "layer unavailable");
  for (let i = 0; i < pending.length; i++) {
    const { contours, nonZero, alone } = pending[i];
    const together: FillGeometry | null = layer[i];
    const context = JSON.stringify({ seed, nonZero, contours });
    assert.ok(together, `layer rejected ${context}`);
    const offset: number = together.indexOffset ?? 0;
    assert.deepEqual(together.vertices, alone.vertices, `layer positions: ${context}`);
    assert.deepEqual(
      Array.from(together.indices, (index: number): number => index - offset),
      Array.from(alone.indices),
      `layer indices: ${context}`,
    );
    layered++;
  }

  pending.length = 0;
}

/** Small concave contours and near misses for the native module's monotone cut and ear clipper. */
function concave(kind: number): number[] {
  const points: number[] = [];
  switch (kind) {
    case 0: {
      const n = 8 + 2 * Math.floor(random() * 28);
      for (let i = 0; i < n; i++) {
        const angle = ((i + random() * 0.2) * 2 * Math.PI) / n;
        const radius = i % 2 ? 10 + random() * 10 : 35 + random() * 10;
        points.push(50 + radius * Math.cos(angle), 50 + radius * Math.sin(angle));
      }
      break;
    }
    case 1: {
      const steps = 4 + Math.floor(random() * 29);
      const outer = 80 + random() * 80;
      const inner = outer * (0.1 + random() * 0.8);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        points.push(10 + 80 * t, 20 + outer * t * (1 - t));
      }
      for (let i = steps - 1; i > 0; i--) {
        const t = i / steps;
        points.push(10 + 80 * t, 20 + inner * t * (1 - t));
      }
      break;
    }
    case 2: {
      const teeth = 2 + Math.floor(random() * 13);
      const width = 80 / (2 * teeth - 1);
      points.push(10, 10, 90, 10, 90, 90);
      for (let i = 2 * teeth - 2; i > 0; i -= 2) {
        const y = 20 + random() * 50;
        points.push(10 + i * width, 90, 10 + i * width, y);
        points.push(10 + (i - 1) * width, y, 10 + (i - 1) * width, 90);
      }
      points.push(10, 90);
      break;
    }
    case 3: {
      // Two saws from one end to the other, which go along an axis once and back, as the native
      // module cuts in a pass: clear of each other, or one tooth on, just past or just short of
      // the other side, a straight edge; or both saws, clear or crossing.
      const teeth = 2 + Math.floor(random() * 40);
      const straight = random() < 0.5;
      const gap = straight ? 4 : [4, 4, 0, -6][Math.floor(random() * 4)];
      const tip = [undefined, 0, 1e-7, -1e-7][Math.floor(random() * 4)];
      const at = 1 + Math.floor(random() * (teeth - 1));
      points.push(10, 50);
      for (let i = 1; i < teeth; i++) {
        const x = 10 + (80 * (i + random() * 0.8 - 0.4)) / teeth;
        points.push(
          x,
          straight && i === at && tip !== undefined ? 50 + tip : 50 - gap - random() * 30,
        );
      }

      points.push(90, 50);
      for (let i = teeth - 1; i > 0 && !straight; i--) {
        points.push(10 + (80 * (i + random() * 0.8 - 0.4)) / teeth, 50 + gap + random() * 30);
      }

      if (random() < 0.5) {
        for (let i = 0; i < points.length; i += 2) {
          [points[i], points[i + 1]] = [points[i + 1], points[i]];
        }
      }
      break;
    }
    default: {
      // The notch touches or crosses the bottom edge, or stops just short of it.
      const tip = [0, -1e-7, 1e-7][Math.floor(random() * 3)];
      points.push(10, 20, 90, 20, 90, 90, 50 + random() * 20, 20 + tip, 10, 90);
      break;
    }
  }

  if (random() < 0.5) {
    const pairs = Array.from({ length: points.length / 2 }, (_, i) =>
      points.slice(i * 2, i * 2 + 2),
    );
    return pairs.reverse().flat();
  }

  return points;
}

for (const by of [tessellator, banded]) {
  state = seed;
  for (let i = 0; i < cases; i++) {
    const contours: number[][] = [];
    // A convex contour every fourth case, points on a circle in order, as the module fills by a fan.
    const convex = i % 4 === 3;
    if (convex) {
      const n = 3 + Math.floor(random() * 10);
      const angles = Array.from({ length: n }, () => random() * 2 * Math.PI).sort((a, b) => a - b);
      const r = 10 + random() * 40;
      contours.push(angles.flatMap((a) => [50 + r * Math.cos(a), 50 + r * Math.sin(a)]));
    }

    if (!convex && i % 32 < 16) {
      contours.push(concave(Math.floor(i / 4) % 5));
    }

    // Many of those small, over all of the box: apart, side by side, over and within each other.
    if (!convex && i % 32 >= 24) {
      const size = 0.02 + random() * 0.2;
      for (let j = 2 + Math.floor(random() * 40); j > 0; j--) {
        const [x, y] = [0, 0].map(() => Math.floor(random() * 20) * 5 * (1 - size));
        contours.push(concave(Math.floor(random() * 5)).map((v, k) => v * size + (k % 2 ? y : x)));
      }
    }

    for (
      let j = 0, count = contours.length === 0 ? 1 + Math.floor(random() * 3) : 0;
      j < count;
      j++
    ) {
      const points: number[] = [];
      for (let k = 0; k < 3 + Math.floor(random() * 20); k++) {
        const x = Math.floor(random() * 100);
        const y = Math.floor(random() * 100);
        // A repeated point, or a closing one, the layer's flattening drops, as the player's does.
        if (
          (points.length > 0 && points.at(-2) === x && points.at(-1) === y) ||
          (k > 1 && points[0] === x && points[1] === y)
        ) {
          continue;
        }

        points.push(x, y);
      }

      if (points.length < 6) {
        points.push(200, 200);
      }

      contours.push(points);
    }

    const nonZero = i % 2 === 1;
    // Every other convex one far larger: within libtess2's range, and past it, where the bands fill.
    const scale = convex && i % 8 === 7 ? ((i >> 3) % 2 ? 1e7 : 1e3) : 1;
    const given = contours.map((c) => c.map((v) => v * scale));
    const context = JSON.stringify({ seed, case: i, nonZero, scale, contours });
    const result = by.tessellate(given, nonZero);
    assert.ok(result, `rejected ${context}`);
    const indices = result.indices;
    const vertices = scale === 1 ? result.vertices : result.vertices.map((v) => v / scale);
    for (let j = 0; j < vertices.length; j++) {
      assert.ok(Number.isFinite(vertices[j]), `nonfinite vertex: ${context}`);
    }
    for (let j = 0; j < indices.length; j++) {
      assert.ok(indices[j] < vertices.length / 2, `invalid index: ${context}`);
    }

    for (let sample = 0; sample < 12; sample++) {
      const x = random() * 100;
      const y = random() * 100;
      if (boundary(contours, x, y)) {
        continue;
      }

      const count = winding(contours, x, y);
      const expected = nonZero ? count !== 0 : Math.abs(count) % 2 === 1;
      let covered = false;
      for (let j = 0; j < indices.length; j += 3) {
        const a = indices[j] * 2;
        const b = indices[j + 1] * 2;
        const c = indices[j + 2] * 2;
        const area =
          (vertices[b] - vertices[a]) * (vertices[c + 1] - vertices[a + 1]) -
          (vertices[b + 1] - vertices[a + 1]) * (vertices[c] - vertices[a]);
        if (area === 0) {
          continue;
        }

        const p =
          (vertices[b] - vertices[a]) * (y - vertices[a + 1]) -
          (vertices[b + 1] - vertices[a + 1]) * (x - vertices[a]);
        const q =
          (vertices[c] - vertices[b]) * (y - vertices[b + 1]) -
          (vertices[c + 1] - vertices[b + 1]) * (x - vertices[b]);
        const r =
          (vertices[a] - vertices[c]) * (y - vertices[c + 1]) -
          (vertices[a + 1] - vertices[c + 1]) * (x - vertices[c]);
        if ((p >= 0 && q >= 0 && r >= 0) || (p <= 0 && q <= 0 && r <= 0)) {
          covered = true;
          break;
        }
      }

      assert.equal(covered, expected, `coverage at ${x},${y}: ${context}`);
      checked++;
    }

    pending.push({ contours: given, nonZero, alone: result });
    if (pending.length === 8) {
      checkLayer(by);
    }
  }

  checkLayer(by);
}

console.log(
  `fuzz tessellate: ${cases} native fills and as many by the bands, ${checked} winding samples, ${layered} in layers from seed ${seed}, all well`,
);

/** A contour flattened as the player's JS did, with its length function. */
function flatten(commands: readonly number[], length: (x: number, y: number) => number): number[] {
  const points: number[] = [];
  const append = (x: number, y: number) => {
    if (points.length === 0 || points.at(-2) !== x || points.at(-1) !== y) {
      points.push(x, y);
    }
  };
  let x = 0;
  let y = 0;
  for (let i = 0; i < commands.length; ) {
    const command = commands[i];
    if (command === PATH_MOVE || command === PATH_LINE) {
      x = commands[i + 1];
      y = commands[i + 2];
      append(x, y);
      i += 3;
      continue;
    }

    if (command === PATH_CUBIC) {
      const [c1x, c1y, c2x, c2y, ax, ay] = commands.slice(i + 1, i + 7);
      const bend = Math.max(
        length(x - 2 * c1x + c2x, y - 2 * c1y + c2y),
        length(c1x - 2 * c2x + ax, c1y - 2 * c2y + ay),
      );
      const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt((3 * bend) / (4 * 0.02)))));
      for (let k = 1; k < n; k++) {
        const t = k / n;
        const u = 1 - t;
        append(
          u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ax,
          u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ay,
        );
      }

      append(ax, ay);
      x = ax;
      y = ay;
      i += 7;
      continue;
    }

    const [cx, cy, ax, ay] = commands.slice(i + 1, i + 5);
    const bend = length(x - 2 * cx + ax, y - 2 * cy + ay);
    const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt(bend / (4 * 0.02)))));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const u = 1 - t;
      append(u * u * x + 2 * u * t * cx + t * t * ax, u * u * y + 2 * u * t * cy + t * t * ay);
    }

    append(ax, ay);
    x = ax;
    y = ay;
    i += 5;
  }

  if (points.length > 2 && points[0] === points.at(-2) && points[1] === points.at(-1)) {
    points.length -= 2;
  }

  return points;
}

function area(geometry: FillGeometry): number {
  const { vertices: v, indices: p, indexOffset = 0 } = geometry;
  let sum = 0;
  for (let i = 0; i < p.length; i += 3) {
    const a = (p[i] - indexOffset) * 2;
    const b = (p[i + 1] - indexOffset) * 2;
    const c = (p[i + 2] - indexOffset) * 2;
    sum += Math.abs((v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a]));
  }

  return sum / 2;
}

function sameGeometry(a: FillGeometry, b: FillGeometry): boolean {
  const ao = a.indexOffset ?? 0;
  const bo = b.indexOffset ?? 0;
  if (a.vertices.length !== b.vertices.length || a.indices.length !== b.indices.length) {
    return false;
  }

  for (let i = 0; i < a.vertices.length; i++) {
    if (!Object.is(a.vertices[i], b.vertices[i])) {
      return false;
    }
  }

  for (let i = 0; i < a.indices.length; i++) {
    if (a.indices[i] - ao !== b.indices[i] - bo) {
      return false;
    }
  }

  return true;
}

/** A coordinate: mostly twips, sometimes fractional, sometimes a bend just at a whole number of chords. */
function coordinate(): number {
  const r = random();
  return r < 0.6
    ? Math.round(random() * 4000) / 20
    : r < 0.9
      ? random() * 200
      : random() * 2e4 - 1e4;
}

let curved = 0;
let differing = 0;
let rejected = 0;
const plain = (x: number, y: number) => Math.sqrt(x * x + y * y);
for (let i = 0; i < cases / 8; i++) {
  const fills: number[][][] = [];
  const rules: boolean[] = [];
  for (let f = 0; f < 8; f++) {
    const contours: number[][] = [];
    for (let j = 0; j < 1 + Math.floor(random() * 3); j++) {
      const commands = [PATH_MOVE, coordinate(), coordinate()];
      for (let k = 0; k < 1 + Math.floor(random() * 8); k++) {
        const r = random();
        if (r < 0.2) {
          commands.push(PATH_LINE, coordinate(), coordinate());
        } else if (r < 0.7) {
          commands.push(PATH_CURVE, coordinate(), coordinate(), coordinate(), coordinate());
        } else if (r < 0.75) {
          // A curve of no length.
          const x = commands.at(-2) as number;
          const y = commands.at(-1) as number;
          commands.push(PATH_CURVE, x, y, x, y);
        } else {
          commands.push(PATH_CUBIC, coordinate(), coordinate(), coordinate(), coordinate());
          commands.push(coordinate(), coordinate());
        }
      }

      if (random() < 0.02) {
        commands[commands.length - 1 - Math.floor(random() * 2)] = Number.NaN;
      }

      contours.push(commands);
    }

    fills.push(contours);
    rules.push(random() < 0.5);
  }

  const layer = tessellator.tessellate.layer(fills, rules);
  assert.ok(layer, "layer unavailable");
  for (let f = 0; f < fills.length; f++) {
    const context = JSON.stringify({ seed, nonZero: rules[f], contours: fills[f] });
    const js = fills[f].map((c) => flatten(c, Math.hypot)).filter((p) => p.length >= 6);
    const model = fills[f].map((c) => flatten(c, plain)).filter((p) => p.length >= 6);
    const expected = tessellator.tessellate(js, rules[f]);
    const exact = tessellator.tessellate(model, rules[f]);
    const together: FillGeometry | null = layer[f];
    assert.equal(together === null, expected === null, `accepted differently: ${context}`);
    if (!together || !expected || !exact) {
      rejected++;
      continue;
    }

    curved++;
    // Square roots as the module takes them: the same points, bit for bit.
    assert.ok(sameGeometry(together, exact), `not the flattening of plain lengths: ${context}`);
    if (sameGeometry(together, expected)) {
      continue;
    }

    // A chord more or fewer on a curve whose bend sits at a whole number of chords: each chord
    // within the flatness, so the areas within it along the outline.
    differing++;
    let outline = 0;
    for (const points of js) {
      for (let k = 0, j = points.length - 2; k < points.length; j = k, k += 2) {
        outline += Math.hypot(points[k] - points[j], points[k + 1] - points[j + 1]);
      }
    }

    const gap = Math.abs(area(together) - area(expected));
    assert.ok(gap <= 2 * 0.02 * outline, `area ${gap} off over ${outline}: ${context}`);
  }
}

console.log(
  `fuzz tessellate: ${curved} curved fills flattened in layers as JS does (${differing} a chord apart at a boundary, ${rejected} refused by both)`,
);

/** The render module's tessellator alone, to see which filler took a fill (filledBy). */
const raw = (
  await WebAssembly.instantiate(await WebAssembly.compile(Buffer.from(binary, "base64")), {
    env: {
      failure: () => {
        throw new Error("native trap");
      },
      sine: Math.sin,
      cosine: Math.cos,
    },
  })
).exports as unknown as {
  memory: WebAssembly.Memory;
  reset(): void;
  alloc(size: number): number;
  run(coords: number, count: number, ends: number, contours: number, nonzero: number): number;
  vertices(): number;
  indices(): number;
  vertexCount(): number;
  triangleCount(): number;
  filledBy(): number;
  lyonFault(fault: number): void;
};
const LIBTESS2 = 4;
const LYON = 5;
const LYON_X = 7;

/**
 * A deck of random wobbly ellipses, each turned a little from the last, every point jittered:
 * turned 0.002 to 0.012 a contour and rounded to twips; or, `converging`, turned 1e-5 to 1e-3, so
 * that neighbours come within thousandths of a pixel of each other, unrounded and about a centre
 * up to 3,000 px out, where lyon's precision runs short.
 */
function deck(converging: boolean): number[][] {
  const count = 24 + Math.floor(random() * 17);
  const points = 120 + Math.floor(random() * 120);
  const turn = converging ? 10 ** (-5 + 2 * random()) : 0.002 + random() * 0.01;
  const centre = converging ? 150 + random() * 3000 : 150;
  const round = converging ? (v: number) => v : (v: number) => Math.round(v * 20) / 20;
  const lobes = 5 + Math.floor(random() * 8);
  const wobble = 6 + random() * 18;
  const squash = 0.4 + random() * 0.4;
  const jitter = random() * 0.5;
  const contours: number[][] = [];
  for (let c = 0; c < count; c++) {
    const a = c * turn;
    const contour: number[] = [];
    for (let k = 0; k < points; k++) {
      const u = (k / points) * 2 * Math.PI;
      const r = 100 + wobble * Math.sin(u * lobes + c * 0.01);
      const x = r * Math.cos(u) * squash + (random() - 0.5) * jitter;
      const y = r * Math.sin(u) + (random() - 0.5) * jitter;
      contour.push(
        round(centre + x * Math.cos(a) - y * Math.sin(a)),
        round(centre + x * Math.sin(a) + y * Math.cos(a)),
      );
    }

    if (random() < 0.5) {
      contour.reverse();
    }

    contours.push(contour);
  }

  return contours;
}

/** Whether a point lies within `margin` of an edge of the contours. */
function near(contours: number[][], x: number, y: number, margin: number): boolean {
  for (const points of contours) {
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const dx = points[i] - points[j];
      const dy = points[i + 1] - points[j + 1];
      const length = dx * dx + dy * dy;
      const t =
        length === 0
          ? 0
          : Math.min(1, Math.max(0, ((x - points[j]) * dx + (y - points[j + 1]) * dy) / length));
      if (Math.hypot(points[j] + t * dx - x, points[j + 1] + t * dy - y) < margin) {
        return true;
      }
    }
  }

  return false;
}

/** A fill by the raw module, lyon made to fail as `fault` says (lyonFault). */
function rawFill(contours: number[][], nonZero: boolean, fault = 0) {
  const flat = contours.flat();
  raw.reset();
  raw.lyonFault(fault);
  const coords = raw.alloc(flat.length * 8);
  const ends = raw.alloc(contours.length * 4);
  new Float64Array(raw.memory.buffer, coords, flat.length).set(flat);
  let end = 0;
  new Uint32Array(raw.memory.buffer, ends, contours.length).set(
    contours.map((points) => (end += points.length / 2)),
  );
  const status = raw.run(coords, flat.length / 2, ends, contours.length, Number(nonZero));
  const v = new Float64Array(raw.memory.buffer, raw.vertices(), raw.vertexCount() * 2).slice();
  const t = new Int32Array(raw.memory.buffer, raw.indices(), raw.triangleCount() * 3).slice();
  let area = 0;
  for (let j = 0; j < t.length; j += 3) {
    const [a, b, c] = [t[j] * 2, t[j + 1] * 2, t[j + 2] * 2];
    area += Math.abs((v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a]));
  }

  return { status, by: raw.filledBy(), v, t, area: area / 2 };
}

let decks = 0;
let lyonDecks = 0;
let deckSamples = 0;
for (let i = 0; i < Math.max(8, Math.floor(cases / 100)); i++) {
  const converging = i % 2 === 1;
  const contours = deck(converging);
  const nonZero = i % 4 >= 2;
  const context = `deck ${i} from seed ${seed}, ${converging ? "converging, " : ""}${nonZero ? "non-zero" : "even-odd"}`;
  const { status, by, v, t, area } = rawFill(contours, nonZero);
  assert.equal(status, 0, context);
  // lyon's, or libtess2's where lyon's triangles failed the module's check.
  // lyon's along either sweep, or libtess2's where lyon's triangles failed the module's check.
  assert.ok(by === LYON || by === LYON_X || by === LIBTESS2, `filled by ${by}: ${context}`);
  if (by === LYON || by === LYON_X) {
    lyonDecks++;
  }

  // The same area as libtess2's, lyon made to refuse it.
  const reference = rawFill(contours, nonZero, -2);
  assert.equal(reference.by, LIBTESS2, context);
  // Within slivers about as thin as the module's check's quarter pixel, which it lets lyon leave
  // out or add between its scanlines, and positions narrowed to f32, along the contours' length.
  let length = 0;
  for (const points of contours) {
    for (let k = 0, j = points.length - 2; k < points.length; j = k, k += 2) {
      length += Math.hypot(points[k] - points[j], points[k + 1] - points[j + 1]);
    }
  }

  assert.ok(
    Math.abs(area - reference.area) <= 2e-3 * reference.area + 2e-4 * length,
    `area ${area} against libtess2's ${reference.area}: ${context}`,
  );

  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const points of contours) {
    for (let k = 0; k < points.length; k += 2) {
      [x0, x1] = [Math.min(x0, points[k]), Math.max(x1, points[k])];
      [y0, y1] = [Math.min(y0, points[k + 1]), Math.max(y1, points[k + 1])];
    }
  }

  // lyon's positions are f32s: a sample this close to an edge may fall either side of it.
  const margin = Math.max(1e-3, Math.max(x1, y1) * 2e-7);
  for (let sample = 0; sample < 40; sample++) {
    const x = x0 + random() * (x1 - x0);
    const y = y0 + random() * (y1 - y0);
    if (near(contours, x, y, margin)) {
      continue;
    }

    let covered = 0;
    let onEdge = false;
    for (let j = 0; j < t.length && !onEdge; j += 3) {
      const a = t[j] * 2;
      const b = t[j + 1] * 2;
      const c = t[j + 2] * 2;
      if (
        x < Math.min(v[a], v[b], v[c]) ||
        x > Math.max(v[a], v[b], v[c]) ||
        y < Math.min(v[a + 1], v[b + 1], v[c + 1]) ||
        y > Math.max(v[a + 1], v[b + 1], v[c + 1])
      ) {
        continue;
      }

      const p = (v[b] - v[a]) * (y - v[a + 1]) - (v[b + 1] - v[a + 1]) * (x - v[a]);
      const q = (v[c] - v[b]) * (y - v[b + 1]) - (v[c + 1] - v[b + 1]) * (x - v[b]);
      const r = (v[a] - v[c]) * (y - v[c + 1]) - (v[a + 1] - v[c + 1]) * (x - v[c]);
      // On a triangle's own edge, where two triangles meet, within a ten-millionth of a pixel of
      // its line inside its box, the sample says nothing.
      const ab = Math.hypot(v[b] - v[a], v[b + 1] - v[a + 1]);
      const bc = Math.hypot(v[c] - v[b], v[c + 1] - v[b + 1]);
      const ca = Math.hypot(v[a] - v[c], v[a + 1] - v[c + 1]);
      onEdge = Math.min(Math.abs(p) / ab, Math.abs(q) / bc, Math.abs(r) / ca) < 1e-7;
      if ((p > 0 && q > 0 && r > 0) || (p < 0 && q < 0 && r < 0)) {
        covered++;
      }
    }

    if (onEdge) {
      continue;
    }

    const count = winding(contours, x, y);
    const expected = nonZero ? count !== 0 : Math.abs(count) % 2 === 1;
    assert.equal(covered, Number(expected), `coverage at ${x},${y}: ${context}`);
    deckSamples++;
  }

  decks++;
}

// Decks of 80 to 100 converging contours, a real morph's size, where lyon's triangles fail the
// check more often: right whichever filler took them. libtess2 takes seconds over each, so they
// are few, and its area is not compared.
let largeDecks = 0;
let largeLyon = 0;
for (let i = 0; i < Math.max(2, Math.floor(cases / 1000)); i++) {
  const count = 80 + Math.floor(random() * 21);
  const turn = 10 ** (-5 + 2 * random());
  const centre = 250 + random() * 3000;
  const contours: number[][] = [];
  for (let c = 0; c < count; c++) {
    const [cos, sin] = [Math.cos(c * turn), Math.sin(c * turn)];
    const contour: number[] = [];
    for (let k = 0; k < 200; k++) {
      const u = (k / 200) * 2 * Math.PI;
      const r = 200 + 12 * Math.sin(u * 9);
      const [px, py] = [r * Math.cos(u) * 0.7, r * Math.sin(u)];
      contour.push(centre + px * cos - py * sin, centre + px * sin + py * cos);
    }

    contours.push(contour);
  }

  const context = `large deck ${i} from seed ${seed}: ${count} contours turned ${turn} about ${centre}`;
  const { status, by, v, t } = rawFill(contours, false);
  assert.equal(status, 0, context);
  assert.ok(by === LYON || by === LYON_X || by === LIBTESS2, `filled by ${by}: ${context}`);
  if (by === LYON || by === LYON_X) {
    largeLyon++;
  }

  // lyon's positions are f32s, so near an edge a sample may fall either side of it, the more so
  // far from the origin; and on a triangle's own edge it says nothing.
  const margin = Math.max(1e-3, (centre + 212) * 2e-7);
  for (let sample = 0; sample < 20; sample++) {
    const x = centre - 212 + random() * 424;
    const y = centre - 212 + random() * 424;
    if (near(contours, x, y, margin)) {
      continue;
    }

    let covered = 0;
    let onEdge = false;
    for (let j = 0; j < t.length && !onEdge; j += 3) {
      const [a, b, c] = [t[j] * 2, t[j + 1] * 2, t[j + 2] * 2];
      if (
        x < Math.min(v[a], v[b], v[c]) ||
        x > Math.max(v[a], v[b], v[c]) ||
        y < Math.min(v[a + 1], v[b + 1], v[c + 1]) ||
        y > Math.max(v[a + 1], v[b + 1], v[c + 1])
      ) {
        continue;
      }

      const p = (v[b] - v[a]) * (y - v[a + 1]) - (v[b + 1] - v[a + 1]) * (x - v[a]);
      const q = (v[c] - v[b]) * (y - v[b + 1]) - (v[c + 1] - v[b + 1]) * (x - v[b]);
      const r = (v[a] - v[c]) * (y - v[c + 1]) - (v[a + 1] - v[c + 1]) * (x - v[c]);
      const ab = Math.hypot(v[b] - v[a], v[b + 1] - v[a + 1]);
      const bc = Math.hypot(v[c] - v[b], v[c + 1] - v[b + 1]);
      const ca = Math.hypot(v[a] - v[c], v[a + 1] - v[c + 1]);
      onEdge = Math.min(Math.abs(p) / ab, Math.abs(q) / bc, Math.abs(r) / ca) < 1e-7;
      if ((p > 0 && q > 0 && r > 0) || (p < 0 && q < 0 && r < 0)) {
        covered++;
      }
    }

    if (onEdge) {
      continue;
    }

    assert.equal(
      covered,
      Math.abs(winding(contours, x, y)) % 2,
      `coverage at ${x},${y}: ${context}`,
    );
  }

  largeDecks++;
}

// Most decks are lyon's: the fallback is for the few it gets wrong.
assert.ok(lyonDecks * 2 >= decks, `only ${lyonDecks} of ${decks} decks filled by lyon`);
console.log(
  `fuzz tessellate: ${decks} decks of densely crossing contours, half of them converging, ${lyonDecks} filled by lyon and the rest by libtess2, each libtess2's area, ${deckSamples} winding samples each covered once or not at all; ${largeDecks} decks of 80 to 100 converging contours, ${largeLyon} filled by lyon`,
);
