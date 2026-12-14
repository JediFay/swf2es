// The displacement map's kernel (displace.zig, by BitmapKernel.displace) on
// what the player never gives it as well as what it does. Random sources,
// maps and areas, the areas within the rect as the player gives them, or
// across it or apart from it, which the wrapper refuses; rects far past the
// bitmap and as long as an int allows, scales of any
// number, points whole, infinite, fractional or NaN, components and modes
// of any value: the wrapper refuses them or gives the reference's pixels
// (the JS the player had, displacement-reference.ts), bit for bit, and the
// module never traps. Then params of random words given to the module
// itself, each field at the ends of its range or any word, the blocks'
// addresses within the input, past it or anywhere: refused, or an output
// within the memory, never a trap.
// Run with: node tests/fuzz/displace.ts [cases, 2000] [seed, 1]
import assert from "node:assert/strict";
import { BitmapKernel } from "../../packages/native/dist/render/index.js";
import { renderInstance } from "../../packages/native/dist/render/module.js";
import { BitmapStore } from "../../packages/player/dist/bitmap/bitmap.js";
import { type Filter, filterDefaults } from "../../packages/player/dist/display/filters.js";
import { displaceReference } from "../unit/player/bitmap/displacement-reference.ts";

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

function pick<T>(values: readonly T[]): T {
  return values[below(values.length)];
}

const ODD = [
  0,
  -0,
  0.5,
  -1.5,
  1,
  -1,
  3,
  255,
  65535,
  -65535,
  2 ** 31,
  -(2 ** 31),
  2 ** 53,
  1e300,
  5e-324,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];

function store(width: number, height: number): BitmapStore {
  const s = new BitmapStore(width, height, random() < 0.8, 0);
  for (let i = 0; i < s.pixels.length; i++) {
    const a = pick([0, 255, 255, 128, below(256)]);
    const c = () => Math.floor((below(256) * a) / 255);
    s.pixels[i] = ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
  }

  return s;
}

/** A number about `near`, or far from it, or none at all. */
function coordinate(near: number): number {
  return random() < 0.8 ? near + below(20) - 10 : pick([...ODD, 0x3fffffff, -0x3fffffff, 2 ** 30]);
}

function length(near: number): number {
  return random() < 0.85 ? below(near + 12) : pick([...ODD, 0x7fffffff, 2 ** 30]);
}

const kernel = new BitmapKernel();
const stats = { refused: 0, displaced: 0 };

/** The wrapper on anything: refused, or the reference's pixels to the bit. */
function wrapped(round: number): void {
  const source = store(1 + below(30), 1 + below(24));
  const map = random() < 0.85 ? store(1 + below(36), 1 + below(30)) : null;
  const rect = {
    x: coordinate(0),
    y: coordinate(0),
    width: length(source.width),
    height: length(source.height),
  };
  // The area within the rect, as the player gives it, or across its edge, or anywhere.
  const inside = random() < 0.8;
  const ax = rect.x + below(Math.max(1, Math.min(64, rect.width)));
  const ay = rect.y + below(Math.max(1, Math.min(64, rect.height)));
  const within = random() < 0.85;
  const area = inside
    ? {
        x: ax,
        y: ay,
        width: 1 + below(within ? Math.max(1, Math.min(32, rect.x + rect.width - ax)) : 32),
        height: 1 + below(within ? Math.max(1, Math.min(28, rect.y + rect.height - ay)) : 28),
      }
    : { x: coordinate(0), y: coordinate(0), width: length(32), height: length(28) };
  const f: Filter = {
    ...filterDefaults("displacementMap"),
    componentX: pick([0, 1, 2, 4, 8, 3, -1, 2 ** 32 + 1, Number.NaN]),
    componentY: pick([0, 1, 2, 4, 8, 16]),
    scaleX: random() < 0.5 ? (random() - 0.5) * 400 : pick(ODD),
    scaleY: random() < 0.5 ? (random() - 0.5) * 400 : pick(ODD),
    mode: pick(["wrap", "clamp", "ignore", "color", "toString", ""]),
    alpha: pick([0, 1, 0.5, -3, 7, Number.NaN]),
    color: pick([0, 0xffffff, -1, 2 ** 40, 1.5, Number.NaN]),
    mapPoint: [
      random() < 0.7 ? below(20) - 10 : pick(ODD),
      random() < 0.7 ? below(20) - 10 : pick(ODD),
    ],
  };
  const out = kernel.displace(source, rect, area, f, map);
  if (out === null) {
    stats.refused++;
    return;
  }

  stats.displaced++;
  const expected = displaceReference(source, rect, area, f, map);
  assert.equal(out.length, expected.length, `round ${round}: length`);
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== expected[i]) {
      assert.fail(
        `round ${round}, seed ${seed}: pixel ${i} ${out[i].toString(16)} for ${expected[i].toString(16)}: ${JSON.stringify({ rect, area, f, source: [source.width, source.height], map: map && [map.width, map.height] })}`,
      );
    }
  }
}

interface Module {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  displaceFilter(params: number): number;
}

const module = renderInstance(() => {
  throw new Error("the displacement kernel takes no tessellator");
}) as unknown as Module;

// displace.zig's Params: two f64 scales, then 42 words; the blocks after them on 16.
const PARAMS = 192;
const WORDS = 42;

/** Params of random words, their blocks within the input or not: refused, or an output within the memory. */
function words(round: number): void {
  const bytes = PARAMS + 4 * (64 + below(4096));
  const input = module.resetArena(bytes);
  assert.ok(input, `round ${round}: no input`);
  const buffer = module.memory.buffer;
  const word = () => (random() * 2 ** 32) >>> 0;
  const small = () => pick([0, 1, 2, 3, 7, 16, 63, 64, 255, 0x100000, 0x7fffffff, word()]);
  const address = () =>
    pick([
      input + PARAMS + 4 * below((bytes - PARAMS) >> 2),
      input + PARAMS + below(bytes - PARAMS),
      input + bytes,
      input - 4,
      0,
      word(),
    ]);
  const ints = new Uint32Array(buffer, input + 16, WORDS);
  for (let k = 0; k < WORDS; k++) {
    ints[k] = random() < 0.2 ? word() : small();
  }

  // Blocks within the bitmaps now and then, and the addresses within the input.
  for (const k of [24, 33, 38, 39]) {
    ints[k] = address();
  }

  // The fields of a few values in range now and then: the axes' kinds, the channels, the mode,
  // the pass and the unused word.
  if (random() < 0.5) {
    ints[10] = below(2);
    ints[15] = below(2);
    ints[34] = below(5);
    ints[35] = below(5);
    ints[36] = below(4);
    ints[40] = 1 + below(3);
    ints[41] = 0;
  }

  new Float64Array(buffer, input, 2).set([
    pick(ODD),
    random() < 0.5 ? (random() - 0.5) * 99 : pick(ODD),
  ]);
  const out = module.displaceFilter(pick([input, input, input + 4, input + bytes, word()]));
  if (out !== 0) {
    assert.ok(out >= input && out < input + bytes, `round ${round}: output at ${out}`);
  }
}

for (let round = 0; round < cases; round++) {
  wrapped(round);
  words(round);
}

assert.ok(stats.displaced > cases / 4, `${stats.displaced} displaced`);
console.log(
  `displacement fuzz: ${cases} cases from seed ${seed}; ${stats.displaced} displaced as the reference, ${stats.refused} refused, and as many params of random words`,
);
