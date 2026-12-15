// Touches on a host with a touch screen: Multitouch's modes, the
// TouchEvents of each point, and the mouse the primary one moves.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { TouchState } from "../../../../packages/player/dist/input/touch.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compileScripts } from "../../../player/scripts.ts";

// Its own: node runs test files at once, and a compile writes its job list into `out`.
const out = fileURLToPath(new URL("../../out/player-touch/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

// A box "a" holding "b", and "c" beside it; the stage traces what it hears.
const SOURCE = readFileSync(new URL("./TouchMain.as", import.meta.url), "utf8");

test("touches move the mouse and, in touchPoint mode, dispatch TouchEvents first", {
  skip,
}, async () => {
  const abc = compileScripts([{ name: "TouchMain", source: SOURCE }], out).get(
    "TouchMain",
  ) as Uint8Array;
  const lines: string[] = [];
  const written: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    clipboard: { write: (data) => written.push(data.text) },
    maxTouchPoints: 5,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "TouchMain"), scripting);
  await player.start();
  const touch = player.touch;
  assert.ok(touch);
  // A touch screen takes every mode a script sets, and starts in gesture mode.
  assert.deepEqual(lines.splice(0), ["true 5 gesture", "touchPoint", "none"]);

  const at = (x: number, y: number, id = 1, primary = true): TouchState => ({
    x,
    y,
    id,
    primary,
    width: 2,
    height: 3,
    pressure: 0.5,
  });

  // In none mode, the primary touch is the mouse alone: moved there, pressed, released.
  touch.handle("begin", at(15, 15));
  touch.handle("end", at(15, 15));
  assert.deepEqual(lines.splice(0), [
    "mouseMove b",
    "mouseOver b",
    "mouseDown b",
    "mouseUp b",
    "click b",
  ]);

  // In touchPoint mode, each step's touch events come before its mouse events,
  // and the mouse does not move where it is already.
  scripting.inputMode = "touchPoint";
  touch.handle("begin", at(15, 15));
  touch.handle("end", at(15, 15));
  assert.deepEqual(lines.splice(0), [
    "touchRollOver a 1 true 15,15 2,3 0.5",
    "touchOver b 1 true 5,5 2,3 0.5",
    "no clipboard in touchOver",
    "touchBegin b 1 true 5,5 2,3 0.5",
    "mouseDown b",
    "touchEnd b 1 true 5,5 2,3 0.5",
    "touchTap b 1 true 5,5 2,3 0.5",
    "touchOut b 1 true 5,5 2,3 0.5",
    "touchRollOut a 1 true 15,15 2,3 0.5",
    "mouseUp b",
    "click b",
  ]);
  // The tap, a user's gesture, wrote the clipboard; the hover before it could not.
  assert.deepEqual(written.splice(0), ["tapped"]);

  // A second finger is touch events alone, and moves coalesce per point until a flush.
  touch.handle("begin", at(15, 15));
  touch.handle("begin", at(60, 5, 2, false));
  lines.splice(0);
  touch.post(at(16, 15));
  touch.post(at(17, 15));
  touch.post(at(61, 5, 2, false));
  assert.equal(lines.length, 0);
  touch.flush();
  assert.deepEqual(lines.splice(0), [
    "touchMove b 1 true 7,5 2,3 0.5",
    "mouseMove b",
    "touchMove c 2 false 11,5 2,3 0.5",
  ]);

  // A touch the browser takes back ends without a tap, and its mouse without a click.
  touch.handle("cancel", at(17, 15));
  touch.handle("end", at(61, 5, 2, false));
  assert.deepEqual(lines.splice(0), [
    "touchEnd b 1 true 7,5 2,3 0.5 canceled",
    "touchOut b 1 true 7,5 2,3 0.5",
    "touchRollOut a 1 true 17,15 2,3 0.5",
    "mouseUp b",
    "touchEnd c 2 false 11,5 2,3 0.5",
    "touchTap c 2 false 11,5 2,3 0.5",
    "touchOut c 2 false 11,5 2,3 0.5",
  ]);

  // An id begun again before its end came: the stale point goes out of what it
  // was over, and its mouse is let go without a click, before the new begin.
  touch.handle("begin", at(15, 15));
  lines.splice(0);
  touch.handle("begin", at(60, 5));
  assert.deepEqual(lines.splice(0), [
    "touchOut b 1 true 50,-5 2,3 0.5",
    "touchRollOut a 1 true 60,5 2,3 0.5",
    "mouseUp b",
    "touchOver c 1 true 10,5 2,3 0.5",
    "no clipboard in touchOver",
    "touchBegin c 1 true 10,5 2,3 0.5",
    "mouseMove c",
    "mouseOut b",
    "mouseOver c",
    "mouseDown c",
  ]);
  touch.handle("end", at(60, 5));
  lines.splice(0);

  // With AIR's mapTouchToMouse off, touchPoint mode leaves the mouse alone.
  scripting.mapTouchToMouse = false;
  touch.handle("begin", at(60, 5));
  touch.handle("end", at(60, 5));
  assert.deepEqual(
    lines.filter((line) => line.startsWith("mouse") || line.startsWith("click")),
    [],
  );
});

// Sprites a touch drags: "a" by the point that begins on it, "b" locked to
// its point within a box; the stage traces where both are at each step.
const DRAG_SOURCE = readFileSync(new URL("./TouchDragMain.as", import.meta.url), "utf8");

test("startTouchDrag drags a sprite by its touch point, one drag at a time, until stopTouchDrag", {
  skip,
}, async () => {
  const abc = compileScripts([{ name: "TouchDragMain", source: DRAG_SOURCE }], out).get(
    "TouchDragMain",
  ) as Uint8Array;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    maxTouchPoints: 5,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "TouchDragMain"), scripting);
  await player.start();
  const touch = player.touch;
  assert.ok(touch);
  const at = (x: number, y: number, id: number): TouchState => ({ x, y, id, primary: false });

  // Unlocked, "a" moves as far as its point does, and is dropped on "b"; locked,
  // "b" puts its registration point under its point, kept within its box. The
  // point that takes the drag leaves the first dragging nothing, and once it
  // ends, nothing follows a point.
  touch.handle("begin", at(5, 5, 1));
  touch.handle("move", at(15, 8, 1));
  touch.handle("move", at(55, 13, 1));
  touch.handle("begin", at(65, 3, 2));
  touch.handle("move", at(25, 8, 1));
  touch.handle("move", at(70, 30, 2));
  touch.handle("move", at(45, 2, 2));
  touch.handle("end", at(45, 2, 2));
  touch.handle("begin", at(30, 40, 3));
  touch.handle("move", at(20, 45, 3));
  assert.deepEqual(lines.splice(0), [
    "touchBegin 1 0,0 50,0 false",
    "touchMove 1 10,3 50,0 false",
    "touchMove 1 50,8 50,0 true",
    "touchBegin 2 50,8 60,3 true",
    "touchMove 1 50,8 60,3 true",
    "touchMove 2 50,8 60,10 true",
    "touchMove 2 50,8 45,2 true",
    "touchEnd 2 50,8 45,2 true",
    "touchBegin 3 50,8 45,2 true",
    "touchMove 3 50,8 45,2 true",
  ]);
  player.destroy();
});

test("gesture mode recognizes one stroke or a pair and bubbles from the original target", {
  skip,
}, async () => {
  const source = readFileSync(new URL("./GestureMain.as", import.meta.url), "utf8");
  const abc = compileScripts([{ name: "GestureMain", source }], out).get(
    "GestureMain",
  ) as Uint8Array;
  const lines: string[] = [];
  const start = async (maxTouchPoints: number) => {
    const scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      maxTouchPoints,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(abc, 1, "GestureMain", 100, 100), scripting);
    await player.start();
    return player;
  };

  const at = (id: number, x: number, y: number, time = 0): TouchState => ({
    id,
    primary: id === 1,
    x,
    y,
    time,
  });
  const a = at(1, 30, 30);
  const b = at(2, 50, 30, 20);
  const single = await start(1);
  // The swipe listener switches to touchPoint before the mouse release.
  assert.ok(single.scripting);
  single.scripting.mapTouchToMouse = false;
  single.touch?.handle("begin", a);
  assert.equal(single.pointer?.captured, true);
  single.touch?.handle("end", { ...at(1, 90, 32, 180), ctrlKey: true, shiftKey: true });
  assert.deepEqual(lines.splice(0), [
    "true gestureSwipe",
    "gestureSwipe all box 10,10 30,30 1,0 1,1 0 true,true,false,false",
    "mouseUp 30 30",
  ]);
  assert.equal(single.pointer?.captured, false);

  // Turning mapping back on cannot release a mouse this contact never pressed.
  single.touch?.handle("begin", a);
  single.scripting.mapTouchToMouse = true;
  single.touch?.handle("end", a);
  assert.deepEqual(lines, []);
  single.destroy();

  const player = await start(5);
  const touch = player.touch;
  assert.ok(touch);
  assert.deepEqual(lines.splice(0), [
    "true gestureSwipe,gesturePan,gestureZoom,gestureRotate,gestureTwoFingerTap,gesturePressAndTap",
  ]);

  const pair = () => {
    touch.handle("begin", a);
    touch.handle("begin", b);
  };

  // Both fingers move together, even though their moves arrive one at a time.
  pair();
  touch.post(at(1, 70, 40));
  touch.handle("move", at(7, 80, 40));
  touch.post(at(2, 90, 40));
  touch.post({ ...at(1, 70, 40), altKey: true });
  touch.flush();
  touch.post(at(2, 85, 40));
  touch.post(at(1, 65, 40));
  touch.handle("end", at(1, 65, 40));
  touch.handle("end", at(2, 85, 40));
  assert.deepEqual(lines.splice(0), [
    "gesturePan begin box 35,15 80,40 40,10 1,1 0 false,false,true,false",
    "gesturePan update box 32.5,15 75,40 -5,0 1,1 0",
    "gesturePan end box 32.5,15 75,40 0,0 1,1 0",
  ]);

  pair();
  touch.handle("move", at(2, 70, 30));
  touch.post(at(7, 30, 50));
  touch.flush();
  touch.handle("move", at(2, 90, 30));
  touch.handle("cancel", a);
  touch.handle("end", at(2, 90, 30));
  assert.deepEqual(lines.splice(0), [
    "gestureZoom begin box 20,10 50,30 0,0 2,2 0",
    "gestureZoom update box 25,10 60,30 0,0 1.5,1.5 0",
    "gestureZoom end box 25,10 60,30 0,0 1,1 0",
  ]);

  // The host may first report the last position on release.
  pair();
  touch.handle("move", at(2, 70, 30));
  touch.handle("end", at(2, 90, 30));
  touch.handle("end", a);
  assert.deepEqual(lines.splice(0), [
    "gestureZoom begin box 20,10 50,30 0,0 2,2 0",
    "gestureZoom update box 25,10 60,30 0,0 1.5,1.5 0",
    "gestureZoom end box 25,10 60,30 0,0 1,1 0",
  ]);

  pair();
  touch.handle("move", at(2, 30, 50));
  touch.handle("move", b);
  touch.handle("end", b);
  touch.handle("end", a);
  assert.deepEqual(lines.splice(0), [
    "gestureRotate begin box 10,15 30,40 0,0 1,1 90",
    "gestureRotate update box 15,10 40,30 0,0 1,1 -90",
    "gestureRotate end box 15,10 40,30 0,0 1,1 0",
  ]);

  pair();
  touch.handle("end", at(1, 30, 30, 90));
  assert.deepEqual(lines, []);
  touch.handle("end", at(2, 50, 30, 100));
  touch.handle("begin", a);
  touch.handle("begin", at(2, 90, 30, 500));
  touch.handle("end", at(2, 90, 30, 550));
  touch.handle("end", at(1, 30, 30, 600));
  assert.deepEqual(lines.splice(0), [
    "gestureTwoFingerTap all box 15,10 40,30",
    "gesturePressAndTap all box 10,10 30,30 40,10 90,30",
  ]);

  // A canceled tap, a third point, a repeated id and a slow drag are all silent.
  pair();
  touch.handle("end", b);
  touch.handle("cancel", a);
  pair();
  touch.handle("begin", at(3, 60, 30));
  touch.handle("end", at(3, 60, 30));
  touch.handle("end", b);
  touch.handle("end", a);
  pair();
  touch.handle("begin", b);
  touch.handle("end", b);
  touch.handle("end", a);
  touch.handle("begin", a);
  touch.handle("end", at(1, 30, 90, 2000));

  // Even an excursion that returns before the next flush rules out a tap.
  pair();
  touch.post(at(1, 50, 30, 30));
  touch.post(at(1, 30, 30, 40));
  touch.handle("end", at(2, 50, 30, 50));
  touch.handle("end", at(1, 30, 30, 60));
  assert.deepEqual(lines, []);

  // The other finger must stay put until it lifts. A new contact
  // cannot replace the first finger of a pending two-finger tap.
  pair();
  touch.handle("end", at(1, 30, 30, 40));
  touch.handle("move", at(2, 30, 60, 50));
  touch.handle("end", at(2, 50, 30, 60));
  pair();
  touch.handle("end", at(1, 30, 30, 40));
  touch.handle("begin", at(3, 60, 30, 50));
  touch.handle("end", at(3, 60, 30, 60));
  touch.handle("end", at(2, 50, 30, 70));
  assert.deepEqual(lines, []);

  // Coincident contacts give neither a direction nor a scale.
  touch.handle("begin", a);
  touch.handle("begin", at(2, 30, 30));
  touch.handle("move", b);
  touch.handle("move", at(2, 70, 30));
  touch.handle("begin", at(3, 60, 30));
  touch.handle("end", at(3, 60, 30));
  touch.handle("end", b);
  touch.handle("end", a);
  assert.deepEqual(lines.splice(0), [
    "gestureZoom begin box 20,10 50,30 0,0 2,2 0",
    "gestureZoom end box 20,10 50,30 0,0 1,1 0",
  ]);
  touch.handle("begin", at(1, 30, 60));
  touch.handle("end", at(1, 30, 12, 100));
  assert.deepEqual(lines.splice(0), ["gestureSwipe all box 10,25 30,60 0,-1 1,1 0"]);

  // The other finger ends the transform and its listener turns mapping
  // off. The primary still owes a release, even if its id is reused.
  assert.ok(player.scripting);
  player.scripting.mapTouchToMouse = false;
  for (const type of ["end", "cancel", "begin"] as const) {
    player.scripting.inputMode = "gesture";
    pair();
    touch.handle("move", at(2, 70, 30));
    touch.handle("end", { ...at(2, 70, 30), ctrlKey: true });
    assert.equal(player.pointer?.captured, true);
    touch.handle(type, at(1, 60, 30));
    assert.equal(player.pointer?.captured, false);
    assert.deepEqual(lines.splice(0), [
      "gestureZoom begin box 20,10 50,30 0,0 2,2 0",
      "gestureZoom end box 20,10 50,30 0,0 1,1 0 true,false,false,false",
      "mouseUp 30 30",
    ]);
  }
  player.destroy();
});
