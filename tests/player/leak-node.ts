// Plays SWFs headless in node, as playInNode plays them, letting go of what
// they make over and over, and checks that it is collected. leak.ts does so in
// Chrome, and collects the whole heap before it looks; here nothing asks for a
// collection but the player's own playback.
//
// - weak: scripts/LeakPanels.as's panels, each a quarter of a megabyte with a
//   weak ENTER_FRAME listener, which the player reads a WeakRef to each frame.
//   V8's own collections free none that is read as they mark the heap, so the
//   panels alive at once must stay a fraction of those made;
// - vectors: a SWF loaded again and again into a domain of its own, whose code
//   names Vectors of its classes and the player's (LeakVectors.as): its
//   domains must go, which hold all of it, once collected;
// - kept: SWFs, each its own classes, loaded one after another into one domain
//   the content keeps (LeakGearDomain.as). Their classes stay, as Flash's do,
//   and make their symbols again; what each adds must be what those take, none
//   of its SWF's bytes, and not grow with how many were loaded before it.
//
// Each plays in a node of its own, its heap capped.
//
//   node tests/player/leak-node.ts [mode...]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { playInNode } from "@swf2es/player-hosts/node-play";
import * as w from "../swf-writer.ts";
import { compileScripts } from "./scripts.ts";

const out = fileURLToPath(new URL("out/leak-node/", import.meta.url));
const MODES = ["weak", "vectors", "kept"];
/** The panels made, near half a gigabyte in all, and how many may be alive at once. */
const PANELS = 1600;
const MOST_PANELS = PANELS / 2;
/** The children loaded, and how many domains may be left: those of the last few, on the stage or just off it. */
const LOADS = 40;
const MOST_DOMAINS = 8;
/**
 * The SWFs loaded into one domain before the first count and by the last, and
 * the most bytes each between may add: 134 KB of nine classes as measured, the
 * same each run, and 151 were their traits' empty tables and their names' lists
 * their own.
 */
const KEPT_FROM = 100;
const KEPT = 700;
const MOST_KEPT = 142 << 10;

function movie(name: string, symbols: [number, string][], abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 200,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, name),
      w.symbolClass(symbols),
      w.showFrame(),
      w.end(),
    ],
  });
}

async function weak(): Promise<string | null> {
  const abc = compileScripts(["LeakPanels"], out).get("LeakPanels") as Uint8Array;
  let made = 0;
  let most = 0;
  // In real time, as V8 marks the heap between and through frames, and faster than a game's.
  const play = playInNode(movie("LeakPanels", [[0, "LeakPanels"]], abc), {
    parameters: { mode: "weak" },
    fps: 200,
    trace: () => {
      made++;
      most = Math.max(most, play.scripting?.broadcastTargets("enterFrame").live().length ?? 0);
      if (made === PANELS) {
        play.stop();
      }
    },
  });
  await play.exited;
  console.log(`weak: ${made} panels made, ${most} alive at once at most`);
  return most <= MOST_PANELS ? null : `more than ${MOST_PANELS} panels were alive at once`;
}

async function vectors(): Promise<string | null> {
  const abcs = compileScripts(["LeakVectors", "LeakVectorsChild"], out);
  const swf = (name: string) => movie(name, [[0, name]], abcs.get(name) as Uint8Array);
  const child = swf("LeakVectorsChild");
  const seen = { dropped: 0, children: 0 };
  const play = playInNode(swf("LeakVectors"), {
    manual: true,
    fetch: async () => ({ status: 200, headers: [], bytes: child.slice() }),
    trace: (line) => {
      if (line.startsWith("dropped")) {
        seen.dropped++;
      } else if (line === "child true 1") {
        seen.children++;
      }
    },
  });
  await play.ready;
  const rt = play.scripting?.rt;
  if (!rt) {
    return "the main SWF did not run";
  }

  const domains: WeakRef<object>[] = [];
  const newDomain = rt.childDomain.bind(rt);
  rt.childDomain = (parent) => {
    const domain = newDomain(parent);
    domains.push(new WeakRef(domain));
    return domain;
  };
  while (seen.dropped < LOADS) {
    await play.step(1);
  }

  setFlagsFromString("--expose-gc");
  const collect: () => void = runInNewContext("gc");
  for (let i = 0; i < 10; i++) {
    await play.step(1);
    await new Promise((next) => setTimeout(next, 10));
    collect();
  }

  const left = domains.filter((domain) => domain.deref()).length;
  play.stop();
  console.log(`vectors: ${seen.children} children ran, ${left} of ${domains.length} domains left`);
  if (seen.children < LOADS || domains.length < LOADS) {
    return "not every child ran in a domain of its own";
  }

  return left <= MOST_DOMAINS ? null : `more than ${MOST_DOMAINS} domains were left`;
}

/** A SWF whose class, "LeakGear" and `number`, one of nine, is bound to a clip of a shape filled with a bitmap and blurred. */
function gear(abc: Uint8Array, number: number): Uint8Array {
  const name = `LeakGear${number}`;
  const code = Buffer.from(abc);
  for (let at = code.indexOf("LeakGear00000"); at >= 0; ) {
    code.write(name, at, "latin1");
    at = code.indexOf("LeakGear00000", at);
  }

  return w.swf({
    width: 200,
    height: 200,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      // What nothing reads, as most of a SWF is once it has loaded.
      w.tag(1000, new Uint8Array(100_000), true),
      w.shape({
        id: 1,
        bounds: [0, 200, 0, 200],
        fills: [{ bitmap: 7, type: 0x41, matrix: { a: 20, d: 20 } }],
        paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [200, 0] }, { line: [0, 0] }] }],
      }),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1, blurs: [4] }), w.showFrame(), w.end()]),
      w.doAbc(code, name),
      w.symbolClass([[2, name]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

async function kept(): Promise<string | null> {
  const abcs = compileScripts(["LeakGearDomain", "LeakGear00000"], out);
  const abc = abcs.get("LeakGear00000") as Uint8Array;
  const seen = { loaded: 0, wrong: "" };
  const play = playInNode(
    movie("LeakGearDomain", [[0, "LeakGearDomain"]], abcs.get("LeakGearDomain") as Uint8Array),
    {
      manual: true,
      fetch: async (request) => {
        const number = Number(/(\d+)\.swf/.exec(request.url)?.[1]);
        return { status: 200, headers: [], bytes: gear(abc, number) };
      },
      trace: (line) => {
        if (line.startsWith("loaded")) {
          seen.loaded++;
        }

        // The first SWF's class, its static counting on, and its clip, made again after each load.
        const again = seen.loaded + 1;
        if (line !== "loaded 1 1 1" && line !== `first ${again} 1 1`) {
          seen.wrong ||= line;
        }
      },
    },
  );
  await play.ready;
  setFlagsFromString("--expose-gc");
  const collect: () => void = runInNewContext("gc");
  const used = async (loads: number) => {
    while (seen.loaded < loads && !seen.wrong) {
      await play.step(1);
    }

    for (let i = 0; i < 5; i++) {
      await new Promise((next) => setTimeout(next, 10));
      collect();
    }

    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  };
  const before = await used(KEPT_FROM);
  const each = ((await used(KEPT)) - before) / (KEPT - KEPT_FROM);
  play.stop();
  console.log(`kept: ${seen.loaded} SWFs in one domain, ${(each / 1024).toFixed(1)} KB each`);
  if (seen.wrong) {
    return `a kept class made ${seen.wrong}`;
  }

  return each <= MOST_KEPT ? null : `each kept more than ${MOST_KEPT >> 10} KB`;
}

const args = process.argv.slice(2);
if (args[0] === "--child") {
  const failure = await { weak, vectors, kept }[args[1] as "weak" | "vectors" | "kept"]();
  if (failure) {
    console.error(`${args[1]}: ${failure}`);
  }

  process.exit(failure ? 1 : 0);
}

let failed = false;
for (const mode of args.length > 0 ? args : MODES) {
  if (!MODES.includes(mode)) {
    throw new Error(`no mode ${mode}: ${MODES.join(" or ")}`);
  }

  const run = spawnSync(
    process.execPath,
    ["--max-old-space-size=1024", fileURLToPath(import.meta.url), "--child", mode],
    { stdio: "inherit" },
  );
  failed ||= run.status !== 0;
}

process.exit(failed ? 1 : 0);
