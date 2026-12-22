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

/** How often the last SWF `traced` had the running code's SWF looked up on the stack. */
let lookups = 0;

/** What `swf` traces as it starts and in the frame after. */
async function traced(swf: Uint8Array): Promise<string[]> {
  const lines: string[] = [];
  const scripting = new Scripting(
    await createCodegen(
      await WebAssembly.compile(
        await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
      ),
    ),
    { print: (line) => lines.push(line), realTime: null, debugger: true },
  );
  const { code } = scripting;
  const running = code.runningLibrary.bind(code);
  lookups = 0;
  code.runningLibrary = () => {
    lookups++;
    return running();
  };
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  await scripting.settled();
  player.tick();
  player.destroy();
  return lines;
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
  const lines = await traced(swf);

  assert.deepEqual(lines, ["2.1: B 3", "2: B 2", "2: B 2", "2.5: 2109", "2.1: B 3", "3.5: 2109"]);
});

/** A SWF of `version` whose class `name` with `source` finds the class Bar, a clip of eight frames and no scene. */
function nested(version: number, name: string, source: string): Uint8Array {
  const bar = "package { import flash.display.MovieClip; public class Bar extends MovieClip {} }";
  const compile = compiler(out);
  return w.swf({
    version,
    width: 10,
    height: 10,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(7, 8, [...Array.from({ length: 8 }, () => w.showFrame()), w.end()]),
      w.doAbc(compile("Bar", bar), "Bar"),
      w.doAbc(compile(name, source), name),
      w.symbolClass([
        [7, "Bar"],
        [0, name],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
}

test("an unknown label takes a clip of no scene to frame 1 from code of SWF 10, and throws from 11", {
  skip,
}, async () => {
  const source = `package {
    import flash.display.Sprite;
    import flash.utils.getDefinitionByName;
    public class Labels extends Sprite {
      public function Labels() {
        var clip:Object = new (getDefinitionByName("Bar") as Class)();
        var cases:Array = [2.5, "nolabel", "3abc", "", null, NaN, "-1", " 3 ", "+3", 99, 3000000000];
        for (var i:int = 0; i < cases.length; i++) {
          clip.gotoAndStop(5);
          try {
            clip.gotoAndStop(cases[i]);
            trace(cases[i] + ": " + clip.currentFrame);
          } catch (e:Error) {
            trace(e.message);
          }
        }
      }
    }
  }`;
  const numbers = ["-1: 1", " 3 : 3", "+3: 3", "99: 8", "3000000000: 8"];
  const missing = ["2.5", "nolabel", "3abc", "", "null", "NaN"];

  // As adl and Flash Player 32's debug projector trace it, 9 as 10 and 15 as 11.
  assert.deepEqual(await traced(nested(10, "Labels", source)), [
    ...missing.map((label) => `${label}: 1`),
    ...numbers,
  ]);
  // A game's bars set to a fraction many times a frame: no stack is read for one version alone.
  assert.equal(lookups, 0);
  assert.deepEqual(await traced(nested(11, "Labels", source)), [
    ...missing.map((l) => `Error #2109: Frame label ${l} not found in scene ${l}.`),
    ...numbers,
  ]);
  assert.equal(lookups, 0);
});

test("the SWF whose code calls the goto decides, not the clip's nor the root's", {
  skip,
}, async () => {
  const kid = `package {
    import flash.display.Sprite;
    import flash.utils.getDefinitionByName;
    public class Kid extends Sprite {
      public var clip:Object = new (getDefinitionByName("Bar") as Class)();
      public function go():void {
        try { clip.gotoAndStop("nolabel"); trace("child: " + clip.currentFrame); }
        catch (e:Error) { trace("child: " + e.errorID); }
      }
    }
  }`;
  const holder = (inner: Uint8Array) => `package {
    import flash.display.*;
    import flash.events.Event;
    import flash.utils.ByteArray;
    public class Holder extends Sprite {
      public function Holder() {
        var bytes:ByteArray = new ByteArray();
        var hex:String = "${Buffer.from(inner).toString("hex")}";
        for (var i:int = 0; i < hex.length; i += 2) { bytes.writeByte(parseInt(hex.substr(i, 2), 16)); }
        var loader:Loader = new Loader();
        loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void {
          var kid:Object = loader.content;
          kid.go();
          try { kid.clip.gotoAndStop("nolabel"); trace("main: " + kid.clip.currentFrame); }
          catch (e2:Error) { trace("main: " + e2.errorID); }
        });
        loader.loadBytes(bytes);
      }
    }
  }`;
  const play = (main: number, child: number) =>
    traced(nested(main, "Holder", holder(nested(child, "Kid", kid))));

  // As adl and Flash Player 32's debug projector trace it.
  assert.deepEqual(await play(15, 9), ["child: 1", "main: 2109"]);
  assert.deepEqual(await play(9, 15), ["child: 2109", "main: 1"]);
  assert.ok(lookups > 0);
});
