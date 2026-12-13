// Our playerglobal.abc, from the AS3 under as3/playerglobal/src/:
// compiled as avmplus compiles its own libraries, with ASC 1 (the Flex
// SDK's, in the oracle's image) as a builtin library over builtin.abc, with
// API versioning, and the AS3 namespace open as Ruffle's sources expect.
// Its `native` methods are the player's TypeScript natives.
//
//   node tools/playerglobal.ts [--check] [--update]
//
// writes tests/player/out/playerglobal/playerglobal.abc; --check then holds
// its classes to Flash Player's playerglobal.abc (tests/player/out/libraries/,
// from the oracle's image), as SWFs see them, and --update writes the ABC
// into playerglobal-library.ts, which the player ships. The classes the
// browser's Flash Player lacks though Flash's playerglobal does not mark
// them AIR's are marked so as they compile (playerglobal-air.ts).

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { container, containerEngine, libraries } from "../oracle/oracle.ts";
import { type Class, readSurface, type Trait } from "./abc-surface/read.ts";
import { AIR_ONLY } from "./playerglobal-air.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const SOURCES = "as3/playerglobal/src";
const OUT = "tests/player/out/playerglobal";
const FLASH = "tests/player/out/libraries/playerglobal-adobe.abc";
const BUILTIN = "oracle/avmplus/generated/builtin.abc";
export const GENERATED = join(root, "packages/player/src/playerglobal/playerglobal-library.ts");

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) {
      return sources(path);
    }

    return name.endsWith(".as") ? [path] : [];
  });
}

/**
 * ASC marks a name with no [API] with U+E000, version 0, where avmplus' own
 * versions start at U+E294, Flash Player 9's API 660, which is what such a
 * name is in Flash Player's playerglobal: mark it so. Only the strings that
 * end with the mark change, in place, as both are three bytes of UTF-8;
 * code and other constants are left alone, whatever bytes they hold.
 */
function versionMarks(abc: Uint8Array): Uint8Array {
  const out = abc.slice();
  let at = 4;
  const u30 = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = out[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) {
        break;
      }
    }

    return value;
  };

  // The int and uint pools, then the double pool's 8 bytes each, then the strings.
  for (let pool = 0; pool < 2; pool++) {
    for (let count = u30(), i = 1; i < count; i++) {
      u30();
    }
  }

  const doubles = u30();
  at += 8 * Math.max(doubles - 1, 0);
  for (let count = u30(), i = 1; i < count; i++) {
    const end = u30() + at;
    if (end - at >= 3 && out[end - 3] === 0xee && out[end - 2] === 0x80 && out[end - 1] === 0x80) {
      out[end - 2] = 0x8a;
      out[end - 1] = 0x94;
    }

    at = end;
  }

  return out;
}

/** AIR 1.0's API version: what AIR_ONLY's classes are marked with. */
const AIR_1_0 = "661";

/** "pkg::Name" as its source's path under SOURCES. */
const pathOf = (qualified: string) => `${qualified.replace("::", "/").replaceAll(".", "/")}.as`;

/**
 * The source of `file` with its class marked as AIR 1.0's, if AIR_ONLY
 * names it, written under `outDir`; else `file` itself.
 */
function markAirOnly(file: string, outDir: string): string {
  const path = relative(SOURCES, file);
  const qualified = AIR_ONLY.find((name) => pathOf(name) === path);
  if (qualified === undefined) {
    return file;
  }

  const local = qualified.replace(/^.*::/, "");
  const source = readFileSync(join(root, file), "utf8");
  const declaration = new RegExp(
    `^([ \\t]*)public\\s+(?:\\w+\\s+)*(?:class|interface)\\s+${local}\\b`,
    "m",
  );
  if (!declaration.test(source)) {
    throw new Error(`${file} declares no ${local}`);
  }

  const copy = join(outDir, "air-only", path);
  mkdirSync(join(copy, ".."), { recursive: true });
  writeFileSync(copy, source.replace(declaration, `$1[API("${AIR_1_0}")]\n$&`));
  return relative(root, copy);
}

/** Compile our playerglobal into `outDir`, in the repository, which the container sees. */
export function build(outDir = join(root, OUT)): Uint8Array {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const files = sources(SOURCES)
    .sort()
    .map((file) => markAirOnly(file, outDir));
  const unknown = AIR_ONLY.filter((name) => !existsSync(join(root, SOURCES, pathOf(name))));
  if (unknown.length) {
    throw new Error(`AIR_ONLY names what has no source: ${unknown.join(", ")}`);
  }

  const asc = [
    "java -ea -DAS3 -DAVMPLUS -classpath /opt/flex/lib/asc.jar macromedia.asc.embedding.ScriptCompiler",
    `-import ${BUILTIN} -builtin -apiversioning -strict -AS3`,
    `-outdir ${relative(root, outDir)} -out playerglobal`,
    ...files,
  ].join(" ");
  const r = container(containerEngine(), ["-c", asc]);
  const abcFile = join(outDir, "playerglobal.abc");
  let abc: Uint8Array;
  try {
    abc = new Uint8Array(readFileSync(abcFile));
  } catch {
    throw new Error(`ASC wrote no playerglobal.abc:\n${r.stdout}${r.stderr}`);
  }

  const marked = versionMarks(abc);
  writeFileSync(abcFile, marked);
  // ASC also writes C++ glue for avmplus' natives, which ours are not.
  rmSync(join(outDir, "playerglobal.cpp"), { force: true });
  rmSync(join(outDir, "playerglobal.h"), { force: true });
  return marked;
}

// What a SWF sees of a class: its names, their namespaces and API versions,
// types, defaults (numbers by value: an int 1 and a double 1 are one Number
// to a parameter of that type), flags, and [API] metadata.

type Shape = Map<string, string>;

const number = (v: unknown) =>
  Array.isArray(v) && (v[0] === "int" || v[0] === "uint" || v[0] === "double")
    ? ["number", Number(v[1])]
    : (v ?? null);

/**
 * A slot's value as the VM starts it: one with none declared holds its
 * type's default, as one declaring that default does, which a SWF cannot
 * tell apart.
 */
const slotValue = (type: string, v: unknown) => {
  if (v !== undefined && v !== null) {
    return number(v);
  }

  switch (type) {
    case "Number":
      return ["number", Number.NaN];
    case "int":
    case "uint":
      return ["number", 0];
    case "Boolean":
      return ["boolean", false];
    case "*":
      return ["undefined", null];
    default:
      return ["null", null];
  }
};

/** A name with its namespace set in one order: the set is what a SWF sees, not its order. */
function sortedName(name: string): string {
  const m = name.match(/^\{(.*)\}::(.*)$/);
  return m ? `{${m[1].split(",").sort().join(",")}}::${m[2]}` : name;
}

/**
 * Flash Player's playerglobal marks the VM's internal names 42, VM_INTERNAL
 * in the AIR 15 SDK's table; ours 52, VM_INTERNAL in core/api-versions.h,
 * so that it can mark names up to 51 (codegen's namespaces.ts): Flash's
 * shapes are compared with its internal mark spelt as ours.
 */
const asOurInternalMark = (s: string) => s.replaceAll(/@v42(?=[,}])/g, "@v52");

function shapes(abc: Uint8Array, spell = (s: string) => s): Map<string, Shape> {
  const out = new Map<string, Shape>();
  const sorted = (name: string) => sortedName(spell(name));
  const visible = (name: string) =>
    !name.startsWith("{") || /^\{(package|protected|staticprotected|namespace)/.test(name);
  for (const script of readSurface(abc).scripts) {
    for (const t of script.traits) {
      // A definition in an internal namespace is the library's own.
      if (!t.name.startsWith("{package:")) {
        continue;
      }

      const qualified = t.name.replace(/^\{[^:}]*:([^@,}]*)[^}]*\}::/, "$1::");
      if (t.kind !== "class") {
        const definition =
          "method" in t
            ? {
                params: t.method.params.map((p) => [p.type, number(p.default)]),
                returns: t.method.returns,
              }
            : "type" in t
              ? { type: t.type, value: slotValue(t.type, t.value) }
              : {};
        out.set(
          qualified,
          new Map([
            ["(definition)", JSON.stringify({ name: sorted(t.name), kind: t.kind, ...definition })],
          ]),
        );
        continue;
      }

      const c: Class = t.class;
      const shape: Shape = new Map();
      shape.set(
        "(class)",
        JSON.stringify({
          name: sorted(t.name),
          super: c.super,
          flags: c.flags,
          interfaces: c.interfaces.map((i) => i.replace(/^\{.*\}::/, "")),
          constructor: c.init.params.map((p) => [p.type, number(p.default)]),
        }),
      );
      for (const [side, list] of [
        ["static", c.static],
        ["instance", c.instance],
      ] as const) {
        for (const m of list as Trait[]) {
          if (!visible(m.name)) {
            continue;
          }

          const body =
            "method" in m
              ? {
                  params: m.method.params.map((p) => [p.type, number(p.default)]),
                  returns: m.method.returns,
                  rest: m.method.flags.includes("rest"),
                  flags: "flags" in m ? m.flags : [],
                }
              : "type" in m
                ? { type: m.type, value: slotValue(m.type, m.value) }
                : {};
          shape.set(`${side} ${m.kind} ${sorted(m.name)}`, JSON.stringify(body));
        }
      }

      out.set(qualified, shape);
    }
  }

  return out;
}

// What Flash Player 32's playerglobal has (fpdownload.macromedia.com's
// playerglobal32_0.swc) and the oracle's, older, lacks: ours has it too,
// unversioned until the versions roots see are measured.
const NEWER = new Set([
  "flash.ui::ContextMenuBuiltInItems instance method clone",
  "flash.net.drm::DRMDeviceGroup instance getter serverURL",
]);

// Classes of Flash Player 32's playerglobal that the oracle's lacks, so
// --check has nothing to hold them to.
const NEWER_CLASSES = new Set([
  "flash.display::AVLoader",
  "flash.events::AVDictionaryDataEvent",
  "flash.events::AVHTTPStatusEvent",
  "flash.events::AVLoadInfoEvent",
  "flash.events::AVManifestLoadEvent",
  "flash.events::AVPauseAtPeriodEndEvent",
  "flash.events::AVPlayStateEvent",
  "flash.events::AVStatusEvent",
  "flash.events::AVStreamSwitchEvent",
  "flash.events::DRMMetadataEvent",
  "flash.events::VideoTextureEvent",
  "flash.media::AVPlayState",
  "flash.media::AVResult",
]);

// AIR additions to classes also present in Flash Player, with their AIR-only marks.
// AIR 51 exposes ignoreResourceLimits to SWF 13, the first version with Context3D.
const AIR_NEWER = new Set([
  "flash.display::Stage instance getter {package:@v51}::vsyncEnabled",
  "flash.display::Stage instance setter {package:@v51}::vsyncEnabled",
  "flash.display3D::Context3D instance getter {package:@v15}::ignoreResourceLimits",
  "flash.display3D::Context3D instance setter {package:@v15}::ignoreResourceLimits",
  "flash.media::Camera static getter {package:@v41}::permissionStatus",
  "flash.media::Camera instance method {package:@v41}::requestPermission",
  "flash.media::Microphone static getter {package:@v41}::permissionStatus",
  "flash.media::Microphone instance method {package:@v41}::requestPermission",
  "flash.net::Socket instance getter {package:@v41}::tcpNoDelay",
  "flash.net::Socket instance setter {package:@v41}::tcpNoDelay",
]);

/**
 * A class's shape as AIR_ONLY has it: the class's name, in its one package
 * namespace, AIR 1.0's where Flash Player's is unversioned, and nothing
 * else. ASC marks the name alone: the members keep their own versions, so
 * that any other difference, a member's included, is one --check reports.
 * A class Flash Player's already marks is left as it is, and reported.
 */
function airMarked(shape: Shape): Shape {
  const c = JSON.parse(shape.get("(class)") as string);
  const name = /^\{package:([^,@}]*)@v0\}::([^,{}]+)$/.exec(c.name);
  if (!name) {
    return shape;
  }

  const out = new Map(shape);
  out.set("(class)", JSON.stringify({ ...c, name: `{package:${name[1]}@v1}::${name[2]}` }));
  return out;
}

/** Each difference between our classes and Flash Player's same ones, as a line. */
export function check(ours: Uint8Array, flash: Uint8Array): string[] {
  const theirs = shapes(flash, asOurInternalMark);
  const out: string[] = [];
  const mine = shapes(ours);
  for (const [name, shape] of mine) {
    const flashShape = theirs.get(name);
    if (!flashShape) {
      if (!NEWER_CLASSES.has(name)) {
        out.push(`${name}: not Flash Player's`);
      }

      continue;
    }

    const ref = AIR_ONLY.includes(name) ? airMarked(flashShape) : flashShape;

    for (const [key, v] of ref) {
      if (shape.get(key) !== v) {
        out.push(`${name} ${key}\n    Flash ${v}\n    ours  ${shape.get(key) ?? "(missing)"}`);
      }
    }

    for (const key of shape.keys()) {
      const plain = `${name} ${key.replace(/\{[^}]*\}::/, "")}`;
      if (!ref.has(key) && !NEWER.has(plain) && !AIR_NEWER.has(`${name} ${key}`)) {
        out.push(`${name} ${key}: only ours`);
      }
    }
  }

  for (const name of theirs.keys()) {
    if (!mine.has(name)) {
      out.push(`${name}: missing`);
    }
  }

  return out;
}

/** playerglobal-library.ts as it should be for `abc`. */
export function generated(abc: Uint8Array): string {
  return `// swf2es's playerglobal: the ABC compiled from as3/playerglobal, Flash
// Player's API with Ruffle's AS3 and the player's own over its natives.
// Generated by tools/playerglobal.ts --update; not to be edited.
//
// It holds code from Ruffle (https://github.com/ruffle-rs/ruffle), under the
// MIT license or the Apache License 2.0: Copyright (c) 2018-2022 Ruffle LLC
// and Ruffle contributors. Permission is hereby granted, free of charge, to any
// person obtaining a copy of this software and associated documentation files
// (the "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following
// conditions: The above copyright notice and this permission notice shall be
// included in all copies or substantial portions of the Software. THE SOFTWARE
// IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
// PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
// WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
// IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

/** The playerglobal ABC to load after builtin's (Scripting.loadLibraries). */
export const playerglobalLibrary: Uint8Array = Uint8Array.from(
  atob(
    "${Buffer.from(abc).toString("base64")}",
  ),
  (c) => c.charCodeAt(0),
);
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const abc = build();
  console.log(
    `${relative(process.cwd(), join(root, OUT, "playerglobal.abc"))}: ${abc.length} bytes`,
  );
  if (process.argv.includes("--update")) {
    writeFileSync(GENERATED, generated(abc));
  }

  if (process.argv.includes("--check")) {
    // As tests/player/libraries.ts keeps it: the image names it playerglobal.abc.
    if (!existsSync(join(root, FLASH))) {
      const dir = join(root, "tests/player/out/libraries/");
      libraries(["playerglobal"], dir);
      renameSync(join(dir, "playerglobal.abc"), join(root, FLASH));
    }

    const differences = check(abc, new Uint8Array(readFileSync(join(root, FLASH))));
    for (const d of differences) {
      console.log(d);
    }

    console.log(
      `${shapes(abc).size} definitions, ${differences.length} differences from Flash Player's`,
    );
    process.exitCode = differences.length ? 1 : 0;
  }
}
