# A CPU rasterizer for display objects

The CPU drawer now covers phases 0 to 5, including the opt-in choice
and parallel bands. The first draft was against c97e4296 (#1012) in
November and the first implementation plan against 3ab080e4 (#1313) on
2026-12-05. The open questions of the first draft were
decided on 2026-12-05 (section 7). Where this says "assumed", it is the
GPU's behaviour, which no code of ours states, and the slice named beside
it measures it on SwiftShader.

## Why

`BitmapData.draw` of a display object goes through the host's renderer
(`packages/player/src/bitmap/draw.ts`, `drawObject`), which in the browser
defaults to WebGL. `RenderView.drawInto` then leaves the result in the store's texture
(`StoreCopy`, `packages/player/src/scene/paints.ts`), and the first CPU
read pays `BitmapStore.readable` → `StoreCopy.read` →
`WebGLBackend.readTexture`'s synchronous `gl.readPixels`
(`packages/render/src/webgl/backend.ts`, about line 829; `snapshot`'s,
about line 670, for draws that are composited on the CPU).

A SWF measured on 2026-11-15 draws a character into a new 546×693
bitmap every frame, scans it and reads it. With #1012, a frame costs
about 4.3 ms on an RTX 4060 and about 45 ms under SwiftShader, nearly
all of it the readback: SwiftShader rasterizing the draw. Turning off
vsync and the frame-rate limit changed nothing. Servers that run SWFs
like it under Xvfb have no GPU.

In node without a drawer, AS3's `draw` throws "BitmapData#draw
of a display object without a renderer"
(`playerglobal/flash/display/BitmapData.ts`, about line 174), and AVM1's
draws nothing (`avm1/globals/BitmapData.ts`, about line 350). Only a
plain `Video` is drawn without one (`drawVideo`), from its host's CPU
frame. A host can now supply `cpuDrawer()` for both script engines.

## 1. Goal and non-goals

Goal: a `Drawer` that draws display objects into BitmapData on the CPU,
in wasm SIMD.

- To the pixel with the GPU path, which is the one oracle (section 7,
  decision 1). Filtered draws are the exception: they run on the native
  `applyFilter` kernels, and differ from the GPU's within a stated
  tolerance (section 5).
- Available without a GPU or a canvas in node and Deno. A WebGL host
  can also opt into using the CPU for draws whose pixels the script
  reads back. The default browser and desktop path stays on WebGL.

The kernel draws solid fills and lines, per-vertex colour, colour
transforms, the normal blend, and the 1, 2 and 4 sample grids. It also
draws gradients and bitmap fills, masks and scroll rectangles, blend
layers, filters and advanced text.

Left for phase 6 are `drawTriangles` meshes (`MESH`)
and the CPU backend drawing whole stage frames: in node, and in the
desktop app and the browser where there is no usable GPU, in place of
SwiftShader's WebGL. Chromium has been retiring its automatic fallback to
SwiftShader for WebGL, and Electron follows it; a CPU stage would also be
exact and free of context loss and driver bugs. It needs the coverage the
slices build (filters, text and every blend path; Stage3D and video stay
WebGL's), and speed SwiftShader gets from code compiled for each shader
and every core: the stage's draws spread over workers by band, and SIMD
in the sample loops. So the slices keep the kernel free of state that
belongs to one target, and its bands independent of each other; slice 5e
spreads a large BitmapData draw's bands over threads already (section 4,
"Threads").

Never, or only when asked for:

- 3D planes (`PLANE`, `WebGLBackend.drawPlane`), depth arrays, Stage3D and video
  textures (`Textures.addSource`, a host image no CPU code can read).
- Pixel Bender fills, filters and blends (`SHADED`, `KERNEL`, the
  `SHADER` filter): the CPU interpreter in `bitmap/pixel-bender.ts` could
  run them, slowly, but it is the player's and `render` cannot reach it.
- The stage's display-resolution textures (`DisplayBitmaps`, #1187): they
  are the WebGL view's own, drawn by `drawTexels`, and stay on the GPU
  whichever drawer drew the store.
- Device text in node, which has no canvas to rasterize it
  (`scene/device-glyphs.ts` makes one with `document`): not drawn, and
  counted as unsupported; a host hook may supply glyph rasters later.

## 2. Where it plugs in

**A backend, not a new walk.** `RenderView` (`packages/player/src/scene/view.ts`)
walks the display list into a `SceneList`, `Rows`, `Geometries` and
`Textures`, measures (`measureLayers`), plans into `Commands` and calls
one backend method. `drawAlone` already splits "walk and plan" from "draw
with n samples": it swaps in lists of its own (`drawScene`, `drawRows`),
so the stage's spans (#1165) are untouched by a draw. Masks, scroll
rectangles, nine-slice, strokes, the hairline width, `cacheAsBitmap`,
alpha masks and filters are all decided in the walk or the planner. A
backend that executes the same 11 opcodes
(`packages/render/src/commands.ts`: CLEAR, RUN, STENCIL_PUSH/POP,
LAYER_PUSH/POP, FILTER, COMPOSITE, HOLD_PUSH/POP, HELD) gets all of that
for nothing. A rasterizer starting from shape records would have to do the
walk, curve flattening, stroking and nine-slice again, and parity would
suffer.

Changes:

1. A `Backend` interface in `packages/render/src/backend.ts` (core, no DOM
   types) for what `RenderView` asks of a backend. Today the view holds a
   `WebGLBackend` and calls it in about 20 places: `execute`, `snapshot`,
   `drawIntoTexture` (with the `margin` `drawTexels` passes), `readTexture`,
   `fillTexture`, `copyTexture`, `uploadOutlines`, `drawPlane`, `restore`,
   `destroy`, `samples`, `stale` and `resume`. It also reads the context
   itself: `isContextLost` in five places, `MAX_TEXTURE_SIZE`, the drawing
   buffer's size, and the canvas's size, events and `WEBGL_lose_context`.
   Those become the interface's texture limit, a lost flag and a target
   size, so that the view touches no `gl`.
2. Making the canvas and the WebGL context moves out of the `RenderView`
   constructor into a factory; `new RenderView(options)` keeps making the
   WebGL one, as `packages/web/src/playback.ts` and the tests use it, and a
   view made with another backend has no canvas (`bindPointer` refuses).
3. `CpuBackend` in `packages/render/src/cpu/`, published as
   `@swf2es/render/cpu`, built by a `tsconfig.cpu.json` with the core's
   settings (ES2022, no DOM or node types). It executes `Commands`, and
   imports `@swf2es/native/render` directly (section 7, decision 3): the
   new raster kernels, and `BitmapKernel` for filters. Only `cpu/` imports
   native; the core and `webgl/` stay as they are.
4. The raster kernels in native's existing `render` binary (section 7,
   decision 12): `packages/native/src/render/raster.zig` beside `draw.zig`,
   and a `raster-kernel.ts` wrapper, `RasterKernel`, exported from
   `@swf2es/native/render` beside `BitmapKernel` and `DrawKernel`:
   triangle spans, sampling, compositing and the resolve. One binary keeps
   one build, one digest and the shared Zig (`color.zig`, `arena.zig`)
   compiled once; the cost is that every page, and the workers' tree,
   carries the kernels whether it draws on the CPU or not, which slice 1b
   measures. `RasterKernel` makes an instance of the module of its own, as
   every user of the module does, so it has its own memory and arena
   ceiling (section 7, decision 7).
5. `@swf2es/player/cpu`, a subpath of its own, exports `cpuDrawer()`: a
   canvas-less `RenderView` over a `CpuBackend`. A node or Deno embedder
   sets `scripting.drawer` and `player.avm1.drawer` to it, as
   `packages/web/src/playback.ts` (about lines 127 and 133) does with the
   WebGL view. It is kept off `@swf2es/player/scene`, so that the scene
   chunk the browser loads does not carry it.

**The Drawer's methods on the CPU.** `snapshot` returns premultiplied
ARGB directly. A colour transform or an outer blend mode other than
normal takes this path. The player composites the snapshot with
`drawBitmap` (`bitmap/composite.ts`, the "drawing" kind).

For plain source over, `drawInto` can composite the resolved bands over
a copy of the destination in the raster instance. `rasterDestination`
reserves up to 4 MiB after setup, enough for a 1024 × 1024 draw.
`rasterOver` calls the same `overRow` as `drawBitmap`, using Flash's
`s + ((d * (256 − sa)) >> 8)` per channel. All sources, even the store
itself, are taken before writing the result. A clear pixel leaves the
destination alone. Only a completed draw with ink asks for writable
pixels, copies the rectangle back and calls `changed()` once. This
keeps an untouched library bitmap shared and eligible for release. The limit keeps the extra buffer within
a quarter of the size an idle instance retains.

An overhanging or fractional placement needs the snapshot compositor
for clipping. A draw past the limit, a failed reservation, a threaded
drawer or a destination newer on the GPU takes the snapshot path too. So does a checked
automatic draw, which compares the separate source to WebGL before
composition. `drawObject` calls `drawn` whichever way the draw went, so
`DisplayBitmaps` can follow CPU draws as it follows GPU ones.

In node the CPU backend owns the registries. `Geometries` keeps the
arrays until the geometry expires, and the backend takes a texture's
pending pixels just as the GPU would upload them.

**When a WebGL view uses it.** A host opts in with
`new RenderView({ width, height, drawer: "auto" })` or the web element's
`configure({ drawer: "auto" })`. The stage stays on WebGL. The default,
`"gpu"`, loads no CPU drawer. With `"auto"`, the view keeps pixel sources
from the first upload and imports the companion in a separate chunk.
`drawerReady` resolves to true on installation. Draws before then, on
failure or through context loss follow the usual WebGL path. Hosts
without a stage can use `cpuDrawer()` directly.

One view shares its registries between the two backends. The choice
comes after the walk and plan. A snapshot already needs its pixels on the
CPU, so the view tries the CPU within budget. A plain source-over draw can
stay in the destination texture. For these the view learns by drawn
`DisplayObject`, with a drawer-wide prior for new objects. Two weak maps
hold the counters by object and the last write by destination. The latter
has just the counters and serial numbers, so keeping a store cannot keep
the object it came from. A store texture taken during the walk only
counts as shown once the GPU takes the draw.

- **R (read back):** `StoreCopy.read` successfully pulls back a texture
  a GPU `drawInto` wrote, before another write or display. A delayed read
  of an older store can count towards the prior but cannot extend a
  streak interrupted by a newer draw of that object.
- **U (upload):** `Paints.storeTexture` uploads the version a CPU draw
  wrote, without an intervening CPU read. A store used by another CPU
  draw counts as read. Reading texels to upload them does not.
- After **3 R** in a row the key can use the CPU within its budget.
  **4 U** in a row send it back to WebGL. A fallback or an over-budget
  draw starts a new GPU streak. A key can take a destination newer on
  WebGL only once trained.
- For a new key, remember the last 16 GPU writes and unread uploads in
  a ring. Each GPU write starts at zero and earns a budget on R. The
  key starts on the CPU if at least **12 of 16** earned enough for
  this draw and the destination is current on the CPU. An unread
  upload also occupies a slot at zero. This ages out old reads even
  where every draw has a fresh key and no key ever reaches 4 U.

**Budget.** A GPU read taking `ms` at `StoreCopy.read` earns
`max(64 Ki, (ms − 0.4) × 384 Ki)` samples, capped at **6 Mi**. Use
the smallest budget of the streak or of the qualifying reads for a
fresh key. This discounts a slow first shader compile. Count the area
at the samples actually taken after fitting the texture limit. Snapshots
that already need the CPU pixels use the 6 Mi ceiling directly. The
default GPU path takes no timings.

On a Ryzen 9 9950X3D under Chrome for Testing 159.0.8154.6,
`bench.ts --readback 500` took 5.33 million samples and the script
tick took 20.44 ms with SwiftShader, 6.63 in auto. With a Radeon RX
7900 XTX it took 2.31 ms on WebGL and 2.15 in auto. The latter stayed
on WebGL throughout. At 7.31 million samples the CPU tick passed
8 ms and the choice left the draw on WebGL under both. The ceiling
bounds samples per draw. More triangles, or more draws in a frame,
can cost more. The [benchmarks](benchmarks.md#bitmap-draws-followed-by-a-read)
give the size and readback sweeps, the node run and the mixed workloads.

**Coherence.** A CPU draw writes the store's CPU pixels and bumps
`version`; the texture is uploaded again when next shown, which is
asynchronous and far cheaper than `readPixels`. A GPU draw goes through
`Paints.drawn` and `StoreCopy` as now. A CPU draw whose scene samples a
store newer on the GPU pays one readback through `readable`, which the
heuristic counts as an R. The GPU path also keeps some of a store's
operations on the GPU (`BitmapStore.onGpu`: fills, copies, scrolls); a
CPU draw into such a store reads it back first, also an R.

Two registries let go of what the GPU holds, which the CPU backend in the
same view then needs again:

- **Geometries** (#1179, #1183, #1195): once the backend has copied a
  geometry into a live context, the registry drops its arrays after
  `RELEASE_FRAMES` (3), and the one way back is `Geometries.rebuild`,
  which removes the geometry for its owner to add again as it next draws
  it. A CPU draw that meets a released geometry rebuilds every released
  one it names, walks and plans again (once), and drops the stage's spans,
  as `rebuild`'s comment asks, since they name the removed ids. To keep
  that rare, the CPU backend holds the geometries of keys in CPU mode: a
  `Geometries.hold(id)` renewed each CPU draw. After three frames without
  one, the atlas can release the arrays again. The atlas retries deferred
  releases every `RELEASE_FRAMES`. A stage that keeps drawing the object
  can therefore shed the arrays even if the script drops the draw key.
  A new generation of the id inherits no hold.
- **Textures:** `Textures` lets a texture's bytes go once the GPU has them
  (after `KEEP_FRAMES` for one set again), and a library bitmap's store
  lets its own pixels go once uploaded (#1175, `BitmapStore.uploaded`).
  `Paints` supplies the pixels again through `Textures.read`, leaving
  the stage's pending uploads untouched. It reads a store's through `BitmapStore.texels`, which
  inflates a library bitmap without keeping it (never `pixels`, which
  makes the store the script's own and unshared), or `drawable` for an
  opaque store holding alpha, as `bytesOf` converts it; a gradient's ramp
  record again from its stops (`rampRecord`); device text's glyph page
  (`DeviceGlyphs` keeps it). A video's host image has no source and sends
  the draw to the GPU. The CPU backend keeps its own copies by id,
  generation and version. GPU draws, fills and copies advance the
  version as uploads do. The GPU alone takes the registry lists, with
  `Textures.share` telling the CPU when to evict a copy. A source holds
  its store weakly, since a GPU copy may be pinned until the store is
  collected. Scratch bytes borrowed for a draw return to the texture
  pool on success or refusal. A feature probe examines metadata alone.
  Only after the entire plan passes can a source cause a readback. If
  the stage stays hidden, each registry compacts duplicate changes by
  id once a list exceeds both 256 entries and twice its slot count.
  Removals stay separate from additions for reused ids. An automatic
  view ages the registries on player ticks without a stage render. It
  first drops stage spans, since a gradient slot refilled in place keeps
  its generation. After 120 idle frames the CPU instance can go too.
  Context loss uses `lostOnGpu` → `texels` as
  before.

## 3. The rasterizer

**Input: the renderer's geometries.** Each `GeometryData`
(`packages/render/src/geometry.ts`) holds positions in stage pixels through
the draw's row, each vertex's straight RGBA colour, and optional texels and
indices. Fills come tessellated, so the rasterizer sees triangles only:
libtess2's, lyon's for densely crossing contours (#1174, chosen by
`crossings.zig` and checked by `validate.zig`), or `bands.zig`'s trapezoids
where libtess2 refuses. Lines come from `strokes.zig` with Flash's widths,
caps, joins, scale modes and one-pixel hairline floor; a translucent line
comes as a non-zero outline, so nothing overlaps. Analytic area coverage
would be wrong here: Flash and the GPU path both count samples.

Every filler's triangles cover each point once by the fill's rule, but
for slivers: `validate.zig` lets stretches under a quarter of a pixel, and
a summed drift under a quarter of a pixel a scanline, through, so a sliver
that thin may be covered twice or not at all. Both backends get the same
triangles, so the differential tests (section 5) see none of it; a
comparison with Flash's references may, at an edge sample.

**Paints** reach a fill as a texture slot and a row (`Rows`):

- A bitmap fill is texels and a sampler (`SMOOTH`, `CLAMP`/`REPEAT`/`MIRROR`,
  `paintSampler`). A repeating bitmap whose matrix collapses the plane
  samples the stage's pixel instead (#1107, `TARGET_TEXEL`): the stage fill
  program reads the texel under the pixel's centre, a sixty-fourth on
  (`stageFillFragment`). The CPU does the same from the sample's pixel.
- A gradient is a line of 256 entries. Since #1291 and #1295 `Paints` writes
  a 128-byte record of the stops (`rampRecord`, `Textures.addRamp`), and
  the WebGL backend builds the lines from records on the GPU, in the same
  integers as `rampOf` (`@swf2es/render/ramps`), byte for byte
  (`tests/player/ramps.ts`). The CPU backend builds each record it meets
  with `rampOf`, so its ramps are the GPU's exactly. A ramp that found no
  line is a texture of its own, already spanned by `rampOf` (`rampBytes`).
  The kernel has no lines' texture (slice 2b): `CpuBackend` gives it each
  ramp as a texture of its own, 256 texels by 1, built once for each time
  the record is set, and the kernel reads a texture on the row's line
  (`Rows.line`) whatever the texels' second, as the vertex shader does, so
  any line reads a ramp's one row. A linear gradient is then a nearest
  read, the sampler's of slice 2a, and byte for byte the GPU's. One trait
  of that read shows against `index` (`display/gradients.ts`): the place
  is cut to a 65536th of the ramp towards zero, so before the ramp's
  start, where a reflected or repeated gradient reads on, a sample within
  a 256th of an entry below its edge reads the entry after. It is
  SwiftShader's, on the GPU path and the CPU alike; another GPU's nearest
  read need not cut so.
- A radial gradient is no longer a texture over its region: each fragment
  finds its place from the focal point (`radialPlace` in
  `webgl/programs.ts`, the row's focus and least entry in `vRadial`) and
  rounds it to the nearest entry, as Flash does (`radialIndex`). The CPU
  ports `radialPlace` in f32, as the shader computes it (`Radial.place`
  in `raster.zig`; a fill is the radial program's by `RASTER_RADIAL`, the
  scene's `RADIAL_FILL`). Measured on SwiftShader (slice 2b), the port is
  not within a float's error of the shader but the shader's float for
  float, given three things:
  - each operation is an f32's in the shader's order, with no fused
    multiply-add: `dx·dx + py·py`, `fd·fd + dd·k`, true divisions, the
    entry `place · 256 + 0.5`, which the nearest read then cuts;
  - `max(x, y)` is `x > y ? x : y`, so a maximum with an operand that is no
    number is its second: `max(entry, least + 0.5)` reads the row's least
    entry for a place that is none;
  - a triangle's plane constant for a varying is summed from all three
    vertices, the other two times nothing (SwiftShader's `setupGradient`),
    so a texel that is not finite at any vertex leaves the triangle's
    texels no numbers throughout, not the first vertex' own. Slice 2a had
    the first vertex' texel there; bitmap fills with such texels are
    drawn as the GPU's since 2b.

  `tests/player/radial-place.ts` allows the GPU an entry the other way
  against the double-precision reference where a place lies within a
  float's error of an edge, and no more; against the GPU the CPU reads no
  other entry at all (0 of 888,729 radial and 0 of 880,503 linear entry
  samples in 3,000 scenes, on entries' edges and thousands of radii out,
  where a float's last bit of the place is a good part of an entry; with
  either a fused multiply-add or a reciprocal in the place, hundreds differ
  in 600).
- What no view draws, and the lines' texture would answer on the GPU in
  its own way, `CpuBackend.supports` refuses: a line read on no line of
  its row's or on another's, smoothed, at the stage's pixel
  (`TARGET_TEXEL`: the stage fill program reads the lines' texture there,
  another gradient's line under each pixel), or set to another size; a
  record of no stops or more than 16; and a textured entry whose row
  holds a focal point without `RADIAL_FILL`, which the run's other entries
  decide the program of.

**Coverage.** Samples at (i + 0.5)/n of a pixel, n = 1, 2 or 4 for LOW,
MEDIUM and HIGH/BEST: draw.zig's offsets and the GPU's n-times target
(`drawSampled` takes a layer n times the bitmap's size). Vertices
transformed in f32 as `fillVertex` does; `SNAP` rounds to quarter pixels
ties-to-even (`roundEven(p * uUnit * 4) / (uUnit * 4)`); positions then
rounded to 1/16 of a sample, ties to even in f32: SwiftShader's
`SUBPIXEL_BITS` is 4, not 8 as the first draft assumed (slice 1b, #1324,
measured; `RasterKernel` takes 8 as an option, held only to the rule by
the fuzz). Integer edge functions with a top-left rule decide each sample
exactly, so triangles that share an edge cover each sample once within the
target: no seams, no double coverage. At a side of the target the kernel
clips as SwiftShader does, in clip space in f32 with no guard band, the
cut's corners rounded anew; a sliver that turns over once clipped then
covers a sample twice, and float vertices that round to one grid point
can leave one uncovered, both rarely (about 20 samples in 4,200 meshes
built to cross a side with slivers) and both drawn the same by the GPU on
SwiftShader. A GPU with a guard band would not do either; the clip path is
kept apart so that such a mode stays a small change. Colours are
interpolated by f32 plane equations from GL's provoking (last) vertex, so a
flat triangle is not always a constant span (see Shading); source-over
blends the unrounded source in f32 and rounds once, ties to even. Against
SwiftShader the unresolved samples match byte for byte (0 of 127 million
channels over 12,000 random scenes). The resolve is `drawSampled`'s:
`FilterRunner.halve` reads each 2×2 once, linearly at the corner they
share, into an 8-bit target, so each halving rounds; two halvings at n = 4,
not one division by 16. A tie of the mean (a sum of 2 mod 4) rounds either
way on SwiftShader (about a third down, and on an RTX 4060 about two
thirds), depending on the weights at the shared corner and so on which
pooled texture the layer got; the kernel rounds it up, which leaves about
2 % of resolved channels a level off. A pull request to `dev` makes the
GPU's halving explicit (four texel reads, rounded half up, two passes at
n = 4), after which the resolve is exact too.

**Bands.** The command buffer runs one band of pixel rows at a time: n·h
sample rows, at most about 256 KiB of samples, so clearing, filling,
stencilling and resolving stay in cache. Triangles are binned into the
bands their y-range touches once per draw, in draw order. A draw is set
up by one call and drawn a band at a call (`rasterDraw`, `rasterBand`;
slice 2a): the caller takes each band's resolved pixels before the next
is drawn, so the instance holds a draw's geometry, its textures and one
band, never the target, and nothing is allocated after the set-up, so no
band can fail. A whole 16-sample buffer for a large bitmap would not fit
the instance's ceiling anyway (128 MiB, `arena.zig`), and with the output
held whole a 4096×4096 texture did not fit beside a 4096×4096 target.
What is still refused is a draw whose textures of bytes do not fit the
instance together (one past some 30 million texels, 8192×4096); a texture
of one colour is held as one texel, which reads the same under every
sampler.

**Shading,** after `fillFragment`. A triangle with three equal colours and
no texture is a constant span, transformed and premultiplied once.
Otherwise colour and texel are interpolated along the span. With a
texture the straight colour is `t.rgb / t.a * vColor.rgb` and
`t.a * vColor.a`, a clear texel staying clear; then
`clamp(straight * mul + add, 0, 1)`, premultiplied, written as
`round(c · 255)`, all in f32 as the shader works. Textures read nearest
or bilinear under clamp, repeat or mirror, as SwiftShader's sampler reads
an RGBA8 texture through `textureLod` (slice 2a measured; `Sampler` in
`raster.zig` is translated from its `SamplerCore.cpp`):

- Bilinear weights are f32, not the 8-bit fractions the first draft
  assumed: ANGLE asks SwiftShader for precise filtering. The coordinate is
  taken into one turn (clamp to 0 and the float below 1; mirror
  `2·|u/2 − roundEven(u/2)|`; repeat `u − floor(u)`), times the size, less a
  half; its floor is the first texel and the fraction left the second's
  weight, and pairs mix as `a + f·(b − a)`, across and then down. A texel's
  channel is `byte · 256`, normalized after the mixing by the float nearest
  1/65280.
- Nearest is not `floor(u · size)`: `u · 65536` is cut towards zero to an
  int, its low 16 bits are a place in one turn (clamped to 0..65535/65536
  first, or flipped on odd turns for mirror), and the texel is
  `(place · size) >> 16`. A coordinate exactly on a texel's edge can read
  the texel before it where the size is no power of two (a third of the
  way across 3 texels reads texel 0), one less than a 65536th below zero
  repeats to the first texel, and a texture past 256 texels resolves a
  texel to a part of itself only. The kernel reads textures up to 32,767
  a side.
- The straight colour is a division by the texel's alpha, not a product
  with its reciprocal.
- The stage's pixel (`TARGET_TEXEL`) is `floor(f + 1/64) + 0.5` of the
  sample's centre through `uStage`; a triangle samples it by its last
  vertex, GL's provoking one.

Against SwiftShader the unresolved samples of textured fills match byte
for byte, smoothed and not, under every wrap (0 of 32,221,664 sample
channels in 3,000 scenes of `tests/player/raster-textures.ts`, driven by
hand and through `CpuBackend`, one texture in eight of one colour). Other
GPUs'
samplers differ in weight precision and nearest rounding; `--gpu` reports
them without asserting. Gradients match the same way
(`tests/player/raster-gradients.ts`: 0 of 31,555,764 sample channels differ
in 3,000 scenes at 1, 2 and 4 samples a side, by the kernel driven by hand
and through `CpuBackend`).

**Compositing.** Premultiplied source-over for the normal blend inside a
draw, `s + d·(255−sa)/255`, rounded to nearest: the GPU's blend unit
rounds where Flash floors (`compositeOver`'s comment says so). Into the
store, Flash's floored `over`, by `drawBitmap` (above).

**Masks and scroll rectangles.** A stencil byte per sample in the band,
counted as the GL backend counts `masks.depth`. A scroll rectangle, or a
text's gutter, is a mask of the unit quad (`scene/masks.ts`).

Measured on SwiftShader (slice 3a), over 3,000 random scenes at 1, 2 and 4
samples a side, no channel of a sample differs, so the table's row is 0.
What the kernel and `CpuBackend` reproduce, each held by a mutation that
`tests/player/raster-masks.ts`, the unit tests or the fuzzer fail on:

- The stencil is a sample's, of the target n times the bitmap's size, and
  a mask covers the samples a fill of its triangles covers: the same
  vertex rounding, clipping and top-left rule, `SNAP` included. A mask's
  edge at 2 and 4 samples is halved with the rest.
- A mask's draws are drawn with the fill program untextured whatever they
  name (`drawEntries`, for the stencil alone), so a mask reads no paint:
  a bitmap's or a gradient's fill, a fill of a texture that is gone, one
  that samples the stage, and a mesh's triangles (`MESH`, `PLANE`,
  `SHADED`, a geometry of no colours) cover as a fill of one colour does.
  The kernel's mask fills carry no colours for that reason. Advanced
  text's glyph geometries are the one exception, drawn by the glyph
  program. It discards uncovered samples before changing the stencil, even
  where the glyph's ink is fully transparent.
- Pushed, a mask raises by one (`INCR`) the samples it covers that equal
  the count of the masks before it (`EQUAL`), so once however its draws
  overlap and only within those masks; popped, it lowers them (`DECR`)
  under the same test with the count that includes it. A fill is drawn
  where a sample's count equals the masks pushed, and with none pushed the
  test is off: everywhere, whatever the samples hold.
- The count is a byte. The GL backend leaves out a mask pushed after 255
  (`STENCIL_MOST`) and its pop with it (`masks.past`), and what lies in it
  is drawn within the 255 before; `CpuBackend` counts `depth` and `past`
  the same way, and the kernel, which keeps no count of masks itself,
  takes each fill's count from it. A view's masks reach 255 only by
  nesting that deep, which the test's scenes do (250 to 259).
- `CLEAR` clears the stencil with the colour, and the backend's `depth`
  stays: what is drawn after a `CLEAR` between a push and its pop finds no
  sample covered. A mask popped by other draws than pushed it leaves
  counts behind where those do not cover, and a fill within fewer masks
  than such a sample counts is not drawn there. No planner writes either;
  both backends draw them alike. A pop with no push before it would take
  the GL backend's `depth` below nothing: `supports` refuses it.

The band holds the counts only in a draw that names a mask, a byte a
sample beside the samples' four, zeroed as each band begins; a draw
without masks allocates and runs what it did before.

**Layers.** LAYER_PUSH/POP composite in the blend mode with the formulas of
`compositeFragment` and `BLEND_FRONT` in `webgl/programs.ts`, and alpha
masks (`ALPHA_MASK`). The GPU's direct blends (`blendDirect`, sharing a
copy of what is below) are an optimisation for a GPU that cannot read its
target; the CPU reads the band directly, and must give the same pixels.

Measured on SwiftShader (slice 4a), over 1,500 random scenes at 1, 2 and 4
samples a side, no channel of a sample or of a halved pixel differs, so
the table's row is 0. What the kernel and `CpuBackend` reproduce, each
held by a mutation that `tests/player/raster-blends.ts`, the unit tests or
the fuzzer fail on:

- A layer is a band of its own for each depth, of the layer's rectangle
  of samples (`LAYER_PUSH`'s params), cleared as it begins and drawn
  through its own view and stage, as `drawInto` sets them; its masks
  count from none, as the GL backend's stencil does in a layer's target.
  What lies outside the rectangle, or outside the target's, is not
  drawn, and a layer never popped draws nothing. 4,095 are open at once
  at most; a draw past them, or past the memory its bands take, is
  refused. Each depth takes a whole band, as the target's does: 256 KiB
  of samples, and 64 KiB of mask counts where the draw has masks, so
  that within the kernel's 128 MiB a draw of masks is refused at about
  350 to 400 layers nested at once (more without masks, fewer as its
  fills and textures take room). The wrapper's estimate of a draw's
  memory, which decides when an instance grown past what it keeps is let
  go, sizes the bands as the kernel does, more than 65,536 samples where
  a row of pixels' samples is.
- Its composite is `compositeFragment` in f32, operation for operation:
  a texel read as `byte * 256` times the float nearest 1/65280, the
  colour transform on its straight colour where the layer has one, then
  `BLEND_FRONT` for the mode, a mix as `a * (y - x) + x`, and the result
  rounded to a byte, ties to even. The flags are `uMode`'s: a layer drawn
  for its mode alone (`fresh`) and what is below read as such a layer
  does (`below`: inverted, subtracted or cleared) from the push, a
  filter's bitmap (`solid`) from the operand, and `BLEND_FRONT`'s early
  return for normal, layer, screen and add with nothing below. Where the
  GL backend blends instead (normal, layer, add, screen, multiply,
  `ALPHA_MASK`), the kernel blends as GL does: the byte below taken as
  `byte * 257 / 65535`, multiply's colour `s * d + d * (1 - sa)`, an alpha
  mask's `d * sa`. A composite is kept to the masks below it.
- A layer of one flat fill in a mode `blendable` takes is drawn straight
  onto what is below (the GPU's `blendDirect`), each sample the mode's
  formula over the sample below, within the layer's cover cut to what is
  below.
- A filtered layer of an empty chain, by FILTER or held (HOLD_PUSH,
  HELD), is halved to the bitmap's pixels first, each block's mean
  rounded a half up as the filter's halving pass rounds it, when the
  draw's pixel is 2 or 4 samples (`planChain`); its rectangle lies on
  whole blocks. Since 4c its chain runs then (below); `supports` still
  refuses a `SHADER` filter, a shader's blend (`KERNEL`) and the
  COMPOSITE of a kept output; a LAYER_POP that keeps its output is
  composited, nothing kept, so the frames that composite what it kept
  are the ones refused.

A band's samples are as many again for each depth of layers a draw
holds, and a draw without layers allocates and runs what it did before.

**Filters.** Filtered layers are held layers (HOLD_PUSH/POP, drawn ahead
of the stage) or FILTER over a layer. On the CPU each is drawn whole into
its rectangle, widened to whole pixels, at n samples; resolved as the
draw's output is; then its chain runs at a unit a pixel through native's
kernels, as `applyFilter` runs them: `blur.zig` for blur, glow, drop
shadow, bevel and the gradient filters (`BitmapKernel.blur` and `layer`),
`convolve.zig` for the convolution, `pixels.zig`'s matrix copy for the
colour matrix, and `displace.zig` for the displacement map
(`BitmapKernel.displace`), which slice 4b moved there from the player's
JS, which `render` cannot import, to the bit. The output is then sampled a
texel a pixel by the band pass (HELD, COMPOSITE of a layer), so its
resolve gives it back exactly.

That is adl's arithmetic: Flash filters a draw's layers at whole pixels.
Today the GPU path runs `FilterPlan`'s passes at n units a pixel (in a
draw the target's scale is n, `drawAlone`) and averages them; slice D1
measured that at up to 128 a channel from adl at MEDIUM and HIGH
(`filters-draw-quality`, #1318). (The `filters`, `bevel-draw` and
`gradient-draw` cases' "within 12" is the stage's error, not a draw's:
the test page captures the stage at n samples, so those cases never
reach `drawAlone`.) The GPU path moves to whole pixels too, in a
slice of its own on `dev` before slice 4c (section 6, slice D1; section
7, decision 10), so that both paths filter the same pixels, each within
about a level of adl, and section 5's filter bound can be tight. Running
at a unit a pixel also costs n² less than filtering the samples would on
the CPU. Since #1290 a glow's and a shadow's kernel sums
in integers, with the same bytes as before in less time, so filtered
draws are cheaper than the first draft assumed; the arithmetic, and so
this design, is unchanged.

The CPU backend translates the frame's filter records (`render/src/filters.ts`:
colours in 255ths, values with the target's units) into the kernels'
parameters (`LayerFilter`, `ConvolutionFilter`, a matrix), taking the
player's value rules with them (`kept`, `shadowOffset`, the far offset); a
unit test runs the translation and `applyFilter` on random filters and
requires the same pixels. Kept outputs never occur in a draw
(`keptOutput` is asked only where `!this.drawRoot`), so the CPU needs none
of the GPU's. A `SHADER` filter sends the draw to the GPU, and in node is
unsupported.

As built in 4c (`render/src/cpu/filters.ts`, `runChain`): the backend
draws the layer, halves it to the bitmap's pixels and reads it back, runs
each record on it in turn as `applyFilter` would, each output's rectangle
the layer's grown by the record's padding as `planFilters` grew it, and
hands the result back to the kernel as a texture its layer push holds
(`layer(rect, view, stage, held, block)`: a texel a block of `coarse`
samples, under the layer's own fills, composited by the pop as any
layer). The chain runs only where the target's scale, pixel and filter
pixel are equal and its resolution 1, which every BitmapData draw is;
elsewhere the draw is refused. A record's offset is the f32 the planner
stored, which `filters.ts` reads with `shadowOffset`'s rules (a part a
whisker off whole is whole, the far rule, NaN); the planner works it out
in f64 and rounds it to an f32, so on a 256th's boundary (a distance of
4.5 at -120°) it lands a 256th, and so a pixel, off `applyFilter`'s,
which the translation's unit test skips and both drawers share. The
colour matrix maps the box its record gives (below), clear pixels too, to
the offsets' colour, and leaves the rest clear; the convolution reads a
sub-bitmap of the box and its reach; the displacement's colour mode fills
the ring outside the map.

What adl does in a chain, as `filter-chain-edges` traces it: each filter
works over the object's bitmap grown by the rects of the filters before
it, and a colour matrix maps every pixel of that and nothing past it (an
alpha offset of 128 makes the clear pixels there 0x80000000 and leaves
the rest of the layer clear). So the planner gives each COLOR_MATRIX
record four insets, from the layer's left, top, right and bottom to that
box: the chain's padding less what the filters before it grew the object
by (a blur, glow, bevel or gradient filter by its growth, `ceil` of its
rect's at the units on each side, so a shadow to its side alone, capped
at its padding; an inner one and a colour matrix by none; the
convolution and the displacement by their padding on every side). Both drawers
map the box alone: the CPU copies it through the kernel's matrix, the
GPU's pass clears texels outside it. Before, both mapped the whole
padded layer, which a following blur, shadow or glow then read as an
opaque slab past the object (155 to 255 a channel from Flash). In a
BitmapData draw adl's bitmap of the object has no extra pixel right and
down, which the stage's has and the convolution's box keeps (a bias
filling it is 51 to 55 off in a draw, 5 on the stage), and a
convolution after a shadow reads the object grown all round by the
shadow's padding, where adl grows it to the shadow's side alone (64 off);
both are left as they are, the case's comment names them.

**Text.** The CPU reads the same advanced glyphs, grid fit, thickness,
sharpness and cutoff tables as `glyphsVertex`. It copies each outline
used in a draw once, with its quads' segment starts adjusted in the copy,
so worker bands need no other input. At a sample it interpolates the
position and finds the signed distance to the outline at the centre of
that Flash pixel, as `glyphsFragment` does. Multiplying the inverse matrix
by a single reciprocal matters. Dividing each of its entries separately
can pick the other edge at a corner and change the stretch there. Device
text uses a canvas in the browser and is left out in node.

**A path rasterizer, as an alternative for fills.** `validate.zig` already
finds each scanline's crossings and decides coverage under even-odd and
non-zero. Run at the sample rows, (i + 0.5)/n of a pixel, the same walk
could fill a path's samples directly, with no tessellation, for draws only
the CPU sees (node). It still counts samples, but an edge sample is decided
by the crossing, not by the top-left rule, so it would not match the GPU's
triangles exactly, and decision 1 makes the GPU the oracle. It stays an
alternative for node-only speed, after phase 5, and only with its own
tolerance against the triangles.

## 4. Performance

- One wasm call sets up a draw. A snapshot takes a call per band. The arena keeps
  textures by version and large immutable geometry between calls.
- **Geometry reuse** (5d). A geometry's handle, unique on every
  addition even when its id or its arrays come back, keys a weak map
  of copies in the instance. Positions, colours, indices and texels
  stay together after the textures. Each fill still supplies its own
  transform and colour row. Repartitioning for textures, or running
  out of room for more geometry, drops these copies. The cache
  takes up to 4 MiB, a quarter of the size an idle instance keeps,
  and gives it back on the last try for memory. Count the geometry
  toward the 48 MiB input limit even when cached. Mutable vertices,
  masks, glyphs and blocks under 16 KiB travel with the input, as
  does all geometry for draws on a thread host.
  `raster-bench.ts --before DIR geometry` moves 16,384 quads
  (1,152 KiB) over a 32 × 32 bitmap. Alternating builds gave
  458.5 → 428.5 µs a draw in seven runs, 465 → 451.5 over nine.
  At 4,096, 1,024 and 256 quads (288, 72 and 18 KiB) the gains
  were 0.1 to 2.4 µs. At 18 KiB the saving was already only 0.1 to
  0.2 µs. Draws with no textures also skip preparing and clearing
  their lists. The 16 × 16 controls stayed within 0.1 µs. The same
  pixels in every run. The render binary grew 125 bytes, 118
  gzipped and 136 with Brotli.
- **Texture reuse in a shared view** (5d). The instance already keeps
  a texture by id, generation, version and dimensions. Rebuilding the
  upload bytes still cost a pass over the whole bitmap on every small
  draw that sampled it. A matching fill now hands the kernel its
  description and a loader. Only a missing copy needs those bytes.
  A filtered layer can replace the instance between the probe and the
  fill. If the owner has gone, the kernel refuses the draw, reclaiming
  any space it reserved for the copy on the next draw. A fresh draw
  after a missing 1 MiB texture used 1,638,400 bytes against 2,686,976
  before that fix. Filter maps and draws shared among threads still
  get their JS bytes.
  `node tests/player/raster-bench.ts --before DIR --runs 7 tile` in
  the same Chrome as section 2 takes a moving 32 × 32 tile of a
  512 × 512 bitmap after WebGL let its upload go. Alternating builds
  gave 192.55 → 15.20 µs a draw, then 198.95 → 14.60 over nine runs,
  with the same pixels. The controls, a 16 × 16 rectangle at two
  and four samples a side, took 2.58 → 2.59 and 4.31 → 4.32 µs.
  A failed request for a larger texture also leaves any space from
  dropped copies due for reclamation. Clearing that flag too soon
  kept 23,592,960 bytes after a later 1 × 1 untextured draw.
- **Uniform pixels** (5d). A band with no commands writes its clear
  colour at the output size. At four samples a side, read four rows
  together and put a uniform block's value straight into the packed
  result. Mixed samples still round up at each of the two halvings.
  EXACT keeps the two passes, even on empty bands. No per-pixel
  flags or extra buffers. At two samples a shortcut did not give a
  repeatable gain.
  Over nine alternating runs in the same Chrome, `raster-bench.ts`
  drew a 512 × 512 bitmap with a 32 × 32 corner painted in
  245 µs for 1,170, a solid one in 1,682.5 µs for 1,914.2, and
  a 16 × 16 solid one in 3.84 µs for 4.04. A smoothed bitmap at
  1.125×, checked to differ from nearest, took 2.58 ms for 2.61.
  In node, five alternating runs on one thread of
  `bench.ts --readback 500` took 4.54 ms a draw for 4.83, and
  `--avatar 40 --filtered 6` 53.70 for 54.10. The binary grew
  863 bytes, 222 gzipped and 112 with Brotli. Chrome's median
  decode and compile time stayed at 0.88 ms.
- **Source over in the instance** (5d). The entire clipped draw
  takes one call to reserve its destination and one to draw all its
  bands. This avoids making a snapshot in JS and copying it into
  another wasm instance. For rows up to 32 pixels across, copy
  without making a pair of views per row. `raster-bench.ts` times
  complete draws with a half-transparent source over an opaque
  bitmap. The first and last results agree between builds. Medians
  in µs over nine and seven alternating runs in the same Chrome,
  at one sample a pixel except where marked.

  | Case | Draw | 9 runs, before → after | 7 runs, before → after |
  | --- | --- | ---: | ---: |
  | `intoSmall` | 16 × 16 | 3.93 → 2.61 | 3.99 → 2.59 |
  | `into` | 512 × 512 | 638 → 442 | 652 → 437 |
  | `intoInset` | 432 × 432 in 512 × 512 | 425 → 309 | 428 → 308 |
  | `intoStrip` | 16 × 512 in 512 × 512 | 38 → 27 | 38 → 27 |
  | `into4` | 512 × 512 at 4 samples a side | 3,695 → 3,590 | 3,715 → 3,565 |
  | `intoLarge` | 1024 × 1024 | 2,144 → 1,593 | 2,156 → 1,586 |

  The two 16 × 16 snapshot controls stayed within 0.1 µs. The
  binary grew 764 bytes, 389 gzipped and 186 with Brotli. Chrome's
  median decode and compile time was 0.86 ms before and 0.80 after.
  The node bench now times the whole call for a direct draw and hashes
  the resulting rectangle on any thread count. Its earlier snapshot
  timings end before composition. The tick includes both in every run.
- Threads, where the host gives them (slice 5e): see below.
- SIMD where the profile says, not along spans. The plan was 4-lane
  kernels along a span (constant spans as 128-bit stores, source-over four
  pixels at a time, a 4×4 resolve) and a "uniform pixel" flag. A profile
  of `bench.ts --avatar 40 --filtered 6 --node` (render.wasm built with
  its name section, the inner loops put out of line in a scratch build to
  time each, counters of the work each does) found otherwise:
  - **Slivers.** A character's curves tessellate into triangles a few
    pixels wide: 180 to 1,140 vertices a fill, some 46K triangles a draw,
    each reached by about 3.5 bands and covering about 31 samples in each.
    Every span is 1 to 15 samples, three in four of the textured ones
    under 4. Lanes along a span would run mostly empty.
  - **Where the time goes**, one thread, 134 ms a draw: textured fills'
    samples 45% (linear gradients 24%, the bitmap 15%, radial gradients
    6%: 24, 43 and 32 ns a sample, a chain of f32 operations with up to
    four divisions waiting on one another); edges and spans 15%; the
    per-row and per-triangle loop 12%; translucent fills of one colour
    11% (7 ns a sample); layers and composites 6%; draw setup 4%; JS 2.5%;
    the resolve 2%; constant spans 0.6%; the filter kernels 0.8%. A draw
    of one opaque colour (`--readback 500`) spends half its time on edges
    and the row loop, 13% on clearing and constant spans, 11% resolving.
  - **Uniform pixels** are 82% of the avatar's, but 67% are the clear
    colour around it; about 10% of each kind of fill's samples lie in
    pixels a triangle covers whole. The flag's ceiling is about 5% there
    (resolve, clear, composites, flat fills' whole pixels), 15 to 20% for
    a large solid draw, and a sample of a textured fill differs from its
    neighbours whatever the flag says.
- **Four sample rows at a time** (done): a sliver's rows next to each
  other have spans of much the same length, so textured fills (linear,
  radial, bitmap) walk four sample rows together, a row a lane, every
  operation the one-sample path's in its order, plain simd128 with no
  fused multiply-add: the same bytes. The avatar draws in 98.5 ms for
  134.5 alone and 35 ms for 44.5 on four threads; render.wasm grows by
  14 KB. They are drawn apart from fillPoly, whose loops of one colour
  drew 6% slower with the lanes beside them. Fills of one colour stay
  one sample at a time: four rows of translucent ones drew `--pen` 6%
  slower and the avatar no faster. EXACT draws keep one sample at a
  time, which the unit tests and `tests/fuzz/raster.ts` hold the rows
  to.
- **Taller bands for draws drawn alone** (done): 256K samples, not 64K,
  where no thread shares the draw, so that a triangle's edges and planes
  are set up in fewer bands: 6% on the avatar alone, 10% on the readback
  scene (the avatar alone 92 ms). A draw out of memory in them, as one of
  many layers nested runs out four times as soon, is drawn again in the
  shorter ones. Shared draws keep 64K, which share out
  evenly.
- What is left, by its ceiling on the avatar: edge setup (two 64-bit
  divisions each time a band reaches a triangle) 5 to 8%; compositeLayer
  four samples at a time along its rows, about 3%; one 256-entry table a channel
  for translucent fills of one colour, at most 8% (their f32 lanes gained
  nothing; integer source-over is not the f32 one's bytes); the filter kernels on the
  threads, at most 4% of a four-thread frame, where each thread's own
  setup (6%) and the caller's waiting (5%) cost more.
- Measured by `tests/player/bench.ts --readback N` under SwiftShader and
  with `--gpu`, a new `--drawer cpu|gpu|auto` to force the drawer, and a
  node mode of the same SWF with `cpuDrawer()`, timing the draw alone;
  recorded in docs/benchmarks.md. Each speed change is isolated in a bench
  mode first, then measured on the readback scene.

### Threads

A large draw's bands are drawn on threads besides the caller's
(`RasterKernelOptions.threads`, `cpuDrawer({ threads })`). The host starts
them: `nodeRasterThreads()` from `@swf2es/player-hosts/node` (worker
threads), `webRasterThreads()` from `@swf2es/player-hosts/workers` (module
Web Workers, from the workers' tree). By default one fewer than the cores,
3 at most; the option names any count.

- **One instance per thread, the same binary.** Each thread runs
  `serveRasterThread` with an instance of the `render` module of its own:
  no second, threaded build of native, and no shared wasm memory. The
  caller's kernel writes the draw's input into its own instance as it does
  alone, copies it into a SharedArrayBuffer with its addresses made
  relative, and posts it; each thread copies it into its instance, sets the
  draw up (`rasterDraw`), and the caller sets it up meanwhile. Setting up is
  2.3 to 2.5% of a draw of a character's size, so doing it on every thread
  costs little.
- **Bands claimed by index.** A word in shared memory holds the next band
  and the draw's sequence number; each thread, the caller's among them,
  claims a band by compare-and-exchange, draws it with the new export
  `rasterBandAt` and claims another. A thread writes its band into a shared
  output and marks it drawn; the caller draws its own into the target, then
  closes the claims, waits for the bands claimed (`Atomics.wait`, or reading
  the count where it may not wait, as on a browser's page), copies the
  bands drawn, and draws any a thread failed. No band reads another's
  samples, so the pixels are the same however many threads draw and
  whichever draws each band: the unit tests, `node.ts`, `run.ts --drawer cpu`
  and `check`, and `raster-filters.ts` hold it at 1, 2, 4 and 8 threads (the
  latter three print a digest of every pixel the CPU drew). A thread that
  keeps a band 5 s ends the sharing: the caller draws that band and every
  later draw alone. A band the caller fails ends the draw at once, refused
  as a draw alone is; a thread missing a texture the draw names claims no
  band; a host that cannot start a thread (no `Worker` in that scope, a
  policy that refuses one) leaves the kernel drawing alone.
- **Textures shared once.** A texture a draw names is copied into shared
  memory when it is first named or changes (keyed by id, generation and
  version, as the GPU's uploads), and each thread keeps its own instance
  copy as the caller's kernel does; a texture dropped is dropped on the
  threads with the next draw. A bitmap that changes every frame and is used
  as a fill is copied once a frame, as a GPU uploads it once: the bench's
  128 by 128 one adds 64 KB a draw.
- **What textures cost.** A texture a shared draw names is held up to
  3 + N times with N threads: the registry's pixels, the caller's
  instance's copy, the shared copy, and one in each thread's instance; and
  a wasm memory never shrinks, so a thread's instance holds its peak till
  it is let go (`KEEP_BYTES`, as the caller's: grown past 16 MiB, an
  instance goes once draws need far less). Two limits bound it. The shared
  copies are kept to 32 MiB (`SHARED_TEXTURE_BYTES`), those the draw does
  not name let go of first, and a draw naming more than that is drawn
  alone. And a draw is drawn alone where the textures it must copy anew,
  times the threads and one, come to more than a byte a sample of the
  draw: copying them would cost more than the bands save (a 2 MB bitmap
  changed every frame in a 512 by 512 draw at one sample is drawn alone,
  a 64 KB one is shared). So a thread's instance holds at most 32 MiB of
  textures more than the scene's, besides the draw's own memory.
- **Thresholds.** A draw under 256K samples (`SHARED_SAMPLES`; 512 by 512 at
  one sample, 128 by 128 at four a side) is drawn alone: on 3 threads one of
  64K took 5% longer shared, one of 256K half the time. The threads start
  with the first draw that large, or ahead by `startThreads()`, and draw from
  the first draw after they have answered; they live as long as the drawer,
  end on `destroy()`, and do not keep node running.
- **No shared memory, one thread.** BitmapData's draws are synchronous, so
  the caller must block for the threads' bands, which needs SharedArrayBuffer:
  a browser gives it only to a cross-origin-isolated page. Elsewhere no
  thread starts and the draw is drawn alone, the same pixels. Posting bands
  back as transferables would need the caller to yield; that suits phase 6's
  stage frames, which are asynchronous, not a draw a script waits on.

Measured on an i9-13900H (6 performance and 8 efficiency cores, 20
threads), node 24, `bench.ts --avatar 40 --filtered 6 --node` (a 620 by 860
BitmapData drawn with `drawWithQuality` BEST, 4 by 4 samples, from 40 parts
of solid, gradient and bitmap fills and lines, 6 of them glowing or
shadowed), medians of 5 interleaved runs of 20 frames each, the runs'
medians within 1 to 3% of each other but for an odd slow run. These are
from before textured fills were shaded four rows at a time and draws drawn
alone took taller bands (section 4), which brought one thread to about 92
ms and four to about 35:

| threads in all | draw ms | speedup | CPU ms a frame | start ms | MB a thread |
|---|---|---|---|---|---|
| 1 | 137.4 | 1.00 | 144.9 | | |
| 2 | 79.7 | 1.72 | 152.4 | 53 | 8 |
| 3 | 62.5 | 2.20 | | 48 | 17 |
| 4 | 51.8 | 2.65 | 162.9 | 62 | 11 |
| 6 | 43.6 | 3.15 | | 63 | 18 |
| 8 | 40.7 | 3.37 | 198.7 | 66 | 12 |
| 12 | 37.9 | 3.63 | | 76 | 16 |

(The CPU time, of every thread, from a second set of runs at 1, 2, 4 and 8
threads, whose draws took 133.6, 78.8, 51.5 and 40.2 ms. A thread's
memory is the process' resident growth over one thread's, divided by the
threads: noisy, 6 to 18 MB.)

The same 40 parts without filters: 123.6, 64.6, 34.8 and 23.1 ms at 1, 2, 4
and 8 threads (1.91, 3.55 and 5.35 times), CPU 132.9, 138.8, 148.6 and
187.6 ms; 12 parts without filters: 32.4, 17.4, 10.3 and 8.9 ms (1.87,
3.15, 3.65 times), CPU 39.2, 42.7, 48.1 and 83.0. A changing bitmap fill
(`--changing`) shares 398 KB of textures a draw for 334 and draws 2.85
times faster on 4 threads. A draw posts its input once for each kernel
draw it makes (954 KB a frame here, as each filtered layer is a draw of
its own), in 0.21 to 0.30 ms a frame. What stays on the caller is what
caps the filtered case: the filters' kernels, the layers' resolves and
composites, and the shorter draws of filtered layers. Running the filter
kernels on the threads too is the next gain, not done here.

The default stops at 3 threads besides the caller's: 2.6 to 3.6 times
faster for 12 to 23% more CPU, where 7 give 3.3 to 5.4 for 37 to 112% more.

A shared-memory threaded build (wasm threads, one memory for all) would
save the input's copy and each thread's setup, and let the filter kernels
share the layers in place. It would pay off where those dominate: many
small draws near the threshold, or draws whose fills name large textures
that change every frame (a video, a camera, a BitmapData redrawn and used
as a fill each frame), whose copy then costs a memcpy of the whole texture
per draw. Neither does here (0.3 ms of a 40 to 130 ms frame), and the build
would serve node and isolated pages alone, as a second binary to build,
check and ship. It is not built.

## 5. Correctness

Tolerances are set on SwiftShader, the only GPU CI has; on another GPU the
differential tests may see an edge sample or a level apart, which `--gpu`
runs report but do not fail on.

| What | CPU against GPU | Measured in |
| --- | --- | --- |
| Solid fills and lines, inside and at edges | 0 | 1e |
| Colour transforms, source-over in a draw | 0 | 1e |
| Resolve (halving) | 0 | 1b |
| Bitmap fills, nearest | 0 | 2a |
| Bitmap fills, bilinear | 0 (measured, 2a; the starting value was 1 a channel) | 2a |
| Linear gradients (ramps by `rampOf`) | 0 | 2b |
| Radial gradients | 0 (measured, 2b; the starting value was a ramp step, where the place is within a float's error of an entry's edge) | 2b |
| Masks, scroll rectangles | 0 (measured, 3a) | 3a |
| Blend layers | 0 (measured, 4a; the starting value was 1 a channel) | 4a |
| Filtered layers | 3 a channel within them, outliers up to 1 in 1,000 of their pixels, none past 8 (measured, 4c; the target was 1 a channel); see below | 4c |
| Advanced text | 0 against SwiftShader, the case's tolerance against Flash | 4d |

Each starting value is replaced, in the slice named, by what was measured
on SwiftShader, and is never loosened later without a line here saying
why.

**Filtered draws.** The CPU runs adl's kernels at whole pixels. Once
slice D1 is in, the GPU runs its passes at whole pixels too, on the same
resolved layer, so the two differ only by the passes' arithmetic against
the kernels', and each lies within about a level of adl. The target 4c is
expected to confirm is 1 a channel between the CPU and the GPU, with
outliers only where a case's comment names a difference of the GPU's
passes from adl other than sampling: the corners of a bevel at 45°, where
adl reads its offset a 256th further out (`gradient-draw` allows 5). Before
D1 the GPU filtered the samples, up to 128 a channel from adl in a
draw at MEDIUM or HIGH (the convolution; 6 to 24 for the others). Two tests hold it:

- Against Flash: under `?drawer=cpu` every case that draws filtered
  objects into bitmaps (`filters-draw-quality`, at 3 a channel with no
  outliers since D1, and the drawn cells of `filter-masks` and
  `filtered-colors`) passes its references at its own tolerance and
  outliers. The stage filter cases (`filters`, `bevel-draw`,
  `gradient-draw`, `convolution-draw`) are stage captures, which the CPU
  drawer never draws.
  Where the CPU comes closer, the case records a tighter `cpuTolerance`,
  so that the CPU cannot drift back.
- Against the GPU: the checking drawer compares a draw with a FILTER or
  HOLD command at 1 a channel, with outliers up to 1 in 1,000 of the
  filtered layers' pixels; slice 4c measures the largest difference over
  those cases and random filtered draws on SwiftShader and sets both
  numbers from it. Should it measure more than the target, 4c writes the
  measured bound here, and why, rather than loosening it quietly.

Measured in 4c, on SwiftShader. Against Flash the CPU comes closer than
the GPU but not by a tighter pair: `filters-draw-quality` is 3 a channel
off at most for both drawers, with 42 channels past 2 for the CPU against
the GPU's 648 (521 past 1 against 1,586); `filter-masks`,
`filtered-colors` and `filter-chain-edges` draw the same for both (the
last within 16 a channel of Flash but at 141 channels, at the causes its
comment names). So no case records a `cpuTolerance`. Against the GPU the
target does not hold:

- The cases' 86 filtered draws are at most 3 a channel apart, none past
  3: inner glows, bevels and the gradient filters of
  `filters-draw-quality`, where the GPU's float formulas meet adl's
  integer steps, which the CPU follows.
- `tests/player/raster-filters.ts`'s 600 random draws, random chains of
  one to three filters, some in a filtered layer inside another
  (`inner === 2`), split by what can magnify a level's difference:
  - No filter that reads straight colour (217 draws, 297,629 pixels): 33
    in 1,000 of a draw's channels past 3 at most, 2.3 past 8, furthest
    35. The share is random case 52's: a blur in a nested layer, then a
    drop shadow of distance 0, strength 3.5 and hideObject, whose strength
    multiplies the GPU's float blur's rounding against adl's integer steps
    (9 apart at most). The furthest is case 61's (a blur, a gradient glow,
    add), and past 8 the rest are gradient filters too: one looks its
    colour up by the blurred alpha in a table of 256, so an alpha a level
    apart takes the next entry, which is 20 to 35 away where two stops lie
    close (case 18, a drop shadow, bevel and gradient glow: 20, its glow's
    stops 8 entries apart). Asserted (`PLAIN_OUTLIERS`, `PLAIN_FURTHEST`).
  - A filter that reads straight colour (the colour matrix, the
    convolution, the displacement), first (122 draws) or after another
    (198): up to 254 and 255. It divides by alpha, so a level at an alpha
    of a few levels becomes tens: at the object's anti-aliased edge when
    it comes first, at a blur's or glow's fringe after. Reported.
  - Composited as an alpha mask or erased (63 draws): up to 254 at 36 in
    1,000. Such a composite keeps what is below where the layer's alpha is
    0 and takes nearly all of it at 1, so a level at a glow's last pixel
    becomes 127 or more. Reported.

  An earlier version of this section put all of these down to straight
  colour. Part of it was the colour matrix mapping the whole padded layer
  on both drawers, while the GPU's later passes read the edge texel past
  the layer and the kernels read clear there: fixed, as above, by the
  matrix's box, after which no chain without a straight-colour reader
  goes past 35.

The checking drawer compares the pixels of a draw's filtered layers (the
backend's `filteredRects`, a nested layer's pixels counted once) at 3 a
channel, with outliers up to 1 in 1,000 of them and none past 8
(`FILTERED_TOLERANCE`, `FILTERED_OUTLIERS`, `FILTERED_FURTHEST`), and the
rest of the draw at 0, which the cases hold with none past 3. The budget
counts channels against pixels, as the share in `raster-filters.ts` does:
1 outlying channel for each 1,000 pixels, so 1 in 4,000 of the channels.
`raster-filters.ts` asserts its random chains' bounds itself.

**Findings for WebGL**, from checking the CPU against it:

- The colour matrix's pass read its input a float's error off a texel's
  centre, through a smooth sampler: over a clear texel that took a trace
  of a neighbour, whose straight colour the matrix then magnified (a
  channel 14 for 0). It now reads each texel at its centre: in random
  draws of the colour matrix alone, from 204 channels past 1 to 1.
- The colour matrix mapped the whole padded layer, where adl maps the
  object grown by the filters before it: fixed by the box above, in both
  drawers. This and the one before went to `dev` too, in a pull request
  of their own, with `filter-chain-edges`.
- The inner glow's, the bevel's and the gradient filters' formulas are
  floats, where adl steps in ints: up to 3 a channel off adl's integer
  kernels, which the CPU follows. Left for slice D1's passes at whole
  pixels.
- The planner's filter offsets are f32s, rounded from the f64 distance
  and angle, a 256th and so a pixel off `applyFilter` on a 256th's
  boundary. Worked out in f64 and stored truncated to 256ths, which an
  f32 keeps exactly, both drawers would match `applyFilter`, and the
  `cpu-filters` test's skip (`sameIn256ths`) could go.
- A padding cut by `paddingCap` (`filter-layers.ts`) leaves the layer's
  edge not clear, where the GPU's passes read the edge texel again past
  it and the kernels read clear: a blur of 9 at quality 3 and a shadow
  at a cap of 3 are 72 apart, and a blur of 9 alone is lopsided on the
  GPU. Flash caps nothing, so neither drawer is Flash's there.

Not verified against Flash: `growthOf` grows the object by the
convolution's and the displacement's whole padding on every side, so a
colour matrix after either maps that box, and no reference has a matrix
after a convolution.

Tests:

1. **Kernel tests:** Zig tests in `raster.zig` (run by
   `pnpm --filter @swf2es/native build:wasm`) and
   `tests/unit/render/cpu-*.test.ts`: the top-left rule, sample positions,
   quarter-pixel snapping, the halving's rounding, the colour transform's
   clamp, source-over, each blend formula, ramps against `rampOf`, the
   radial place against `display/gradients.ts`'s, and the filter
   translation against `applyFilter`.
2. **Both drawers on the same cases:** a test-page flag `?drawer=cpu`
   plays the `tests/player` cases with the CPU drawer in Chrome: the stage
   is drawn by WebGL as ever, so the PNG references compare the CPU's
   draws. `?drawer=check` runs both on every draw and compares the pixels
   by `tests/player/image.ts`'s rule (`compareImages`) at the table's
   tolerances. `tests/bench/bitmap-draws.ts` is the pattern for random
   draws, every pixel compared.
3. **Flash's traces in node:** several draw cases trace drawn pixels
   (`draw-objects`, `draw-bitmaps`, `draw-erase`, `draw-scroll`,
   `draw-root-blend`, `avm1-draw-erase`), so a new runner,
   `tests/player/node.ts`, plays scripted cases in node with `cpuDrawer()`
   and compares their traces with `references/<case>/trace.txt`. The
   filters' `*-draw` cases trace only "drawn" and are checked by their
   frames, in Chrome (2.); in node they wait for stage frames (phase 6).
4. **Fuzzing:** a new `tests/fuzz/raster.ts` after `tests/fuzz/tessellate.ts`:
   random triangles, slivers, shared edges, huge and non-finite positions,
   against an independent point-in-triangle reference in TypeScript. Each
   sample is covered by exactly one of any triangles that tile a region;
   malformed params are refused and never trap.
5. **Checked build:** under `SWF2ES_CHECKED`, every draw the browser's
   choice sends to the CPU is drawn on the GPU as well, and a difference
   past the tolerance throws, as the player's other shortcuts are proved
   (docs/architecture/testing.md), with mutation checks: an R event dropped
   on purpose must fail a test.

## 6. The stack plan

**Branches.** Phase 0 is a pull request on `dev`, merged on its own, as
it changes no behaviour. When it is in, the integration branch `cpu-raster`
is cut from `dev`, and every later slice is a pull request into it, or
stacked on the slice below and retargeted to `cpu-raster` before that
one's branch is deleted, as the Zig compiler's stages were
(docs/zig-codegen.md). Nothing of phases 1 to 5 reaches `dev` before the
whole branch does. One slice is the exception, as it changes the WebGL
path alone: D1, the GPU's filtered draws at whole pixels, goes to `dev`
on its own like phase 0, and reaches `cpu-raster` with a merge of `dev`.

- Each slice gets an independent review before it merges into
  `cpu-raster`, and CI, which runs on every pull request whatever its base.
- `dev` is merged into `cpu-raster` regularly, at least weekly and before
  any slice that touches files `dev` changed, with merge commits and no
  rebase or force push. The merge goes through a pull request from a
  branch of its own (`cpu-raster-sync/<date>`, `cpu-raster` with `dev`
  merged into it), never one whose head is `dev`, whose deletion on merge
  would take `dev` with it; pushes to `cpu-raster` itself run no CI.
- `docs/cpu-raster.md` is kept current on the branch: each slice that
  settles a tolerance, a threshold or an estimate writes it here.

Estimates are for one engineer, and grew from the first draft's 10 to 13
weeks to 12 to 16, with D1's few days on `dev` besides: the interface now
covers `stale`, `resume` and the margin of display-resolution draws; ramps
and radial places moved to the GPU and must be ported; released
geometries need a way back; the displacement map must move into native;
and node needs a runner of its own.

**Phase 0, the Backend interface** (4 to 6 days), into `dev`:

- **0a. `Backend` extracted.** The interface in `render/src/backend.ts`,
  `WebGLBackend` implementing it, `RenderView` holding a `Backend`; the
  texture limit, lost flag and target size asked of it rather than of
  `gl`. Accepted when `pnpm test` passes unchanged: the player cases,
  `draw-counts.ts` against an unchanged draw-counts.json,
  `context-loss.ts`, `census-check.ts`, `resize.ts`, `redraw.ts`.
- **0b. A canvas-less view.** The canvas, context and their events made by
  a WebGL factory that `new RenderView(options)` calls by default;
  `RenderViewOptions` may give another backend instead. Accepted by 0a's
  tests, and a node unit test
  (`tests/unit/player/scene/view-backend.test.ts`) in which a view over a
  recording backend draws a Shape into a BitmapData: it walks, plans, and
  calls `snapshot` with the commands the WebGL path gets.

**Slice D1, the GPU's filtered draws at whole pixels** (3 to 5 days),
into `dev`, outside the integration branch, at any time before slice 4c:
it reaches `cpu-raster` with the next merge of `dev`. It changes the WebGL
path alone (section 7, decision 10). In a draw into a store at a texel a
pixel (`drawAlone` with `drawRoot` set and a zoom of 1), a filtered layer,
held (HOLD_PUSH/POP) or under FILTER, is drawn at n samples as now, then
halved to whole pixels as `drawSampled` halves the draw's output; its
chain runs at a unit a pixel (`filterPlan` given 1, not the target's
scale), with `blurShrink` and the passes' padding at that unit; and the
output is composited into the n-sample target a texel a pixel, nearest, so
the final resolve gives it back unchanged. Stage frames, 3D objects'
bitmaps (`filterUnits`) and display-resolution draws (`drawTexels`, which
draws as the stage would at its zoom) keep filtering as they do. The
references do not move: they are adl's. (The first draft also meant to
tighten `filters`, `bevel-draw`, `gradient-draw`, `convolution-draw` and
`filter-masks`; they are stage captures, which the test page draws at n
samples without `drawAlone`, so D1 leaves them byte for byte as they
were, and their tolerances stay.) A new case, `filters-draw-quality`, draws filtered objects into bitmaps
at the low, medium and high qualities (n = 1, 2 and 4), its references
drawn locally with adl (`node tests/player/run.ts --update`), so that
the whole-pixel rule is held at every sample count. Accepted when those
cases pass at their new tolerances, every stage filter case and
draw-counts.json are unchanged, and `filter-coverage.ts`,
`packed-filters.ts` and `display-bitmaps.ts` pass.

**Phase 1, the node drawer, solid** (3 to 4 weeks):

- **1a. Node trace runner.** `tests/player/node.ts`: builds the scripted
  cases as `run.ts` does, plays them in node, compares their traces with
  the references; a list of the cases it runs, which grows by slice.
  Accepted when it passes on scripted cases that draw nothing, and fails
  on a trace changed on purpose.
- **1b. Raster kernels.** `raster.zig` in the `render` binary and
  `RasterKernel` in `@swf2es/native/render`: solid and per-vertex-coloured
  triangles into a band, the top-left rule, `SNAP`, the 1, 2 and 4 grids,
  the halving, source-over; `tests/fuzz/raster.ts`. Accepted by the Zig
  tests, the fuzz's exact-once coverage, a measurement on SwiftShader of
  the halving's ties and the sub-pixel snap, written into section 3, and
  the binary's cost, measured and reported in the pull request and in
  section 7, decision 12: the `render` binary's growth raw and gzipped,
  and the time its compile takes on a page's first load (`renderModule`,
  which compiles it synchronously on first use), before and after.
  Later slices that grow the kernels report the same.
- **1c. `CpuBackend`, solid.** `@swf2es/render/cpu`: CLEAR and RUN of
  untextured fills, rows' transforms and colour transforms, `supports`
  refusing every other command and flag. render gains `@swf2es/native` as
  a dependency here, the first slice that imports it: the table in
  `tests/unit/boundaries.test.ts`, docs/architecture/overview.md and
  AGENTS.md's "Package boundaries" change together, and the boundaries
  test gains a check that no file of render's outside `src/cpu/` imports
  native and that `tsconfig.cpu.json` has the core's settings. Accepted by
  `tests/unit/render/cpu-*.test.ts` drawing scene lists built by hand.
- **1d. `cpuDrawer()`.** `@swf2es/player/cpu`; `snapshot`; `drawInto`
  false; device text not drawn in node (`DeviceGlyphs` finds no
  `document`); unsupported features counted (`unsupported` on the drawer)
  and drawn as nothing. Accepted when node's runner passes `draw-objects`
  and `draw-scroll`, AS3's draw no longer throws with the drawer set, and
  `tests/packages/run.ts` imports the new exports.
- **1e. `?drawer=cpu` and `?drawer=check`.** The test page's flags and the
  checking drawer. Accepted when `draw-objects`, `draw-scroll` and
  `draw-idle` pass their references under `?drawer=cpu`, and `check` finds
  no difference on every case whose draws are solid.

**Phase 2, paint** (2 to 3 weeks):

- **2a. Textures and bitmap fills.** Textures in the instance by id,
  generation and version, nearest and bilinear, clamp, repeat and mirror,
  smoothing, the stage texel of collapsed repeating fills. Accepted by node
  `draw-bitmaps`, `draw-erase` and `avm1-draw-erase`; `check` on the bitmap
  cases that draw (`draw-bitmaps`, `bitmap-placement`, `bitmap-rects`).
  Done (#1335): the copies in the instance are a cache of the registry's
  pixels, which the CPU backend never lets go (the instance is released
  when idle, and the pixel source is 5a's); `bitmap-rects` is off node's
  list, and `draw-erase` stays on it for its last line alone, a PNG
  loaded back, which node cannot decode; `draw-bitmaps` draws no display
  object through the drawer, so `check` has nothing of it to compare;
  `bitmap-placement` and `bitmap-rects` compare 231 draws at 0. The
  module draws a band of the target at a call and hands its pixels back
  before the next, so its instance (128 MiB at most) holds a draw's
  geometry, its textures and one band, never the target: a 4096 by 4096
  texture is drawn into a target as large. A texture of one colour is held
  as one texel. Still refused: a draw whose textures of bytes do not fit
  the instance together (one past some 30 million texels, or several that
  large), which wants a larger declared maximum or textures read in tiles.
- **2b. Gradients.** Records spanned by `rampOf`; linear ramps; radial
  places in f32 rounded to entries, focal points and the three spreads.
  Accepted by unit tests against `rampOf` and `display/gradients.ts`'s
  `radialPixels`, and `check` on the shapes cases with gradients.
  Done (#1403): the kernel reads a ramp as a texture of 256 by 1 on the
  row's line and a radial gradient's entry at each sample's place
  (section 3), both the GPU's byte for byte, so the table's radial row is
  0. Against the double-precision references the drawer's unit tests count
  the pixels that read another entry: 3 of 21,600 linear and 19 of 52,800
  radial, each within a single
  float's error of an entry's edge (or, for a linear one, the sampler's
  cut before the ramp's start). The shapes cases with gradients draw them
  on the stage, which the drawer never draws: of the cases that draw
  display objects into bitmaps only `line-close` had a gradient, so the
  slice adds `draw-gradients` (linear and radial gradients, focal points,
  the three spreads, linear RGB, alpha, gradient lines, colour transforms
  that clamp stops, collapsed matrices, at each quality and through a
  matrix, a colour transform and a clipRect, and 24 ramps read back entry
  by entry at low quality, traced as Flash traces them, in Chrome and in
  node). `check` compares its 5 draws and `line-close`'s 1 at 0;
  `line-close` is off node's list, and both are in `CPU_CASES`.

**Phase 3, clips** (1 week):

- **3a. Masks and scroll rectangles.** STENCIL_PUSH/POP; nine-slice needs
  only tests. No case traces a masked draw's pixels yet, so this slice adds
  one (`draw-clips`: a mask, a scroll rectangle and a nine-slice object
  drawn into bitmaps, their pixels traced), its references drawn locally
  in adl by whoever adds the case, as every case's are
  (`node tests/player/run.ts --update`). Accepted by
  it in node and Chrome, and `check` on `filter-masks` and
  `scale9-changes`.
  Done (#1405): the kernel counts masks a sample of its band and
  `CpuBackend` drives it from STENCIL_PUSH and STENCIL_POP as the GL
  backend drives its stencil (section 3), the GPU's byte for byte.
  `draw-clips` traces six scenes on whole pixels (a mask of two
  rectangles that overlap, masks three deep, a scroll rectangle, one
  within another, a frame under a nine-slice grid, and the frame under a
  mask within a scroll rectangle) at low and high quality and through a
  clipRect, as Flash traces them, in Chrome, under `--drawer cpu` and in
  node, and shows a sheet of round and turned masks, scroll rectangles
  under matrices and nine-slice plates at each quality. `check` compares
  its 22 draws at 0, and `hidden-render-groups`' 1 and two more each of
  `text-snapshot-selection` and `short-text-field`. `draw-clips`,
  `hidden-render-groups` and `text-snapshot-selection` are in
  `CPU_CASES`, and no case waits for masks in node.
  `filter-masks`' one draw is of filtered objects, so its floor stays 0
  until slice 4c; `scale9-changes`' 3 were compared before, nine-slice
  being geometry alone. The case found two differences from Flash that
  are the player's, not the rasterizer's. A parent's bounds placed a
  scrolled child's rectangle where its scroll shifts what it draws, not
  where the child is, so a draw of the parent cut it: fixed in the slice
  (`display/bounds.ts`), and traced. And Flash gives the alpha of a
  draw's colour transform to each fill, so that fills that overlap show
  through one another, where swf2es gives it to the drawing as a whole:
  open, on both backends alike, and kept out of the case.

**Phase 4, layers and filters** (4 to 5 weeks):

- **4a. Blend layers.** LAYER_PUSH/POP and COMPOSITE in each mode,
  `ALPHA_MASK`, HOLD/HELD without filters. Accepted by node
  `draw-root-blend`, and `check` on `blend-nested-invert` and the blends
  cases that draw.
  Done (#1408): the kernel composites layers a band of its own for each
  depth, as the composite program and GL's blending compose them, and
  draws a layer of one flat fill straight as `blendDirect` does; and
  `CpuBackend` drives it from LAYER_PUSH, LAYER_POP, FILTER of no
  filters, HOLD_PUSH/POP and HELD as the WebGL backend's snapshot does
  (section 3), the GPU's byte for byte. `draw-root-blend` traces as Flash
  does in node and is off node's list; `check` compares its 15 draws and
  `blend-nested-invert`'s 4 at 0, and both are in `CPU_CASES`, with
  `text-autosize-text-later`, whose draws the CPU now takes all of. No
  other blends case draws into bitmaps; `check --all` compares 439 draws
  at 0. Folded in from 3a's review: the gradients fuzz expects the
  ramp's end at an off-centre focal point only under rows whose texels'
  planes are exact (under a turned one, the sample's place lies a
  rounding off it, toward any entry), `raster-masks.ts` names `PLANE`
  and `SHADED` masks apart, and draws more planned scenes whose masks span
  bands.
- **4b. The displacement map in native.** A Zig kernel for `displace`,
  `applyFilter` switched to it, held to the JS bit for bit by a test that
  keeps the JS as its reference. Accepted when `displacement-map`,
  `displacement-draw`, `displacement-live` and `apply-filter` are
  unchanged.
  Done (#1413): `displace.zig` in the `render` binary, `BitmapKernel.displace`
  over it, and `applyFilter` on it; the player's JS is gone, kept as
  `tests/unit/player/bitmap/displacement-reference.ts`. The JS's
  arithmetic, which the kernel keeps in the same order: where the map
  lies (its corner at the rect's moved by `mapPoint`, a point the player
  keeps whole or infinite), a pixel reads the map's pixel unmultiplied by
  the store's reciprocals, takes its channel (1 red, 2 green, 4 blue, 8
  alpha, any other 128), and reads the source at `sx * 256 + trunc((c -
  128) * scale)` in 256ths, an f64 sum converted by ToInt32 as the JS's
  `>> 8` and `& 255` converted it: so a scale of NaN or Infinity, even
  with a channel of 128 (0 × NaN), reads at 0, and a place past 2^23
  pixels wraps round an int. The corners' weights are `(256 - fx) * (256 -
  fy) >> 8` and the like, each truncated, and each channel's sum `>> 8`.
  Past the rect (not the bitmap) a corner wraps, takes the filter's
  colour (`floor(alpha * 255)` and the colour as ints, premultiplied), or
  is clamped, as any mode other than wrap, ignore and color is; ignore
  first takes the pixel's own place on an axis whose read lies past the
  rect, its fraction kept, and then clamps. Within the rect but past the
  bitmap a corner is 0, and where the map is not the pixel keeps its own.
  The output is a new buffer, so a source, map and destination that are
  one bitmap read as they were. The kernel sums the place as ints where
  every place of a tile stays within one, which the f64 gives exactly
  (15.4 to 10.3 ns a pixel). A tile's block of the source is, along each
  axis, the bitmap's places the rect holds or a window of the places the
  tile reads, each holding the pixel the mode reads there, so that a
  wrapping tile's block is the tile and its reach wherever it lies; the
  wrapper takes whichever copies least, counting an instance made again
  past `retainMemory` (the bitmap's places first, so that an empty axis
  copies nothing), and a block past the module's memory goes a chunk at a
  time, by rows or runs of a row, the tile's sums kept between chunks.
  Sides go to 2^27. So nothing the player passes and the JS drew is
  refused: review found the first version returning null wrapping 6000 by
  6000 pixels, at a scale of 2048 on 4096 by 4000, and on a side past
  2^20, and then a block in three chunks or more (its chunks between
  refused). Chunked over a whole area of 7000 by 7000 or more (scales
  past about 32,000) the kernel is 1.3 to 1.7 times slower than the JS,
  as each tile copies the whole block.
  `native-displace.test.ts` holds `applyFilter` to the reference on
  10,000 random cases (100,000 more by other seeds, locally), large
  bitmaps in tiles, those sizes, chunked blocks (many, under a test hook
  that shrinks the memory a call may take) and the instance kept over
  2048 by 2048 wrapped; `tests/fuzz/displace.ts` holds the wrapper to it
  on areas across or apart from the rect, odd scales and points, and the
  module on params of random words. A call over 200 by 200 pixels takes
  0.44 ms for the JS's 2.9 (100 by 100 0.13 for 0.78, 500 by 500 2.8 for
  19.4), in every mode, with `displace` inlined into its export (16%
  slower out of line) and its loop compiled apart for a block in one
  chunk; 6000 by 6000 wrapped 0.37 s for 2.0.
- **4c. Filtered layers.** Resolved, filtered at a pixel a unit by the
  native kernels, composited; the records' translation and its unit test.
  Needs slice D1 merged into `cpu-raster` first. Accepted by section 5's
  two filter tests, whose bounds this slice confirms at the target (1 a
  channel) or sets from what it measures. Done: the bounds measured are
  3 a channel and 1 in 1,000 within the filtered layers (section 5);
  `filters-draw-quality`, `filter-masks`, `filtered-colors` and the new
  `filter-chain-edges` join the cases the CPU draws alone.
  A filtered layer costs on SwiftShader, CPU against GPU with its read
  back (`raster-filters.ts --bench`, medians of 15): a blur of 8 in two
  passes 0.68 ms against 1.95 at 64 pixels a side, 6.4 against 10.1 at
  256, 20.0 against 34.2 at 512; a glow and a shadow 0.33 against 3.9,
  5.6 against 8.4, 31.9 against 31.5; a bevel 0.42 against 2.0, 7.9
  against 4.5, 29.8 against 19.0; a 3 by 3 convolution 0.81 against 0.70,
  8.6 against 5.4, 29.9 against 20.8; a colour matrix 0.57 against 0.64,
  6.8 against 3.0, 20.2 against 10.7. At 4 samples a side the CPU's draw
  of the layer weighs more (a glow and a shadow at 256: 78 ms against 40).
  On an RTX 4060 the GPU takes 0.2 to 10 ms for all of them, 2 to 85
  times less.
- **Sync through #1505 (#1427).** Filter records carry the gradient,
  convolution and displacement boxes for both backends. Gradient and
  displacement take the extra pixel at the right and bottom. Convolution
  uses the box as given. Alpha masks keep the destination at 255 and
  truncate its product with the mask alpha after eight bits otherwise.
  All 1,500 random blend scenes matched SwiftShader byte for byte, including
  210 alpha mask composites. In the player 565 draws compared in 37 cases
  with no differences past the bounds, including 112 filtered draws
  (maximum channel difference 3). The four TextLine cases need a canvas
  for device fonts in the browser. Node matched 454 traces.
- **4d. Advanced text.** Both `text-advanced-draw` and `short-text-field`
  pass on the CPU. Their floors rose from 0 to 1 and 14 to 28 respectively.
  The latter also passes in node (455 traces). `raster-glyphs.ts` matched
  SwiftShader in 12,000 scenes, 2,400 with glyphs as masks, before and
  after halving at 1, 2 and 4 samples a side. All 423,936,000 channels
  matched. On a Radeon RX 7900 XTX, 140,736 of 21,196,800 channels
  differed over the first 600 scenes, by up to 255. As in decision 8,
  hardware comparisons are diagnostic.

**Phase 5, the browser's choice and speed** (2 to 3 weeks):

- **5a. Sources.** `shared-draws.ts` released two geometries on WebGL
  and recovered both in one more walk. The CPU draws matched WebGL,
  including samples from a GPU draw, fill and copy. A second release,
  a pending CPU upload and a forced refusal left the right stage and
  bitmap pixels. In a run of 784 CPU draws, 768 changed a bitmap and
  redrew a shape without a stage render. Duplicate registry entries
  stayed bounded while hidden and the resumed GPU frame matched.
  A GPU-only source later in the plan sent the whole draw to WebGL
  without an earlier readback. The unmodified `context-loss.ts` and
  `draw-counts.ts` passed.
- **5b. The choice.** Opt-in through `drawer: "auto"`, `?drawer=auto`
  or `bench.ts --drawer auto`. The browser build loads a separate 22 KiB
  chunk. With the provisional 1,048,576-sample cap, all 513 cases
  passed in ordinary and checked runs. The latter compared all 343 CPU
  selections with WebGL and left 240 draws there. The default passed
  `draw-counts.ts` unchanged. The Chrome test caught a dropped readback
  and a one-bit pixel error. It also covers delayed reads, 15 unread
  uploads across an interrupted streak, loss before and during the
  checked reference, and 1,200 fresh sources on a hidden stage. After
  the idle period upload storage fell from 480,000 bytes to zero, and
  the resumed stage matched. A second resumption uses all eight slots
  of one gradient, one refilled while hidden.
- **5c. Measured thresholds.** Done. `bench.ts --readback` measures
  varying sizes, repeated read and display cycles and a fresh key per
  draw. Section 2 gives the limits and the results. At 546 pixels wide
  a draw on one thread in node took 4.77 ms, the whole tick 5.88 ms.
- **5d. Speed.** The texture cache now avoids repeated recovery in
  the shared view and the instance keeps large immutable geometry
  (section 4). Empty bands and uniform pixels have shortcuts.
  `drawInto` composites in the instance within the 4 MiB limit.
  See section 4 for the alternating measurements and the controls.
- **5e. Parallel bands.** A large draw's bands on threads besides the
  caller's, one instance of the `render` module on each (section 4,
  "Threads"); `rasterBands` and `rasterBandAt` exported; the hosts'
  `nodeRasterThreads` and `webRasterThreads`; `bench.ts --avatar --node`.
  Accepted by the same pixels at 1, 2, 4 and 8 threads on the unit tests,
  `node.ts`, `run.ts --drawer cpu` and `check` and `raster-filters.ts`, and
  a speedup that repeats. Done: section 4's numbers; `render.wasm`
  268,419 → 268,595 bytes (+176, gzip −9 +66).

**Phase 6, optional:** stage frames in node (`execute` into a buffer), so
that the PNG references can be compared in node and servers can make
thumbnails; meshes (`MESH`) in perspective.

**Done**, and `cpu-raster` merged into `dev` by a pull request with a
merge commit, when:

- phases 0 to 5 are in, and the branch, merged with the current `dev`,
  passes `pnpm check`, `build`, `typecheck`, `test` and `test:checked`, and
  the corpus job no lower than `dev`'s baseline;
- with the choice off, draw-counts.json and every player case are as on
  `dev`;
- the choice ships off by default, opted into by the `RenderViewOptions`
  flag or `?drawer=auto` (decision 11), and this file records what the
  readback scene measured with it on, under SwiftShader and `--gpu`;
  making it the default is a later release's change, once the bench and
  real SWFs show it helps;
- docs/renderer.md, docs/architecture (overview, rendering, bitmaps) and
  the guide's embedding section describe the CPU drawer, and this file
  says what was measured;
- the whole branch has had an independent review of its diff against
  `dev`.

## 7. Decisions

Decided on 2026-12-05:

1. **Parity: match the GPU first.** One oracle makes the differential
   tests exact, and a difference is then always a bug of one side. Where a
   Flash reference shows both wrong, both paths change together, in one
   slice. The halving's two rounded steps, against draw.zig's one division
   by 16, are such a case: they differ by about 1 at edges, and stay the
   GPU's until a reference says otherwise.
2. **Filters in a CPU draw use the native `applyFilter` kernels,** which
   are adl-matched and already written, rather than a port of
   `FilterPlan`'s passes (`blurShrink` included). CPU and GPU filtered
   draws then differ within the tolerance section 5 sets and tests.
3. **Package: `@swf2es/render/cpu` imports `@swf2es/native` directly.**
   This replaced, the same day, a first decision to pass the kernels in by
   an interface. Only the `cpu` subpath does: the rule becomes "render on
   context3d, and render/cpu also on native". render's core and
   `@swf2es/render/webgl` stay free of it, so a page that never draws on
   the CPU pulls nothing of native in through render. What it costs:
   - The boundaries table gains native for render, with overview.md and
     AGENTS.md, in slice 1c, the first that imports it; phase 0 does not,
     as nothing would use the dependency yet (knip would list it).
   - render's core rule still holds: native loads no DOM or node types
     (its tsconfig has `types: []` and `lib: ["ES2022"]`, and the
     boundaries test lists it among the portable packages), and
     `tsconfig.cpu.json` has the core's settings.
   - The browser build: the core and `webgl` entries import nothing new,
     so the scene chunk is unchanged. `@swf2es/player/cpu` is reached only
     by an import of its own. A WebGL view opting in imports a separate
     companion dynamically, a chunk holding render/cpu's TypeScript. The
     kernels themselves are in native's `render` binary, which every page
     loads already for fills and lines (decision 12).
   - The workers' tree (`player-hosts/build-thread.ts`) follows imports
     from `web-worker.js`, which reaches nothing of `player/cpu`, so no
     file of it joins `dist/thread/` and `THREAD_PACKAGES` is unchanged;
     `build-thread.test.ts` gains a check that no `render/cpu` file is in
     the tree. Slice 5e adds `web-raster-thread.js` to the tree's entries,
     which reaches only native's kernel (`player/raster-thread.js`), and
     the check still holds. The `render` binary there grows with the kernels, as in
     pages.
   - npm: installing `@swf2es/render` alone now installs `@swf2es/native`
     too, about 0.7 MB of binaries; an install with the player has it
     already.
4. **Branching:** phase 0 to `dev` alone; then stacked pull requests into
   the integration branch `cpu-raster`, each independently reviewed, `dev`
   merged in regularly with merge commits and no rebase, and the branch
   merged to `dev` when done (section 6). This keeps half a rasterizer off
   `dev`, as the Zig port kept half a compiler.
5. **Textures: one shared `Paints` pixel source,** not separate registries
   for the CPU backend: a second registry would mean a second set of
   tessellations and uploads for the same art.
6. **Device text in node: not drawn,** with a host hook for glyph rasters
   later; no new dependency.
7. **Memory: the CPU backend runs in a wasm instance of its own** (of
   the `render` module, as `RasterKernel`'s), with its own 128 MiB ceiling
   apart from the
   tessellators' (lyon's fills reach 30 to 34 MB of theirs on 95-contour
   decks), and past a memory budget it halves n, as `drawAlone` does for
   the texture limit; a draw that does not fit at n = 1 is not drawn, as
   one past the texture limit is not. Filtered layers at n² size are the
   large part, so the budget is checked from `measureLayers`' rectangles
   before the draw.
8. **Tolerances are set on SwiftShader,** as CI has only SwiftShader;
   other GPUs are reported, not failed (section 5).
9. **The main-thread budget and the heuristic's thresholds** come from
   the readback measurements on SwiftShader and a hardware GPU in slice
   5c (section 2).

10. **The GPU's filtered draws filter at whole pixels too** (decided
    2026-12-05), as adl does: slice D1, a pull request to `dev` outside the
    integration branch, checked against adl's references, merged before
    slice 4c. Both paths then filter the same resolved layer, each within
    about a level of adl, and section 5's filter bound targets 1 a channel
    rather than 12. This is decision 1's rule at work: a Flash reference
    shows the GPU wrong, so it changes, and the CPU is built to match.
11. **The browser's CPU/GPU choice is off by default when the branch is
    done** (decided 2026-12-05). A host opts in with a `RenderViewOptions`
    flag, and the test page with `?drawer=auto`. It becomes the default
    only in a later release, once the bench and real SWFs show it helps.
12. **One native binary** (decided 2026-12-05): the raster kernels go
    into native's existing `render` binary, exported from
    `@swf2es/native/render`, not a binary of their own. Every page and the
    workers' tree carry them; slice 1b measures and reports what that
    costs (the binary's growth, raw and gzipped, and its compile time on a
    page's first load), and this entry records the numbers. Slice 1b
    (#1324): `render.wasm` 208,499 → 224,536 bytes (+16,037), gzip −9
    +6,546, brotli +5,592; first-load decode and compile 4.03 → 4.29 ms in
    Chrome (medians of 21, within the runs' spread), the kernel's own
    functions compiled lazily on its first draw. Slice 2a (#1335):
    224,536 → 230,975 bytes (+6,439), gzip −9 +2,491, brotli +1,986, of
    which the draw handed back a band at a call is +2,363, +824 and +529;
    first-load decode and compile 3.88 → 4.01 ms (medians of 31; two
    earlier sets read 3.87 → 4.25 and 4.19 → 3.88 ms), so within the runs'
    spread. Slice 2b (#1403): `render.wasm` 230,975 → 231,111 bytes (+136;
    gzip -9 +213, brotli +172, by node's zlib); first-load decode and
    compile 3.60 → 3.62 ms (medians of 31 runs); a bitmap's sample 23.8 →
    23.6 ns unsmoothed and 40.1 → 39.9 ns smoothed, small fills of one
    colour level, and a gradient's sample 23.2 ns linear, 27.7 ns radial and
    centred, 30.6 ns about a focal point. The radial step is a branch in the
    one samples' loop: in a loop of its own the texture's read was no longer
    inlined, and a bitmap's unsmoothed sample cost 25.3 ns. Slice 3a
    (#1405): `render.wasm` 231,111 → 234,398 bytes (+3,287; gzip −9
    +1,266, brotli +917); first-load decode and compile 3.55 → 3.63 ms
    (medians of 31 runs, within their spread); a bitmap's sample 23.6 ns
    unsmoothed and 39.8 smoothed, a gradient's 23.3 linear, as before. A
    mask of the whole target pushed and popped costs 0.67 ns a sample of
    the target, and a fill within one what it costs without. The masked
    fill is the one samples' loop taking a span a stretch at a time: as a
    second copy of the loop the binary grew 7,146 bytes and a bitmap's
    unmasked sample cost 24.9 ns. The wrapper's `forget` no longer cuts
    its lists after a small draw, which V8 gave new room each time: an 8
    by 8 draw of one fill costs 0.93 µs for 1.47.
    Slice 4a (#1408): `render.wasm` 234,398 → 258,961 bytes (+24,563;
    gzip −9 +7,237, brotli +5,986); first-load decode and compile 3.69 →
    3.95 ms (medians of 31 runs), most of it the base64's decode. A
    layer's composite costs 6.4 ns a sample of the layer in normal, 6.7
    in multiply, 8.9 in difference (the program's formula), 6.3 as an
    alpha mask and 7.3 halved to blocks first. A draw's samples cost what
    they did, or less: a bitmap's 23.3 ns for 23.6, a gradient's level,
    an untextured one 8.5 for 8.7, a mask of the whole target pushed and
    popped 0.60 for 0.67 (one of stripes 2.58 for 2.42). The blend fill's
    loop made a second caller of the texture's read, which LLVM then put
    out of line in a fill's loop too (24.2 ns a bitmap's sample); it is
    inlined there and kept out of line in the blend loop, for 1,372 bytes.
    Small draws of no layers still pay a little: an 8 by 8 draw of one
    fill 1.04 µs for 0.93, a masked one 2.18 for 2.0, 128 by 128 pixels
    11.2 for 10.6. A profile puts the rest in the draw's setup
    (`Drawing.begin`, about 50 ns), the wrapper's attempt and forget
    (20) and the band's walk (14), a follow-up; putting the layers'
    clearing, halving and composite inline in the band's step was 12%
    slower on a flat 128 by 128 draw. The first cut cost a small draw a
    fifth more (1.09 µs): a level looked up for each polygon, lists of
    layers allocated by every draw, and a colour transform's vectors in
    each fill's blend, which doubled a `Fill`'s size; a draw of no layers
    now allocates and looks up none, and a blend holds its transform's
    row.
    Slice 4b (#1413): `render.wasm` 258,961 → 267,432 bytes (+8,471; gzip
    −9 +3,336, brotli +2,618); first-load decode and compile 4.02 → 3.82
    ms (medians of 31 runs, within their spread). A displacement over 200
    by 200 pixels costs 0.44 ms for the JS's 2.9.
    Slice 4c: `render.wasm` 267,432 → 268,419 bytes (+987; gzip +254,
    brotli +198), the layer push holding a texture; first-load decode and
    compile 0.88 → 0.92 ms with a native base64 decode (medians of 31
    runs; 19.9 → 20.1 decoding by `atob`).
    Slice 4d over #1427 grew `render.wasm` from 282,876 to 289,081 bytes
    (+6,205 raw, +2,342 gzip, +2,080 Brotli). First decode and compile
    in Chrome took 0.825 → 0.850 ms (medians of 31 alternating runs,
    interquartile ranges 0.77–0.93 and 0.795–0.97 ms).
13. **References for new cases are drawn locally** (decided 2026-12-05):
    adl runs on a developer's machine (`node tests/player/run.ts --update`,
    `oracle/flash.ts`), not in CI, so whoever adds a case draws its
    references, as for every case now.

14. **The CPU backend's outputs and lifetime** (decided 2026-12-06, slices
    1c and 1d): `snapshot` stays premultiplied RGBA, as the interface says,
    and `snapshotArgb` gives the kernel's ARGB words without a swap, which
    `RenderView.snapshot` takes when a backend has it. `RasterKernel` keeps
    an instance over 16 MiB while the next draw is large, and lets it go
    only when that draw needs at most 8 MiB or under a quarter of what it
    holds: growing it again costs about 0.27 ms a MiB. The instance's
    ceiling stays 128 MiB, the module's maximum. `cpuDrawer()` lets its
    instance go after 120 frames with no draw, counted per `tick` through
    `Drawer.frame()`, which also ends the view's frame so its registries
    expire what no draw names. `textureLimit` (32,768 by default; a GPU's
    limit can be named so both draw at the same samples) and
    `drainsRegistries` (true where the CPU backend is the view's only one)
    are options.
15. **Unsupported draws come back clear and are counted** (1c, 1d):
    `unsupported` counts draws `supports` refused and draws whose device
    text was left out; `refused` counts draws the kernel could not take,
    or too large for the texture limit at one sample. `?drawer=check`
    (1e) compares every draw both drawers take at the tolerance table's
    values and counts the rest; `tests/player/check-floors.json` holds each
    case's compared draws, which may only go up, and a case that draws
    into bitmaps must be in `CHECK_CASES`, checked by every run of the
    player's cases.

16. **Threads: one instance of the same binary on each** (decided
    2026-12-10, slice 5e). Rather than a threaded shared-memory build (a
    second native binary, node and isolated pages alone) or threads in node
    alone: it works wherever there are workers and shared memory, the copies
    it costs are measured small (section 4, "Threads"), and a page without
    cross-origin isolation draws alone, the same pixels. Textures are shared
    once per change, keyed as the GPU keys its uploads.

Nothing is open now; a question a slice raises is added here with its
date.
