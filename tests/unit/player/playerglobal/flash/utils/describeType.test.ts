// flash.utils.describeType (as3/playerglobal/src/flash/utils/describeType.as):
// avmplus' with Flash Player 10's flags, but undefined is TypeError #1010 in
// Flash, adl and Flash Player 32 alike, where avmplus describes it as void.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../../../oracle/oracle.ts";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../../../../player/libraries.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../../../out/player-describe-type/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

test("describeType of undefined is #1010; of null, the null type", { skip }, async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm), { realTime: null, debugger: true });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = s.rt;
  const describe = rt.definitionNamed("flash.utils::describeType", rt.root) as avm2.AsObject;

  assert.throws(
    () => rt.call(describe, null, undefined),
    (error) =>
      rt.toString(rt.caught(error)) ===
      "TypeError: Error #1010: A term is undefined and has no properties.",
  );
  const described = rt.call(describe, null, null) as avm2.AsObject;
  // A name read of an XML is its children's: the method is the prototype's.
  const prototype = rt.getProperty(rt.classNamed("XML"), rt.publicName("prototype"));
  const toXMLString = rt.getProperty(prototype, rt.publicName("toXMLString")) as avm2.AsObject;
  assert.equal(
    rt.call(toXMLString, described),
    '<type name="null" isDynamic="false" isFinal="true" isStatic="false"/>',
  );
});
