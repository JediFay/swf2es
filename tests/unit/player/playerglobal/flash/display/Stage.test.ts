import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { Container } from "../../../../../../packages/player/dist/display/display.js";
import {
  airLibrary,
  builtinLibrary,
  playerglobalLibrary,
  playerNatives,
} from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

async function stage() {
  const scripting = new Scripting(await createCodegen(wasm));
  const natives = playerNatives(scripting);
  return {
    scripting,
    get: (name: string) => natives[`flash.display::Stage#get:${name}`](scripting.rt).call(null),
    set: (name: string, value: unknown) =>
      natives[`flash.display::Stage#set:${name}`](scripting.rt).call(null, value as never),
  };
}

test("Stage accepts AIR's scale modes and canonicalizes alignment while invalid settings preserve the view", async () => {
  const { scripting, get, set } = await stage();
  try {
    assert.equal(get("scaleMode"), "showAll");
    assert.equal(get("align"), "");
    let changes = 0;
    scripting.onStageLayout = () => {
      changes++;
    };
    for (const value of ["noScale", "exactFit", "noBorder", "showAll"]) {
      set("scaleMode", value);
      assert.equal(get("scaleMode"), value);
    }
    assert.equal(changes, 4);
    for (const value of ["NOSCALE", "noscale", "", "wat", null, undefined]) {
      assert.throws(() => set("scaleMode", value));
      assert.equal(get("scaleMode"), "showAll");
      assert.equal(changes, 4);
    }
    for (const [value, expected] of [
      ["LT", "TL"],
      ["tl", "TL"],
      ["BOTTOM", "TB"],
      ["LR", "LR"],
      ["LTRB", "TBLR"],
      ["hello", "L"],
      ["N", ""],
    ]) {
      set("align", value);
      assert.equal(get("align"), expected);
    }
    assert.throws(() => set("align", null));
    assert.equal(get("align"), "");
  } finally {
    scripting.destroy();
  }
});

test("Stage script settings override embedding defaults independently, including unchanged assignments", async () => {
  const { scripting, get, set } = await stage();
  scripting.setStageDefaults("exactFit", "lt");
  assert.equal(get("scaleMode"), "exactFit");
  assert.equal(get("align"), "TL");
  set("scaleMode", "exactFit");
  scripting.setStageDefaults("noScale", "BR");
  assert.equal(get("scaleMode"), "exactFit");
  assert.equal(get("align"), "BR");
  set("align", "BR");
  scripting.setStageDefaults("showAll", "TL");
  assert.equal(get("scaleMode"), "exactFit");
  assert.equal(get("align"), "BR");
  scripting.onStageLayout = () => {};
  scripting.destroy();
  assert.equal(scripting.onStageLayout, null);
});

test("every SWF's Stage takes its settings and the host's size, not only with Stage3D", async () => {
  const { scripting, get, set } = await stage();
  try {
    scripting.stageWidth = 96;
    scripting.stageHeight = 96;
    let changes = 0;
    scripting.onStageLayout = () => {
      changes++;
    };
    scripting.setStageDefaults("showAll", "");
    set("scaleMode", "noScale");
    set("align", "TL");
    assert.equal(get("scaleMode"), "noScale");
    assert.equal(get("align"), "TL");
    assert.equal(changes, 2);
    // In noScale the host gives the box's size, which the Stage then reports.
    scripting.resizeStage(192, 144);
    assert.equal(get("stageWidth"), 192);
    assert.equal(get("stageHeight"), 144);
  } finally {
    scripting.destroy();
  }
});

test("the stage has no name, as Flash's is null, where other objects have theirs", async () => {
  const scripting = new Scripting(await createCodegen(wasm));
  try {
    const name = playerNatives(scripting)["flash.display::DisplayObject#get:name"](scripting.rt);
    const stage = new Container();
    const child = new Container();
    child.name = "instance1";
    scripting.stage = stage;
    assert.equal(name.call({ $display: stage } as never), null);
    assert.equal(name.call({ $display: child } as never), "instance1");
  } finally {
    scripting.destroy();
  }
});

test("Stage.vsyncEnabled and VsyncStateChangeAvailabilityEvent work in AIR and stay hidden on the web", async () => {
  const airScripting = new Scripting(await createCodegen(wasm), { air: true, realTime: null });
  try {
    await airScripting.loadLibraries([builtinLibrary, playerglobalLibrary, airLibrary]);
    const { rt } = airScripting;
    const stageObj = airScripting.constructAs(
      new Container(),
      rt.classNamed("flash.display::Stage"),
    ) as never;

    assert.equal(rt.callProperty(stageObj, rt.publicName("hasOwnProperty"), "vsyncEnabled"), true);
    assert.equal(rt.getProperty(stageObj, rt.publicName("vsyncEnabled")), true);
    rt.setProperty(stageObj, rt.publicName("vsyncEnabled"), false);
    assert.equal(rt.getProperty(stageObj, rt.publicName("vsyncEnabled")), true);

    const EventClass = rt.classNamed("flash.events::VsyncStateChangeAvailabilityEvent");
    const type = rt.getProperty(EventClass, rt.publicName("VSYNC_STATE_CHANGE_AVAILABILITY"));
    assert.equal(type, "vSyncStateChangeAvailability");

    const defaults = rt.construct(EventClass, type) as never;
    assert.equal(rt.getProperty(defaults, rt.publicName("type")), type);
    assert.equal(rt.getProperty(defaults, rt.publicName("bubbles")), false);
    assert.equal(rt.getProperty(defaults, rt.publicName("cancelable")), false);
    assert.equal(rt.getProperty(defaults, rt.publicName("available")), false);

    const event = rt.construct(EventClass, type, true, true, true) as never;
    assert.equal(rt.getProperty(event, rt.publicName("available")), true);
    assert.equal(
      rt.callProperty(event, rt.publicName("toString")),
      '[VsyncStateChangeAvailabilityEvent type="vSyncStateChangeAvailability" bubbles=true cancelable=true available=true]',
    );

    const cloned = rt.callProperty(event, rt.publicName("clone")) as never;
    assert.notEqual(cloned, event);
    assert.equal(rt.isTypeLate(cloned, EventClass), true);
    assert.equal(rt.getProperty(cloned, rt.publicName("type")), type);
    assert.equal(rt.getProperty(cloned, rt.publicName("bubbles")), true);
    assert.equal(rt.getProperty(cloned, rt.publicName("cancelable")), true);
    assert.equal(rt.getProperty(cloned, rt.publicName("available")), true);

    const received: boolean[] = [];
    const listener = rt.newFunctionObject(function (this: avm2.Value, e: avm2.Value) {
      received.push(rt.getProperty(e as never, rt.publicName("available")) as boolean);
      return undefined;
    }, null);
    rt.callProperty(stageObj, rt.publicName("addEventListener"), type, listener);
    rt.callProperty(stageObj, rt.publicName("dispatchEvent"), event);
    assert.deepEqual(received, [true]);
  } finally {
    airScripting.destroy();
  }

  const webScripting = new Scripting(await createCodegen(wasm), { air: false, realTime: null });
  try {
    await webScripting.loadLibraries([builtinLibrary, playerglobalLibrary]);
    const { rt } = webScripting;
    const stageObj = webScripting.constructAs(
      new Container(),
      rt.classNamed("flash.display::Stage"),
    ) as never;

    assert.equal(rt.callProperty(stageObj, rt.publicName("hasOwnProperty"), "vsyncEnabled"), false);
    assert.throws(() => rt.classNamed("flash.events::VsyncStateChangeAvailabilityEvent"));
  } finally {
    webScripting.destroy();
  }
});
