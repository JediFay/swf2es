// Plays the cases in cases.ts in the player, in headless Chrome, and checks
// their frames against Flash's in references/. Where a frame differs, its
// image, Flash's and their difference go to out/<case>/.
//
// A case marked `gap`, a known gap, is neither checked nor drawn unless
// named, though the default run still builds its SWF: named, it is checked
// and expected to fail, and one that passes is reported for its mark to
// come off.
//
// Flash runs everything at its root SWF's API version, and the oracle's
// harness is every case's root but a `root` case's: the player plays each
// case at the harness's version, a `root` case at its own, which Flash ran
// it at as the application's content, and the player takes from its
// header (apiVersion "root"). adl runs it in AIR's series, the page in
// Flash Player's unless the case is `air`.
//
// Every run counts each case's BitmapData draws of display objects, and
// fails a case that draws and is not in CHECK_CASES, or is in it and draws
// nothing, so that the list stays whole.
//
// With --drawer, those draws are drawn on the CPU (docs/cpu-raster.md,
// section 5), the stage still by WebGL: under cpu by the CPU's drawer
// alone, so that the references hold its draws, the cases in CPU_CASES,
// which must leave none out; under check by both drawers, the GPU's pixels
// kept and every draw the CPU takes compared with them at check-drawer.ts's
// tolerance. Under auto it is the WebGL view, choosing per draw. Check
// and auto play CHECK_CASES, check comparing no fewer draws than
// its floor in check-floors.json (--update-floors raises the floors to what
// the run compared, and lowers none). Named cases, or --all for every case,
// are played instead. A draw the two drew apart fails its case, its pixels
// in out/<case>/draw-<n>.*.
//
//   node tests/player/run.ts [--shard i/n] [case...]   check (the i-th of n parts)
//   node tests/player/run.ts --drawer cpu|check|auto [--threads N] [--all] [--update-floors] [case...]
//   node tests/player/run.ts --update [case...]   draw the references again in Flash
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { plainFileName, runFlash } from "../../oracle/flash.ts";
import { isAs3, readSwf } from "../../packages/format/dist/index.js";
import { cases } from "./cases.ts";
import { FILTERED_FURTHEST, FILTERED_TOLERANCE, KEPT_PIXELS, TOLERANCE } from "./check-drawer.ts";
import { type DrawerResult, runPlayer } from "./chrome.ts";
import { compareImages, decodePng, differenceImage, encodePng, type Image } from "./image.ts";
import { buildJobs, traced, traceLines, traceMismatch, traceReference } from "./jobs.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2);
const update = args.includes("--update");
const shardAt = args.indexOf("--shard");
const [shard, shards] =
  shardAt < 0 ? [1, 1] : (args[shardAt + 1] ?? "").split("/").map((n) => Number(n || NaN));
if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards)) {
  throw new Error(`--shard takes i/n, whole numbers with 1 <= i <= n, not ${args[shardAt + 1]}`);
}

const drawerAt = args.indexOf("--drawer");
const drawerArg = drawerAt < 0 ? undefined : args[drawerAt + 1];
if (drawerAt >= 0 && drawerArg !== "cpu" && drawerArg !== "check" && drawerArg !== "auto") {
  throw new Error(`--drawer takes cpu, check or auto, not ${drawerArg}`);
}

const drawer = drawerArg as "cpu" | "check" | "auto" | undefined;
// With --threads N, the CPU's drawer draws every draw's bands on N threads besides the page's.
const threadsAt = args.indexOf("--threads");
const threads = threadsAt < 0 ? 0 : Number(args[threadsAt + 1]);
if (
  threadsAt >= 0 &&
  !((drawer === "cpu" || drawer === "check") && Number.isInteger(threads) && threads > 0)
) {
  throw new Error("--threads takes a count of threads, with --drawer cpu or check");
}

const updateFloors = args.includes("--update-floors");
if (updateFloors && drawer !== "check") {
  throw new Error("--update-floors takes the draws --drawer check compares");
}

if (drawer && update) {
  throw new Error("--update draws the references in Flash, with no drawer of the player's");
}

/**
 * The cases whose references hold BitmapData's draws drawn by the CPU's
 * drawer alone (--drawer cpu): each slice of docs/cpu-raster.md adds those
 * whose draws it teaches the CPU.
 */
const CPU_CASES = [
  "draw-objects",
  "draw-scroll",
  "scroll-bounds",
  "draw-idle",
  // Slice 2a, bitmaps and bitmap fills, and its two erase cases.
  "bitmap-placement",
  "bitmap-rects",
  "draw-erase",
  "avm1-draw-erase",
  // The rest of the cases whose every draw the CPU takes by now, drawn as their references.
  "scale9-changes",
  "hidden-strokes",
  "line-order",
  "line-close-probes",
  "filter-distances",
  "displacement-draw",
  "avm1-drawing-swf8",
  "text-autosize-text-later",
  // Slice 2b, gradients.
  "draw-gradients",
  "line-close",
  // Slice 3a, masks and scroll rectangles.
  "draw-clips",
  "hidden-render-groups",
  "text-snapshot-selection",
  // Slice 4a, blend layers.
  "draw-root-blend",
  "blend-nested-invert",
  // Slice 4c, filtered layers.
  "filters-draw-quality",
  "filter-masks",
  "filtered-colors",
  "filter-chain-edges",
  "filter-edges-turned",
  // TextLine's device glyphs, rasterized on a canvas in the browser.
  "text-direction",
  "text-line",
  "text-line-reuse",
  "text-spacing",
  // Advanced anti-aliased glyphs from embedded fonts.
  "short-text-field",
  "text-advanced-draw",
];

/**
 * The cases that draw display objects into bitmaps, which --drawer check
 * plays: every one, whatever the CPU draws of it yet, so that each slice
 * sees what it compares grow. Every run fails a case that draws and is not
 * listed, and one listed that draws nothing, so that CI's runs of every
 * case keep the list whole.
 */
const CHECK_CASES = [
  "avm1-draw-erase",
  "avm1-drawing-swf8",
  "bitmap-placement",
  "bitmap-rects",
  "blend-nested-invert",
  "displacement-draw",
  "draw-clips",
  "draw-erase",
  "draw-gradients",
  "draw-idle",
  "draw-objects",
  "draw-root-blend",
  "draw-scroll",
  "scroll-bounds",
  "draw-triangles",
  "draw-triangles-culling",
  "filter-chain-edges",
  "filter-edges-turned",
  "filter-distances",
  "filter-masks",
  "filtered-colors",
  "filters-draw-quality",
  "hidden-render-groups",
  "hidden-strokes",
  "line-close",
  "line-close-probes",
  "line-order",
  "scale9-changes",
  "short-text-field",
  "text-advanced-draw",
  "text-direction",
  "text-line",
  "text-line-reuse",
  "text-spacing",
  "text-autosize-text-later",
  "text-snapshot-selection",
  "three-d-mixed",
];
const listed = drawer === "cpu" ? CPU_CASES : drawer ? CHECK_CASES : [];

const valueAt = new Set([shardAt, drawerAt, threadsAt].filter((at) => at >= 0).map((at) => at + 1));
const names = args.filter((a, i) => !a.startsWith("--") && !valueAt.has(i));
const all = args.includes("--all");
if (all && (!drawer || names.length)) {
  throw new Error("--all plays every case under --drawer, in place of its list or names");
}
// A case marked as a known gap runs only when named; left out, its SWF is
// still built, so that a gap case that no longer builds is noticed. Shards
// take every n-th case, which mixes slow and fast ones alike.
const chosen = cases
  .filter((c) =>
    names.length ? names.includes(c.name) : drawer && !all ? listed.includes(c.name) : !c.gap,
  )
  .filter((_, i) => i % shards === shard - 1);
const gaps = update || names.length || shard > 1 || drawer ? [] : cases.filter((c) => c.gap);
for (const name of [...CPU_CASES, ...CHECK_CASES]) {
  if (!cases.some((c) => c.name === name && !c.gap)) {
    throw new Error(`CPU_CASES or CHECK_CASES: no case ${name}, or one marked as a gap`);
  }
}

/**
 * The fewest draws each case of CHECK_CASES compares under --drawer check,
 * so that the check cannot come to compare nothing unnoticed: the floors
 * only go up, as the CPU draws more (--update-floors).
 */
const floorsPath = `${here}check-floors.json`;
const floors = (
  existsSync(floorsPath) ? JSON.parse(readFileSync(floorsPath, "utf8")) : {}
) as Record<string, number>;
for (const name of Object.keys(floors)) {
  if (!CHECK_CASES.includes(name)) {
    throw new Error(`check-floors.json: ${name} is not in CHECK_CASES`);
  }
}
const reference = (name: string, frame: number) => `${here}references/${name}/frame-${frame}.png`;

const { jobs, scripts } = buildJobs(chosen, gaps);
/** Whether `swf` is an AVM1 SWF; one that does not read is not. */
const isAvm1 = (swf: Uint8Array): boolean => {
  try {
    return !isAs3(readSwf(swf));
  } catch {
    return false;
  }
};

if (update) {
  // The harness loads each SWF with a Loader, where an AVM1 SWF runs as an
  // AVM1Movie, whose first frame's traces adl prints only with its second:
  // it is given two frames at least.
  const results = await runFlash(
    jobs.map((job, i) => {
      const flash = chosen[i].flash;
      const swf =
        typeof flash === "function"
          ? flash(scripts.get(chosen[i].script ?? "") as Uint8Array)
          : (flash ?? job.swf);
      const frames = !job.root && isAvm1(swf) ? Math.max(job.frames, 2) : job.frames;
      return { ...job, swf, frames };
    }),
  );
  for (const [i, c] of chosen.entries()) {
    const r = results[i];
    if (r.incomplete) {
      console.log(`${c.name}: Flash did not finish`);
      process.exitCode = 1;
      continue;
    }

    rmSync(`${here}references/${c.name}`, { recursive: true, force: true });
    mkdirSync(`${here}references/${c.name}`, { recursive: true });
    for (const [frame, png] of r.images) {
      writeFileSync(reference(c.name, frame), png);
    }

    if (traced(c)) {
      writeFileSync(traceReference(c.name), `${r.output.join("\n")}\n`);
    }

    console.log(
      `${c.name}: ${r.images.size} frames${traced(c) ? `, ${r.output.length} lines traced` : ""}`,
    );
  }
} else {
  const files = `${here}out/files/`;
  for (const c of chosen) {
    if (c.files) {
      rmSync(`${files}${c.name}`, { recursive: true, force: true });
      mkdirSync(`${files}${c.name}`, { recursive: true });
      for (const [name, bytes] of Object.entries(c.files)) {
        writeFileSync(`${files}${c.name}/${plainFileName(name)}`, bytes);
      }
    }
  }

  const results = await runPlayer(jobs, { mounts: [["/files/", files]], drawer, threads });
  let failed = 0;
  const automatic = { cpu: 0, gpu: 0, readbacks: 0, uploads: 0, checked: 0, fallbacks: 0 };
  const drawn = { compared: 0, unsupported: 0, refused: 0, mismatches: 0, threadBands: 0 };
  // Each case's digest of the CPU's pixels, for runs at other counts of threads to be the same.
  const digests: string[] = [];
  const filtered = { draws: 0, pixels: 0, outliers: 0, share: 0, maxDifference: 0 };
  const raised: string[] = [];
  for (const [i, c] of chosen.entries()) {
    const r = results[i];
    const problems: string[] = [];
    if (r.error) {
      problems.push(r.error);
    }

    rmSync(`${here}out/${c.name}`, { recursive: true, force: true });
    const traceDiffers = traced(c) ? traceMismatch(traceLines(c.name), r.trace) : null;
    if (traceDiffers) {
      problems.push(traceDiffers);
    }

    for (const frame of c.capture) {
      const actual = r.images.get(frame);
      if (!actual) {
        problems.push(`frame ${frame}: not drawn`);
        continue;
      }

      const expected = readFileSync(reference(c.name, frame));
      const a = decodePng(actual);
      const e = decodePng(expected);
      const d = compareImages(a, e, c.tolerance);
      if (d.outliers <= c.maxOutliers) {
        continue;
      }

      problems.push(
        d.sizeDiffers
          ? `frame ${frame}: ${a.width}×${a.height}, not ${e.width}×${e.height}`
          : `frame ${frame}: ${d.outliers} outliers (allowed ${c.maxOutliers}), max difference ${d.maxDifference}`,
      );
      const out = `${here}out/${c.name}`;
      mkdirSync(out, { recursive: true });
      writeFileSync(`${out}/frame-${frame}.png`, actual);
      writeFileSync(`${out}/frame-${frame}.flash.png`, expected);
      if (!d.sizeDiffers) {
        writeFileSync(`${out}/frame-${frame}.difference.png`, encodePng(differenceImage(a, e)));
      }
    }

    if (r.drawer && !r.error) {
      const { draws, compared, unsupported, refused } = r.drawer;
      if (draws > 0 && !CHECK_CASES.includes(c.name) && !c.gap) {
        problems.push(`draws ${draws} display objects into bitmaps: add it to CHECK_CASES`);
      } else if (draws === 0 && CHECK_CASES.includes(c.name)) {
        problems.push("draws no display object into a bitmap: take it off CHECK_CASES");
      }

      if (drawer === "cpu" && CPU_CASES.includes(c.name) && (unsupported > 0 || refused > 0)) {
        problems.push(
          `the CPU drew ${unsupported} draws without what it does not draw yet, ` +
            `and refused ${refused}: a case of CPU_CASES must have it draw them all`,
        );
      }

      const floor = floors[c.name];
      if (drawer === "check" && CHECK_CASES.includes(c.name)) {
        if (floor === undefined && !updateFloors) {
          problems.push("no floor in check-floors.json: run with --update-floors to add it");
        } else if (floor !== undefined && compared < floor) {
          problems.push(`${compared} draws compared, below its floor of ${floor}`);
        } else if (compared !== floor) {
          raised.push(`${c.name}: ${compared} draws compared, its floor ${floor ?? "none"}`);
          if (updateFloors) {
            floors[c.name] = compared;
          }
        }
      }
    }

    if (r.drawer) {
      problems.push(...drawerProblems(c.name, r.drawer));
      if (drawer === "auto") {
        const counts = r.drawer.automatic;
        if (!counts || (process.env.SWF2ES_CHECKED === "1" && counts.cpu !== counts.checked)) {
          problems.push("missing automatic drawer or unchecked CPU draws");
        } else {
          for (const key of Object.keys(automatic) as (keyof typeof automatic)[]) {
            automatic[key] += counts[key];
          }
        }
      }
      drawn.compared += r.drawer.compared;
      drawn.unsupported += r.drawer.unsupported;
      drawn.refused += r.drawer.refused;
      drawn.threadBands += r.drawer.threadBands ?? 0;
      digests.push(`${c.name} ${r.drawer.cpuDigest ?? "none"}`);
      drawn.mismatches += r.drawer.mismatches.length;
      const f = r.drawer.filtered;
      filtered.draws += f.draws;
      filtered.pixels += f.pixels;
      filtered.outliers += f.outliers;
      filtered.share = Math.max(filtered.share, f.share);
      filtered.maxDifference = Math.max(filtered.maxDifference, f.maxDifference);
    }

    if (problems.length) {
      failed++;
      console.log(`FAIL ${c.name}\n  ${problems.join("\n  ")}`);
    } else if (c.gap) {
      console.log(`${c.name} draws as Flash does: its gap (${c.gap}) is closed, take the mark off`);
    }
  }

  if (updateFloors) {
    const sorted = Object.fromEntries(Object.entries(floors).sort(([a], [b]) => (a < b ? -1 : 1)));
    writeFileSync(floorsPath, `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`wrote ${floorsPath}`);
  }

  if (raised.length > 0) {
    console.log(
      `above their floors in check-floors.json, ` +
        `${updateFloors ? "raised to them" : "which --update-floors raises"}:\n  ` +
        raised.join("\n  "),
    );
  }

  if (drawer === "check") {
    console.log(
      `${drawn.compared} draws compared at a tolerance of ${TOLERANCE}, ` +
        `${drawn.mismatches} drawn apart; ${drawn.unsupported} the CPU does not draw yet ` +
        `and ${drawn.refused} it refused, not compared`,
    );
    if (filtered.draws > 0) {
      console.log(
        `${filtered.draws} of them with filtered layers, of ${filtered.pixels} pixels, at a ` +
          `tolerance of ${FILTERED_TOLERANCE}: ${filtered.outliers} channels past it, at most ` +
          `${(filtered.share * 1000).toFixed(3)} in 1,000 of a draw's filtered pixels, max ` +
          `difference ${filtered.maxDifference}`,
      );
    }
  } else if (drawer === "cpu") {
    console.log(
      `${drawn.unsupported} draws the CPU does not draw yet, drawn as nothing, ` +
        `and ${drawn.refused} it refused`,
    );
  }

  if (drawer === "auto") {
    console.log("automatic drawer", automatic);
  } else if (drawer) {
    const all = createHash("sha256").update(digests.sort().join("\n")).digest("hex");
    console.log(`the CPU's pixels' digest ${all.slice(0, 16)}`);
  }

  if (threads) {
    console.log(`${drawn.threadBands} bands drawn on the ${threads} threads besides the page's`);
  }

  console.log(`${chosen.length - failed} of ${chosen.length} cases as Flash drew them`);
  if (failed) {
    process.exitCode = 1;
  }
}

/**
 * The draws the CPU's drawer and the GPU's drew apart in case `name`
 * (--drawer check), each as a problem, the pixels of the first few no
 * larger than KEPT_PIXELS written to out/<name>/draw-<n>.gpu.png, .cpu.png
 * and .difference.png.
 */
function drawerProblems(name: string, result: DrawerResult): string[] {
  const problems: string[] = [];
  for (const m of result.mismatches) {
    const unkept =
      !m.gpu && m.width * m.height > KEPT_PIXELS
        ? `; its pixels not kept, past ${KEPT_PIXELS} of them`
        : "";
    const allowed =
      m.filteredPixels > 0
        ? ` (allowed ${m.allowed} in its filtered layers, ${m.beyond} outside them or past ` +
          `${FILTERED_FURTHEST})`
        : "";
    problems.push(
      `draw ${m.draw}, ${m.width}×${m.height} at ${m.samples} samples: the CPU's ${m.outliers} ` +
        `outliers from the GPU's${allowed}, max difference ${m.maxDifference}${unkept}`,
    );
    if (!m.gpu || !m.cpu) {
      continue;
    }

    const out = `${here}out/${name}`;
    mkdirSync(out, { recursive: true });
    const gpu: Image = { width: m.width, height: m.height, data: m.gpu };
    const cpu: Image = { width: m.width, height: m.height, data: m.cpu };
    writeFileSync(`${out}/draw-${m.draw}.gpu.png`, encodePng(gpu));
    writeFileSync(`${out}/draw-${m.draw}.cpu.png`, encodePng(cpu));
    writeFileSync(`${out}/draw-${m.draw}.difference.png`, encodePng(differenceImage(cpu, gpu)));
  }

  return problems;
}
