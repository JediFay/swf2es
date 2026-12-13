import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCodegen } from "@swf2es/codegen";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../../packages/player/dist/playerglobal/index.js";
import { heard } from "../../../../../../../packages/player/dist/scripting/events.js";
import { Scripting } from "../../../../../../../packages/player/dist/scripting.js";

async function runtime() {
  const wasm = await WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  return s.rt;
}

test("a removal callback can release the line before the one being recreated", async () => {
  const rt = await runtime();
  const format = rt.construct(rt.classNamed("flash.text.engine::ElementFormat"));
  const text = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "a\nb\nc", format);
  const block = rt.construct(rt.classNamed("flash.text.engine::TextBlock"), text);
  const create = rt.publicName("createTextLine");
  const release = rt.publicName("releaseLines");
  const first = rt.callProperty(block, create);
  const middle = rt.callProperty(block, create, first);
  const last = rt.callProperty(block, create, middle);
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  rt.callProperty(last, rt.publicName("addChild"), child);
  rt.callProperty(child, rt.publicName("addEventListener"), "removed", {
    $f: () => rt.callProperty(block, release, middle, middle),
  });

  rt.callProperty(block, rt.publicName("recreateTextLine"), last, middle);
  assert.ok(rt.getProperty(first, rt.publicName("nextLine")) === last);
  assert.equal(rt.getProperty(last, rt.publicName("validity")), "valid");
  rt.callProperty(block, release, first, first);
  assert.ok(rt.getProperty(block, rt.publicName("firstInvalidLine")) === last);
  assert.equal(rt.getProperty(last, rt.publicName("validity")), "invalid");
});

test("a listener added to a mirror after layout is heard on the line and its children", async () => {
  const rt = await runtime();
  const mirror = rt.construct(rt.classNamed("flash.events::EventDispatcher"));
  const format = rt.construct(rt.classNamed("flash.text.engine::ElementFormat"));
  const text = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "a", format, mirror);
  const block = rt.construct(rt.classNamed("flash.text.engine::TextBlock"), text);
  const line = rt.callProperty(block, rt.publicName("createTextLine"));
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  const add = rt.publicName("addChild");
  rt.callProperty(line, add, child);
  assert.equal(heard(child, "added"), false);

  const listener = { $f: () => {} };
  rt.callProperty(mirror, rt.publicName("addEventListener"), "added", listener);
  assert.equal(heard(line, "added"), true);
  assert.equal(heard(child, "added"), true);

  rt.callProperty(block, rt.publicName("recreateTextLine"), line);
  rt.callProperty(line, add, child);
  assert.equal(heard(child, "added"), true);
  rt.callProperty(mirror, rt.publicName("removeEventListener"), "added", listener);
  assert.equal(heard(child, "added"), false);
});

test("a graphic assigned its own holder reports #2024 after detaching the old child", async () => {
  const rt = await runtime();
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  const element = rt.construct(rt.classNamed("flash.text.engine::GraphicElement"), child);
  const holder = rt.getProperty(child, rt.publicName("parent"));
  const graphic = rt.publicName("graphic");
  assert.throws(
    () => rt.setProperty(element, graphic, holder),
    (error) => rt.toString(error).includes("#2024"),
  );
  assert.ok(rt.getProperty(element, graphic) === holder);
  assert.equal(rt.getProperty(child, rt.publicName("parent")), null);
});

test("deep mirrors refuse an oversized line before installing a partial region vector", async () => {
  const rt = await runtime();
  const format = rt.construct(rt.classNamed("flash.text.engine::ElementFormat"));
  const mirror = rt.construct(rt.classNamed("flash.events::EventDispatcher"));
  const vector = rt.applyType(rt.classNamed("__AS3__.vec::Vector"), [
    rt.classNamed("flash.text.engine::ContentElement"),
  ]);
  const group = rt.classNamed("flash.text.engine::GroupElement");
  const text = rt.classNamed("flash.text.engine::TextElement");
  let items = [];
  for (let i = 0; i < 257; i++) {
    items.push(rt.construct(text, "a", format));
  }

  const leaves = items;
  rt.setProperty(items[1], rt.publicName("text"), "a\u200b");
  for (let depth = 0; depth < 256; depth++) {
    const children = vector.$it.instance();
    children.$a = items;
    items = [rt.construct(group, children, null, mirror)];
  }

  const block = rt.construct(rt.classNamed("flash.text.engine::TextBlock"), items[0]);
  const create = rt.publicName("createTextLine");
  assert.throws(
    () => rt.callProperty(block, create),
    (error) => rt.toString(error).includes("#1000"),
  );
  assert.equal(rt.getProperty(block, rt.publicName("firstLine")), null);

  // The same content is usable at a width that fits a single leaf.
  const line = rt.callProperty(block, create, null, 1, 0, true);
  assert.equal(rt.getProperty(line, rt.publicName("mirrorRegions")).$a.length, 256);

  // With the outermost mirror off, the whole line just fits. A handler
  // switching it back on during reuse must leave the prior result intact.
  const eventMirror = rt.publicName("eventMirror");
  rt.setProperty(items[0], eventMirror, null);
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  rt.callProperty(line, rt.publicName("addChild"), child);
  rt.callProperty(child, rt.publicName("addEventListener"), "removed", {
    $f: () => rt.setProperty(items[0], eventMirror, mirror),
  });
  assert.throws(
    () => rt.callProperty(block, rt.publicName("recreateTextLine"), line),
    (error) => rt.toString(error).includes("#1000"),
  );
  assert.equal(rt.getProperty(block, rt.publicName("firstLine")), null);
  assert.equal(rt.getProperty(block, rt.publicName("textLineCreationResult")), "emergency");
  assert.equal(rt.callProperty(block, rt.publicName("findNextAtomBoundary"), 1), 2);

  // The 130 nonempty leaves fit in logical order. Each splits into
  // two visual regions, taking the 256 mirrored groups over the limit.
  const value = rt.publicName("text");
  for (let i = 0; i < leaves.length; i++) {
    rt.setProperty(leaves[i], value, i >= 130 ? "" : i % 2 ? "\u05d1b" : "a\u05d0");
  }
  assert.throws(
    () => rt.callProperty(block, create),
    (error) => rt.toString(error).includes("#1000"),
  );
  assert.equal(rt.getProperty(block, rt.publicName("firstLine")), null);
});
