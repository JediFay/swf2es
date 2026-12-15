# @swf2es/player

The SWF player of [swf2es](https://github.com/swf2es/swf2es): display
list, timeline, playerglobal (the `flash.*` classes) and AVM1, with the
view that drives its WebGL 2 renderer. A page wants
[`@swf2es/web`](https://www.npmjs.com/package/@swf2es/web), which embeds
the player in an element; this package is for a host of its own, such as
a SWF run headless in node.

```sh
npm install @swf2es/player
```

```js
import { readFile } from "node:fs/promises";
import { createCodegen } from "@swf2es/codegen";
import { builtinLibrary, Player, playerglobalLibrary, Scripting } from "@swf2es/player";

const wasm = await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm")));
const scripting = new Scripting(await createCodegen(await WebAssembly.compile(wasm)), {
  print: (line) => console.log(line), // trace()
});
await scripting.loadLibraries([builtinLibrary, playerglobalLibrary]);

const player = new Player(await readFile("movie.swf"), scripting);
await player.start(); // the document class and the first frame
player.tick(); // the next frame
player.destroy();
```

For `BitmapData.draw` of display objects in node, set `scripting.drawer`
for AS3 or `player.avm1.drawer` for AVM1 to `cpuDrawer()` from
`@swf2es/player/cpu` before starting the player. It draws shapes,
bitmaps, gradients, textured `drawTriangles` meshes, projected 3D
objects, embedded text, masks, blend layers and filters.
`unsupported` counts draws missing device text or needing a feature
such as a shader fill. `refused` counts draws beyond the rasterizer's
limits. Call `drawer.destroy()` when finished.

For a stage image in node, call `drawer.render(player)` after
`await player.start()` or any later tick. This returns a frame with
`width`, `height`, premultiplied ARGB `pixels` and a `png()` encoder,
or `null` on an unsupported command or a refusal. A frame missing
device text sets `missingDeviceText`. Use `{ scale: 0.5 }` for a
thumbnail or `{ transparent: true }` to omit the background colour.

For device fonts in node, pass `deviceFonts` when you construct
`Scripting` or `Avm1`. One `DeviceFontProvider` measures and draws the
text. For example, use `canvasFonts(createCanvas)` with `canvasFonts`
from `@swf2es/player` and `createCanvas` from your own installation of
`@napi-rs/canvas`. The browser uses its canvas by default. Embedded
fonts need no provider.

A WebGL view defaults to `drawer: "auto"` and can use the CPU for
bitmap draws followed by pixel reads. Set `drawer: "gpu"` to force
WebGL for bitmap draws. That view's stage always uses WebGL.

`@swf2es/player/libraries` gives the ABCs a SWF's ActionScript 3 links
against without the rest of the player: `builtinLibrary` (avmplus'
builtin.abc), `playerglobalLibrary`, swf2es's own playerglobal, and
`airLibrary`, AIR's additions, for an AIR application.

The [guide](https://swf2es.dev/docs/) has more.

Apache-2.0 ([LICENSE](LICENSE)); code from Ruffle and W3C, and its terms,
in [LICENSE.third-party](LICENSE.third-party).
