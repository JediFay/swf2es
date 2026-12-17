<img src="apps/site/static/icon.svg" alt="" width="96" height="96" align="right">

# swf2es

swf2es plays SWF files in the browser. It compiles their ActionScript,
AS3 and AS1/2 alike, to JavaScript, so the browser's own JIT runs it, and
draws them with a WebGL 2 renderer of its own. Fills, lines and BitmapData
filters are computed in WebAssembly: Zig, with libtess2 for the fills.

**Try it** at https://swf2es.dev/play/: open or drop a SWF (it
is read in your browser, never uploaded), or play a demo. The site has the
[guide](https://swf2es.dev/docs/) too. For Stage3D SWFs,
select **Enable Stage3D** in the player controls.

**On your desktop**, the app plays a local SWF or one by its URL, and AIR
applications from their descriptor, with Stage3D on:

```sh
npx @swf2es/desktop movie.swf
npx @swf2es/desktop https://example.com/movie.swf
npx @swf2es/desktop app.xml
```

It needs Node 22.18 or later; the first run downloads Electron, about
100 MB. Open, drop or reopen recent SWFs from its window; its
[README](apps/desktop/README.md) has the rest.

**Status:**
- **ActionScript 3** is tested against avmshell with the Tamarin
  acceptance suite. The [compatibility page](https://swf2es.dev/compatibility/)
  shows the current score.
- **ActionScript 1 and 2** run compiled to JavaScript the same way, with
  AVM1's timelines, clips, buttons, text fields and loads, checked against
  Flash Player on Ruffle's AVM1 tests ([AVM1](docs/avm1.md)).
- **The player** covers the display list and timeline, shapes, morphs,
  text, bitmaps, filters, blend modes, sound, input, loading, sockets,
  workers, ExternalInterface and Pixel Bender (`ShaderJob`, shader
  filters, blends and fills), each checked against Flash under AIR's
  `adl`. Stage3D covers every profile and AGAL 1 to 3: on in the desktop
  app, an opt-in on a page.
- **Gamepads and printing.** ActionScript 3's `GameInput` reads controllers
  exposed by the browser. Both AVM1 and AVM2 can open the system print
  dialog from a user gesture in the browser or desktop app.
- **Not yet:** video streams and Pixel Bender's shader lines.
  Compatibility is incomplete.

## Quick start

```sh
npm install @swf2es/web
```

`@swf2es/web` defines a `<swf2es-player>` element that takes an
`<embed>`'s attributes:

```html
<swf2es-player id="movie" src="movie.swf" width="800" height="600"
  scale="showAll" allowscriptaccess="sameDomain"></swf2es-player>

<script type="module">
  import "@swf2es/web";

  const movie = document.getElementById("movie");
  movie.addEventListener("error", (e) => console.error(e.detail.error));
  await movie.ready; // resolves once the SWF plays
</script>
```

`configure()` sets the page's options, once, before the first player
loads. ActionScript 3 needs no setup: swf2es ships `builtin.abc` (avmplus'
standard library) and its own playerglobal. The packages are ES modules:
serve them through a bundler or an import map that also maps
`@swf2es/player/scene`, `@swf2es/render/cpu`, `@swf2es/render/webgl`, `@swf2es/render/ramps`,
`@swf2es/context3d/device` and `@swf2es/native/render`, which the player
loads with itself. The page must let it compile WebAssembly (SIMD, and
`'wasm-unsafe-eval'` under a CSP).

Without a bundler, load the browser build from a CDN instead, one tag
that defines the element (CSP, isolation and self-hosting in
[the guide](docs/guide.md#from-a-cdn)):

```html
<script type="module" src="https://unpkg.com/swf2es@0.1.61"></script>
```

Or turn an existing page's Flash tags into players:

```js
import { watchFlash } from "@swf2es/web";

watchFlash(); // each <object>/<embed> becomes a <swf2es-player>, those the page adds later too
```

Compile ahead of time with the `swf2es` command (`npm install -g
@swf2es/cli`; in a checkout, `node packages/cli/dist/main.js`), so the page
loads modules instead of compiling them, against the libraries the player
loads, which the command ships too:

```sh
swf2es movie.swf -o movie.swf2es --emit-libraries
```

Or run AS3 bytecode as avmshell does, its `trace()` on stdout, after
avmshell's libraries, which the command also ships:

```sh
swf2es run program.abc
```

[docs/guide.md](docs/guide.md) covers the rest: the element's options,
workers, ExternalInterface, precompiled modules, a SWF headless in node, the
desktop app, sockets and files.

## Packages

```
packages/
  native/        WebAssembly: fills, lines and bitmap kernels (Zig), zlib and LZMA, MP3
  format/        SWF container and tag parsers
  codegen/       bytecode → ES modules, in Zig (codegen.wasm), for JIT and AOT
  runtime/       the AS3 and AVM1 language runtimes
  render/        the renderer: scene list, planner and WebGL 2 backend
  player/        display list, timeline, playerglobal, and the view that drives render/
  player-hosts/  optional hosts: Web Workers, sockets (WebSocket relay, Node TCP),
                 IndexedDB and precompiled module caches
  web/           <swf2es-player>, replaceFlash and ExternalInterface for any page
  swf2es/        the browser build: web/ bundled into one folder for a page's <script> tag
  context3d/     Stage3D's Context3D on WebGL 2
  cli/           the swf2es command: ahead-of-time compiler, avmshell-style runner
apps/
  site/          the demo site on GitHub Pages
  desktop/       an Electron app that plays local SWFs (npm's @swf2es/desktop)
```

[docs/architecture.md](docs/architecture.md) explains how it works, and
[docs/renderer.md](docs/renderer.md) the renderer.

## Development

```sh
git submodule update --init
pnpm install
pnpm build
pnpm check       # Biome format and lint (pnpm format fixes)
pnpm typecheck
pnpm test        # needs podman or docker for the avmshell oracle, and Chrome
```

Node 22.18 or later runs the `.ts` tests and scripts directly.
[AGENTS.md](AGENTS.md) lists every command and the rules. It is written
for coding agents, and it applies to people just as well.

## License

Apache-2.0. Files translated from avmplus are MPL-2.0 and say so at the
top; the third-party code in `packages/native` is listed in its
`LICENSE.third-party`.
