// flash.display.Graphics' readGraphicsData of drawings with lines
// (ReadLines.as), as Flash Player 32's debug projector traces it: strokes,
// where AIR gives their outlines (the player's read-graphics-data case).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../../../oracle/oracle.ts";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { playerglobalLibrary } from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { bare } from "../../../../../player/cases.ts";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compiler } from "../../../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../../../out/player-graphics/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const SOURCE = readFileSync(new URL("./ReadLines.as", import.meta.url), "utf8");

/** What ReadLines traces, in AIR or not. */
async function traced(air: boolean): Promise<string[]> {
  const lines: string[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    air,
  });
  await s.loadLibraries([libraryAbcs(`${out}libraries/`)[0], playerglobalLibrary]);
  const player = new Player(bare(compiler(out)("ReadLines", SOURCE), 1, "ReadLines"), s);
  try {
    await player.start();
  } finally {
    player.destroy();
  }

  return lines;
}

const stroke = (width: number, fill: string) =>
  `stroke ${width} false normal none round 3 (${fill})`;
const END = "stroke NaN false normal none round 3 ()";
const black = "solid 0 1.00";

test("readGraphicsData gives a line as a stroke, its path and the stroke's end", {
  skip,
}, async () => {
  const half = stroke(4, "solid ff0000 0.50");
  const one = stroke(1, black);
  const expected = [
    ["lines", half, "nonZero 123 0,0,50,0,60,0,60,10", END, half, "nonZero 12 0,20,9,20", END],
    [
      "fill and line",
      "solid ffff00 1.00",
      "evenOdd 12222 0,0,50,0,50,50,0,50,0,0",
      "end",
      stroke(2, "solid ff 1.00"),
      "nonZero 12222 50,0,50,50,0,50,0,0,50,0",
      END,
    ],
    [
      "two styles",
      stroke(0.2, "solid ff 1.00"),
      "nonZero 12 0,0,20,0",
      END,
      stroke(255, "solid ff00 1.00"),
      "nonZero 12 20,0,20,20",
      END,
    ],
    ["loops", one, "nonZero 122212222 20,0,20,20,0,0,20,0,0,0,40,0,20,40,0,0,-9,0", END],
    [
      "drawPath",
      one,
      "nonZero 12 0,0,5,5",
      END,
      one,
      "nonZero 12122 0,0,20,0,30,0,40,0,40,20",
      END,
      one,
      "nonZero 12 40,20,9,9",
      END,
    ],
    ["bitmap line", stroke(4, "bitmap 2x3"), "nonZero 12 0,0,20,0", END],
    [
      "child",
      stroke(2, black),
      "nonZero 12 0,0,10,0",
      END,
      stroke(4.75, black),
      "nonZero 12 0,0,20,0",
      END,
    ],
  ].map(([name, ...parts]) => `${name}: ${[...parts, "end"].join(", ")}`);
  assert.deepEqual(await traced(false), expected);
});

test("in AIR readGraphicsData gives a line's outline as a fill", { skip }, async () => {
  const lines = await traced(true);
  assert.equal(lines.length, 7);
  assert.ok(lines.every((line) => !line.includes("stroke")));
  // As adl traces it: a hairline a twentieth of a pixel, and a line on from its end.
  assert.ok(
    lines[2].startsWith(
      "two styles: solid ff 1.00, nonZero 12222 20,0,0,0,0,0.05,20,0.05,20,0, end, solid ff00 1.00, nonZero 1",
    ),
  );
});
