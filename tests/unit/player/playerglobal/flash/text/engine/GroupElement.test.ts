import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../../packages/player/dist/scripting.js";

test("group edits refuse cycles and read deep or shared content without expanding it", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  const rt = s.rt;
  const cls = rt.classNamed("flash.text.engine::GroupElement");
  const vector = rt.applyType(rt.classNamed("__AS3__.vec::Vector"), [
    rt.classNamed("flash.text.engine::ContentElement"),
  ]);
  const list = (...items: avm2.Value[]) => {
    const v = vector.$it.instance();
    v.$a = items;
    return v;
  };
  const group = (...items: avm2.Value[]) => rt.construct(cls, list(...items));
  const set = (g: avm2.Value, v: avm2.Value) => rt.callProperty(g, rt.publicName("setElements"), v);
  const ungroup = (g: avm2.Value) => rt.callProperty(g, rt.publicName("ungroupElements"), 0);
  const invalid = (e: unknown) => rt.toString(e as avm2.Value).includes("#2004");

  const child = group();
  const parent = group(child);
  assert.throws(() => set(child, list(child)), invalid);
  assert.throws(() => set(child, list(parent)), invalid);
  // Clearing with setElements leaves the parent link in place.
  set(parent, null);
  assert.throws(() => set(child, list(parent)), invalid);

  // The detached group has a downward link but no matching upward one.
  const leaf = group();
  const view = group(leaf);
  const owner = group(view);
  ungroup(owner);
  assert.throws(() => set(leaf, list(view)), invalid);
  assert.equal(rt.getProperty(leaf, rt.publicName("elementCount")), 0);

  const graphic = rt.allocate(rt.classNamed("flash.text.engine::GraphicElement"));
  const graphics = group(graphic);
  assert.equal(rt.getProperty(graphics, rt.publicName("rawText")), "\ufdef");
  rt.setProperty(graphic, rt.publicName("graphic"), null);
  assert.equal(rt.getProperty(graphics, rt.publicName("rawText")), "\ufdef");

  const text = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "");
  let nested = text;
  for (let i = 0; i < 12000; i++) {
    nested = group(nested);
  }

  assert.equal(rt.getProperty(nested, rt.publicName("text")), "");
  // Each pair now exposes the same subtree twice. Walking every path
  // would visit the empty text 2^32 times.
  for (let i = 0; i < 32; i++) {
    const shared = group(nested);
    const outer = group(shared);
    ungroup(outer);
    nested = group(shared, outer);
  }

  assert.equal(rt.getProperty(nested, rt.publicName("rawText")), "");
  rt.setProperty(text, rt.publicName("text"), "x");
  const root = group(nested);
  assert.equal(rt.callProperty(root, rt.publicName("getElementAtCharIndex"), 0x7fffffff), nested);

  const end = group();
  rt.callProperty(root, rt.publicName("replaceElements"), 1, 1, list(end));
  rt.construct(rt.classNamed("flash.text.engine::TextBlock"), root);
  assert.equal(rt.getProperty(end, rt.publicName("textBlockBeginIndex")), 0x7fffffff);

  // Empty graphics have raw positions but no atoms. A shared subtree
  // between two letters must not be expanded into individual pen entries.
  const format = rt.construct(rt.classNamed("flash.text.engine::ElementFormat"));
  rt.setProperty(graphic, rt.publicName("elementFormat"), format);
  let blanks = graphics;
  for (let i = 0; i < 29; i++) {
    const shared = group(blanks);
    const outer = group(shared);
    ungroup(outer);
    blanks = group(shared, outer);
  }

  const letter = () => rt.construct(rt.classNamed("flash.text.engine::TextElement"), "a", format);
  const block = rt.construct(
    rt.classNamed("flash.text.engine::TextBlock"),
    group(letter(), blanks, letter()),
  );
  const line = rt.callProperty(block, rt.publicName("createTextLine"));
  assert.equal(rt.getProperty(line, rt.publicName("atomCount")), 2);
  assert.equal(rt.getProperty(line, rt.publicName("rawTextLength")), 2 ** 29 + 2);
  assert.equal(rt.callProperty(line, rt.publicName("getAtomTextBlockBeginIndex"), 1), 2 ** 29 + 1);
  assert.deepEqual(
    line.$line.runs.map((r: { pens: number[] }) => r.pens.length),
    [1, 1],
  );

  assert.equal(rt.callProperty(block, rt.publicName("findNextAtomBoundary"), 0), 2 ** 29 + 1);
  assert.equal(rt.callProperty(block, rt.publicName("findPreviousAtomBoundary"), 2 ** 29 + 1), 0);
  assert.equal(rt.callProperty(block, rt.publicName("findNextWordBoundary"), 0), 2 ** 29 + 2);

  const mark = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "\u0301b", format);
  rt.setProperty(block, rt.publicName("content"), group(letter(), mark));
  const split = rt.callProperty(block, rt.publicName("createTextLine"));
  assert.equal(split.$line.runs[0].text, "a\u0301");
  assert.deepEqual(split.$line.runs[0].pens, [0, 0]);
  assert.equal(split.$line.runs[1].text, "b");

  // Starting in the empty suffix must not hide the visible prefix of
  // the same group when it occurs again later in the block.
  const newline = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "a\n", format);
  const empty = rt.construct(
    rt.classNamed("flash.text.engine::GraphicElement"),
    null,
    1,
    1,
    format,
  );
  const shared = group(group(newline, empty));
  const outer = group(shared);
  ungroup(outer);
  rt.setProperty(block, rt.publicName("content"), group(shared, outer));
  const firstLine = rt.callProperty(block, rt.publicName("createTextLine"));
  const second = rt.callProperty(block, rt.publicName("createTextLine"), firstLine);
  assert.equal(rt.getProperty(second, rt.publicName("textBlockBeginIndex")), 3);
  assert.equal(rt.getProperty(second, rt.publicName("rawTextLength")), 2);

  let deep = letter();
  for (let i = 0; i < 12000; i++) {
    deep = group(deep);
  }

  for (let i = 0; i < 8; i++) {
    const view = group(deep);
    const owner = group(view);
    ungroup(owner);
    deep = group(view, owner);
  }

  rt.setProperty(block, rt.publicName("content"), deep);
  const repeated = rt.callProperty(block, rt.publicName("createTextLine"));
  assert.equal(rt.getProperty(repeated, rt.publicName("atomCount")), 256);
});
