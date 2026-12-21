// A document class that cannot be a root (construct.ts's rootClass): Flash
// Player 32's projectors, release and debug, run its script, trace
// TypeError #2023 with the class's local name, call no constructor, tell no
// UncaughtErrorEvent and stop, the movie that loaded it too.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-construct/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * The SWF of the class `name` in package `pkg` with `source`, run for
 * `frames` frames; `inner`, a SWF, is what it loads from any URL. What it
 * traced, the errors the host was told of, as their strings, and whether
 * the player halted.
 */
async function play(
  name: string,
  source: string,
  frames: number,
  { inner, host = true }: { inner?: Uint8Array; host?: boolean } = {},
): Promise<{ lines: string[]; told: string[]; halted: boolean; thrown: unknown }> {
  const lines: string[] = [];
  const raw: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: host ? (error) => raw.push(error) : undefined,
    url: "http://example.test/main.swf",
    realTime: null,
    debugger: true,
    fetch: async () =>
      inner
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)(name, source), frames, name), scripting);
  let thrown: unknown = null;
  try {
    await player.start();
    for (let i = 1; i < frames; i++) {
      await scripting.settled();
      player.tick();
      player.advance(1000);
    }
  } catch (error) {
    thrown = error;
  }

  const told = raw.map((error) => scripting.rt.toString(error as never));
  const halted = scripting.halted;
  player.destroy();
  return { lines, told, halted, thrown };
}

/** A class `name` of no display object's, whose script and constructor trace, and set a timer. */
const plain = (name: string, base = "") => `package {
  import flash.display.Shape;
  import flash.utils.setTimeout;
  public class ${name} ${base} {
    trace("static init");
    setTimeout(function ():void { trace("timer"); }, 1);
    public function ${name}() { trace("constructor"); }
  }
}
trace("script init");`;

test("a document class that is no Sprite is TypeError #2023, its constructor never called", {
  skip,
}, async () => {
  const { lines, told, halted } = await play("NotSprite", plain("NotSprite"), 3);

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class NotSprite$ must inherit from Sprite to link to the root.",
  ]);
  assert.equal(halted, true);
});

test("a display object that is no Sprite cannot be the root either", { skip }, async () => {
  const { lines, told } = await play("ShapeRoot", plain("ShapeRoot", "extends Shape"), 2);

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class ShapeRoot$ must inherit from Sprite to link to the root.",
  ]);
});

test("a host without onUncaught gets the error thrown from start", { skip }, async () => {
  const { lines, told, thrown, halted } = await play("Thrown", plain("Thrown"), 1, {
    host: false,
  });

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, []);
  assert.equal(halted, true);
  assert.ok(thrown !== null);
});

test("a loaded SWF's root that is no Sprite stops the movie that loaded it", {
  skip,
}, async () => {
  const inner = bare(compiler(out)("Inner", plain("Inner")), 1, "Inner");
  const { lines, told, halted } = await play(
    "Outer",
    `package {
      import flash.display.*;
      import flash.events.*;
      import flash.net.*;
      public class Outer extends Sprite {
        public function Outer() {
          var loader:Loader = new Loader();
          loader.contentLoaderInfo.addEventListener(Event.INIT, function (e:Event):void { trace("init"); });
          loader.contentLoaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR,
            function (e:UncaughtErrorEvent):void { trace("heard"); });
          loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR,
            function (e:UncaughtErrorEvent):void { trace("heard by the main SWF"); });
          var frame:int = 0;
          addEventListener(Event.ENTER_FRAME, function (e:Event):void { trace("frame " + ++frame); });
          loader.load(new URLRequest("inner.swf"));
        }
      }
    }`,
    6,
    { inner },
  );

  assert.equal(halted, true);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class Inner$ must inherit from Sprite to link to the root.",
  ]);
  // Its script ran; nothing of either SWF after it.
  const at = lines.indexOf("static init");
  assert.ok(at >= 0, lines.join("\n"));
  assert.deepEqual(lines.slice(at), ["static init", "script init"]);
});

test("nothing of the movie plays on once it halted: no listener, later load or sound", {
  skip,
}, async () => {
  const bad = bare(compiler(out)("Bad", plain("Bad")), 1, "Bad");
  const good = bare(
    compiler(out)(
      "Good",
      `package { import flash.display.Sprite; public class Good extends Sprite {
        public function Good() { trace("the later load"); } } }`,
    ),
    1,
    "Good",
  );
  const main = `package {
    import flash.display.*;
    import flash.events.*;
    import flash.media.Sound;
    import flash.net.URLRequest;
    public class Halting extends Sprite {
      public function Halting() {
        var sound:Sound = new Sound();
        sound.addEventListener(SampleDataEvent.SAMPLE_DATA, function (e:SampleDataEvent):void {
          for (var i:int = 0; i < 4096; i++) { e.data.writeFloat(0); e.data.writeFloat(0); }
        });
        sound.play();
        stage.addEventListener(MouseEvent.CLICK, function (e:Event):void { trace("click"); });
        stage.addEventListener(KeyboardEvent.KEY_DOWN, function (e:Event):void { trace("key"); });
        new Loader().load(new URLRequest("bad.swf"));
        new Loader().load(new URLRequest("good.swf"));
      }
    }
  }`;
  const lines: string[] = [];
  let playing = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: () => {},
    url: "http://example.test/main.swf",
    realTime: null,
    fetch: async (request) => ({
      bytes: request.url.endsWith("bad.swf") ? bad : good,
      status: 200,
      headers: [],
    }),
    audio: {
      decode: async () => {
        throw new Error("unexpected decode");
      },
      stream: () => {
        playing++;
        return {
          positionMs: 0,
          append() {},
          finish() {},
          setMix() {},
          stop() {
            playing--;
          },
        };
      },
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("Halting", main), 1, "Halting"), scripting);
  const at = { x: 5, y: 5, buttonDown: false, buttons: 0 };
  const input = () => {
    player.pointer?.handle("move", at);
    player.pointer?.handle("down", { ...at, buttonDown: true, buttons: 1 });
    player.pointer?.handle("up", at);
    player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  };
  await player.start();
  input();
  assert.deepEqual(lines.splice(0), ["click", "key"]);
  assert.equal(playing, 1);

  for (let i = 0; i < 4; i++) {
    await scripting.settled();
    player.tick();
  }

  input();
  assert.equal(scripting.halted, true);
  assert.deepEqual(lines, ["static init", "script init"]);
  assert.equal(playing, 0);
  player.destroy();
});
