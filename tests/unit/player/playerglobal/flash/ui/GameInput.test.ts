import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { bare } from "../../../../../player/cases.ts";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compiler } from "../../../../../player/scripts.ts";

const out = fileURLToPath(new URL("../../../../out/game-input/", import.meta.url));
const wasm = await WebAssembly.compile(
  await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

async function setup(
  t: TestContext,
  getGamepads: () => unknown,
  realTime: (() => number) | null = null,
) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads } });
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(globalThis, "navigator", descriptor);
    } else {
      Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  const abc = compiler(out)(
    "Main",
    `package {
    import flash.display.Sprite;
    import flash.events.*;
    import flash.ui.*;
    public class Main extends Sprite {
      private var input:GameInput = new GameInput();
      public function Main() {
        input.addEventListener(GameInputEvent.DEVICE_ADDED, added);
        input.addEventListener(GameInputEvent.DEVICE_REMOVED, removed);
      }
      private function added(e:GameInputEvent):void {
        trace(e.type, e.device.id, e.device === GameInput.getDeviceAt(0));
        e.device.getControlAt(0).addEventListener(Event.CHANGE, change);
      }
      private function change(e:Event):void {
        trace(e.type, e.target.id, e.target.value);
      }
      private function removed(e:GameInputEvent):void {
        trace(e.type, e.device.id, e.device.enabled, GameInput.numDevices);
      }
    }
  }`,
  );
  const log: string[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    realTime,
    print: (line) => log.push(line),
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1), s);
  t.after(() => player.destroy());
  await player.start();

  const rt = s.rt;
  const get = (o: avm2.Value, name: string) => rt.getProperty(o, rt.publicName(name));
  const set = (o: avm2.Value, name: string, value: avm2.Value) =>
    rt.setProperty(o, rt.publicName(name), value);
  const call = (o: avm2.Value, name: string, ...args: avm2.Value[]) =>
    rt.callProperty(o, rt.publicName(name), ...args);
  // AIR 51.3 with an XInput controller gives these error IDs.
  const error = (name: string, id: number) => (e: unknown) =>
    (e as avm2.AsObject)?.$traits?.name === name && get(e, "errorID") === id;
  const input = rt.classNamed("flash.ui::GameInput");
  return { player, rt, get, set, call, error, input, log };
}

function pad() {
  return { id: "Pad", index: 1, connected: true, axes: [0], buttons: [{ value: 0 }] };
}

test("a gamepad in a sparse slot keeps its controls until unplugged", async (t) => {
  const p = pad();
  const { player, get, set, call, error, input, log } = await setup(t, () => [null, p]);
  assert.equal(get(input, "isSupported"), true);
  assert.equal(get(input, "numDevices"), 1);
  assert.throws(() => call(input, "getDeviceAt", 1), error("RangeError", 1506));
  const d = call(input, "getDeviceAt", 0);
  assert.equal(get(d, "name"), "Pad");
  assert.equal(get(d, "numControls"), 2);
  assert.equal(get(d, "enabled"), false);
  assert.equal(get(d, "sampleInterval"), 0);
  assert.throws(() => call(d, "getControlAt", -1), error("RangeError", 1506));
  assert.throws(() => call(d, "getControlAt", 2), error("RangeError", 1506));

  const axis = call(d, "getControlAt", 0);
  const button = call(d, "getControlAt", 1);
  assert.equal(get(axis, "device"), d);
  assert.equal(get(axis, "minValue"), -1);
  assert.equal(get(button, "minValue"), 0);
  assert.equal(get(button, "maxValue"), 1);
  assert.equal(get(button, "id"), "BUTTON_1");
  assert.throws(() => get(axis, "value"), error("flash.errors::IOError", 2037));
  assert.throws(() => set(d, "sampleInterval", 1), error("flash.errors::IOError", 2037));
  set(d, "enabled", true);
  player.tick();
  p.axes[0] = -0.75;
  p.buttons[0].value = 0.5;
  player.tick();
  player.tick();
  assert.equal(call(d, "getControlAt", 0), axis);
  assert.equal(get(button, "value"), 0.5);
  assert.deepEqual(log, ["deviceAdded Pad:1 true", "change AXIS_0 -0.75"]);

  p.connected = false;
  player.tick();
  set(d, "enabled", true);
  assert.equal(get(d, "enabled"), false);
  assert.equal(log.at(-1), "deviceRemoved Pad:1 false 0");
  p.connected = true;
  player.tick();
  assert.notEqual(call(input, "getDeviceAt", 0), d);
  assert.equal(log.at(-1), "deviceAdded Pad:1 true");
});

test("a later GameInput only hears new connections, including a replacement in the same slot", async (t) => {
  const p = pad();
  p.axes = [0, 0, 0, 0];
  const { player, rt, get, call, input, log } = await setup(t, () => [null, p]);
  const first = call(input, "getDeviceAt", 0);
  assert.equal(get(call(first, "getControlAt", 4), "id"), "BUTTON_4");
  player.tick();

  const later = rt.construct(input);
  const added: string[] = [];
  call(later, "addEventListener", "deviceAdded", {
    $f: (e: avm2.Value) => added.push(get(get(e, "device"), "id")),
  });
  player.tick();
  assert.deepEqual(added, []);
  p.id = "Replacement";
  player.tick();
  assert.deepEqual(added, ["Replacement:1"]);
  assert.deepEqual(log, [
    "deviceAdded Pad:1 true",
    "deviceRemoved Pad:1 false 1",
    "deviceAdded Replacement:1 true",
  ]);
});

test("sample rows wrap, drain in control order and append at the ByteArray cursor", async (t) => {
  const p = pad();
  const { player, rt, get, set, call, error, input } = await setup(t, () => [null, p]);
  const d = call(input, "getDeviceAt", 0);
  const data = rt.construct(rt.classNamed("flash.utils::ByteArray"));
  const ids = rt.resolve(rt.vector("String")).$it.instance();
  ids.$a = ["BUTTON_1", "AXIS_0"];
  const start = (count: number) => call(d, "startCachingSamples", count, ids);
  assert.throws(() => start(2), error("flash.errors::IOError", 2037));
  set(d, "enabled", true);
  assert.throws(() => set(d, "sampleInterval", -1), error("RangeError", 1125));
  assert.throws(() => start(0), error("RangeError", 1125));
  start(2000);
  assert.throws(() => start(2001), error("flash.errors::MemoryError", 2006));
  assert.throws(() => call(d, "getCachedSamples", null), error("ArgumentError", 1508));
  start(2);
  set(d, "enabled", false);
  set(d, "enabled", true);
  set(data, "position", 42);
  assert.equal(call(d, "getCachedSamples", data, true), 0);
  assert.equal(get(data, "length"), 0);
  assert.equal(get(data, "position"), 42);
  set(data, "position", 0);
  ids.$a[0] = "unknown";
  assert.throws(() => start(2), error("ArgumentError", 1508));

  player.tick();
  p.axes[0] = 0.25;
  player.tick();
  p.buttons[0].value = 1;
  player.tick();

  set(data, "endian", "littleEndian");
  call(data, "writeByte", 42);
  call(data, "writeByte", 55);
  set(data, "position", 1);
  assert.equal(call(d, "getCachedSamples", data, true), 2);
  assert.equal(get(data, "position"), 1);
  assert.equal(get(data, "length"), 33);
  set(data, "position", 0);
  assert.equal(call(data, "readByte"), 42);
  assert.deepEqual(
    Array.from({ length: 4 }, () => call(data, "readDouble")),
    [0, 0.25, 1, 0.25],
  );
  assert.equal(call(d, "getCachedSamples", data), 0);
  assert.equal(get(data, "length"), 0);

  player.tick();
  call(d, "stopCachingSamples");
  call(data, "writeByte", 42);
  assert.equal(call(d, "getCachedSamples", data), 0);
  assert.equal(get(data, "length"), 1);

  ids.$a = ["AXIS_0"];
  set(d, "sampleInterval", 5);
  start(100);
  player.tick();
  assert.equal(call(d, "getCachedSamples", data), Math.floor(1000 / player.frameRate / 5));
});

test("shorter sample reads reuse storage without exposing old samples on regrowth", async (t) => {
  const p = pad();
  const { player, rt, get, set, call, input } = await setup(t, () => [null, p]);
  const d = call(input, "getDeviceAt", 0);
  const data = rt.construct(rt.classNamed("flash.utils::ByteArray"));
  const bytes = avm2.bytesOf(rt, data);
  const ids = rt.resolve(rt.vector("String")).$it.instance();
  ids.$a = ["AXIS_0"];
  set(d, "enabled", true);
  call(d, "startCachingSamples", 2, ids);

  for (const shared of [false, true]) {
    if (shared) {
      bytes.share();
    }

    p.axes[0] = 0.5;
    player.tick();
    player.tick();
    assert.equal(call(d, "getCachedSamples", data), 2);
    const storage = bytes.buffer;
    p.axes[0] = -1;
    player.tick();
    assert.equal(call(d, "getCachedSamples", data), 1);
    assert.equal(bytes.buffer, storage);
    assert.equal(get(data, "length"), 8);
    set(data, "length", 16);
    assert.equal(call(data, "readDouble"), -1);
    assert.equal(call(data, "readDouble"), 0);
  }
});

test("between-frame samples send one change with the latest value and stop on destroy", async (t) => {
  const p = pad();
  let polls = 0;
  const { player, rt, get, set, call, input, log } = await setup(
    t,
    () => {
      polls++;
      return [null, p];
    },
    () => 0,
  );
  t.mock.timers.enable({ apis: ["setInterval"] });
  const d = call(input, "getDeviceAt", 0);
  set(d, "enabled", true);
  set(d, "sampleInterval", 10);
  const ids = rt.resolve(rt.vector("String")).$it.instance();
  ids.$a = ["AXIS_0"];
  call(d, "startCachingSamples", 3, ids);
  player.tick();

  p.axes[0] = 0.5;
  t.mock.timers.tick(10);
  p.axes[0] = -1;
  t.mock.timers.tick(10);
  assert.deepEqual(log, ["deviceAdded Pad:1 true"]);
  player.tick();
  assert.equal(get(call(d, "getControlAt", 0), "value"), -1);
  assert.deepEqual(log, ["deviceAdded Pad:1 true", "change AXIS_0 -1"]);

  const data = rt.construct(rt.classNamed("flash.utils::ByteArray"));
  call(data, "writeByte", 42);
  assert.equal(call(d, "getCachedSamples", data), 2);
  assert.equal(get(data, "length"), 16);
  assert.equal(get(data, "position"), 0);
  assert.equal(call(data, "readDouble"), 0.5);
  assert.equal(call(data, "readDouble"), -1);

  player.destroy();
  const stopped = polls;
  t.mock.timers.tick(20);
  assert.equal(polls, stopped);
});

test("gamepad access denied by the browser gives no devices", async (t) => {
  const { input, get, call, error } = await setup(t, () => {
    throw new Error("blocked");
  });
  assert.equal(get(input, "isSupported"), false);
  assert.equal(get(input, "numDevices"), 0);
  assert.throws(() => call(input, "getDeviceAt", 0), error("RangeError", 1506));
});
