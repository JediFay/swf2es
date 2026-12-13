import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

async function setup(air: boolean) {
  const s = new Scripting(await createCodegen(wasm), { air });
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  const rt = s.rt;
  const get = (o: avm2.Value, name: string) => rt.getProperty(o, rt.publicName(name));
  const set = (o: avm2.Value, name: string, value: avm2.Value) =>
    rt.setProperty(o, rt.publicName(name), value);
  const call = (o: avm2.Value, name: string, ...args: avm2.Value[]) =>
    rt.callProperty(o, rt.publicName(name), ...args);
  const error = (name: string, id: number) => (e: unknown) =>
    (e as avm2.AsObject)?.$traits?.name === name && get(e, "errorID") === id;
  const cls = rt.classNamed("flash.printing::PrintJob");
  return { s, rt, get, set, call, error, cls, job: rt.construct(cls) };
}

test("a host without a print dialog declines the job", async (t) => {
  const { s, get, call, cls, job, error } = await setup(false);
  t.after(() => s.destroy());
  assert.equal(get(cls, "isSupported"), false);
  assert.equal(
    s.clipboard.gesture(() => call(job, "start")),
    false,
  );
  assert.throws(() => call(job, "addPage", null), error("Error", 2057));
  call(job, "send");
});

test("AIR paper sizes, orientations and print options belong to each job", async (t) => {
  const { s, rt, get, set, call, cls, job, error } = await setup(true);
  t.after(() => s.destroy());
  assert.equal(get(cls, "supportsPageSetupDialog"), false);
  assert.equal(get(cls, "active"), false);
  assert.equal(call(job, "start2", null, false), false);
  assert.equal(call(job, "showPageSetupDialog"), false);
  call(job, "terminate");
  call(job, "selectPaperSize", "letter");
  set(job, "orientation", "landscape");
  set(job, "copies", 2);
  set(job, "jobName", "Labels");
  assert.equal(get(job, "paperWidth"), 792);
  assert.equal(get(job, "pageHeight"), 612);
  assert.equal(get(get(job, "printableArea"), "width"), 792);
  assert.equal(get(get(job, "paperArea"), "height"), 612);
  assert.equal(get(job, "jobName"), "Labels");
  assert.equal(get(job, "copies"), 2);
  const other = rt.construct(cls);
  assert.equal(get(other, "orientation"), "portrait");
  assert.equal(get(other, "copies"), 1);
  assert.throws(() => call(job, "selectPaperSize", "unknown"), error("ArgumentError", 2008));
  assert.throws(() => set(job, "orientation", "unknown"), error("ArgumentError", 2008));

  const options = rt.construct(rt.classNamed("flash.printing::PrintJobOptions"), true);
  assert.equal(get(options, "printMethod"), null);
  set(options, "printMethod", "vector");
  assert.equal(get(options, "printMethod"), "vector");
  assert.equal(get(options, "printAsBitmap"), true);
  assert.throws(() => set(options, "printMethod", "unknown"), error("ArgumentError", 2008));
});
