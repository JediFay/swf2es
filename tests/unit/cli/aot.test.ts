// The JIT/AOT invariant end to end: the swf2es command's modules, byte for
// byte what the player compiles in the browser for the same SWF, here its
// own compile path (Code.link) run in node with the release codegen.wasm.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { actionsKey, type Codegen, createCodegen } from "@swf2es/codegen";
import { readActions, readSwf } from "@swf2es/format";
import { containerEngine, libraries, runOracle } from "../../../oracle/oracle.ts";
import type { Library } from "../../../packages/player/dist/display/timeline.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { Avm1Assembler } from "../../avm1-assembler.ts";
import { cases, scripted } from "../../player/cases.ts";
import { libraryAbcs, libraryFiles } from "../../player/libraries.ts";
import { compileScripts } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";

const out = fileURLToPath(new URL("../out/cli/", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = fileURLToPath(new URL("../../../packages/cli/dist/main.js", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

function swf2es(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

/** The modules the player compiles for `swf` as its main movie: the libraries' first. */
async function playerModules(
  swf: Uint8Array,
  libs: Uint8Array[],
  air = false,
  apiVersion: "latest" | "root" | number = "latest",
): Promise<string[]> {
  const modules: string[] = [];
  const codegen = await createCodegen(wasm);
  const recording: Codegen = Object.create(codegen);
  recording.compileModule = (hashes, index) => {
    const module = codegen.compileModule(hashes, index);
    modules.push(module);
    return module;
  };

  const scripting = new Scripting(recording, {
    air,
    apiVersion,
    swfVersion: readSwf(swf).header.version,
  });
  await scripting.loadLibraries(libs);
  await scripting.code.link(readSwf(swf), scripting.mainDomain, "", {} as Library);
  return modules;
}

/** The command's modules for the file at `path`, the libraries' first, as manifest.json lists them. */
function cliModules(path: string, libs: string[], name: string, ...options: string[]): Buffer[] {
  const dir = `${out}aot/${name}/`;
  const r = swf2es(
    path,
    "-o",
    dir,
    "--emit-libraries",
    "-q",
    ...options,
    ...libs.flatMap((l) => ["--lib", l]),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  const manifest = JSON.parse(readFileSync(`${dir}manifest.json`, "utf8"));
  const files = [...manifest.libraries, ...manifest.abcs].map((e: { module: string }) => e.module);
  return files.map((f) => readFileSync(dir + f));
}

function assertSame(cliOut: Buffer[], player: string[]): void {
  assert.equal(cliOut.length, player.length);
  for (const [i, module] of player.entries()) {
    assert.ok(cliOut[i].equals(Buffer.from(module)), `module ${i} differs`);
  }
}

test("the command's modules are the player's for its cases' SWFs", { skip }, async () => {
  const libs = libraryAbcs(`${out}libraries/`);
  const libPaths = libraryFiles(`${out}libraries/`);
  const picked = ["scripted", "events", "init", "goto-children"];
  const chosen = cases.filter((c) => picked.includes(c.name));
  assert.equal(chosen.length, picked.length);
  const abcs = compileScripts(
    chosen.map((c) => c.script as string),
    `${out}scripts`,
  );
  const swfs = chosen.map((c) => ({
    name: c.name,
    swf: (c.swf as (abc: Uint8Array) => Uint8Array)(abcs.get(c.script as string) as Uint8Array),
  }));
  // Two DoABC2s, the second lazy: both added before either compiles.
  swfs.push({
    name: "two-abcs",
    swf: w.swf({
      width: 100,
      height: 50,
      frameRate: 24,
      frameCount: 1,
      tags: [
        w.fileAttributes(true),
        w.doAbc(abcs.get("Main") as Uint8Array, "Main"),
        w.doAbc(abcs.get("Events") as Uint8Array, "Events", true),
        w.showFrame(),
        w.end(),
      ],
    }),
  });

  mkdirSync(`${out}swfs`, { recursive: true });
  for (const { name, swf } of swfs) {
    const path = `${out}swfs/${name}.swf`;
    writeFileSync(path, swf);
    assertSame(cliModules(path, libPaths, name), await playerModules(swf, libs));
  }

  // With no --lib, the libraries the packages ship: these, unless the tests play on Flash Player's.
  if (process.env.SWF2ES_PLAYERGLOBAL !== "adobe") {
    const path = `${out}swfs/scripted.swf`;
    assert.deepEqual(
      cliModules(path, [], "scripted-default"),
      cliModules(path, libPaths, "scripted"),
    );
  }

  // Again into the same directory, without the libraries: theirs are gone,
  // what else is there stays.
  const dir = `${out}aot/two-abcs/`;
  writeFileSync(`${dir}notes.txt`, "kept");
  const again = swf2es(
    `${out}swfs/two-abcs.swf`,
    "-o",
    dir,
    "-q",
    "--lib",
    libPaths[0],
    "--lib",
    libPaths[1],
  );
  assert.equal(again.status, 0, again.stderr);
  assert.ok(!existsSync(`${dir}lib-0.js`) && !existsSync(`${dir}lib-1.js`));
  assert.ok(existsSync(`${dir}abc-1.js`) && existsSync(`${dir}notes.txt`));
});

test("with --air, the command's modules are an AIR player's, keyed apart", { skip }, async () => {
  const libs = libraryAbcs(`${out}libraries/`);
  const libPaths = libraryFiles(`${out}libraries/`);
  const scripted = cases.find((c) => c.name === "scripted");
  assert.ok(scripted);
  const abc = compileScripts([scripted.script as string], `${out}scripts-air`).get(
    scripted.script as string,
  ) as Uint8Array;
  const swf = (scripted.swf as (abc: Uint8Array) => Uint8Array)(abc);
  mkdirSync(`${out}swfs`, { recursive: true });
  const path = `${out}swfs/scripted-air.swf`;
  writeFileSync(path, swf);

  assertSame(
    cliModules(path, libPaths, "scripted-air", "--air"),
    await playerModules(swf, libs, true),
  );
  cliModules(path, libPaths, "scripted-web");
  const manifest = (name: string) =>
    JSON.parse(readFileSync(`${out}aot/${name}/manifest.json`, "utf8"));
  const air = manifest("scripted-air");
  const web = manifest("scripted-web");
  assert.deepEqual([air.apiVersion, web.apiVersion], [51, 50]);
  // A host of the other mode asks for keys the manifest does not have.
  const keys = (m: { abcs: { key: string }[] }) => new Set(m.abcs.map((e) => e.key));
  assert.ok([...keys(air)].every((key) => !keys(web).has(key)));
});

test("with --api, the command's modules are a player's at that version", { skip }, async () => {
  const libs = libraryAbcs(`${out}libraries/`);
  const libPaths = libraryFiles(`${out}libraries/`);
  const versioned = cases.find((c) => c.name === "versioned-isplaying");
  assert.ok(versioned);
  const abc = compileScripts([versioned.script as string], `${out}scripts-api`).get(
    versioned.script as string,
  ) as Uint8Array;
  // A SWF 12 root.
  const swf = (versioned.swf as (abc: Uint8Array) => Uint8Array)(abc);
  mkdirSync(`${out}swfs`, { recursive: true });
  const path = `${out}swfs/versioned.swf`;
  writeFileSync(path, swf);

  const root = await playerModules(swf, libs, false, "root");
  assertSame(cliModules(path, libPaths, "versioned-root", "--api", "root"), root);
  assertSame(cliModules(path, libPaths, "versioned-12", "--api", "12"), root);
  assertSame(
    cliModules(path, libPaths, "versioned-air", "--api", "root", "--air"),
    await playerModules(swf, libs, true, "root"),
  );
  // At the latest, the class's own isPlaying is an override without the word.
  const latest = swf2es(
    path,
    "-o",
    `${out}aot/versioned-latest/`,
    "-q",
    ...libPaths.flatMap((l) => ["--lib", l]),
  );
  assert.equal(latest.status, 1);
  assert.match(latest.stderr, /VerifyError #1053/);
  const apiVersion = (name: string) =>
    JSON.parse(readFileSync(`${out}aot/${name}/manifest.json`, "utf8")).apiVersion;
  assert.deepEqual(
    ["versioned-root", "versioned-12", "versioned-air"].map(apiVersion),
    [12, 12, 13],
  );
});

test("the command's modules are the player's for as3pb's ABC", { skip }, async () => {
  // avmshell's libraries, which as3pb's code links against.
  const libs = libraries(["builtin", "shell_toplevel"], `${out}shell/`).map((l) => l.abc);
  const libPaths = ["builtin", "shell_toplevel"].map((n) => `${out}shell/${n}.abc`);
  const dir = `${root}tests/programs/as3pb/`;
  const sources = readFileSync(`${dir}runtime/test/bench/shell-sources.txt`, "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"));
  const [result] = runOracle(
    [
      {
        source: `${dir}runtime/test/bench/ShellMain.as`,
        name: "as3pb/ShellMain",
        ascArgs: [
          "-AS3",
          "-optimize",
          "-inline",
          "-strict",
          ...sources.flatMap((s) => ["-in", relative(root, `${dir}${s}`)]),
        ],
      },
    ],
    out,
    { run: false },
  );
  assert.ok(result.compiled, result.compileLog);

  // A bare ABC to the command; to the player, the same ABC in a SWF's one DoABC.
  const path = `${out}as3pb/ShellMain.abc`;
  const abc = new Uint8Array(readFileSync(path));
  assertSame(cliModules(path, libPaths, "as3pb"), await playerModules(scripted(abc), libs));
});

test("the command explains what it cannot do", () => {
  mkdirSync(out, { recursive: true });
  const none = swf2es("compile");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /expected one input file/);

  const help = swf2es("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^usage: swf2es/);

  const missing = swf2es(`${out}missing.swf`, "--lib", `${out}missing.abc`);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read input .*missing\.swf: ENOENT/);

  const unknown = swf2es("--frobnicate");
  assert.equal(unknown.status, 2);

  const write = (name: string, bytes: Uint8Array) => {
    writeFileSync(out + name, bytes);
    return out + name;
  };
  const as3 = (...tags: Uint8Array[]) =>
    w.swf({
      width: 10,
      height: 10,
      frameRate: 24,
      frameCount: 1,
      tags: [w.fileAttributes(true), ...tags, w.showFrame(), w.end()],
    });
  // An empty ABC: version 46.16, then twelve counts of nothing.
  const abc = new Uint8Array([16, 0, 46, 0, ...new Array(12).fill(0)]);
  const lib = write("lib.abc", abc);
  const refused = (file: string, message: RegExp, ...args: string[]) => {
    const r = swf2es(file, "--lib", lib, ...args);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, message);
  };

  // No DoABC: nothing to compile, said so rather than an empty manifest.
  refused(write("empty.swf", as3()), /no DoABC or DoABC2 tag/);
  const whole = as3(w.doAbc(abc, "A"));
  refused(write("cut.swf", whole.subarray(0, whole.length - 8)), /truncated SWF/);
  refused(write("short.abc", new Uint8Array([16, 0])), /neither a SWF nor an ABC/);
  refused(write("nothing.abc", new Uint8Array()), /neither a SWF nor an ABC/);

  // A library's rejection names the library, not the input.
  const bad = write("bad.abc", new Uint8Array([16, 0, 46, 0, 255]));
  const rejected = swf2es(write("ok.abc", abc), "--lib", bad);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^swf2es: error: library bad was rejected: VerifyError #\d+/);

  // An output that cannot be written is an error, not a stack.
  refused(write("ok2.abc", abc), /cannot write .*lib\.abc: (EEXIST|ENOTDIR)/, "-o", lib);

  // --api: a version that does not read, and root for an ABC, which has no header.
  for (const [args, message] of [
    [["--api", "0"], /--api takes root, latest or a SWF version, not "0"/],
    [["--api", "newest"], /--api takes root, latest or a SWF version/],
    [["--api", "root"], /an ABC, whose version --api root has no header to take/],
  ] as const) {
    const r = swf2es(write("ok3.abc", abc), "--lib", lib, ...args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, message);
  }
});

test("an AVM1 SWF compiles to one module of its action blocks, without libraries", async () => {
  mkdirSync(out, { recursive: true });
  const block = (text: string) => [...new Avm1Assembler().push(text).trace().end().bytes()];
  const swf = w.swf({
    version: 6,
    width: 10,
    height: 10,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.doAction(block("one")),
      w.showFrame(),
      w.doAction(block("two")),
      w.showFrame(),
      w.end(),
    ],
  });
  const path = `${out}avm1.swf`;
  const dir = `${out}avm1/`;
  writeFileSync(path, swf);
  const r = swf2es(path, "-o", dir, "-q", "--lib", `${out}missing.abc`);
  assert.equal(r.status, 0, r.stderr);

  const manifest = JSON.parse(readFileSync(`${dir}manifest.json`, "utf8"));
  const module = readFileSync(`${dir}avm1.js`, "utf8");
  const read = readSwf(swf);
  const codegen = await createCodegen(wasm);
  assert.equal(module, codegen.compileActionsModule(read.bytes, readActions(read)));
  assert.match(module, /V\.trace\(cx, "one"\)/);
  assert.deepEqual(manifest.abcs, []);
  assert.equal(manifest.input.version, 6);
  const sha = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
  assert.deepEqual(manifest.avm1, {
    module: "avm1.js",
    sha256: sha(read.bytes),
    blocks: 2,
    key: sha(actionsKey(codegen, sha(read.bytes), readActions(read))),
    length: module.length,
  });
  // The blocks' ranges number the module's entries: listed otherwise, another key.
  const listed = readActions(read);
  const reversed = { version: 6, blocks: [...listed.blocks].reverse() };
  assert.notEqual(
    actionsKey(codegen, sha(read.bytes), reversed),
    actionsKey(codegen, sha(read.bytes), listed),
  );

  // AVM1 has no API versions: --air is a mistake in the command line.
  const air = swf2es(path, "-o", `${out}avm1-air/`, "-q", "--air");
  assert.equal(air.status, 2);
  assert.match(air.stderr, /AVM1 SWF, which --air does not apply to/);
  assert.ok(!existsSync(`${out}avm1-air/manifest.json`));
  const api = swf2es(path, "-o", `${out}avm1-api/`, "-q", "--api", "root");
  assert.equal(api.status, 2);
  assert.match(api.stderr, /AVM1 SWF, which --api does not apply to/);
});
