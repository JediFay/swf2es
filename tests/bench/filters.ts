// BitmapData.applyFilter's glows and drop shadows, inner and outer, and
// displacement maps, over a half-transparent bitmap (a gradient disc from 0.2
// to 0.8 alpha and a square at 0.5), as a SWF calling it a dozen times a
// frame would: the blur, the render module's layer kernel (blur.zig), its
// displacement (displace.zig) and the copies around them, in node.
// With two built checkouts it times them interleaved, the order flipped each
// run, and says whether their pixels are equal, for a change that must filter
// as before, faster.
//
//   node tests/bench/filters.ts [<checkout A> <checkout B>] [runs, 7] [--calls N] [--size N] [case...]
//
// Cases: inner (an inner glow), outer (a glow), shadow (a drop shadow),
// inner-shadow, knockout (an inner glow knocked out), and displacement maps
// of the bitmap's size, red and green moving x and y, wrapped (displace),
// clamped (displace-clamp), in colour mode (displace-color) and ignoring
// (displace-ignore); all by default. Each run times --calls (120) calls of
// each case at blurs of 4 to 11, or scales of 8 to 15, as the filter's
// blur or scale would change from frame to frame.
import assert from "node:assert/strict";
import { resolve } from "node:path";

interface Build {
  name: string;
  bitmap: typeof import("../../packages/player/dist/bitmap/bitmap.js");
  filters: typeof import("../../packages/player/dist/bitmap/filters.js");
  display: typeof import("../../packages/player/dist/display/filters.js");
}

const args = process.argv.slice(2);
const option = (name: string, fallback: number) => {
  const at = args.indexOf(name);
  if (at < 0) {
    return fallback;
  }

  const value = Number(args.splice(at, 2)[1]);
  assert.ok(Number.isFinite(value) && value > 0, `${name} takes a positive number`);
  return value;
};
const calls = option("--calls", 120);
const size = option("--size", 200);
const CASES = [
  "inner",
  "outer",
  "shadow",
  "inner-shadow",
  "knockout",
  "displace",
  "displace-clamp",
  "displace-color",
  "displace-ignore",
] as const;
type Case = (typeof CASES)[number];
const named = args.filter((a) => (CASES as readonly string[]).includes(a)) as Case[];
const rest = args.filter((a) => !(CASES as readonly string[]).includes(a));
const numbers = rest.filter((a) => /^\d+$/.test(a));
const dirs = rest.filter((a) => !/^\d+$/.test(a));
assert.ok(dirs.length === 0 || dirs.length === 2, "pass both checkout paths or neither");
const runs = Number(numbers[0] ?? 7);
const cases = named.length > 0 ? named : [...CASES];

async function load(dir: string): Promise<Build> {
  const dist = `${resolve(dir)}/packages/player/dist`;
  return {
    name: dir,
    bitmap: await import(`${dist}/bitmap/bitmap.js`),
    filters: await import(`${dist}/bitmap/filters.js`),
    display: await import(`${dist}/display/filters.js`),
  };
}

const builds = await Promise.all(
  (dirs.length > 0 ? dirs : [new URL("../..", import.meta.url).pathname]).map(load),
);

/** Premultiplied ARGB of a straight colour at alpha `a` (0 to 1). */
function argb(rgb: number, a: number): number {
  const alpha = Math.round(a * 255);
  const c = (shift: number) => Math.round((((rgb >>> shift) & 0xff) * alpha) / 255);
  return ((alpha << 24) | (c(16) << 16) | (c(8) << 8) | c(0)) >>> 0;
}

/** The disc from red at 0.2 to blue at 0.8 across, the green square at 0.5 over it. */
function art(): Uint32Array {
  const pixels = new Uint32Array(size * size);
  const centre = size / 2;
  const radius = size * 0.4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const across = x / (size - 1);
      if (x >= size * 0.2 && x < size * 0.5 && y >= size * 0.2 && y < size * 0.5) {
        pixels[y * size + x] = argb(0x00ff00, 0.5);
      } else if ((x + 0.5 - centre) ** 2 + (y + 0.5 - centre) ** 2 <= radius ** 2) {
        const red = Math.round(255 * (1 - across));
        pixels[y * size + x] = argb((red << 16) | (255 - red), 0.2 + 0.6 * across);
      }
    }
  }

  return pixels;
}

function filter(build: Build, kind: Case, blur: number) {
  const alpha = Math.round(0.9 * 255) / 255;
  const common = { blurX: blur, blurY: blur, quality: 1, strength: 2, alpha };
  switch (kind) {
    case "inner":
    case "outer":
    case "knockout":
      return {
        ...build.display.filterDefaults("glow"),
        ...common,
        color: 0x00ff00,
        inner: kind !== "outer",
        knockout: kind === "knockout",
      };
    case "shadow":
    case "inner-shadow":
      return {
        ...build.display.filterDefaults("dropShadow"),
        ...common,
        color: 0x000000,
        inner: kind === "inner-shadow",
      };
    case "displace":
    case "displace-clamp":
    case "displace-color":
    case "displace-ignore":
      return {
        ...build.display.filterDefaults("displacementMap"),
        componentX: 1,
        componentY: 2,
        scaleX: blur + 4,
        scaleY: -blur,
        mode: kind === "displace" ? "wrap" : kind.slice("displace-".length),
        color: 0x336699,
        alpha,
        mapPoint: [3, -2] as [number, number],
      };
  }
}

const source = art();
const rect = { x: 0, y: 0, width: size, height: size };

/** A displacement's map: red and green in waves across and down, opaque. */
function waves(): Uint32Array {
  const pixels = new Uint32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const red = Math.round(127.5 + 127.5 * Math.sin((x + y) / 7));
      const green = Math.round(127.5 + 127.5 * Math.cos((x - 2 * y) / 11));
      pixels[y * size + x] = (0xff000000 | (red << 16) | (green << 8)) >>> 0;
    }
  }

  return pixels;
}

const mapPixels = waves();

/** Each call's milliseconds over `calls` calls, and a hash of what the last of each blur drew. */
function time(build: Build, kind: Case): { ms: number; hash: number } {
  const from = new build.bitmap.BitmapStore(size, size, true, 0);
  from.pixels.set(source);
  const to = new build.bitmap.BitmapStore(size, size, true, 0);
  const map = new build.bitmap.BitmapStore(size, size, false, 0);
  map.pixels.set(mapPixels);
  const filters = Array.from({ length: 8 }, (_, k) => filter(build, kind, 4 + k));
  let hash = 0;
  let spent = 0;
  for (let k = 0; k < calls; k++) {
    const started = performance.now();
    build.filters.applyFilter(to, from, rect, 0, 0, filters[k % 8], map);
    spent += performance.now() - started;
    if (k >= calls - 8) {
      for (let i = 0; i < to.pixels.length; i++) {
        hash = (Math.imul(hash, 31) + to.pixels[i]) >>> 0;
      }
    }
  }

  return { ms: spent / calls, hash };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

// A run apiece first, untimed, so each build's code is warm.
for (const build of builds) {
  for (const kind of cases) {
    time(build, kind);
  }
}

const times = builds.map(() => Object.fromEntries(cases.map((kind) => [kind, [] as number[]])));
const differ = new Set<Case>();
for (let run = 0; run < runs; run++) {
  const order = builds.length === 1 ? [0] : run % 2 === 0 ? [0, 1] : [1, 0];
  for (const kind of cases) {
    const hashes: number[] = [];
    for (const b of order) {
      const { ms, hash } = time(builds[b], kind);
      times[b][kind].push(ms);
      hashes.push(hash);
    }

    if (hashes.some((h) => h !== hashes[0])) {
      differ.add(kind);
    }
  }
}

console.log(
  `applyFilter on ${size}x${size}, ${calls} calls a run, ${runs} runs; ms a call, median`,
);
for (const kind of cases) {
  const [a, b] = times.map((t) => median(t[kind]));
  const range = (t: number[]) => `[${Math.min(...t).toFixed(3)}-${Math.max(...t).toFixed(3)}]`;
  const line = `${kind.padEnd(15)} ${a.toFixed(3)} ${range(times[0][kind])}`;
  console.log(
    b === undefined
      ? line
      : `${line}  ${b.toFixed(3)} ${range(times[1][kind])}  ${(((b - a) / a) * 100).toFixed(1)}%  ${differ.has(kind) ? "pixels differ" : "same pixels"}`,
  );
}
