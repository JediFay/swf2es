import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PUBLIC_APPS } from "../../tools/notices.ts";

// Package boundaries (docs/architecture/overview.md). pnpm only links the packages a
// package.json lists, so the build already rejects imports that are not
// declared; this test guards the declarations themselves.
const allowed: Record<string, string[]> = {
  native: [],
  format: ["native"],
  context3d: [],
  codegen: ["format"],
  runtime: ["format"],
  // native for its CPU backend alone (render/cpu), below.
  render: ["context3d", "native"],
  player: ["codegen", "context3d", "format", "native", "render", "runtime"],
  "player-hosts": ["codegen", "player"],
  // context3d for its WebGL backend alone, imported as a SWF first asks for a context (below).
  web: ["codegen", "context3d", "format", "player", "player-hosts"],
  cli: ["codegen", "format", "player", "runtime"],
  // The browser build: it bundles them, so at build time alone.
  swf2es: ["codegen", "player-hosts", "web"],
};

// vendor/ holds C libraries alone, compiled into native's binaries rather than linked by pnpm:
// no package is a third-party one swf2es forks.
const nativeVendor = ["jxrlib", "libtess2", "lzma-sdk", "minimp3", "wuffs", "zlib"];

// These run in browsers, workers and node alike, so they must not see DOM or
// node types; without them the build rejects `node:` imports and DOM globals.
const portable = ["native", "format", "codegen", "runtime"];

const root = new URL("../../packages/", import.meta.url);
const appsRoot = new URL("../../apps/", import.meta.url);
const readJson = (path: string, base = root) =>
  JSON.parse(readFileSync(new URL(path, base), "utf8"));
// tsconfig.json may contain comments.
const readJsonc = (path: string) =>
  JSON.parse(readFileSync(new URL(path, root), "utf8").replace(/^\s*\/\/.*$/gm, ""));

/** The @swf2es/ names a package.json lists, without the scope. */
function internalDependencies(pkg: Record<string, Record<string, string> | undefined>): string[] {
  return [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]
    .filter((d) => d.startsWith("@swf2es/"))
    .map((d) => d.slice("@swf2es/".length))
    .sort();
}

for (const [name, deps] of Object.entries(allowed)) {
  test(`${name} depends only on ${deps.join(", ") || "nothing"}`, () => {
    assert.deepEqual(internalDependencies(readJson(`${name}/package.json`)), deps);
  });
}

test("vendor/ holds the native libraries alone", () => {
  // The submodules, not the directory: a checkout keeps a removed submodule's built files there.
  const modules = readFileSync(new URL("../../.gitmodules", import.meta.url), "utf8");
  const vendored = [...modules.matchAll(/^\s*path = vendor\/(\S+)$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(vendored, nativeVendor);
});

// Apps (apps/*) may use any package, and no package may use an app.
const apps = readdirSync(appsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

test("every package is in the table", () => {
  // A package is a directory with a package.json: a moved package's ignored build output stays behind.
  const packages = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(new URL(`${entry.name}/package.json`, root)),
    )
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(packages, Object.keys(allowed).sort());
});

for (const app of apps) {
  test(`app ${app} depends only on packages`, () => {
    const pkg = readJson(`${app}/package.json`, appsRoot);
    // But the ones a release publishes for npx to run (tools/notices.ts).
    assert.equal(!pkg.private, PUBLIC_APPS.includes(app), "an app is not published");
    for (const dep of internalDependencies(pkg)) {
      assert.ok(
        Object.hasOwn(allowed, dep),
        `${app} depends on @swf2es/${dep}, which is not a package`,
      );
    }
  });
}

test("no package depends on an app", () => {
  const appNames = new Set(
    apps.map((app) =>
      String(readJson(`${app}/package.json`, appsRoot).name).slice("@swf2es/".length),
    ),
  );
  for (const name of Object.keys(allowed)) {
    const used = internalDependencies(readJson(`${name}/package.json`)).filter((d) =>
      appNames.has(d),
    );
    assert.deepEqual(used, [], `${name} depends on an app`);
  }
});

for (const name of portable) {
  test(`${name} has no DOM or node types`, () => {
    const { compilerOptions } = readJsonc(`${name}/tsconfig.json`);
    assert.deepEqual(compilerOptions.types, []);
    assert.ok(
      !compilerOptions.lib.some((lib: string) => /^dom/i.test(lib)),
      `lib: ${compilerOptions.lib}`,
    );
  });
}

for (const [name, config] of [
  ["context3d", "core"],
  ["render", "core"],
  ["render", "cpu"],
]) {
  test(`${name}'s ${config} has no DOM or node types`, () => {
    const { compilerOptions } = readJsonc(`${name}/tsconfig.${config}.json`);
    assert.deepEqual(compilerOptions.types, []);
    assert.deepEqual(compilerOptions.lib, ["ES2022"]);
  });
}

// web depends on context3d for the WebGL backend `configure({ stage3D: true })` loads alone: one
// file imports it, and only a dynamic import reaches that file, so that the browser build's first
// load, and a SWF that never asks for a context, carry none of it.
test("only web's stage3d-webgl.ts imports context3d, reached by a dynamic import alone", () => {
  const src = fileURLToPath(new URL("web/src/", root));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts"));
  const source = (file: string) => readFileSync(join(src, file), "utf8");

  assert.deepEqual(
    files.filter((file) => /(?:from|import)\s*\(?\s*"@swf2es\/context3d[/"]/.test(source(file))),
    ["stage3d-webgl.ts"],
  );
  assert.deepEqual(
    files.filter((file) => /from\s*"\.\/stage3d-webgl\.js"/.test(source(file))),
    [],
  );
  assert.deepEqual(
    files.filter((file) => /import\(\s*"\.\/stage3d-webgl\.js"\s*\)/.test(source(file))),
    ["stage3d.ts"],
  );
});

// render depends on native for its CPU backend alone, so that a page that never draws on the
// CPU pulls nothing of native in through render's core or its WebGL backend.
test("only render's src/cpu/ imports native", () => {
  const src = fileURLToPath(new URL("render/src/", root));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts"));
  assert.ok(files.some((file) => file.startsWith("cpu/")));

  const importers = files.filter((file) =>
    /(?:from|import)\s*\(?\s*"@swf2es\/native[/"]/.test(readFileSync(join(src, file), "utf8")),
  );
  assert.ok(importers.length > 0, "nothing imports native: drop the dependency");
  assert.deepEqual(
    importers.filter((file) => !file.startsWith("cpu/")),
    [],
  );

  // Nor through src/cpu/ by a relative path.
  const throughCpu = files.filter(
    (file) =>
      !file.startsWith("cpu/") &&
      /(?:from|import)\s*\(?\s*"\.\.?\/cpu\//.test(readFileSync(join(src, file), "utf8")),
  );
  assert.deepEqual(throughCpu, []);

  // Its tsconfig builds src/cpu alone, and the core's and the WebGL backend's take none of it.
  assert.deepEqual(readJsonc("render/tsconfig.cpu.json").include, ["src/cpu"]);
  assert.deepEqual(readJsonc("render/tsconfig.core.json").include, ["src/*.ts"]);
  assert.deepEqual(readJsonc("render/tsconfig.webgl.json").include, ["src/webgl"]);
});

// Only the player's CPU drawers import render's CPU backend. The WebGL
// view loads its companion on demand. No worker pulls it in (build-thread.test.ts).
test("only the player's src/cpu/ imports render's CPU backend", () => {
  const src = fileURLToPath(new URL("player/src/", root));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts"));
  const importers = files.filter((file) =>
    /(?:from|import)\s*\(?\s*"@swf2es\/render\/cpu["/]/.test(readFileSync(join(src, file), "utf8")),
  );
  assert.deepEqual(importers.sort(), ["cpu/auto.ts", "cpu/drawer.ts"]);

  // No relative path either, except the WebGL view's one dynamic import.
  const throughCpu = files.filter((file) => {
    if (file.startsWith("cpu/")) {
      return false;
    }

    let source = readFileSync(join(src, file), "utf8");
    if (file === "scene/view.ts") {
      assert.ok(source.includes('import("../cpu/auto.js")'));
      source = source.replace('import("../cpu/auto.js")', "");
    }

    return [...source.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]*)"/g)].some(([, specifier]) =>
      relative(src, join(src, dirname(file), specifier))
        .replaceAll("\\", "/")
        .startsWith("cpu/"),
    );
  });
  assert.deepEqual(throughCpu, []);

  const exports = readJson("player/package.json").exports;
  assert.equal(exports["./cpu"].default, "./dist/cpu/index.js");
});

// Inside the player, playerglobal/ is AS3's bindings only: it imports the
// player, and the player imports it once, where Scripting registers its
// natives and hooks (docs/architecture/player.md, "Source layout").
const playerSrc = fileURLToPath(new URL("player/src/", root));
const registration = "scripting.ts -> playerglobal/index.ts";

test("the player imports playerglobal only to register it", () => {
  const files = readdirSync(playerSrc, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts") && !file.startsWith("playerglobal/"));
  assert.ok(files.length > 0);

  const imports: string[] = [];
  for (const file of files) {
    const source = readFileSync(join(playerSrc, file), "utf8");
    for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]*)"/g)) {
      const target = relative(playerSrc, join(playerSrc, dirname(file), specifier))
        .replaceAll("\\", "/")
        .replace(/\.js$/, ".ts");
      if (target.startsWith("playerglobal/")) {
        imports.push(`${file} -> ${target}`);
      }
    }
  }

  assert.deepEqual(imports, [registration]);
});
