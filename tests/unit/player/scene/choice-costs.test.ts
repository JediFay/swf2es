// What the choice between the CPU and WebGL costs over many draws, whatever
// their sizes, order and times: simulated, with no clock and nothing drawn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { DrawChoice } from "../../../../packages/player/dist/scene/choice.js";

/** A size of draw and what each side takes for it in ms. */
interface Draw {
  width: number;
  height: number;
  cpu: number;
  gpu: number;
}

interface Script {
  name: string;
  /** Drawn in turn, again and again. */
  draws: Draw[];
  /** What WebGL's times, or the CPU's, are multiplied by from the middle on. */
  later?: { cpu: number; gpu: number };
  /** What the first draw of each side takes besides. */
  first?: { cpu: number; gpu: number };
  /** The draws a frame has, the first of WebGL's in it waiting so many ms more. */
  queue?: { draws: number; ms: number };
}

/** Numbers in [0, 1) that follow a seed. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const COUNT = 4000;
const SHORT = 10;
/** The draws the CPU keeps, fewer ms than WebGL's queue is worth waiting for. */
const LIGHT = 2;

/** Whose draws they are: one object's into stores read back at once, its snapshots, or new objects' snapshots. */
const ROUTES = ["stores", "snapshots", "new objects"] as const;

/**
 * `script` drawn `COUNT` times: what it took, what the side that should have
 * each draw would have, and the longest that any draw takes, or SHORT.
 */
function play(choice: DrawChoice, script: Script, route: (typeof ROUTES)[number]) {
  const made = () => new BitmapObject(new BitmapStore(1, 1, true, 0));
  const kept = made();
  const { later, first, queue } = script;
  // New objects are told apart by how large they are alone.
  const draws = route === "new objects" ? script.draws.slice(0, 1) : script.draws;
  const drawn = { cpu: false, gpu: false };
  let [ms, best, most, waited] = [0, 0, SHORT, -1];
  for (let i = 0; i < COUNT; i++) {
    const draw = draws[i % draws.length];
    const change = i * 2 >= COUNT ? later : undefined;
    const cpuMs = draw.cpu * (change?.cpu ?? 1);
    const gpuMs = draw.gpu * (change?.gpu ?? 1);
    const samples = draw.width * draw.height * 16;
    const dst = new BitmapStore(draw.width, draw.height, true, 0);
    const key = route === "new objects" ? made() : kept;
    const frame = Math.floor(i / (queue?.draws ?? 60));
    if (frame * (queue?.draws ?? 60) === i) {
      choice.frame();
    }

    const stores = route === "stores";
    const cpu = stores
      ? choice.prefers(key, dst, samples)
      : choice.prefersSnapshot(key, samples, 8);
    const side = cpu ? "cpu" : "gpu";
    let took = (cpu ? cpuMs : gpuMs) + (drawn[side] ? 0 : (first?.[side] ?? 0));
    drawn[side] = true;
    if (queue && !cpu && frame !== waited) {
      took += queue.ms;
      waited = frame;
    }

    if (stores) {
      choice.wrote(key, dst, cpu, samples, cpu ? took : took / 10);
      if (!cpu) {
        choice.read(dst, took * 0.9);
      }
    } else {
      choice.snapshotTime(key, samples, 8, cpu, took);
    }

    ms += took;
    const shared = gpuMs + (queue ? queue.ms / queue.draws : 0);
    best += cpuMs < LIGHT ? cpuMs : Math.min(cpuMs, shared);
    most = Math.max(most, took, cpuMs, gpuMs);
  }

  return { ms, best, most };
}

/** Scripts of every sort, `count` of each. */
function* scripts(count: number): Generator<Script> {
  const next = random(7);
  const between = (low: number, high: number) => low * (high / low) ** next();
  const pick = <T>(of: readonly T[]) => of[Math.floor(next() * of.length)];
  /** Part of what a whole tile takes goes with its area. */
  const tile = (width: number, height: number, cpu: number, gpu: number, fixed: number): Draw => {
    const area = (width * height) / 512 ** 2;
    return {
      width,
      height,
      cpu: cpu * (fixed + (1 - fixed) * area),
      gpu: gpu * (0.3 + 0.7 * area),
    };
  };
  const picture = (): Draw[] => {
    const [width, height] = [between(300, 3000), between(300, 2000)].map(Math.round);
    const [cpu, gpu, fixed] = [between(3, 120), between(3, 60), pick([0, 0.1, 0.5])];
    const tiles: Draw[] = [];
    for (let y = 0; y < height; y += 512) {
      for (let x = 0; x < width; x += 512) {
        tiles.push(tile(Math.min(512, width - x), Math.min(512, height - y), cpu, gpu, fixed));
      }
    }

    return tiles;
  };
  const mix = (): Draw[] => {
    const sizes = Array.from({ length: 1 + Math.floor(next() * 4) }, () => ({
      width: pick([16, 64, 128, 512]),
      height: pick([24, 96, 256, 512]),
      cpu: between(0.5, 60),
      gpu: between(0.5, 60),
    }));
    // Of one size, one time: the choice cannot tell them apart.
    const draws = Array.from({ length: 1 + Math.floor(next() * 12) }, () => pick(sizes));
    return draws.map((d) => sizes.find((s) => s.width * s.height === d.width * d.height) ?? d);
  };
  for (let i = 0; i < count; i++) {
    yield { name: "picture", draws: picture() };
    yield { name: "mix", draws: mix() };
    yield {
      name: "slow first",
      draws: mix(),
      first: { cpu: between(20, 200), gpu: between(20, 200) },
    };
    yield { name: "gpu slows", draws: picture(), later: { cpu: 1, gpu: between(2, 20) } };
    yield { name: "gpu speeds up", draws: mix(), later: { cpu: 1, gpu: 1 / between(2, 20) } };
    yield { name: "cpu slows", draws: mix(), later: { cpu: between(2, 20), gpu: 1 } };
    yield { name: "cpu speeds up", draws: picture(), later: { cpu: 1 / between(2, 20), gpu: 1 } };
    yield { name: "queue", draws: [pick(mix())], queue: { draws: 12, ms: between(10, 100) } };
  }
}

// A side that has grown cheaper is found out after so many times what trying it lost, which the
// second term is for: some 100 at most over sixteen seeds. By trials, holds and streaks of equal
// draws, as the choice once was made, it came to thousands.
const SHARE = 1.4;
const DRAWS = 150;

test("whatever is drawn takes little more than the cheaper side of each draw would", () => {
  const all = new Map<string, { ms: number; best: number }>();
  for (const script of scripts(25)) {
    for (const route of ROUTES) {
      const { ms, best, most } = play(new DrawChoice(), script, route);
      assert(
        ms <= best * SHARE + most * DRAWS,
        `${route} took ${ms.toFixed()} ms, ${best.toFixed()} at best: ${JSON.stringify(script)}`,
      );
      const sum = all.get(script.name) ?? { ms: 0, best: 0 };
      sum.ms += ms;
      sum.best += best;
      all.set(script.name, sum);
    }
  }

  for (const [name, { ms, best }] of all) {
    assert(ms <= best * 1.1, `${name}: ${(ms / best).toFixed(3)} times the best`);
  }
});
