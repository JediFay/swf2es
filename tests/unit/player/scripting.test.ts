// The player's AS3 half in node, without a renderer: a document class
// compiled in the oracle's container, loaded through the release
// codegen.wasm, constructed on the root with the timeline's children in
// place, its frame scripts run in frame order.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { readSwf, zlibCompress } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../oracle/oracle.ts";
import type {
  ButtonObject,
  Container,
  MovieClip,
  TextObject,
} from "../../../packages/player/dist/display/display.js";
import { readLibrary } from "../../../packages/player/dist/display/timeline.js";
import type {
  AirApplication,
  SocketEndpoints,
  SocketOptions,
} from "../../../packages/player/dist/hosts.js";
import { Player } from "../../../packages/player/dist/player.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { square } from "../../player/cases/common.ts";
import { bare, boundClip, innerSwf, scripted } from "../../player/cases.ts";
import { libraryAbcs } from "../../player/libraries.ts";
import { compiler, compileScripts } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";
import { framesSwf, timelineSwf } from "./scripting/name-order.ts";

// This package's own out directory: the player's tests run at the same time and use theirs.
const out = fileURLToPath(new URL("../out/player/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("the API version is the series' latest, or a root SWF version's, for the compiler and runtime alike", async () => {
  const application = { descriptor: "<application/>" } as unknown as AirApplication;
  const workerParent = { id: 1, post() {}, shared: [] };
  const cases: [
    options: {
      air?: boolean;
      apiVersion?: "latest" | "root" | number;
      swfVersion?: number;
      application?: AirApplication;
      workerParent?: typeof workerParent;
    },
    version: number,
  ][] = [
    [{}, 50],
    [{ apiVersion: "latest" }, 50],
    [{ air: true }, 51],
    // The oracle's harness, SWF 51, which the player's cases are pinned to.
    [{ apiVersion: 51 }, 50],
    [{ air: true, apiVersion: 51 }, 51],
    [{ apiVersion: 12 }, 12],
    [{ air: true, apiVersion: 12 }, 13],
    [{ apiVersion: 9 }, 0],
    [{ air: true, apiVersion: 9 }, 1],
    // The root's own, by its SWF version, as Flash runs it.
    [{ apiVersion: "root", swfVersion: 12 }, 12],
    [{ apiVersion: "root", swfVersion: 9 }, 0],
    [{ air: true, apiVersion: "root", swfVersion: 9 }, 1],
    [{ apiVersion: "root", swfVersion: 40 }, 50],
    // An AIR application stays at the latest until its descriptor's part is measured.
    [{ air: true, apiVersion: "root", swfVersion: 12, application }, 51],
    [{ air: true, apiVersion: 12, application }, 13],
    // A worker runs at the latest, as adl runs one, whatever it is asked.
    [{ apiVersion: "root", swfVersion: 12, workerParent }, 50],
    [{ air: true, apiVersion: 12, workerParent }, 51],
  ];
  for (const [options, version] of cases) {
    const scripting = new Scripting(await createCodegen(wasm), { realTime: null, ...options });
    assert.equal(scripting.rt.apiVersion, version, JSON.stringify(options));
    assert.equal(scripting.codegen.apiVersion, version);
  }

  const codegen = await createCodegen(wasm);
  assert.throws(
    () => new Scripting(codegen, { apiVersion: "root" }),
    /needs the root's swfVersion/,
  );
});

test("a document class is constructed on the root and its frame scripts run in order", {
  skip,
}, async () => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const abc = compileScripts(["Main"], out).get("Main") as Uint8Array;
  const player = new Player(scripted(abc), scripting);
  await player.start();

  // Constructed with frame 1's children in place, then frame 1's script.
  assert.deepEqual(lines, ["Main 1 2 1 box 10", "frame 1 1 10"]);
  const root = player.root;
  assert.ok(root.object);
  assert.equal(root.object.$display, root);
  // A main movie's document class is constructed on the stage; a Loader's content is not (see the oracle).
  assert.equal(root.parent, player.stage);
  assert.ok(player.stage.object);
  const box = root.depths.get(1) as MovieClip;
  assert.ok(box.object);
  assert.equal(box.currentFrame, 1);

  player.tick();
  assert.deepEqual(lines.slice(2), ["frame 2 2 50"]);
  // The loop back to frame 1 runs its script again; the box is the same object.
  player.tick();
  assert.deepEqual(lines.slice(3), ["frame 1 1 10"]);
  assert.equal(root.depths.get(1), box);
});

test("Socket uses a host connection and delivers data on player frames", { skip }, async () => {
  const compile = compiler(out);
  const root = compile(
    "SocketHostRoot",
    "package { import flash.display.Sprite; public class SocketHostRoot extends Sprite {} }",
  );
  const sent: Uint8Array[] = [];
  const closeCalls: number[] = [];
  let opened: ((endpoints?: SocketEndpoints) => void) | undefined;
  let received: ((bytes: Uint8Array, owned?: boolean) => void) | undefined;
  let remoteClose: (() => void) | undefined;
  let failed: ((message: string) => void) | undefined;
  const scripting = new Scripting(await createCodegen(wasm), {
    socket: {
      connect(host, port, events) {
        assert.equal(host, "example.test");
        assert.equal(port, 1234);
        opened = events.open;
        received = events.data;
        remoteClose = events.close;
        failed = events.error;
        return {
          send: (bytes) => sent.push(bytes),
          close: () => closeCalls.push(1),
        };
      },
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(root, 1, "SocketHostRoot"), scripting);
  await player.start();
  const rt = scripting.rt;
  const socket = rt.construct(rt.classNamed("flash.net::Socket")) as avm2.AsObject;
  const events: string[] = [];
  socket.$listeners = new Map(
    ["connect", "socketData", "close", "ioError"].map((type) => [
      type,
      [{ fn: { $f: () => events.push(type) }, capture: false, priority: 0 }],
    ]),
  );
  const call = (name: string, ...args: avm2.Value[]) =>
    rt.callProperty(socket, rt.publicName(name), ...args);
  const get = (name: string) => rt.getProperty(socket, rt.publicName(name));

  const ends = () =>
    ["localAddress", "localPort", "remoteAddress", "remotePort"].map((name) => get(name));

  assert.equal(get("connected"), false);
  assert.deepEqual(ends(), [null, 0, null, 0]);
  call("connect", "example.test", 1234);
  assert.equal(get("connected"), false);
  assert.deepEqual(ends(), ["", 0, "", 0]);
  opened?.({
    localAddress: "192.0.2.1",
    localPort: 50000,
    remoteAddress: "198.51.100.7",
    remotePort: 1234,
  });
  assert.deepEqual(events, []);
  assert.deepEqual(ends(), ["", 0, "", 0]);
  player.tick();
  assert.deepEqual(events, ["connect"]);
  assert.equal(get("connected"), true);
  assert.deepEqual(ends(), ["192.0.2.1", 50000, "198.51.100.7", 1234]);

  call("writeByte", 0x12);
  call("writeShort", 0x3456);
  assert.equal(get("bytesPending"), 3);
  call("flush");
  assert.deepEqual(
    sent.map((bytes) => [...bytes]),
    [[0x12, 0x34, 0x56]],
  );
  assert.equal(get("bytesPending"), 0);

  received?.(Uint8Array.from([0x41, 0x42]));
  assert.equal(get("bytesAvailable"), 0);
  player.tick();
  assert.deepEqual(events, ["connect", "socketData"]);
  assert.equal(get("bytesAvailable"), 2);
  assert.equal(call("readUnsignedByte"), 0x41);
  assert.equal(call("readUnsignedByte"), 0x42);

  // A host that reads into one buffer again before the frame comes: copied as they came.
  const reused = Uint8Array.from([0x43, 0x44]);
  received?.(reused);
  reused.fill(0);
  player.tick();
  assert.equal(call("readUnsignedByte"), 0x43);
  assert.equal(call("readUnsignedByte"), 0x44);
  // Bytes a host hands over are taken as they are.
  received?.(Uint8Array.from([0x45]), true);
  player.tick();
  assert.equal(call("readUnsignedByte"), 0x45);
  assert.deepEqual(events, ["connect", "socketData", "socketData", "socketData"]);
  events.length = 2;

  call("close");
  assert.equal(get("connected"), false);
  assert.deepEqual(ends(), [null, 0, null, 0]);
  assert.equal(closeCalls.length, 1);
  remoteClose?.();
  player.tick();
  assert.deepEqual(events, ["connect", "socketData"]);

  call("connect", "example.test", 1234);
  opened?.({ localAddress: "::1", localPort: 50001, remoteAddress: "::1", remotePort: 1234 });
  player.tick();
  remoteClose?.();
  player.tick();
  assert.deepEqual(events, ["connect", "socketData", "connect", "close"]);
  assert.equal(get("connected"), false);
  // The peer's close keeps them, as adl's does.
  assert.deepEqual(ends(), ["::1", 50001, "::1", 1234]);
  assert.equal(closeCalls.length, 1);

  call("connect", "example.test", 1234);
  failed?.("Error #2031: Socket Error.");
  player.tick();
  assert.deepEqual(events, ["connect", "socketData", "connect", "close", "ioError"]);
  assert.equal(closeCalls.length, 2);
  remoteClose?.();
  player.tick();
  assert.equal(events.length, 5);
  assert.deepEqual(ends(), ["", 0, "", 0]);

  // A host that does not know the ends, as a WebSocket relay's, leaves them unknown.
  call("connect", "example.test", 1234);
  opened?.();
  player.tick();
  assert.equal(get("connected"), true);
  assert.deepEqual(ends(), ["", 0, "", 0]);
});

// AIR's tcpNoDelay, as adl has it: false until set, then what was set, read
// back at any time and never refused. A connection takes it as connect() is
// called, as adl's showed in its timing (Nagle's 40 ms waits on a write,
// write, read exchange): set after that, while connecting or connected, it
// leaves the connection as it was and is taken by the next connect.
test("Socket's tcpNoDelay reaches the host as connect() is called", { skip }, async () => {
  const compile = compiler(out);
  const root = compile(
    "SocketNoDelayRoot",
    "package { import flash.display.Sprite; public class SocketNoDelayRoot extends Sprite {} }",
  );
  const asked: (SocketOptions | undefined)[] = [];
  let opened: (() => void) | undefined;
  let failed: ((message: string) => void) | undefined;
  const scripting = new Scripting(await createCodegen(wasm), {
    air: true,
    socket: {
      connect(_host, _port, events, options) {
        asked.push(options);
        opened = () => events.open();
        failed = events.error;
        return { send: () => {}, close: () => {} };
      },
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(root, 1, "SocketNoDelayRoot"), scripting);
  await player.start();
  const rt = scripting.rt;
  const socket = rt.construct(rt.classNamed("flash.net::Socket")) as avm2.AsObject;
  // Heard, or the failure below would be an unhandled ioError.
  socket.$listeners = new Map([
    ["ioError", [{ fn: { $f: () => {} }, capture: false, priority: 0 }]],
  ]);
  const call = (name: string, ...args: avm2.Value[]) =>
    rt.callProperty(socket, rt.publicName(name), ...args);
  const noDelay = () => rt.getProperty(socket, rt.publicName("tcpNoDelay"));
  const setNoDelay = (value: boolean) => rt.setProperty(socket, rt.publicName("tcpNoDelay"), value);

  assert.equal(noDelay(), false);
  // Never set: the host's own default.
  call("connect", "example.test", 1234);
  assert.deepEqual(asked, [undefined]);
  setNoDelay(true);
  assert.equal(noDelay(), true);
  opened?.();
  player.tick();
  assert.equal(rt.getProperty(socket, rt.publicName("connected")), true);
  setNoDelay(false);
  setNoDelay(true);
  assert.deepEqual(asked, [undefined]);
  call("close");
  assert.equal(noDelay(), true);

  call("connect", "example.test", 1234);
  opened?.();
  player.tick();
  setNoDelay(false);
  assert.equal(noDelay(), false);
  call("close");
  call("connect", "example.test", 1234);
  assert.deepEqual(asked, [undefined, { noDelay: true }, { noDelay: false }]);

  failed?.("Error #2031: Socket Error.");
  player.tick();
  assert.equal(noDelay(), false);
  setNoDelay(true);
  assert.equal(noDelay(), true);
  call("connect", "example.test", 1234);
  assert.deepEqual(asked.at(-1), { noDelay: true });
});

test("Mouse.hide and show set the host's cursor as a script calls them", { skip }, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("MouseVisibility"), 1, "MouseVisibility"), scripting);
  assert.ok(player.pointer);
  player.pointer.onCursor = (cursor) => lines.push(`cursor ${cursor}`);
  await player.start();

  // At once, between the script's own lines, and only when it changes.
  assert.deepEqual(lines, [
    "cursor none",
    "hidden",
    "hidden twice",
    "cursor default",
    "shown",
    "shown twice",
  ]);
});

test("Mouse.cursor and registered cursors set the host's cursor as a script sets them", {
  skip,
}, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compile("MouseCursorNatives"), 1, "MouseCursorNatives"),
    scripting,
  );
  assert.ok(player.pointer);
  player.pointer.onCursor = (cursor) => lines.push(`cursor ${describeCursor(cursor)}`);
  await player.start();

  // The refusals and MouseCursorData's own lines are the Flash case's; these show the host's
  // cursor changing at once, only when it changes, and Mouse.hide winning over a forced one.
  const shown = lines.filter((line) => !/threw|^(supports|data|hotSpot|frameRate)/.test(line));
  assert.deepEqual(shown, [
    "cursor auto",
    "cursor = arrow: arrow",
    "cursor pointer",
    "cursor = button: button",
    "cursor grab",
    "cursor = hand: hand",
    "cursor text",
    "cursor = ibeam: ibeam",
    "cursor default",
    "cursor = auto: auto",
    "cursor text",
    "cursor ibeam",
    "cursor none",
    "hidden, cursor button",
    "cursor pointer",
    "cursor default",
    "register mine: auto",
    // The first frame alone, with its hot spot.
    "cursor image 32x32 at 31,10",
    "cursor = mine: mine",
    "cursor default",
    "cursor image 32x32 at 31,10",
    "register mine again with no data: mine",
    "unregister other: mine",
    "cursor default",
    "unregister mine: auto",
    "cursor image 16x16 at 0,0",
    "cursor default",
    "register arrow: auto",
    "cursor pointer",
    "unregister button, never registered: button",
    "cursor default",
  ]);
});

/** A CSS cursor, its image as its PNG's size and its hot spot, as the host is given it. */
function describeCursor(cursor: string): string {
  const image = /^url\("data:image\/png;base64,([^"]+)"\) (\d+) (\d+), default$/.exec(cursor);
  if (!image) {
    return cursor;
  }

  const png = Buffer.from(image[1], "base64");
  return `image ${png.readUInt32BE(16)}x${png.readUInt32BE(20)} at ${image[2]},${image[3]}`;
}

test("an AS3 error tells a host the methods it was thrown in", { skip }, async () => {
  const source = `package {
    import flash.display.MovieClip;
    public class Main extends MovieClip {
      public var nothing:Object = null;
      public function Main() {
        addFrameScript(0, frame1);
      }
      private function frame1():void {
        a();
      }
      private function a():void { b(); }
      private function b():void { c(); }
      private function c():void { d(); }
      private function d():void { e(); }
      private function e():void { reachNothing(); }
      private function reachNothing():void {
        trace(nothing.field);
      }
    }
  }`;
  const errors: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("ErrorStack", source)), scripting);
  await player.start();

  assert.equal(errors.length, 1);
  assert.match(scripting.rt.toString(errors[0] as avm2.Value), /1009/);
  const stack = scripting.rt.stackOf(errors[0] as avm2.Value) ?? "";
  // The method that reached null first, and the frame script six calls out, past V8's usual ten frames.
  assert.match(stack.split("\n")[0], /reachNothing/);
  assert.match(stack, /frame1/);
  assert.equal(scripting.rt.stackOf("not an error"), null);
  // What the number stands for, which the release player's message leaves out.
  assert.match(scripting.rt.detailOf(errors[0] as avm2.Value) ?? "", /^Error #1009: Cannot access/);
  assert.equal(scripting.rt.detailOf("not an error"), null);
});

test("frame scripts that send their clip to each other's frame end in a stack overflow, not the page's", {
  skip,
}, async () => {
  // In a SWF of version 10 each goto runs a cycle inside the last; Flash nests
  // them till it gives up. The player throws AS3's Error #1023 at its depth.
  const source = `package {
    import flash.display.MovieClip;
    public class Bounce extends MovieClip {
      public function Bounce() {
        addFrameScript(0, function():void { gotoAndStop(2); }, 1, function():void { gotoAndStop(1); });
      }
    }
    public class Main extends MovieClip {}
  }`;
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(2, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("Bounce", source)),
      w.symbolClass([
        [0, "Main"],
        [2, "Bounce"],
      ]),
      w.place({ depth: 1, character: 2 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await assert.rejects(player.start(), (e: unknown) => {
    assert.match(scripting.rt.toString(e as avm2.Value), /1023/);
    return true;
  });
});

// Flash hangs on these (adl never finishes the frame): the scripts that run
// after the walk keep coming. The player's outermost pass of frame scripts
// runs at most 64 of a clip's, and 4096 in all, then takes the clips' frames
// as run: the frame ends, and the next runs none of them.
for (const [name, body, version, runs] of [
  [
    "Pong",
    "addFrameScript(0, function():void { trace(1); gotoAndStop(2); }, 1, function():void { trace(2); gotoAndStop(1); });",
    9,
    64,
  ],
  ["Again", "addFrameScript(0, again);", 9, 64],
  ["Again10", "addFrameScript(0, again);", 10, 64],
  // Each link's first frame makes the next, which registers its own.
  ["Chain", "new Link();", 9, 4096],
] as const) {
  test(`scripts after the walk that never stop end the frame: ${name}, version ${version}`, {
    skip,
    timeout: 120_000,
  }, async () => {
    const source = `package {
      import flash.display.MovieClip;
      public class ${name} extends MovieClip {
        public function ${name}() { stop(); }
        public function start():void { ${body} }
        public function again():void { trace("again"); addFrameScript(0, again); }
      }
      public class Link extends MovieClip {
        public function Link() { addFrameScript(0, function():void { trace("link"); new Link(); }); }
      }
      public class ${name}Main extends MovieClip {
        public var kid:MovieClip;
        public function ${name}Main() {
          addFrameScript(1, function():void { stop(); Object(kid).start(); trace("main 2"); });
        }
      }
    }`;
    const swf = w.swf({
      version,
      width: 20,
      height: 20,
      frameCount: 2,
      tags: [
        w.fileAttributes(true),
        w.sprite(2, 2, [w.showFrame(), w.showFrame(), w.end()]),
        w.doAbc(compiler(out)(name, source)),
        w.symbolClass([
          [0, `${name}Main`],
          [2, name],
        ]),
        w.place({ depth: 1, character: 2, name: "kid" }),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ],
    });
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), { print: (l) => lines.push(l) });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(swf, scripting);
    await player.start();
    player.tick();
    assert.equal(lines.filter((l) => l !== "main 2").length, runs);
    lines.length = 0;
    player.tick();
    assert.deepEqual(lines, []);
  });
}

// A script that registers itself again and makes a clip holding a button
// whose up state is a clip: the button's early frame, a pass of its own,
// takes the script and runs it in its walk, which makes another button, and
// so on, one pass inside the last. Each counts as one of the clip's 64.
test("a script that registers itself again around a button's early frame ends", {
  skip,
  timeout: 120_000,
}, async () => {
  const source = `package {
    import flash.display.MovieClip;
    public class Holder extends MovieClip {}
    public class Looper extends MovieClip {
      public function Looper() { addFrameScript(0, frame1); }
      public function frame1():void {
        trace("looper");
        addFrameScript(0, frame1);
        addChild(new Holder());
      }
    }
    public class LooperMain extends MovieClip {}
  }`;
  // Up state the clip, the others a square, at depth 1 and with no matrix.
  const button = w.tag(7, Uint8Array.of(2, 0, 0x01, 1, 0, 1, 0, 0, 0x0e, 7, 0, 1, 0, 0, 0, 0));
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      square(7, 0x3366cc),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      button,
      w.sprite(3, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.sprite(4, 1, [w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("Looper", source)),
      w.symbolClass([
        [0, "LooperMain"],
        [3, "Holder"],
        [4, "Looper"],
      ]),
      w.place({ depth: 1, character: 4 }),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (l) => lines.push(l) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  assert.ok(lines.length > 2 && lines.length <= 65, `${lines.length}`);
  lines.length = 0;
  player.tick();
  assert.deepEqual(lines, []);
});

test("a goto plays or stops as it happens, so the landing frame's script has the last word", {
  skip,
}, async () => {
  // adl (`goto-stops`): a deferred gotoAndStop from the clip's own script
  // stops it after the play() that follows, and gotoAndPlay from another
  // clip's script runs the landing frame's stop() inside the goto, so the
  // clip stays.
  const source = `package {
    import flash.display.MovieClip;
    public class Bound extends MovieClip {
      public function Bound() {
        addFrameScript(0, function():void { gotoAndStop(2); play(); },
          2, function():void { stop(); });
      }
    }
    public class Main extends MovieClip {
      public var bound:Bound;
      public function Main() {
        addFrameScript(1, function():void { bound.gotoAndPlay(3); });
      }
    }
  }`;
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(boundClip(compiler(out)("GotoStops", source), 10, 4), scripting);
  await player.start();
  const bound = (player.root as unknown as Container).children[0] as MovieClip;
  assert.deepEqual([bound.currentFrame, bound.playing], [2, false]);

  player.tick();
  assert.deepEqual([bound.currentFrame, bound.playing], [3, false]);

  player.tick();
  assert.deepEqual([bound.currentFrame, bound.playing], [3, false]);
});

test("a frame script's goto happens though the script throws after it, as in Flash", {
  skip,
}, async () => {
  // adl: the clip goes to frame 3 and runs its script there, the error reported apart.
  const source = `package {
    import flash.display.MovieClip;
    public class Bound extends MovieClip {
      public function Bound() {
        addFrameScript(0, function():void { gotoAndStop(3); throw new Error("after the goto"); },
          2, function():void { trace("script 3"); });
      }
    }
    public class Main extends MovieClip {
      public var bound:Bound;
    }
  }`;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(boundClip(compiler(out)("GotoThrows", source), 10, 4), scripting);
  await assert.rejects(player.start());
  const bound = (player.root as unknown as Container).children[0] as MovieClip;
  assert.equal(bound.currentFrame, 3);
  assert.deepEqual(lines, ["script 3"]);
});

test("a goto's caller goes on when a script its cycle runs throws, as in Flash", {
  skip,
}, async () => {
  // A goto from a listener, one a frame script queues, and one from another
  // clip's frame script each land on a script that throws. A SWF that loads
  // a level and goes to its first frame from a COMPLETE listener stalled
  // when the goto passed the level's error to it.
  const source = readFileSync(new URL("./GotoCycleThrows.as", import.meta.url), "utf8");
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.sprite(2, 4, [...Array.from({ length: 4 }, () => w.showFrame()), w.end()]),
      w.doAbc(compiler(out)("GotoCycleThrows", source)),
      w.symbolClass([
        [0, "Main"],
        [2, "Bound"],
      ]),
      w.place({ depth: 1, character: 2, name: "bound" }),
      ...Array.from({ length: 5 }, () => w.showFrame()),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  const errors: string[] = [];
  for (let frame = 2; frame <= 5; frame++) {
    try {
      player.tick();
    } catch (error) {
      errors.push(scripting.rt.toString(error as avm2.Value));
    }
  }

  // adl's output, the errors reported apart, each when its frame ends.
  assert.deepEqual(lines, [
    "Main listener, goto 2",
    "Bound script 2, goto 3",
    "Bound after its goto 2",
    "Bound script 3 throws",
    "Main listener after goto 3",
    "Main script 3, goto 4",
    "Bound script 4 throws",
    "Main script after goto 4",
    "Main listener, goto 3",
    "Bound script 3 throws",
    "Main listener after goto 3",
  ]);
  assert.deepEqual(errors, [
    "Error: from script 3",
    "Error: from script 4",
    "Error: from script 3",
  ]);
});

test("every error nothing caught is reported, and the listeners and constructors after it run, as in Flash", {
  skip,
}, async () => {
  // Main's first FRAME_CONSTRUCTED and EXIT_FRAME listeners throw, before
  // a second on Main and one on a Sprite off the display list; a listener
  // sends a clip to two frames whose scripts throw; the root's goto to its
  // second frame makes a Bad, whose constructor throws, then a Good.
  const source = readFileSync(new URL("./UncaughtErrors.as", import.meta.url), "utf8");
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(2, 3, [...Array.from({ length: 3 }, () => w.showFrame()), w.end()]),
      w.sprite(3, 1, [w.showFrame(), w.end()]),
      w.sprite(4, 1, [w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("UncaughtErrors", source)),
      w.symbolClass([
        [0, "Main"],
        [2, "Bound"],
        [3, "Bad"],
        [4, "Good"],
      ]),
      w.place({ depth: 1, character: 2, name: "bound" }),
      w.showFrame(),
      w.place({ depth: 2, character: 3 }),
      w.place({ depth: 3, character: 4 }),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const errors: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(scripting.rt.toString(error as avm2.Value)),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  for (let frame = 2; frame <= 4; frame++) {
    player.tick();
  }

  // adl's output and the errors it reported, in order.
  assert.deepEqual(lines, [
    "frameConstructed 1 throws",
    "frameConstructed 2",
    "exitFrame 1 throws",
    "exitFrame 2",
    "exitFrame other",
    "goto 2 and 3",
    "Bound script 2 throws",
    "Bound script 3 throws",
    "after both gotos 3",
    "next frame",
    "making Bad",
    "made Good",
    "after root goto 3",
  ]);
  assert.deepEqual(errors, [
    "Error: from frameConstructed",
    "Error: from exitFrame",
    "Error: from script 2",
    "Error: from script 3",
    "Error: from Bad",
  ]);
});

test("without onUncaught, a frame throws all its errors once it has ended", { skip }, async () => {
  // Two gotos from one listener, each landing on a script that throws.
  const source = readFileSync(new URL("./UncaughtThrown.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(boundClip(compiler(out)("UncaughtThrown", source), 10, 3), scripting);
  await player.start();
  let thrown: unknown = null;
  try {
    player.tick();
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof AggregateError);
  assert.deepEqual(
    thrown.errors.map((e) => scripting.rt.toString(e as avm2.Value)),
    ["Error: from script 2", "Error: from script 3"],
  );
  // The frame ran to its end, each goto's cycle with its EXIT_FRAME, before
  // it threw; the next has nothing to throw.
  assert.deepEqual(lines, ["exitFrame 1", "exitFrame 2", "exitFrame 3", "exitFrame 3"]);
  player.tick();
});

test("a listener's error never reaches the dispatcher, and the listeners after it run, as in Flash", {
  skip,
}, async () => {
  // Two listeners each to a script's dispatchEvent, a Loader's INIT and a
  // Timer's TIMER, the first of each throwing: dispatchEvent still returns
  // true, COMPLETE still comes, and the timer still stops after two.
  const source = readFileSync(new URL("./UncaughtListeners.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const errors: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    onUncaught: (error) => errors.push(scripting.rt.toString(error as avm2.Value)),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("UncaughtListeners", source), 1), scripting);
  await player.start();
  for (let frame = 2; frame <= 20; frame++) {
    await scripting.settled();
    player.tick();
  }

  // adl's output and the errors it reported, in order.
  assert.deepEqual(lines, [
    "x1 throws",
    "x2 ran",
    "dispatch returned true",
    "init1 throws",
    "init2",
    "complete",
    "timer1 throws 1",
    "timer2 1",
    "timer1 throws 2",
    "timer2 2",
    "timer complete false",
  ]);
  assert.deepEqual(errors, [
    "Error: from x1",
    "Error: from init1",
    "Error: from timer1",
    "Error: from timer1",
  ]);
});

test("a document class's constructor that throws is reported, and its SWF plays on, as in Flash", {
  skip,
}, async () => {
  // The main SWF's document class registers a frame script and a listener,
  // which tries a goto to a scene that does not exist, loads a SWF whose
  // document class throws and then an empty one, and throws itself.
  const compile = compiler(out);
  const inner = innerSwf(
    compile(
      "CtorThrowsInner",
      `package {
        import flash.display.MovieClip;
        public class Inner extends MovieClip {
          public function Inner() { trace("Inner throws"); throw new Error("from Inner"); }
        }
      }`,
    ),
    1,
  );
  const empty = [
    0x46, 0x57, 0x53, 10, 23, 0, 0, 0, 0, 0, 12, 1, 0, 0x44, 0x11, 8, 0, 0, 0, 0x40, 0, 0, 0,
  ];
  const source = `package {
    import flash.display.Loader;
    import flash.display.MovieClip;
    import flash.events.Event;
    import flash.system.LoaderContext;
    import flash.utils.ByteArray;
    public class Main extends MovieClip {
      public function Main() {
        addFrameScript(0, function():void { trace("script 1"); });
        var n:int = 0;
        addEventListener(Event.ENTER_FRAME, function(e:Event):void {
          n++;
          if (n <= 2) trace("enter", n);
          if (n == 1) {
            try { gotoAndStop(1, "noscene"); } catch (e:Error) { trace("caught", e.errorID); }
          }
        });
        load("A", [${Array.from(inner).join(",")}]);
        load("B", [${empty.join(",")}]);
        trace("Main throws");
        throw new Error("from Main");
      }
      private function load(name:String, bytes:Array):void {
        var swf:ByteArray = new ByteArray();
        for each (var b:int in bytes) {
          swf.writeByte(b);
        }
        var loader:Loader = new Loader();
        loader.contentLoaderInfo.addEventListener(Event.INIT, function(e:Event):void { trace("init", name, loader.content != null); });
        loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void { trace("complete", name); });
        var context:LoaderContext = new LoaderContext();
        context.allowCodeImport = true;
        loader.loadBytes(swf, context);
      }
    }
  }`;
  const run = async (hook: boolean) => {
    const lines: string[] = [];
    const errors: string[] = [];
    const scripting: Scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      onUncaught: hook
        ? (error) => errors.push(scripting.rt.toString(error as avm2.Value))
        : undefined,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(compile("CtorThrows", source), 1), scripting);
    const thrown = (run: () => void) => {
      try {
        run();
      } catch (error) {
        errors.push(scripting.rt.toString(error as avm2.Value));
      }
    };
    await player.start().catch((error: unknown) => {
      errors.push(scripting.rt.toString(error as avm2.Value));
    });
    for (let frame = 2; frame <= 4; frame++) {
      await scripting.settled();
      thrown(() => player.tick());
    }

    return { lines, errors };
  };

  // adl's output: the first frame's script still runs, before the first
  // ENTER_FRAME; a goto's own error, #2108, still reaches its caller; the
  // load whose document class throws has no INIT or COMPLETE, and the next
  // still comes.
  const lines = [
    "Main throws",
    "script 1",
    "enter 1",
    "caught 2108",
    "Inner throws",
    "init B true",
    "complete B",
    "enter 2",
  ];
  // adl reports Main's error, and prints Inner's as its debugger does.
  const errors = ["Error: from Main", "Error: from Inner"];
  assert.deepEqual(await run(true), { lines, errors });
  // Without the hook, start() throws Main's once the first frame has ended.
  assert.deepEqual(await run(false), { lines, errors });
});

for (const [name, body, expected] of [
  [
    "RootSelfRemove",
    `stage.removeChild(this);
        trace("ctor end parent " + (parent != null));`,
    [
      "removed stage true parent true",
      "removedFromStage stage true parent true",
      "ctor end parent false",
      "added stage false parent false",
    ],
  ],
  [
    "RootRemoveInAdded",
    `addEventListener("added", function(e:Event):void {
          parent.removeChild(e.currentTarget as Sprite);
          trace("after remove parent " + (parent != null));
        });
        trace("ctor end");`,
    [
      "ctor end",
      "added stage true parent true",
      "removed stage true parent true",
      "removedFromStage stage true parent true",
      "after remove parent false",
    ],
  ],
  [
    "RootThrows",
    `loaderInfo.addEventListener("init", function(e:Event):void { trace("init"); });
        loaderInfo.addEventListener("complete", function(e:Event):void { trace("complete"); });
        addEventListener("enterFrame", function(e:Event):void {
          if (++frames == 2) trace("enterFrame 2");
        });
        trace("throwing");
        throw new Error("boom");`,
    ["throwing", "complete", "enterFrame 2"],
  ],
] as const) {
  test(`a main SWF's root is told it was added as adl tells it: ${name}`, { skip }, async () => {
    const lines: string[] = [];
    const errors: string[] = [];
    const scripting: Scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      onUncaught: (error) => errors.push(scripting.rt.toString(error as avm2.Value)),
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const abc = compiler(out)(
      name,
      `package {
    import flash.display.Sprite;
    import flash.events.Event;
    public class ${name} extends Sprite {
      private var frames:int = 0;
      public function ${name}() {
        for each (var t:String in ["added", "addedToStage", "removed", "removedFromStage"]) {
          addEventListener(t, function(e:Event):void {
            trace(e.type + " stage " + (stage != null) + " parent " + (parent != null));
          });
        }
        ${body}
      }
    }
  }`,
    );
    const player = new Player(bare(abc, 1, name), scripting);
    await player.start();
    player.tick();
    player.tick();

    // adl, the SWF as AIR's main content; a root its constructor or its
    // own ADDED listener took off the stage gets no ADDED_TO_STAGE, and
    // one whose constructor threw no INIT, though COMPLETE comes.
    assert.deepEqual(lines, expected);
    assert.deepEqual(errors, name === "RootThrows" ? ["Error: boom"] : []);
  });
}

test("an onUncaught that throws stops no listener, and its error comes when the frame ends", {
  skip,
}, async () => {
  const source = `package {
    import flash.display.MovieClip;
    import flash.events.Event;
    public class Main extends MovieClip {
      public function Main() {
        addEventListener(Event.EXIT_FRAME, function(e:Event):void { trace("first throws"); throw new Error("from first"); });
        addEventListener(Event.EXIT_FRAME, function(e:Event):void { trace("second"); });
      }
    }
  }`;
  const lines: string[] = [];
  const reported: unknown[] = [];
  const hookError = new Error("from the hook");
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => {
      reported.push(error);
      throw hookError;
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("HookThrows", source), 1), scripting);
  await assert.rejects(player.start(), (error) => error === hookError);
  assert.deepEqual(lines, ["first throws", "second"]);
  assert.equal(reported.length, 1);
});

test("scripts that catch the stack overflow of their goto cycles stop soon, not after millions of runs", {
  skip,
}, async () => {
  // Two clips that send each other to the other frame, at once, as a goto on
  // another clip is: each cycle runs inside the last, and each script
  // catches the overflow, which must not set the cycles going again.
  const source = readFileSync(new URL("./CaughtOverflow.as", import.meta.url), "utf8");
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(2, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("CaughtOverflow", source)),
      w.symbolClass([
        [0, "Main"],
        [2, "Bound"],
      ]),
      w.place({ depth: 1, character: 2, name: "a" }),
      w.place({ depth: 2, character: 2, name: "b" }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  const runs = Number(lines.at(-1)?.split(" ")[1]);
  // The chain to the overflow, then the frame's own pass, bounded by its
  // rounds, not cycles started over.
  assert.ok(runs > 256 && runs < 10000, `${runs} runs`);
});

test("a bitmap a timeline places is a Bitmap, its bound class its data's with HasImage alone", {
  skip,
}, async () => {
  const compile = compiler(out);
  const data = compile(
    "PlacedData",
    'package { import flash.display.BitmapData; public class PlacedData extends BitmapData { public function PlacedData(w:int = -1, h:int = -1) { super(w, h); trace("data", w, h, arguments.length); } } }',
  );
  const root = compile(
    "PlacedRoot",
    "package { import flash.display.*; import flash.utils.*; public class PlacedRoot extends Sprite { public function PlacedRoot() { var b:Bitmap = getChildAt(0) as Bitmap; trace(getQualifiedClassName(b.bitmapData), b.bitmapData.width, b.bitmapData.getPixel32(1, 0).toString(16)); } } }",
  );
  // The same, its first frame empty: a jump to frame 2 places the bitmap.
  const seeking = compile(
    "SeekRoot",
    "package { import flash.display.*; import flash.utils.*; public class SeekRoot extends MovieClip { public function SeekRoot() { gotoAndStop(2); var b:Bitmap = getChildAt(0) as Bitmap; trace(getQualifiedClassName(b.bitmapData), b.bitmapData.width); } } }",
  );
  const pixels = Uint8Array.from([0xff, 1, 2, 3, 0x80, 0x40, 0x20, 0x10]);
  const bitmapSwf = (hasImage: boolean, seek = false) =>
    w.swf({
      width: 100,
      height: 50,
      frameCount: seek ? 2 : 1,
      tags: [
        w.fileAttributes(true),
        w.tag(36, Uint8Array.from([1, 0, 5, 2, 0, 1, 0, ...zlibCompress(pixels)]), true),
        w.doAbc(data, "PlacedData"),
        w.doAbc(seek ? seeking : root, seek ? "SeekRoot" : "PlacedRoot"),
        w.symbolClass([
          [1, "PlacedData"],
          [0, seek ? "SeekRoot" : "PlacedRoot"],
        ]),
        ...(seek ? [w.showFrame()] : []),
        w.place({ depth: 1, character: 1, hasImage: hasImage || undefined }),
        w.showFrame(),
        w.end(),
      ],
    });

  const run = async (hasImage: boolean, seek = false) => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      debugger: true,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bitmapSwf(hasImage, seek), scripting);
    const error = await player.start().then(
      () => null,
      (e: unknown) => scripting.rt.toString(e as avm2.Value),
    );
    return { lines, error };
  };

  // As Flash Pro places one: the class constructed with (1, 1), the pixels its own.
  assert.deepEqual(await run(true), {
    lines: ["data 1 1 2", "PlacedData 2 807f4020"],
    error: null,
  });
  // A jump to the frame that places it constructs it alike.
  assert.deepEqual(await run(true, true), { lines: ["data 1 1 2", "PlacedData 2"], error: null });
  // Without HasImage Flash takes the class for a display object's: constructed bare, then refused.
  const bare = await run(false);
  assert.deepEqual(bare.lines, ["data -1 -1 0"]);
  assert.equal(
    bare.error,
    "TypeError: Error #2022: Class PlacedData$ must inherit from DisplayObject to link to a symbol.",
  );
});

// The rounds of a frame's scripts: another round runs when a script made
// something else's due, and is left out when nothing a round reads changed
// (display.ts's scriptWork). In version 9, where a goto runs no cycle of
// its own, each way a script can make another clip's script due shows in
// the rounds.
// Clip, of 4 frames, the fourth placing a Kid, each frame's script traced;
// on its second frame, the clip after a, named for what it does, sends a,
// whose script ran, to a frame, or makes a Kid with `new`, and adds it or
// not. Each makes a script due after the walk passed its clip, which runs
// after the walk, with the scripts registered as scripts ran, in the
// order adl runs them.
const SOURCE = readFileSync(new URL("./Rounds.as", import.meta.url), "utf8");

/** A version 9 root of a Clip "a" and one named `second` after it. */
function roundsSwf(abc: Uint8Array, second: string): Uint8Array {
  return w.swf({
    version: 9,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(3, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 4, [
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.place({ depth: 1, character: 3, name: "kid" }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [2, "Clip"],
        [3, "Kid"],
      ]),
      w.place({ depth: 1, character: 2, name: "a" }),
      w.place({ depth: 2, character: 2, name: second }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

for (const [second, due] of [
  // A clip's frame moved.
  ["goto", ["a 3"]],
  // That, and a child placed and made alive.
  ["place", ["a 4", "kid kid"]],
  // A clip made alive, with `new`, off the list, and on it.
  ["make", ["kid make"]],
  ["add", ["kid add"]],
] as const) {
  test(`a script that makes another's due has it run after the walk: ${second}`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), { print: (l) => lines.push(l) });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(roundsSwf(compiler(out)("Rounds", SOURCE), second), scripting);
    await player.start();
    assert.deepEqual(lines.splice(0), ["a 1", `${second} 1`]);

    player.tick();
    assert.deepEqual(lines.splice(0), ["main 2", "a 2", `${second} 2`, ...due]);

    player.tick();
    assert.deepEqual(lines, []);
  });
}

// Clips a, c and b in that order, each a Hop of three frames: c stops on
// its first, whose script ran, and a's second sends it to its third. In a
// SWF of version 9 the goto runs no cycle: c, with no script due as the
// walk began, runs its third frame's after the walk, after b's, as adl
// has it; from version 10 the goto's cycle runs it, and b's with it.
const HOP = `package {
  import flash.display.MovieClip;
  public dynamic class Hop extends MovieClip {
    public function Hop() {
      addFrameScript(0, function():void { trace(name, 1); if (name == "c") stop(); },
        1, function():void {
          trace(name, 2);
          stop();
          if (name == "a") MovieClip(parent.getChildByName("c")).gotoAndStop(3);
        },
        2, function():void { trace(name, 3); stop(); });
    }
  }
  public dynamic class HopMain extends MovieClip {
    public function HopMain() { addFrameScript(1, function():void { stop(); }); }
  }
}`;

for (const version of [9, 10]) {
  test(`a goto has a clip not due run its script, version ${version}`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), { print: (l) => lines.push(l) });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const swf = w.swf({
      version,
      width: 20,
      height: 20,
      frameCount: 2,
      tags: [
        w.fileAttributes(true),
        w.sprite(2, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
        w.doAbc(compiler(out)("Hop", HOP)),
        w.symbolClass([
          [0, "HopMain"],
          [2, "Hop"],
        ]),
        w.place({ depth: 1, character: 2, name: "a" }),
        w.place({ depth: 2, character: 2, name: "c" }),
        w.place({ depth: 3, character: 2, name: "b" }),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ],
    });
    const player = new Player(swf, scripting);
    await player.start();
    assert.deepEqual(lines.splice(0), ["a 1", "c 1", "b 1"]);

    player.tick();
    assert.deepEqual(lines, version < 10 ? ["a 2", "b 2", "c 3"] : ["a 2", "c 3", "b 2"]);
  });
}

test("a goto has a clip of version 9 under one of version 10 run its script after the walk", {
  skip,
}, async () => {
  // As the Hop tests, with c the root of a SWF of version 9 loaded between a
  // and b, which are of version 10: a's goto runs no cycle for c, whose
  // script runs after the walk, after b's, as adl has it.
  const inner = w.swf({
    version: 9,
    width: 20,
    height: 20,
    frameCount: 3,
    tags: [w.fileAttributes(true), w.showFrame(), w.showFrame(), w.showFrame(), w.end()],
  });
  const source = `package {
    import flash.display.Loader;
    import flash.display.MovieClip;
    import flash.events.Event;
    import flash.system.LoaderContext;
    import flash.utils.ByteArray;
    public dynamic class MixMain extends MovieClip {
      public function MixMain() {
        var bytes:ByteArray = new ByteArray();
        for each (var b:int in [${Array.from(inner).join(",")}]) {
          bytes.writeByte(b);
        }
        var loader:Loader = new Loader();
        loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
          var c:MovieClip = MovieClip(loader.content);
          c.stop();
          c.addFrameScript(2, function():void { trace("c 3"); c.stop(); });
          MovieClip(getChildByName("a")).play();
          MovieClip(getChildByName("b")).play();
          trace("loaded");
        });
        var context:LoaderContext = new LoaderContext();
        context.allowCodeImport = true;
        loader.loadBytes(bytes, context);
        addChildAt(loader, 1);
      }
    }
    public dynamic class Mix extends MovieClip {
      public function Mix() {
        addFrameScript(0, function():void { stop(); },
          1, function():void {
            trace(name, 2);
            stop();
            if (name == "a") MovieClip(Loader(parent.getChildAt(1)).content).gotoAndStop(3);
          });
      }
    }
  }`;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (l) => lines.push(l) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = w.swf({
    version: 10,
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(2, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("Mix", source)),
      w.symbolClass([
        [0, "MixMain"],
        [2, "Mix"],
      ]),
      w.place({ depth: 1, character: 2, name: "a" }),
      w.place({ depth: 2, character: 2, name: "b" }),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, scripting);
  await player.start();
  for (let i = 0; i < 20 && !lines.includes("b 2"); i++) {
    await scripting.settled();
    player.tick();
  }

  assert.deepEqual(lines, ["loaded", "a 2", "b 2", "c 3"]);
});

test("a frame whose scripts change nothing a round reads takes one round", {
  skip,
}, async () => {
  const source = `package {
    import flash.display.MovieClip;
    public class Quiet extends MovieClip {
      public var n:int = 0;
      public function Quiet() {
        addFrameScript(0, function():void { n++; }, 1, function():void { n++; });
      }
    }
  }`;
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const abc = compiler(out)("Quiet", source);
  const player = new Player(
    w.swf({
      width: 20,
      height: 20,
      frameCount: 2,
      tags: [
        w.fileAttributes(true),
        w.doAbc(abc),
        w.symbolClass([[0, "Quiet"]]),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ],
    }),
    scripting,
  );
  await player.start();

  // The root's script runs, and changes nothing a round reads: no second
  // round walks the list. Each walk, the tick's and each round's, starts
  // with the orphans. The checked build runs the round left out anyway, to
  // see that it finds nothing, and walks each round and each tick twice,
  // what is marked and all, to see that they agree.
  let walks = 0;
  const eachOrphanRoot = scripting.lifecycle.eachOrphanRoot.bind(scripting.lifecycle);
  scripting.lifecycle.eachOrphanRoot = (f) => {
    walks++;
    eachOrphanRoot(f);
  };
  for (let i = 0; i < 4; i++) {
    player.tick();
  }

  assert.equal(walks, Scripting.checkRounds ? 24 : 8);
  const n = scripting.rt.getProperty(
    player.root.object as avm2.AsObject,
    avm2.qname(avm2.publicNs, "n"),
  );
  assert.equal(n, 5);
});

test("destroy closes the open connections, aborts the fetches and closes the audio host", async () => {
  const closed: string[] = [];
  let aborted: AbortSignal | null = null;
  let audioClosed = 0;
  const remote: { close?: () => void; error?: (message: string) => void } = {};
  const scripting = new Scripting(await createCodegen(wasm), {
    socket: {
      connect(host, _port, events) {
        if (host === "peer-closes") {
          remote.close = events.close;
        }

        if (host === "refused") {
          remote.error = events.error;
        }

        return { send: () => {}, close: () => closed.push(`socket ${host}`) };
      },
    },
    webSocket: {
      connect: (url) => ({ send: () => {}, close: () => closed.push(`webSocket ${url}`) }),
    },
    fetch: (_request, signal) => {
      aborted = signal;
      return new Promise(() => {});
    },
    audio: {
      decode: () => Promise.reject(new Error("no device")),
      close() {
        // Even a throwing host must find the page's handles detached.
        assert.ok(scripting.lifetime.aborted);
        audioClosed++;
      },
    },
  });
  const events = { open() {}, data() {}, close() {}, error() {} };
  const wsEvents = { open() {}, message() {}, close() {}, error() {}, certificateError() {} };
  assert.ok(scripting.socket && scripting.webSocket && scripting.fetch);
  scripting.socket.connect("open", 1, events);
  scripting.socket.connect("closed-here", 1, events).close();
  scripting.socket.connect("peer-closes", 1, events);
  remote.close?.();
  // Refused, with no close after it: nothing left for destroy to close.
  scripting.socket.connect("refused", 1, events);
  remote.error?.("Error #2031: Socket Error.");
  scripting.webSocket.connect("ws://open.test/", [], wsEvents);
  void scripting.fetch(
    { url: "http://a.test/", method: "GET", headers: [], body: null },
    new AbortController().signal,
  );
  assert.deepEqual(closed, ["socket closed-here"]);

  scripting.destroy();
  // Only what neither end had closed, once each, however often destroyed.
  scripting.destroy();
  assert.deepEqual(closed, ["socket closed-here", "socket open", "webSocket ws://open.test/"]);
  assert.equal((aborted as AbortSignal | null)?.aborted, true);
  assert.equal(audioClosed, 1);
  assert.ok(scripting.destroyed);
});

test("a button's state that holds the button stays where it is, its #2150 reported", {
  skip,
}, async () => {
  // adl (`button-cycle`): the setter of the state shown reports #2150 as an
  // error nothing caught and returns, the state set; the state stays in its
  // container, not the button's child. Made one, the walks of each frame
  // came back to the button without end.
  const source = readFileSync(new URL("./ButtonCycle.as", import.meta.url), "utf8");
  const abc = compiler(out)("ButtonCycle", source);
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => lines.push(`uncaught ${scripting.rt.toString(error as avm2.Value)}`),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "ButtonCycle"), scripting);
  await player.start();
  for (let frame = 1; frame <= 3; frame++) {
    player.tick();
  }

  const cycle = "uncaught ArgumentError: Error #2150";
  assert.deepEqual(lines, [
    cycle,
    "off: set; a.parent null upState is a true",
    cycle,
    "on: set; b.parent is this true upState is b true",
    "on: over set",
    "frame 1 a.parent null b.parent is this true b in stage true",
    "frame 2 a.parent null b.parent is this true b in stage true",
    "added under the cycles",
    "frame 3 a.parent null b.parent is this true b in stage true",
  ]);
});

async function inputRender() {
  const lines: string[] = [];
  let now = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: () => now,
    maxTouchPoints: 1,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("InputRender"), 1, "InputRender", 400, 300),
    scripting,
  );
  await player.start();
  lines.length = 0;
  const cursor = player.root.children.find((child) => child.name === "cursor");
  assert.ok(cursor);

  return {
    player,
    scripting,
    cursor,
    take: () => lines.splice(0),
    command: (op: string) =>
      scripting.rt.callProperty(player.root.object, scripting.rt.publicName("command"), op),
    advance: (dt = 0) => {
      now += dt;
      return player.advance(dt);
    },
  };
}

test("input redraws prepare RENDER after the handler, coalescing moves without a timeline frame", {
  skip,
}, async (t) => {
  const { player, scripting, cursor, take, advance } = await inputRender();
  t.after(() => player.destroy());
  const frame = scripting.frames;
  assert.equal(player.frameRate, 5);
  player.pointer?.post({ x: 10, y: 20 });
  player.pointer?.post({ x: 30, y: 40 });
  assert.deepEqual(take(), []);
  assert.equal(advance(10), 0);
  assert.deepEqual(take(), ["mouseMove begin", "mouseMove end", "render 30,40"]);
  assert.equal(cursor.matrix.tx, 30);
  assert.equal(cursor.matrix.ty, 40);
  assert.equal(scripting.frames, frame);

  player.pointer?.handle("move", { x: 50, y: 60 });
  assert.deepEqual(take(), ["mouseMove begin", "mouseMove end"]);
  assert.equal(advance(10), 0);
  assert.deepEqual(take(), ["render 50,60"]);
  assert.equal(scripting.frames, frame);
  assert.equal(advance(10), 0);
  assert.deepEqual(take(), []);
});

test("invalidate without updateAfterEvent still waits for a timeline frame", {
  skip,
}, async (t) => {
  const { player, scripting, cursor, take, command, advance } = await inputRender();
  t.after(() => player.destroy());
  command("noUpdate");
  player.pointer?.post({ x: 30, y: 40 });
  assert.equal(advance(), 0);
  assert.deepEqual(take(), ["mouseMove begin", "mouseMove end"]);
  assert.equal(scripting.invalidated, true);
  assert.equal(cursor.matrix.tx, 0);
  assert.equal(cursor.matrix.ty, 0);
  assert.equal(advance(200), 1);
  assert.deepEqual(take(), ["frame", "render 30,40"]);
  assert.equal(scripting.invalidated, false);
});

test("keyboard and touch redraw requests also prepare RENDER between frames", {
  skip,
}, async (t) => {
  const { player, scripting, take, advance } = await inputRender();
  t.after(() => player.destroy());
  const frame = scripting.frames;
  player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  assert.deepEqual(take(), ["keyDown begin", "keyDown end"]);
  assert.equal(advance(), 0);
  assert.deepEqual(take(), ["render 0,0"]);

  scripting.inputMode = "touchPoint";
  scripting.mapTouchToMouse = false;
  player.touch?.handle("begin", { id: 1, primary: true, x: 10, y: 20 });
  player.touch?.post({ id: 1, primary: true, x: 30, y: 40 });
  player.touch?.post({ id: 1, primary: true, x: 50, y: 60 });
  assert.equal(advance(), 0);
  assert.deepEqual(take(), ["touchMove begin", "touchMove end", "render 0,0"]);
  assert.equal(scripting.frames, frame);
});

test("a requested redraw applies scrollRect even without a RENDER broadcast", {
  skip,
}, async (t) => {
  const { player, scripting, cursor, take, command, advance } = await inputRender();
  t.after(() => player.destroy());
  command("noInvalidate");
  command("scroll");
  assert.equal(cursor.scroll, null);
  player.pointer?.post({ x: 30, y: 40 });
  assert.equal(advance(), 0);
  assert.deepEqual(take(), ["mouseMove begin", "mouseMove end"]);
  assert.equal(scripting.invalidated, false);
  assert.deepEqual(cursor.scroll, { xMin: 10, yMin: 20, xMax: 40, yMax: 60 });
});

test("a frame consumes its redraw request without consuming a later invalidation", {
  skip,
}, async (t) => {
  const { player, scripting, take, command, advance } = await inputRender();
  t.after(() => player.destroy());
  command("requestInFrame");
  command("invalidateOnRender");
  assert.equal(advance(200), 1);
  assert.deepEqual(take(), ["frame", "render 0,0"]);
  assert.equal(scripting.invalidated, true);
  assert.equal(advance(), 0);
  assert.equal(advance(), 0);
  assert.deepEqual(take(), []);
  assert.equal(advance(200), 1);
  assert.deepEqual(take(), ["frame", "render 0,0"]);
});

test("a timer's intermediate render consumes its request without a second broadcast", {
  skip,
}, async (t) => {
  const { player, scripting, take, command, advance } = await inputRender();
  t.after(() => player.destroy());
  command("invalidateOnRender");
  command("timer");
  const frame = scripting.frames;
  assert.equal(advance(20), 0);
  assert.deepEqual(take(), ["timer begin", "timer end", "render 0,0"]);
  assert.equal(scripting.invalidated, true);
  assert.equal(advance(), 0);
  assert.deepEqual(take(), []);
  assert.equal(scripting.frames, frame);
});

test("RENDER reaches only objects currently on stage", {
  skip,
}, async (t) => {
  const source = readFileSync(new URL("./RenderMembership.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("RenderMembership", source), 1, "RenderMembership"),
    scripting,
  );
  t.after(() => player.destroy());
  await player.start();
  lines.length = 0;
  player.tick();
  assert.deepEqual(
    lines.filter((line) => line.startsWith("R:")),
    ["R:root", "R:stage", "R:on", "R:hidden"],
  );
  assert.equal(lines.filter((line) => line.startsWith("E:")).length, 7);
  scripting.rt.callProperty(player.root.object, scripting.rt.publicName("swap"));
  lines.length = 0;
  player.tick();
  assert.deepEqual(
    lines.filter((line) => line.startsWith("R:")),
    ["R:root", "R:stage", "R:hidden", "R:offChild"],
  );
  assert.equal(lines.filter((line) => line.startsWith("E:")).length, 7);
});

test("addFrameScript takes what is no function as null, clearing the frame's script", {
  skip,
}, async () => {
  const source = `package {
    import flash.display.MovieClip;
    public class Main extends MovieClip {
      public function Main() {
        addFrameScript(0, frame1, 1, frame2, 2, frame3);
        addFrameScript(1, "primitive", 2, null);
      }
      private function frame1():void { trace("frame 1"); }
      private function frame2():void { trace("frame 2"); }
      private function frame3():void { trace("frame 3"); }
    }
  }`;
  const lines: string[] = [];
  const errors: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("FrameScriptValues", source), 3), scripting);
  await player.start();
  player.tick();
  player.tick();

  assert.deepEqual(lines, ["frame 1"]);
  assert.deepEqual(errors, []);
});

test("a symbol a script makes has its first frame placed before its constructor runs", {
  skip,
}, async () => {
  // As Flash (Ruffle's displayobject_early_init): before super() the
  // children are counted, not yet made; super() makes them.
  const main = `package {
    import flash.display.MovieClip;
    import flash.utils.getDefinitionByName;
    public class Main extends MovieClip {
      public function Main() { new (getDefinitionByName("Child") as Class)(); }
    }
  }`;
  const child = `package {
    import flash.display.MovieClip;
    public class Child extends MovieClip {
      public function Child() {
        trace("before", numChildren, getChildAt(0));
        super();
        trace("after", numChildren, getChildAt(0));
      }
    }
  }`;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(compiler(out)("EarlyChildren", main)),
      w.doAbc(compiler(out)("Child", child)),
      w.symbolClass([
        [0, "Main"],
        [2, "Child"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, scripting);
  await player.start();

  assert.deepEqual(lines, ["before 1 null", "after 1 [object Shape]"]);
});

test("an event dispatched again whose clone is null is a TypeError #2007", { skip }, async () => {
  // As Flash (Ruffle's event_clone_error_redispatch): a dispatched event goes out again as its clone.
  const source = readFileSync(new URL("./NullClone.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("NullClone", source), 1), scripting);
  await player.start();

  assert.deepEqual(lines, ["cloned", "2007"]);
});

// Flash Player 32's projector, and adl, name what a timeline places as it
// places it, a placed clip's first frame then too, depth first, before the
// document class's field initializers run (scripting/name-order.ts).
test("a timeline names what it places, its clips' first frames depth first, before field initializers", {
  skip,
}, async () => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(timelineSwf(compiler(out)), scripting);
  try {
    await player.start();
    assert.deepEqual(lines, [
      "early instance10",
      "child 0 instance1 [instance2 [instance3] [instance4]] [instance5]",
      "child 1 instance6",
      "child 2 named [instance7] [instance8]",
      "child 3 instance9",
      "new instance11",
    ]);
  } finally {
    player.destroy();
  }
});

// Flash Player 32's projector names what a frame places before its
// ENTER_FRAME, a placed clip's first frame too, and a place a frame removes
// at once takes its names; a button's states are named as it is made. A
// goto names each place its frames replay, in their order, the ones it
// keeps no child of too: past a clip placed and removed between, and on a
// rewind, a timeline's own loop among them, past the frames' places of the
// children it kept. adl numbers
// them all the same, two higher, its harness's Loader and root first.
const FRAMES: Record<number, string[]> = {
  "1": [
    "ctor early instance6 new instance13 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance14 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "enter 2 new instance22 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 null null]",
    "exit 2 new instance23 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21]",
    "enter 3 new instance27 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21 null]",
    "exit 3 new instance28 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21 instance24[instance25 instance26]]",
  ],
  "3": [
    "ctor early instance6 new instance13 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance14 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance28 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "enter 2 new instance22 rewound | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance29 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
  ],
  "4": [
    "ctor early instance6 new instance13 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 3 new instance24 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance14[instance15 instance16] instance20 instance21[instance22 instance23]]",
    "after goto new instance25 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance14[instance15 instance16] instance20 instance21[instance22 instance23]]",
  ],
  "5": [
    "ctor early instance6 new instance13 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance14 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "enter 2 new instance22 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 null null]",
    "exit 2 new instance23 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21]",
    "enter 3 new instance27 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21 null]",
    "exit 3 new instance28 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5 instance15[instance16 instance17] instance21 instance24[instance25 instance26]]",
    "enter 1 new instance34 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
    "exit 1 new instance35 | root1[instance1[instance2 instance3] instance4(instance7[instance8 instance9] instance10 instance11 instance12) instance5]",
  ],
};

for (const variant of [1, 3, 4, 5]) {
  test(`a frame's places and a goto's are named before the frame's scripts, as Flash names them (${variant})`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(framesSwf(compiler(out), variant), scripting);
    try {
      await player.start();
      for (let i = 0; i < 5; i++) {
        player.tick();
      }

      assert.deepEqual(lines, FRAMES[variant]);
    } finally {
      player.destroy();
    }
  });
}

test("a field that names a font class shows its text in the font another SWF registered by it", {
  skip,
}, async () => {
  // Font.registerFont from a SWF loaded into a domain of its own: the main
  // SWF's field, placed on frame 2 once the load is in, names the class,
  // whose font is Probe, bold.
  const compile = compiler(out);
  const inner = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.font3({
        id: 1,
        name: "Probe",
        bold: true,
        ascent: 800,
        descent: 200,
        glyphs: [
          { char: "a", advance: 500, boxes: [[0, -500, 400, 0]] },
          { char: "b", advance: 500, boxes: [[0, -500, 400, 0]] },
        ],
      }),
      w.doAbc(
        compile(
          "FontClassInner",
          `package {
            import flash.display.MovieClip;
            import flash.text.Font;
            public class ProbeBold extends Font {}
            public class Inner extends MovieClip {
              public function Inner() { Font.registerFont(ProbeBold); }
            }
          }`,
        ),
      ),
      w.symbolClass([
        [0, "Inner"],
        [1, "ProbeBold"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const source = `package {
    import flash.display.Loader;
    import flash.display.MovieClip;
    import flash.events.Event;
    import flash.system.ApplicationDomain;
    import flash.system.LoaderContext;
    import flash.utils.ByteArray;
    public class Main extends MovieClip {
      public function Main() {
        stop();
        var swf:ByteArray = new ByteArray();
        for each (var b:int in [${Array.from(inner).join(",")}]) {
          swf.writeByte(b);
        }
        var context:LoaderContext = new LoaderContext(false, new ApplicationDomain());
        context.allowCodeImport = true;
        var loader:Loader = new Loader();
        loader.contentLoaderInfo.addEventListener(Event.INIT, function(e:Event):void { gotoAndStop(2); });
        loader.loadBytes(swf, context);
      }
    }
  }`;
  const swf = w.swf({
    width: 200,
    height: 100,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.editText(3, "ab", 4000, 1000, 0, {
        fontClass: "ProbeBold",
        fontHeight: 400,
        useOutlines: true,
      }),
      w.doAbc(compile("FontClassMain", source)),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.place({ depth: 1, character: 3 }),
      w.showFrame(),
      w.end(),
    ],
  });
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  try {
    await player.start();
    for (let frame = 0; frame < 10 && !player.root.depths.has(1); frame++) {
      await scripting.settled();
      player.tick();
    }

    const field = player.root.depths.get(1) as TextObject;
    const format = field.model.defaultFormat;
    assert.deepEqual([format.font, format.bold, format.size], ["Probe", true, 20]);
    assert.ok(field.layout.width > 0);
  } finally {
    player.destroy();
  }
});

test("a SWF's imports are fetched and linked before its code, their fonts and clips its own", {
  skip,
}, async () => {
  // A library of a font bound to a class, and a clip of a shape: one field
  // names the class, the other the font by the id the import gave it, and
  // the clip is placed by its id, its shape the library's own.
  const compile = compiler(out);
  const library = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.font3({
        id: 1,
        name: "Tiki",
        ascent: 800,
        descent: 200,
        glyphs: [
          { char: "a", advance: 500, boxes: [[0, -500, 400, 0]] },
          { char: "b", advance: 500, boxes: [[0, -500, 400, 0]] },
        ],
      }),
      square(2, 0x3366cc),
      w.sprite(3, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.exportAssets([
        [1, "Tiki"],
        [3, "Box"],
      ]),
      w.doAbc(
        compile(
          "ImportedFonts",
          `package {
            import flash.text.Font;
            public class TikiIsland extends Font {}
          }`,
        ),
      ),
      w.symbolClass([[1, "TikiIsland"]]),
      w.showFrame(),
      w.end(),
    ],
  });
  const swf = w.swf({
    width: 200,
    height: 100,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.importAssets("../shared/fonts.swf", [
        [5, "Tiki"],
        [6, "Box"],
      ]),
      w.editText(3, "ab", 4000, 1000, 0, { fontClass: "TikiIsland", useOutlines: true }),
      w.editText(4, "ab", 4000, 1000, 0, { font: 5, useOutlines: true }),
      w.doAbc(
        compile(
          "ImportingMain",
          `package {
            import flash.display.MovieClip;
            public class Main extends MovieClip {}
          }`,
        ),
      ),
      w.symbolClass([[0, "Main"]]),
      w.place({ depth: 1, character: 3 }),
      w.place({ depth: 2, character: 4 }),
      w.place({ depth: 3, character: 6 }),
      w.showFrame(),
      w.end(),
    ],
  });
  const fetched: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://game.test/rooms/loading.swf",
    fetch: (request) => {
      fetched.push(request.url);
      return Promise.resolve({ bytes: library, status: 200, headers: [] });
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  try {
    await player.start();
    assert.deepEqual(fetched, ["http://game.test/shared/fonts.swf"]);
    for (const depth of [1, 2]) {
      const field = player.root.depths.get(depth) as TextObject;
      assert.equal(field.model.defaultFormat.font, "Tiki");
      assert.ok(field.layout.width > 0);
    }

    const box = player.root.depths.get(3) as MovieClip;
    assert.equal(box.depths.get(1)?.character?.type, "shape");
  } finally {
    player.destroy();
  }
});

/** An AS3 SWF of `tags` and one frame, 20 by 20. */
function as3Swf(tags: Uint8Array[]): Uint8Array {
  return w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [w.fileAttributes(true), ...tags, w.showFrame(), w.end()],
  });
}

/** A VM at http://a.test/main.swf, whose fetches find `files` by their names there; 404 for others. */
async function importingVm(
  files: Record<string, Uint8Array>,
  options: ConstructorParameters<typeof Scripting>[1] = {},
): Promise<{ scripting: Scripting; fetched: string[] }> {
  const fetched: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://a.test/main.swf",
    fetch: (request) => {
      fetched.push(request.url);
      const bytes = files[request.url.slice("http://a.test/".length)];
      return Promise.resolve(
        bytes ? { bytes, status: 200, headers: [] } : { bytes: null, status: 404, headers: [] },
      );
    },
    ...options,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));

  return { scripting, fetched };
}

/** Whether `promise` settles within ten seconds. */
function settlesSoon(promise: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 10_000);
    }),
  ]).finally(() => clearTimeout(timer));
}

test("an AVM1 SWF a Loader loads imports against the page's base, as its loads go, else its own URL", {
  skip,
}, async () => {
  const compile = compiler(out);
  const child = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [w.importAssets("lib.swf", [[9, "box"]]), w.showFrame(), w.end()],
  });
  const main = as3Swf([
    w.doAbc(
      compile(
        "LoadsImporter",
        `package {
          import flash.display.Loader;
          import flash.display.MovieClip;
          import flash.net.URLRequest;
          public class Main extends MovieClip {
            private var loader:Loader = new Loader();
            public function Main() { loader.load(new URLRequest("sub/child.swf")); }
          }
        }`,
      ),
    ),
    w.symbolClass([[0, "Main"]]),
  ]);
  for (const [base, wanted] of [
    [undefined, ["http://a.test/sub/child.swf", "http://a.test/sub/lib.swf"]],
    ["http://a.test/page/", ["http://a.test/page/sub/child.swf", "http://a.test/page/lib.swf"]],
  ] as const) {
    const { scripting, fetched } = await importingVm(
      { "sub/child.swf": child, "page/sub/child.swf": child },
      { base },
    );
    const player = new Player(main, scripting);
    try {
      await player.start();
      for (let i = 0; i < 100 && fetched.length < 2; i++) {
        player.tick();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      assert.deepEqual(fetched, wanted);
    } finally {
      player.destroy();
    }
  }
});

test("two libraries that import each other are linked once each, and the importer starts", {
  skip,
}, async () => {
  const b = as3Swf([
    w.importAssets("c.swf", [[20, "C"]]),
    square(1, 0x3366cc),
    w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
    w.exportAssets([[2, "B"]]),
  ]);
  const c = as3Swf([
    w.importAssets("b.swf", [[21, "B"]]),
    square(1, 0xcc6633),
    w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
    w.exportAssets([[2, "C"]]),
  ]);
  const main = as3Swf([
    w.importAssets("b.swf", [[5, "B"]]),
    w.importAssets("c.swf", [[6, "C"]]),
    w.place({ depth: 1, character: 5 }),
    w.place({ depth: 2, character: 6 }),
  ]);
  const { scripting, fetched } = await importingVm({ "b.swf": b, "c.swf": c });
  const player = new Player(main, scripting);
  try {
    assert.equal(await settlesSoon(player.start()), true, "start() never resolved");
    assert.deepEqual(fetched.sort(), ["http://a.test/b.swf", "http://a.test/c.swf"]);

    for (const depth of [1, 2]) {
      const clip = player.root.depths.get(depth) as MovieClip;
      assert.equal(clip.depths.get(1)?.character?.type, "shape");
    }
  } finally {
    player.destroy();
  }
});

test("two imports into one domain at once, each of a library that imports the other, both finish", {
  skip,
}, async () => {
  const b = as3Swf([
    w.importAssets("c.swf", [[20, "C"]]),
    square(1, 0x3366cc),
    w.exportAssets([[1, "B"]]),
  ]);
  const c = as3Swf([
    w.importAssets("b.swf", [[21, "B"]]),
    square(1, 0xcc6633),
    w.exportAssets([[1, "C"]]),
  ]);
  const { scripting } = await importingVm({ "b.swf": b, "c.swf": c });
  const resolve = (bytes: Uint8Array, url: string) => {
    const swf = readSwf(bytes);
    const library = readLibrary(swf);
    return scripting.imports
      .resolve(swf, library, scripting.mainDomain, url)
      .then(() => library.characters.get(5)?.type);
  };
  const both = Promise.all([
    resolve(as3Swf([w.importAssets("b.swf", [[5, "B"]])]), "http://a.test/x.swf"),
    resolve(as3Swf([w.importAssets("c.swf", [[5, "C"]])]), "http://a.test/y.swf"),
  ]);

  assert.equal(await settlesSoon(both), true, "the imports never finished");
  assert.deepEqual(await both, ["shape", "shape"]);
});

test("an imported symbol is constructed as the class its own SWF binds, its button states of that SWF", {
  skip,
}, async () => {
  // The library binds its clip, id 2, to LibBox. The importer binds its own
  // clip of that id to OwnBox, and has a clip at id 3, where the library's
  // button has its shape.
  const compile = compiler(out);
  const library = as3Swf([
    square(3, 0x3366cc),
    w.sprite(2, 1, [w.place({ depth: 1, character: 3 }), w.showFrame(), w.end()]),
    w.button2(4, 3),
    w.exportAssets([
      [2, "Box"],
      [4, "Button"],
    ]),
    w.doAbc(
      compile(
        "ImportedLibBox",
        `package {
          import flash.display.MovieClip;
          public class LibBox extends MovieClip {
            public function LibBox() { trace("LibBox"); }
          }
        }`,
      ),
    ),
    w.symbolClass([[2, "LibBox"]]),
  ]);
  const main = as3Swf([
    w.importAssets("lib.swf", [
      [7, "Box"],
      [8, "Button"],
    ]),
    square(1, 0xcc6633),
    w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
    w.sprite(3, 1, [w.showFrame(), w.end()]),
    w.doAbc(
      compile(
        "ImportingOwnBox",
        `package {
          import flash.display.MovieClip;
          public class OwnBox extends MovieClip {
            public function OwnBox() { trace("OwnBox"); }
          }
        }`,
      ),
    ),
    w.doAbc(
      compile(
        "ImportingClassMain",
        `package {
          import flash.display.MovieClip;
          public class Main extends MovieClip {}
        }`,
      ),
    ),
    w.symbolClass([
      [0, "Main"],
      [2, "OwnBox"],
    ]),
    w.place({ depth: 1, character: 7 }),
    w.place({ depth: 2, character: 2 }),
    w.place({ depth: 3, character: 8 }),
  ]);
  const lines: string[] = [];
  const { scripting } = await importingVm(
    { "lib.swf": library },
    { print: (line) => lines.push(line) },
  );
  const player = new Player(main, scripting);
  try {
    await player.start();
    assert.deepEqual(lines, ["LibBox", "OwnBox"]);

    const button = player.root.depths.get(3) as ButtonObject;
    assert.equal(button.upState?.character?.type, "shape");
    assert.equal(button.hitTestState?.character?.type, "shape");
  } finally {
    player.destroy();
  }
});

test("an import whose code fails to verify or throws is left out, and its importer plays on", {
  skip,
}, async () => {
  const compile = compiler(out);
  const throwing = as3Swf([
    square(1, 0x3366cc),
    w.exportAssets([[1, "Thrown"]]),
    w.doAbc(
      compile(
        "ImportThrows",
        `package {
          public class Thrown {}
        }
        throw new Error("library script");`,
      ),
    ),
  ]);
  const corrupt = as3Swf([
    square(1, 0x3366cc),
    w.exportAssets([[1, "Corrupt"]]),
    w.doAbc(new Uint8Array([16, 0, 46, 0, 0, 0, 0, 0, 0, 0, 0, 255])),
  ]);
  const main = as3Swf([
    w.importAssets("throwing.swf", [[5, "Thrown"]]),
    w.importAssets("corrupt.swf", [[6, "Corrupt"]]),
    w.doAbc(
      compile(
        "ImportingFailedMain",
        `package {
          import flash.display.MovieClip;
          public class Main extends MovieClip {
            public function Main() { trace("main"); }
          }
        }`,
      ),
    ),
    w.symbolClass([[0, "Main"]]),
  ]);
  const lines: string[] = [];
  const errors: string[] = [];
  const { scripting } = await importingVm(
    { "throwing.swf": throwing, "corrupt.swf": corrupt },
    {
      print: (line) => lines.push(line),
      onUncaught: (error) =>
        errors.push(
          error instanceof Error ? String(error) : scripting.rt.toString(error as avm2.Value),
        ),
    },
  );
  const player = new Player(main, scripting);
  try {
    await player.start();
    player.tick();

    assert.deepEqual(lines, ["main"]);
    assert.equal(errors.length, 2, errors.join("\n"));
    assert.ok(errors.some((error) => error.includes("library script")));
  } finally {
    player.destroy();
  }
});

test("an imported SWF that failed to come is fetched again, one that came is not", {
  skip,
}, async () => {
  let fails = 1;
  const library = as3Swf([square(1, 0x3366cc), w.exportAssets([[1, "Box"]])]);
  const fetched: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://a.test/main.swf",
    fetch: (request) => {
      fetched.push(request.url);
      return Promise.resolve(
        fails-- > 0
          ? { bytes: null, status: 404, headers: [] }
          : { bytes: library, status: 200, headers: [] },
      );
    },
  });

  assert.equal(await scripting.imports.read("http://a.test/lib.swf"), null);

  const swf = await scripting.imports.read("http://a.test/lib.swf");
  assert.equal(swf?.header.version, 10);
  assert.equal(await scripting.imports.read("http://a.test/lib.swf"), swf);
  assert.equal(fetched.length, 2);
});

test("the main SWF's code, not an import linked before it, is what workers are handed up to", {
  skip,
}, async () => {
  const compile = compiler(out);
  const library = as3Swf([
    square(1, 0x3366cc),
    w.exportAssets([[1, "Box"]]),
    w.doAbc(compile("ImportedForWorkers", `package { public class Shared {} }`)),
  ]);
  const abc = compile(
    "ImportingWorkerMain",
    `package {
      import flash.display.MovieClip;
      import flash.system.WorkerDomain;
      public class Main extends MovieClip {
        public function Main() { trace(WorkerDomain.isSupported); }
      }
    }`,
  );
  const main = as3Swf([
    w.importAssets("lib.swf", [[5, "Box"]]),
    w.doAbc(abc),
    w.symbolClass([[0, "Main"]]),
  ]);
  const { scripting } = await importingVm(
    { "lib.swf": library },
    { workerHost: { start: () => assert.fail("no worker is started") } },
  );
  const player = new Player(main, scripting);
  try {
    await player.start();

    const handed = scripting.code.handedModules();
    assert.ok(handed, "nothing is handed");
    assert.ok(handed.hashes.includes(createHash("sha256").update(abc).digest("hex")));
  } finally {
    player.destroy();
  }
});

test("an import's fetch under way is cut off as its VM is destroyed", { skip }, async () => {
  let signal: AbortSignal | null = null;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://a.test/main.swf",
    fetch: (_, given) => {
      signal = given;
      return new Promise((_resolve, reject) => {
        given.addEventListener("abort", () => reject(new Error("aborted")));
      });
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));

  const player = new Player(as3Swf([w.importAssets("lib.swf", [[5, "Box"]])]), scripting);
  const started = player.start();
  for (let i = 0; i < 10 && !signal; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.ok(signal, "the import was not fetched");

  player.destroy();

  assert.equal((signal as AbortSignal).aborted, true);
  assert.equal(await settlesSoon(started.catch(() => {})), true);
});
