import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { benchmarks, readBenchmarks } from "../../../apps/site/benchmarks.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const TOTALS = [
  "primitives",
  "typed",
  "untyped",
  "native-collections",
  "enumeration",
  "dictionary",
  "vector",
  "pixels",
  "display",
  "display-frames",
  "as3pb",
  "lz4",
  "draw-path",
];
const HEAD = "| Section | swf2es | Flash | Ruffle | Flash / swf2es |\n|---|---|---|---|---|";
const MADE = "Medians of 5 runs on a machine\nin a browser on 2026-12-22, in ms.";
const LATER = "Ruffle 0.8.0 ran in\nanother browser on 2026-12-11. One of it\nwas rerun.";

/** The docs with Ruffle's figures of AS3's totals and AVM1's one section, and their words. */
function docs({
  totals = {},
  sections = [],
  avm1 = "30",
  made = `${MADE} ${LATER}`,
  brackets2 = "",
  brackets1 = "",
}: {
  totals?: Record<string, string>;
  sections?: string[];
  avm1?: string;
  made?: string;
  brackets2?: string;
  brackets1?: string;
}): string {
  const rows = TOTALS.map((name) => `| ${name} total | 10 | 20 | ${totals[name] ?? "30"} | 2.0× |`);
  return `# Benchmarks

## AVM1 against Flash

${made}

${brackets1}

${HEAD}
| int-arith | 10 | 20 | ${avm1} | 2.0× |

## AVM2 against Flash

${made}

${brackets2}

Timed but not among these totals: \`a\`, for a
reason. And b, for another.

${HEAD}
${[...sections, ...rows].join("\n")}

## After
`;
}

const why = "Ruffle's bracketed figures are not comparable:";
const raceOf = (text: string, name: string) =>
  readBenchmarks(text).avm2.find((race) => race.name === name);
const ruffleOf = (text: string, name: string) => raceOf(text, name)?.ruffle;

test("the repository's own benchmarks read, with Ruffle's version", () => {
  const { avm2, run } = benchmarks(root);
  assert.equal(avm2.length, TOTALS.length);
  for (const { made, ruffle } of [run.avm2, run.avm1]) {
    assert.match(`${made}. ${ruffle}`, /Ruffle/);
  }
});

test("Ruffle's figures are read, slower and faster than swf2es, and absent ones as none", () => {
  const text = docs({ totals: { lz4: "4", vector: "50,705", typed: "", pixels: "–" } });
  assert.equal(ruffleOf(text, "LZ4 by Crossbridge"), 4);
  assert.equal(ruffleOf(text, "Vector and Array indexing"), 50705);
  assert.equal(ruffleOf(text, "Typed calls and new"), null);
  assert.equal(ruffleOf(text, "BitmapData pixels"), null);
  assert.equal(raceOf(text, "LZ4 by Crossbridge")?.bracketed, false);
  for (const cell of ["fast", "30 (4)", "(4", "(4]", "()"]) {
    assert.throws(() => readBenchmarks(docs({ totals: { lz4: cell } })), /for Ruffle/);
  }
});

test("a figure bracketed wholly or partly keeps its time, marked, for the reason the docs give", () => {
  const text = docs({
    totals: { lz4: "(4)", as3pb: "[4,210]" },
    sections: [
      "| enumeration holey-in | 10 | 20 | [4] | 2.0× |",
      "| **primitives** | | | | |",
      "| charAt | 10 | 20 | (4) | 2.0× |",
    ],
    avm1: "(4)",
    brackets2: `${why} in lz4 and as3pb its\nchecksums differ; in enumeration, it runs at 0.5 the rate; in primitives it\nstops. More of it.`,
    brackets1: `${why} in int-arith it stops.`,
  });
  assert.equal(ruffleOf(text, "LZ4 by Crossbridge"), 4);
  assert.equal(ruffleOf(text, "Protobuf, AMF3 and JSON"), 4210);
  for (const name of [
    "LZ4 by Crossbridge",
    "Protobuf, AMF3 and JSON",
    "for-in and for each",
    "String and number methods",
  ]) {
    assert.equal(raceOf(text, name)?.bracketed, true);
  }

  const { avm1, run } = readBenchmarks(text);
  assert.deepEqual([avm1[0].ruffle, avm1[0].bracketed], [4, true]);
  assert.equal(run.avm1.brackets, "in int-arith, it stops");
  assert.equal(
    run.avm2.brackets,
    "in LZ4 by Crossbridge and Protobuf, AMF3 and JSON, its checksums differ; " +
      "in for-in and for each, it runs at 0.5 the rate; in String and number methods, it stops",
  );
});

test("a bracket without its reason, and a reason without its bracket, fail the build", () => {
  assert.throws(() => readBenchmarks(docs({ totals: { lz4: "(4)" } })), /no line starts with/);
  assert.throws(
    () => readBenchmarks(docs({ avm1: "(4)", brackets1: `${why} in for-in it stops.` })),
    /differ on int-arith, for-in/,
  );
  assert.throws(
    () => readBenchmarks(docs({ brackets2: `${why} in lz4 it stops.` })),
    /differ on LZ4 by Crossbridge/,
  );
});

test("the benchmarks without a row are named, and no ratio is rounded up", () => {
  const text = docs({});
  assert.equal(readBenchmarks(text).untold, "a, for a reason. And b, for another");
  assert.throws(
    () => readBenchmarks(text.replace("Timed but", "Timed and")),
    /no line starts with "Timed but not among these totals:"/,
  );

  const row = "| lz4 total | 10 | 20 | 30 | 2.0× |";
  const ratio = (cells: string) =>
    readBenchmarks(text.replace(row, `| lz4 total | ${cells} |`)).avm2.find(
      (race) => race.name === "LZ4 by Crossbridge",
    )?.ratio;
  assert.equal(ratio("100 | 199 | 30 | 1.9×"), 1.9);
  assert.equal(ratio("1,000 | 999 | 30 | 0.99×"), 0.99);
  assert.equal(ratio("100 | 115 | 30 | 1.15×"), 1.15);
  assert.throws(() => ratio("100 | 199 | 30 | 2.0×"), /rounded down/);
});

test("Ruffle's version is a release or a nightly, beside the others' or in a sentence after", () => {
  const made = "Medians of 5 runs on a machine in a browser on 2026-12-22";
  assert.deepEqual(readBenchmarks(docs({})).run.avm2, {
    made,
    ruffle: "Ruffle 0.8.0 ran in another browser on 2026-12-11. One of it was rerun",
    brackets: "",
  });

  for (const version of [
    "Ruffle 0.8.0",
    "Ruffle nightly 2026-12-21",
    "Ruffle nightly-2026-12-21",
    "Ruffle's nightly of 2026-12-21",
    "Ruffle's web build, nightly 2026-12-21",
    "Ruffle (nightly 2026-12-21)",
    "Ruffle's 2026-12-21 nightly",
  ]) {
    const within = `Medians of 5 runs on a machine with swf2es and ${version} in a browser on 2026-12-22`;
    const { run } = readBenchmarks(docs({ made: `${within}, in ms. They took turns.` }));
    assert.deepEqual(run.avm1, { made: within, ruffle: "", brackets: "" }, version);

    const after = readBenchmarks(docs({ made: `${MADE} It is \`abc\` and ${version}.` }));
    assert.deepEqual(after.run.avm1, { made, ruffle: `It is abc and ${version}`, brackets: "" });
  }
});

test("Ruffle's figures without its version, or a run without its own date, fail the build", () => {
  assert.throws(() => readBenchmarks(docs({ made: MADE })), /without its version/);
  // A browser's version is not Ruffle's.
  assert.throws(
    () => readBenchmarks(docs({ made: `${MADE} Ruffle in Chrome 159.0.8154.6 ran.` })),
    /without its version/,
  );
  assert.throws(
    () =>
      readBenchmarks(docs({ made: "Medians of 5 runs with Ruffle nightly 2026-12-21, in ms." })),
    /has no date/,
  );
});
