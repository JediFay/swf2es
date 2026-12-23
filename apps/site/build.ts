// Assembles the site into apps/site/dist/site/, a static directory GitHub Pages serves as it is,
// at SITE_BASE (facts.ts): Astro builds the pages (astro/: the home page, the player, the guide from
// docs/guide.md and the licences) around what this stages in dist/public/ first: the browser
// build (packages/swf2es/dist/, builtin.abc and playerglobal inside it) in player/, the player
// page's script bundled in app/ (bundle.ts), the demo SWFs, the licence texts and the service
// worker. Run after `pnpm build`:
//
//   pnpm --filter @swf2es/site build      (or node apps/site/build.ts)
//   pnpm dev                              (the same staging, then Astro's dev server; PORT, 4321)
//
// The ActionScript 3 demo compiles with ASC in the oracle's image, so
// podman or docker is needed, as for `pnpm test`.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build as astro, dev } from "astro";
import { bundleApp, bundlePlayground } from "./bundle.ts";
import { buildDemos } from "./demos.ts";
import { BASE, build, root, sourceUrl } from "./facts.ts";
import { playgroundMovies } from "./playground.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = join(here, "dist/site/");
const pub = join(here, "dist/public/");

/** Copy the files of `from` whose names `keep` takes, keeping the directories. */
function copyTree(from: string, to: string, keep: (name: string) => boolean): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.isDirectory()) {
      copyTree(source, join(to, entry.name), keep);
    } else if (keep(entry.name)) {
      mkdirSync(to, { recursive: true });
      copyFileSync(source, join(to, entry.name));
    }
  }
}

function sizeOf(path: string): number {
  if (!statSync(path).isDirectory()) {
    return statSync(path).size;
  }

  return readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0);
}

const player = join(root, "packages/swf2es/dist/");
if (!existsSync(join(player, "swf2es.js"))) {
  throw new Error("packages/swf2es is not built: run pnpm build first");
}

if (!existsSync(join(here, "dist/js/main.js"))) {
  throw new Error("apps/site is not built: run pnpm build first");
}

rmSync(pub, { recursive: true, force: true });
mkdirSync(pub, { recursive: true });

// The browser build as a CDN serves it, without its source maps: a few files that find one
// another by relative URL, where the packages' own modules were hundreds, each a round trip.
copyTree(player, join(pub, "player"), (file) => !file.endsWith(".map"));
await bundleApp(here, join(pub, "app"), `${BASE}player/swf2es.js`);

// Keep completions and hover help in sync with the public scripting API.
const declarations = [
  "web/dist/scripting",
  "web/dist/avm1-scripting",
  "runtime/dist/avm2/inspect",
  "player/dist/avm1/describe",
];
await bundlePlayground(
  here,
  join(pub, "app"),
  declarations.map((path) => ({
    filePath: `file:///${path.split("/").pop()}.d.ts`,
    content: readFileSync(join(root, `packages/${path}.d.ts`), "utf8"),
  })),
);

// At the root, the scope it serves: Pages sends no Service-Worker-Allowed for a wider one. A
// classic script, which every browser registers, without the export that makes tsc's a module.
writeFileSync(
  join(pub, "service-worker.js"),
  readFileSync(join(here, "dist/js/service-worker.js"), "utf8").replace(/^export \{\};\n/m, ""),
);

// The demos, built from the repository's sources, and their list for the player.
const demos = buildDemos(join(here, "dist/demos-build/"));
mkdirSync(join(pub, "demos"), { recursive: true });
for (const demo of demos) {
  writeFileSync(join(pub, `demos/${demo.file}`), demo.bytes);
}
for (const [file, bytes] of playgroundMovies(join(here, "dist/demos-build/"))) {
  writeFileSync(join(pub, `demos/${file}`), bytes);
}

writeFileSync(
  join(pub, "demos/demos.json"),
  `${JSON.stringify(
    demos.map(({ file, title, description, source, bytes }) => ({
      file,
      title,
      description,
      // At the commit the site is built from, which is what it plays; one from elsewhere as it is.
      source: /^https:\/\//.test(source) ? source : sourceUrl(source),
      bytes: bytes.length,
    })),
    null,
    2,
  )}\n`,
);

// The licence texts, which the licences page links to.
const licenses = join(pub, "licenses");
mkdirSync(licenses, { recursive: true });
copyFileSync(join(root, "LICENSE"), join(licenses, "swf2es-Apache-2.0.txt"));
copyFileSync(join(root, "oracle/avmplus/LICENSE"), join(licenses, "MPL-2.0.txt"));
copyFileSync(join(root, "vendor/minimp3/LICENSE"), join(licenses, "minimp3-CC0.txt"));
copyFileSync(join(root, "vendor/zlib/LICENSE"), join(licenses, "zlib.txt"));
copyFileSync(join(root, "vendor/libtess2/LICENSE.txt"), join(licenses, "libtess2-SGI.txt"));
copyFileSync(
  join(root, "packages/native/src/render/lyon/LICENSE.third-party"),
  join(licenses, "lyon-MIT.txt"),
);
copyFileSync(join(root, "vendor/jxrlib/LICENSE"), join(licenses, "jxrlib-BSD-2-Clause.txt"));
// as3pb's runtime is in its benchmark's demo SWF.
copyFileSync(join(root, "tests/programs/as3pb/LICENSE"), join(licenses, "as3pb-MIT.txt"));
// The Mandelbrot demo's SWF holds Crossbridge's libraries, GCC's and FreeBSD's among them.
for (const [from, to] of [
  ["LGPL-2.1.txt", "crossbridge-libgomp-LGPL-2.1.txt"],
  ["GPL-2.0.txt", "crossbridge-gcc-GPL-2.0.txt"],
  ["FreeBSD-COPYRIGHT.txt", "crossbridge-FreeBSD-COPYRIGHT.txt"],
  ["compiler-rt-LICENSE.txt", "crossbridge-compiler-rt-LICENSE.txt"],
]) {
  copyFileSync(join(here, "demos/mandel", from), join(licenses, to));
}
// The compiler's notices: Zig's standard library and AssemblyScript's ported parts in codegen.wasm.
copyFileSync(
  join(root, "packages/codegen/LICENSE.third-party"),
  join(licenses, "codegen-third-party.txt"),
);
// Every notice of the C in @swf2es/native's binaries, the LZMA SDK's among them.
copyFileSync(
  join(root, "packages/native/LICENSE.third-party"),
  join(licenses, "native-third-party.txt"),
);
for (const file of ["LICENSE", "ThirdPartyNotices.txt"]) {
  copyFileSync(join(here, "node_modules/monaco-editor", file), join(licenses, `monaco-${file}`));
}
// The site's typefaces, Inter and JetBrains Mono, which the pages serve, each with its notice.
for (const font of ["inter", "jetbrains-mono"]) {
  copyFileSync(
    join(here, `node_modules/@fontsource-variable/${font}/LICENSE`),
    join(licenses, `${font}-OFL-1.1.txt`),
  );
}
// Ruffle's MIT terms are the MIT licence's, under Ruffle's copyright, as its files give it.
writeFileSync(
  join(licenses, "ruffle-MIT.txt"),
  `The MIT License (MIT)

Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`,
);

// The icon as an SVG, and as the bitmaps browsers and home screens ask for by name.
for (const icon of [
  "icon.svg",
  "favicon.ico",
  "icon-192.png",
  "icon-512.png",
  "apple-touch-icon.png",
]) {
  cpSync(join(here, `static/${icon}`), join(pub, icon));
}
// Pages serves an artifact as it is; this keeps Jekyll away were it ever built from a branch.
writeFileSync(join(pub, ".nojekyll"), "");
// The licences were notices.html, which links shared before point at: to notices/, as Pages
// sends no redirect of a site's choosing. The home page sends the player's ?swf= on itself.
writeFileSync(
  join(pub, "notices.html"),
  `<!doctype html>
<meta charset="utf-8">
<title>Licences</title>
<link rel="canonical" href="notices/">
<meta http-equiv="refresh" content="0; url=notices/">
<script>location.replace("notices/" + location.hash);</script>
<p><a href="notices/">The licences</a> have moved.</p>
`,
);

// Astro asks to send anonymous usage data unless told not to.
process.env.ASTRO_TELEMETRY_DISABLED ??= "1";

// --dev serves the pages from Astro's dev server over what was staged, reloading as they change,
// on PORT (4321 by default), instead of building them.
if (process.argv.includes("--dev")) {
  await dev({ root: here, server: { port: Number(process.env.PORT ?? 4321) } });
  await new Promise(() => {});
}

// When the output lives outside the working directory, Astro stages its prerender
// files in the caller's .astro. From tests/site they cannot resolve the site's Shiki themes.
const outputPath = relative(process.cwd(), out) || ".";
process.chdir(here);
await astro({ root: here, logLevel: "warn" });

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
console.log(`site: ${outputPath}, ${kb(sizeOf(out))} at ${build}`);
for (const part of ["player", "app", "demos", "licenses", "docs", "_astro", "pagefind"]) {
  if (existsSync(join(out, part))) {
    console.log(`  ${part}/ ${kb(sizeOf(join(out, part)))}`);
  }
}
