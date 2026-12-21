// MovieClip's gotos (playerglobal/flash/display/MovieClip.ts): a frame
// that is a number but no whole number is a label, as adl and Flash
// Player 32 take it, where a string of digits is a frame's number.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../../../oracle/oracle.ts";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compiler } from "../../../../../player/scripts.ts";
import * as w from "../../../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../../../out/player-movieclip/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

test("a goto's fractional frame is a label, a string of digits a number", { skip }, async () => {
  const source = `package {
    import flash.display.MovieClip;
    public class Goto extends MovieClip {
      public function Goto() {
        stop();
        var cases:Array = [[2.1, "B"], ["2", "B"], [2, "B"], [2.5, "B"], ["2.1", "B"], [3.5, null]];
        for (var i:int = 0; i < cases.length; i++) {
          try {
            gotoAndStop(cases[i][0], cases[i][1]);
            trace(cases[i][0] + ": " + currentScene.name + " " + currentFrame);
          } catch (e:Error) {
            trace(cases[i][0] + ": " + e.errorID);
          }
        }
      }
    }
  }`;
  // Scenes A (frames 1 to 3) and B (4 to 8), with B's third frame labelled "2.1" and its first "2".
  const swf = w.swf({
    version: 15,
    width: 10,
    height: 10,
    frameRate: 24,
    frameCount: 8,
    tags: [
      w.fileAttributes(true),
      w.sceneData(
        [
          [0, "A"],
          [3, "B"],
        ],
        [
          [3, "2"],
          [5, "2.1"],
        ],
      ),
      w.doAbc(compiler(out)("Goto", source), "Goto"),
      w.symbolClass([[0, "Goto"]]),
      ...Array.from({ length: 8 }, () => w.showFrame()),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const scripting = new Scripting(
    await createCodegen(
      await WebAssembly.compile(
        await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
      ),
    ),
    { print: (line) => lines.push(line), realTime: null },
  );
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  player.destroy();

  assert.deepEqual(lines, ["2.1: B 3", "2: B 2", "2: B 2", "2.5: 2109", "2.1: B 3", "3.5: 2109"]);
});
