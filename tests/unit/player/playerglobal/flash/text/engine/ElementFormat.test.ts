import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCodegen } from "@swf2es/codegen";
import type { As3 } from "../../../../../../../packages/player/dist/as3/types.js";
import { Amf0Reader } from "../../../../../../../packages/player/dist/playerglobal/flash/net/local-values.js";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../../packages/player/dist/scripting.js";

test("an AMF0 ElementFormat has defaults even when its constructor was skipped", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  const rt = s.rt;
  rt.registerClassAlias("fmt", rt.classNamed("flash.text.engine::ElementFormat"));

  // Empty typed object with alias "fmt", as read by Flash Remoting.
  const bytes = new Uint8Array([0x10, 0, 3, 0x66, 0x6d, 0x74, 0, 0, 9]);
  const format = new Amf0Reader(rt, bytes).value() as As3<"flash.text.engine::ElementFormat">;
  assert.equal(rt.prop(format, "locked"), false);
  assert.equal(rt.prop(format, "fontSize"), 12);
  const font = rt.prop(format, "fontDescription");
  assert.ok(font);
  assert.equal(rt.prop(font, "locked"), true);
  assert.equal(rt.prop(format, "fontDescription"), font);
});
