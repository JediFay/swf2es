# A CPU rasterizer for display objects

The CPU drawer supports automatic selection for bitmap draws, parallel
rasterization, stage capture in Node, and drawing triangle meshes and
projected display objects. See the [Node guide](guide.md#run-a-swf-headless-in-node)
for examples. The implementation plan and measurements below record how
the rasterizer was built.

## Why

`BitmapData.draw` of a display object goes through the host's renderer
(`packages/player/src/bitmap/draw.ts`, `drawObject`), which can use WebGL or the CPU in a browser. On the WebGL path,
`RenderView.drawInto` leaves the result in the store's texture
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

The CPU `Drawer` draws display objects into BitmapData and captures
stage frames in node using wasm SIMD.

- To the pixel with the GPU path, which is the one oracle (section 7,
  decision 1). Filtered draws are the exception: they run on the native
  `applyFilter` kernels, and differ from the GPU's within a stated
  tolerance (section 5).
- Available without a GPU or a canvas in node and Deno. A WebGL host
  can use the CPU for draws whose pixels the script reads back. Browser
  and desktop stages use WebGL.

The kernel draws solid fills and lines, per-vertex colour, colour
transforms, the normal blend, and the 1, 2 and 4 sample grids. It also
draws gradients and bitmap fills, masks and scroll rectangles, blend
layers, filters and advanced text.

Phase 6 adds [stage capture in node](guide.md#save-a-stage-frame-in-node),
`drawTriangles` meshes (`MESH`) and projected objects (`PLANE`).
A CPU stage for desktop or browser
hosts without usable WebGL remains separate work. The kernel can
share the bands of either a stage or a BitmapData draw among threads
(section 4, "Threads").

Never, or only when asked for:

- Stage3D and video
  textures (`Textures.addSource`, a host image no CPU code can read).
- Pixel Bender fills, filters and blends (`SHADED`, `KERNEL`, the
  `SHADER` filter): the CPU interpreter in `bitmap/pixel-bender.ts` could
  run them, slowly, but it is the player's and `render` cannot reach it.
- The stage's display-resolution textures (`DisplayBitmaps`, #1187): they
  are the WebGL view's own, drawn by `drawTexels`, and stay on the GPU
  whichever drawer drew the store.
- Discovering and drawing system fonts in node without a host. An
  optional `DeviceFontProvider` can supply both metrics and pixels.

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

The components fit together as follows.

1. The `Backend` interface in `packages/render/src/backend.ts` covers
   what `RenderView` asks of a renderer, including drawing, texture
   access and limits, outline uploads and context loss. It lives in
   the render core, which has no DOM types.
2. Unless given a backend, `new RenderView(options)` calls
   `WebGLBackend.onCanvas`, which creates the WebGL context and
   supplies a canvas if needed. A view with a CPU backend has no
   canvas. Its `canvas`, `gl` and `bindPointer` throw.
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

   In `raster.zig` the band loops walk the triangles, masks and layers.
   For a wrong texel or gradient entry, start in `raster-sampler.zig`.
   For a colour transform or composite, see `raster-blend.zig`.
   `raster-resolve.zig` reduces samples to pixels, rounding at each
   halving for a bitmap draw and once for a stage frame. The scalar
   and SIMD paths share channel and rounding helpers in `raster-math.zig`.
5. `@swf2es/player/cpu`, a subpath of its own, exports `cpuDrawer()`: a
   canvas-less `RenderView` over a `CpuBackend`. A node or Deno embedder
   sets `scripting.drawer` and `player.avm1.drawer` to it, as
   `packages/web/src/playback.ts` (about lines 127 and 133) does with the
   WebGL view. An AVM1 movie loaded through an AS3 `Loader` reads
   `scripting.drawer` at each draw, even if it was attached before the
   renderer was ready. The CPU drawer stays out of `@swf2es/player/scene`
   and the scene chunk the browser loads.

**The Drawer's methods on the CPU.** `render(player, options)` captures
the current stage without ticking. A host chooses an output scale,
transparency and optionally a quality for this image. The default grid
follows the player's quality and takes fewer samples if the side limit
requires it. The caller owns the top-down premultiplied ARGB words and
can encode them with `frame.png()`. A command the CPU cannot run or a
draw past its limits yields `null`. Omitted device text is reported on
the image, even when it was inside a filter reused from an earlier frame.

`snapshot` returns premultiplied
ARGB directly. A colour transform or an outer blend mode other than
normal takes this path on the CPU. The player composites the snapshot with
`drawBitmap` (`bitmap/composite.ts`, the "drawing" kind).

For plain source over, `drawInto` can composite the resolved bands over
a copy of the destination in the raster instance. `rasterDestination`
reserves up to 4 MiB after setup, enough for a 1024 × 1024 draw.
`rasterOver` calls the same `overRow` as `drawBitmap`, using Flash's
`s + ((d * (256 − sa)) >> 8)` per channel. All sources, even the store
itself, are taken before writing the result. The loop checks eight
pixels at a time, then four. It skips clear groups, copies opaque groups
and uses the SIMD blend from `copyPixels` for mixed groups. On a plain
composite a clear source leaves every destination byte alone, including
an alpha byte held by an opaque store. The transformed path applies the
store's alpha rule to every covered pixel, even a clear one.

Only a completed plain draw with ink asks for writable
pixels, copies the rectangle back and calls `changed()` once. This
keeps an untouched library bitmap shared and eligible for release. The limit keeps the extra buffer within
a quarter of the size an idle instance retains.

An overhanging or fractional placement needs the snapshot compositor
for clipping. A draw past the limit, a failed reservation, a threaded
drawer or a destination newer on the GPU takes the snapshot path too.
So does a checked automatic draw, which compares the separate source to WebGL before
composition. `drawObject` calls `drawn` whichever way the draw went, so
`DisplayBitmaps` can follow CPU draws as it follows GPU ones.

When `CpuDrawer.drawInto` needs a snapshot, for example to collect
bands from workers, the drawer can reuse its storage. The same size
limit bounds that buffer at 4 MiB. Only one draw can use it at a time,
through the end of composition. The drawer drops it with the idle
kernel or on destruction. A caller of `snapshot` or `render` still
owns the returned pixels.

In node the CPU backend owns the registries. `Geometries` keeps the
arrays until the geometry expires, and the backend takes a texture's
pending pixels just as the GPU would upload them.

**When a WebGL view uses it.** WebGL views and the web element default to
`drawer: "auto"`. The stage stays on WebGL. A host can force WebGL
with `new RenderView({ width, height, drawer: "gpu" })` or the web
element's `configure({ drawer: "gpu" })`. This skips loading the CPU
drawer. With `"auto"`, the view keeps pixel sources
from the first upload and imports the companion in a separate chunk.
`drawerReady` resolves to true on installation. Draws before then, on
failure or through context loss follow the usual WebGL path. Hosts
without a stage can use `cpuDrawer()` directly.

One view shares its registries between the two backends. Before walking
a snapshot, the automatic drawer can reuse the pixels of a small vector
clip (`scene/snapshot-cache.ts`). A common case is a skill icon drawn into
a new bitmap with a tint. The view saves the untinted source after a CPU
draw of at least 1 ms or a successful WebGL selection. It skips CPU
refusals and checked draws. A hit returns a copy and leaves the timing
history alone. The caller still applies the current tint and blend.
A draw in another blend mode comes here only where WebGL does not keep it
([below](#draws-in-a-blend-mode)). A tinted draw in the normal blend mode goes through `drawTinted`, which
chooses as `drawInto` does: on WebGL it tints in the over pass and leaves
the result in the store's texture, with nothing read back and nothing
saved; on the CPU it tints as it composites, and saves and reuses the
untinted source as the snapshot did, where the destination's pixels are
on the CPU.

A plain draw on the CPU is rasterized straight into the store, which leaves
nothing to save. One that repeats the draw before it exactly (the same
object, matrix, size and samples) is drawn alone instead, where the cache
would keep it, and saved; the next is composited from it, as a game
stamping one tile into its bitmaps thousands of times a frame needs. A
draw that fits the store whole at a whole place is composited with the
rasterizer's source-over arithmetic directly, as `drawBitmap`'s placing and
sampling would cost about as much as drawing the tile again. A plain draw
into a store whose texture is current is left to the drawer's choice, as
composited on the CPU the whole store would be uploaded again.

Each view keeps up to eight sources of at most 4,096 pixels each, at most
128 KiB of pixel data. The key uses an object serial, the draw matrix,
dimensions, sample count and quality. The view checks change stamps down
to the leaves because a stage render can clear dirty flags between casts.
It limits the walk to 128 objects, filters, layers, fills and strokes in
total. Script masks, mutable images, visible text and other inputs that
can change independently of the tree rule out reuse. A script's drawing
in solid and gradient paints is kept: each Graphics change marks its
owner, and the slot also keeps the sum of the drawings' versions, which
count every change, so a drawing changed without the mark misses too. Restoring the context
or destroying the view drops the entries.

On a miss the choice comes after the walk and plan. A snapshot already needs its pixels on the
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
- **What draws take** then chooses for an object that may use the CPU, by
  the size of a draw ([below](#which-side-is-cheaper)). Snapshots and draws
  into stores each keep their own times, and new objects' snapshots go by
  those of their kind ([below](#new-objects)).
- After **3 R** in a row the key can use the CPU within its budget.
  **4 U** in a row send it back to WebGL. A fallback or an over-budget
  draw starts a new GPU streak. A second fallback before the CPU has drawn
  the object, as for art past the kernel's 48 MiB of input, leaves it on
  WebGL for 96 draws: each attempt takes the arrays of all that is drawn. A key can take a destination newer on
  WebGL only once trained.
- For a new key, remember the last 16 GPU writes and unread uploads in
  a ring. Each GPU write starts at zero and earns a budget on R. The
  key starts on the CPU if at least **12 of 16** earned enough for
  this draw and the destination is current on the CPU. An unread
  upload also occupies a slot at zero. This ages out old reads even
  where every draw has a fresh key and no key ever reaches 4 U.

**Budget.** A GPU read taking `ms` at `StoreCopy.read` earns
`max(64 Ki, (ms − 0.4) × 384 Ki)` samples, capped at **6 Mi**, or
with threads more once WebGL has proved slow ([below](#threads)). Use
the smallest budget of the streak or of the qualifying reads for a
fresh key. This discounts a slow first shader compile. Count the area
at the samples actually taken after fitting the texture limit, and past
64 Ki samples **2,048 more for each entry** of the planned scene list, 5 us:
the least an entry took in a tile of a scene of 2,670, most of them outside
it, where the tiles they filled took four times that. Snapshots
that already need the CPU pixels use the ceiling directly. The
forced GPU path takes no timings.

On a Ryzen 9 9950X3D under Chrome for Testing 159.0.8154.6,
`bench.ts --readback 500` took 5.33 million samples and the script
tick took 20.44 ms with SwiftShader, 6.63 in auto. With a Radeon RX
7900 XTX it took 2.31 ms on WebGL and 2.15 in auto. The latter stayed
on WebGL throughout. At 7.31 million samples the CPU tick passed
8 ms and the choice left the draw on WebGL under both. The ceiling
bounds samples per draw. More triangles, or more draws in a frame,
can cost more. The [benchmarks](benchmarks.md#bitmap-draws-followed-by-a-read)
give the size and readback sweeps, the node run and the mixed workloads.

### Which side is cheaper

For each object, `scene/draw-costs.ts` keeps what its draws take on the CPU
and on WebGL, in ms: a snapshot's with its synchronous readback, a plain
draw's submission with the read of that version, through conversion to ARGB.
Draws of about one size share a time: within a factor of about 1.4 in
samples and in the store's pixels, and a power of two in the scene list's
entries. An object has up to 32 sizes. Past that a draw goes by the size most
like its own, unless one has not been drawn for 1,024 of the object's draws,
whose place it takes: what is known of a size in use is never dropped. A time
is the mean of 16 draws, as the first readback of a frame waits for all the
GPU has queued and the rest for nothing, and a second draw faster than the
first replaces it, as the first may link shaders or build geometry.

- **The cheaper side has the draws.** The other takes over where it takes
  less than 80% of that. The CPU keeps draws of
  under 2 ms, but for those whose reads were too fast for the budget above.
- **The other is tried again within a budget of time:** once its side has
  taken 4, 16, 64 and then each time 256 times the ms that the last try lost.
  Losing tries come to a small part of the time spent, 1 in 256 in the long
  run, and a side grown cheaper is found out after as much. WebGL has two
  draws a try, as the first may wait for the queue, and so has the CPU's
  first try if it took under 30 ms.
- **A side that loses the draws has lost a try,** and waits as after one.
  What it lost before counts on until it has kept the draws for as long as it
  had waited for them. Where its side's time doubles, the object has changed
  and the other's waits start anew.
- **One long wait is soon forgotten.** A loss counts for no more than four
  times what the other side takes, or than the loss before, and a side is
  expected to take what its fastest draw since its last try did. So a shader linked or a
  scene loading holds WebGL off for some 16 draws of the CPU's, while a side
  that is slow each time has all of its loss counted within a few tries.
- **A side never tried** is guessed at from the nearest size the object was
  drawn at: as much for WebGL, and for the CPU its share by samples, both with
  1 ms for each 384 Ki samples more. A picture saved in tiles, the last of
  each row and column cut short, so has a single tile say which side they
  all go to, and a sliver among them may still go to the other. With no size
  to go by, WebGL is tried after 100 ms of the object's snapshots, whatever
  their sizes, and the CPU at once for a
  plain draw within the budget above, else only after 256 times
  what it is expected to lose, and never where the parts count for more than
  the samples: they are a floor of what the CPU takes.

**New objects.** A script may draw a new object into each store. The first
plain draws of all objects share such costs, of the same sizes and told apart
by the scene list's entries too, and an object's first draw goes by them. Before they were kept,
reads slow enough gave all such draws to the CPU, and nothing learned what it
took: 250 ms a draw against 12 on WebGL, for good. Reads too fast for
the budget above still leave new objects on WebGL, whatever the CPU would take.

`tests/unit/player/scene/draw-costs.test.ts` simulates pictures in tiles, 1 to
40 sizes of one object in turn, at random and as it is zoomed, slow first
draws, a long wait at any draw, sides that grow two to twenty times slower or
faster, and a queue the first readback of a frame waits for, of one object and
of new ones. Each script of 4,000 draws has to stay within 1.4 times what the cheaper
side of each draw would take and 200 times its longest draw, or 10 ms. Over
18,400 random scripts the second term came to 180 in one and to 100 at most in the
rest. All scripts of a sort took 1.01 to 1.10 times the best. By trials of equal draws in a
row and verdicts that held for a count of draws, as the choice was once made,
they took 1.06 to 9.6 times it, some of them for good.

What this gets wrong: a WebGL slow for its first eight draws or more, by 800 ms each, is
taken for one that is always so and waits up to 256 times that. And a draw
past the CPU's ceiling has the object's next two wait for reads again.

A missing read returns the object to ordinary readback training and keeps
the times. Unread CPU uploads still count toward the four-upload switch. A
refused CPU snapshot clears the object's times. The parts of a plain draw are
not told apart.
A new draw key can also start on the CPU for a stamp of at most 4,096
supersampled pixels into at least one megapixel (1,048,576 pixels) of
recently edited CPU data. This only applies when WebGL needs a pixel upload.
A draw that samples GPU-only, released, or large non-solid sources stays
on the ordinary policy. An up-to-date destination texture can take the
draw immediately. If
the stage displays a CPU result, it uploads the final pixels then. A key that
returned to WebGL after unread uploads still needs readbacks to switch again.
Checked runs use the existing eligibility rules because drawing their extra
reference would distort the CPU timing.

#### New objects

A snapshot is what `BitmapData.draw` takes for a blend mode other than
normal where a script reads the pixels ([below](#draws-in-a-blend-mode)),
and for the few draws `drawInto` and `drawTinted` refuse. A script
may draw a new object each time, as a parent made anew around the same art,
of which nothing is known. So the same times are kept for each **kind** of
snapshot as well: those within the same power of two of samples and the same
power of two of entries in the planned scene list. A new object goes by its
kind's. One drawn on the CPU before goes by its own, its kind's telling what
WebGL may take until it has been there. From then on, or where the CPU takes
under 2 ms, its CPU draws count for itself alone; WebGL's count for the kind
too.

A try by kind can wait over 100 ms for a busy GPU, so the CPU's draws lead
up to one only where its snapshots, all of them summed, take 30 ms or more in
the frame so far or in the one before, and to the first only in such frames in
a row. A WebGL that has them is held against the CPU in any frame.
Snapshots past 6 Mi samples are `LargeDraws`' ([below](#threads)).

What this gets wrong:

- The first 100 ms of each kind are still the CPU's, so a script that draws
  one heavy object of each size once never gains.
- New objects that take the CPU under 30 ms a frame in all stay there,
  though WebGL might take 2 ms for a draw's 16.
- Above that a try against a GPU far behind waits for its queue, in one or
  two frames, less and less often down to 1 in 256 of the time.
- A kind says nothing of paints or of how much its parts overlap. Where
  light and heavy new objects of one kind take turns, all go to the side
  that is cheaper in the mean.
- Where new objects of a kind on WebGL grow light, or a kept object does
  with as many entries as before, they wait for its readbacks till the
  CPU's next try, up to 256 times the ms that the last one lost. That is the
  price of not pausing for such a draw every few seconds.
- An object that changes size or parts steadily starts a kind anew at each
  power of two.
- Refused draws count for nothing, so a new object the CPU can never draw
  still costs the attempt each time, unless its kind is on WebGL.

What a script takes a frame, in ms, before kinds had times and after (measured with
trials of three draws):
SWFs written by `bench.ts --blended-draws` and played by `--swf` with
`--pipelined`, at 24 frames a second on requestAnimationFrame, nothing but
the draws' own readbacks waiting for the GPU, on an i9-13900H. Two runs of
each in turn, 40 to 240 frames, the first ones among them: the slower
run's median, and in brackets the slowest frame of both. A heavy object is
40 gradient ellipses at 580 by 600.

| new objects a frame | RTX 4060, before | after | SwiftShader, before | after |
|---|---|---|---|---|
| one heavy | 591 (621) | 24 (622) | 592 (639) | 244 (631) |
| one of 8 gradient ellipses | 120 (146) | 18 (166) | 121 (148) | 69 and 121 (159) |
| four of 1 gradient ellipse | 62 (92) | 22 (86) | 63 (93) | 63 (135) |
| one of 1 gradient ellipse | 22 (35) | 23 (35) | 21 (37) | 23 (38) |
| the same, the GPU busy | 25 (33) | 25 (33) | 22 (37) | 20 (38) |
| one of 1 ellipse in one colour, the GPU busy | 8 (14) | 8 (21) | 6 (23) | 6 (17) |
| one heavy and 20 icons, the GPU busy | 597 (618) | 99 (620) | | |
| 40 of 1 ellipse in one colour, the GPU far behind | 130 (189) | 130 (386) | 156 (185) | 161 (253) |

Busy is 1,200 gradient ellipses the stage's size behind, and far behind
4,000; 10 for SwiftShader. The slowest frames are the CPU's three draws
where the object is heavy, and in the last row a trial, one or two frames
of it at first, and again after 96, 192 and so on frames. One draw a frame
that takes the CPU 16 to 23 ms stays there as before. SwiftShader won with
8 ellipses in one run and lost the trial in the other.

Over 3,400 frames of one heavy object each, unpaced, the CPU drew the first
three and then one, a pause of 650 ms after 3,074 frames, over two minutes
at 24 a second. An object kept for 700 frames had 21 such pauses before and
now has the first three.

#### Draws in a blend mode

WebGL composites a draw in a blend mode other than normal in the store's
texture (`drawBlended`), which waits for nothing as long as nobody needs the
pixels on the CPU. Where a script reads them, or does something to them that
the CPU does, as a trail faded by `colorTransform` before it is drawn on
again, a snapshot may be better: the trials above choose who draws it. So the
choice is first by whether draws are read (`scene/blended-draws.ts`).

- An object's draws are left on WebGL until all of them so far were read, be
  it one, or three were and three quarters of the last 8 to 16; then they are
  snapshots until four have been shown unread, and three quarters as well.
- Where only some are read, it goes by the time. One read waits for all the
  GPU has queued, 15 ms behind a busy stage, where an icon of 48 by 48 left
  there saves 0.04. So once a draw's reads have waited longer than its unread
  draws saved, a nanosecond a sample and three a pixel of the bitmap, it is a
  snapshot until its unread draws would have saved the wait. A bitmap of
  large draws read now and then stays on WebGL; 20 icons of which one is
  read each frame do not.
- An object of nothing known starts as the others new of its blend mode and
  samples (to a power of two) did, and the first of those as read where it
  takes up to 65,536 samples, 64 by 64 pixels at 4 a side: that costs a few
  icons' snapshots in the first frames, and saves a stall if they are read.
- A read counts for every draw into the store since it was last read or
  shown. Twenty icons drawn into a layer that is read once a frame are
  twenty draws read: the CPU draws them all in less than the readback takes.
- A read is a script's, or an operation's that only the CPU does. A fill, a
  copy of whole pixels and a scroll are none (`movedPixels`), as the GPU does
  them where it holds the pixels, so a bitmap cleared each frame is not
  read by it. Nor is what the CPU reads to make a draw it was given
  (`drawnByChoice`), a readback of the draws below included.
- A plain draw over blended ones that WebGL holds goes there as well: the CPU
  would read them back.
- A snapshot's result shown is unread only once the next frame's scripts
  have run, as a trail's read comes then.
- A read draw whose snapshot WebGL would draw is composited there too, in
  place of reading the snapshot back: that saves the CPU's compositing, some
  5 ms at 512 by 650. Only a draw of over 4096 pixels, as a smaller snapshot
  is cheap to composite and may be kept, into a store of at most twice as
  many, as all of the store is read back. Its read is timed for the choice,
  less what the CPU would have taken to composite (`snapshotComposited`),
  so that it may give the draws back.
- A small object stamped many times a frame into one bitmap is composited on
  the CPU from pixels kept (`scene/stamps.ts`), whatever its reads: WebGL
  takes some 45 us for each stamp, the CPU 8 for one of 20 by 20 pixels. What
  it composites is uploaded, all of the bitmap, so it takes 16 exact repeats
  and one more for each 20,000 pixels of the bitmap, 40 at 800 by 600: in
  the frame before of that bitmap or object, or so far in this one. Reading
  WebGL's pixels back for them each frame takes six times as many, but one
  read back in 60 frames, or one of a bitmap just filled whole, does not.
  Where over 12 draws and a sixteenth find nothing kept, or WebGL draws
  between them, they are WebGL's for 60 frames. Tinted, or in a mode other than
  add, multiply and screen, only stamps of up to 1,024 pixels go this way.
- Where WebGL runs on the CPU (`WebGLBackend.software`: SwiftShader,
  llvmpipe, softpipe, WARP) every one is a snapshot: 20 icons of 48 by 48
  shown took 15 ms a frame composited by SwiftShader, 5 by the rasterizer.

Medians of a frame in ms from `bench.ts --blended-draws --drawer auto`, three
runs in turn of 60 frames on an RTX 4060, while every one was a snapshot and
now. A disc is an ellipse of up to 580 by 600 pixels filled with a gradient:

| Drawn each frame | Options | Snapshots | Now |
| --- | --- | --- | --- |
| 20 icons, each shown | `0 --icons 20 --shown` | 4.8 | 4.0 |
| 20 icons in one bitmap, shown | `0 --icons 20 --shown --layer` | 5.3 | 2.9 |
| 4 discs, each shown | `4 --parts 1 --shown` | 16.1 | 2.3 |
| 4 discs multiplied, each shown | `4 --parts 1 --shown --in multiply` | 21.5 | 2.6 |
| 4 discs erased from one bitmap | `4 --parts 1 --shown --layer --in erase` | 9.9 | 0.9 |
| 20 icons, each read | `0 --icons 20` | 2.8 | 2.8 |
| 4 discs, each read | `4 --parts 1` | 9.4 | 9.8 |
| 8 ellipses over one bitmap, read | `1 --parts 8` | 8.5 | 3.4 |
| 20 icons on a fading trail | `0 --icons 20 --shown --layer --trail` | 4.8 | 4.6 |

What it gets wrong:

- The first read of a kind of over 65,536 samples, and of an object that was
  only shown before, waits for the GPU, whatever the CPU would have taken:
  once over 100 ms, where a heavy stage was still being drawn.
- Nothing times an unread draw, so on a slow GPU that does not say it is
  software the draws of small objects may take it longer than they would the
  CPU, as plain ones may.
- A stamp's place counts to the last bit, so one object stamped at 10.3 and
  20.3 is two draws with nothing to keep, as it always was, and is WebGL's.
- As for plain draws, a bitmap drawn each frame and dropped without `dispose`
  keeps its texture until the engine collects it: a test that dropped one of
  400 by 300 each frame came to about 1,200 textures. And a context lost
  takes the draws no script had read with it.

Run the hardware checks in a built checkout using the pinned Chrome:

```sh
SWF2ES_CPU_THROTTLE=4 node tests/player/auto-performance.ts
node tests/player/auto-performance.ts --software
SWF2ES_CPU_THROTTLE=4 node tests/player/auto-performance.ts --movie "$movie" --enter 80 --gpu-only > gpu.json
SWF2ES_CPU_THROTTLE=4 node tests/player/auto-performance.ts --movie "$movie" --enter 80 --reference gpu.json --max-ms 1000
```

The first test times a 512-pixel-wide, 500-edge additive draw on hardware.
Its target is within 15% of forced WebGL. The second checks a plain readback
on SwiftShader at native CPU speed, with a target of at least 25% less frame
time. Both take the median across three alternated pairs of processes.
These are local performance checks, outside CI. For a movie, supply an input
and time limit appropriate to that movie. The runner reports initial load
through player start, p95 and longest frame, six PNG hashes, and the change
in JS heap and backing storage across the replay. Capture encoding is outside
frame timing. The memory deltas include the harness and garbage collection.
A slower physical CPU and different drivers can give different results.

**Coherence.** A CPU draw with ink changes the store's CPU pixels
and increments `version`. The next display of that version needs an
upload. A GPU draw goes through `Paints.drawn` and `StoreCopy`.
A CPU draw may have to read a newer GPU copy of its source or
destination. Only a readback of an outstanding GPU draw at its
recorded version earns an R. A fill, copy or scroll on the GPU
changes the version, so reading that result cannot train the choice
for the earlier draw.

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
  in `raster-sampler.zig`, selected by `RASTER_RADIAL`, the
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
channels over 12,000 random scenes). The resolve matches `drawSampled`.
`FilterRunner.halve` reads each 2×2 block explicitly and rounds its
mean half up. At n = 4 both passes round. This matches the kernel
exactly. An earlier version sampled the shared corner with a linear
sampler. Depending on the pooled texture, SwiftShader rounded about
a third of ties down and an RTX 4060 about two thirds. That left
about 2% of resolved channels one level off.

**Bands.** A draw bins triangles into the bands their y-range
touches, once and in draw order. Each depth has its own sample
buffer. On the caller alone its target size is 262,144 samples
(1 MiB), on threads or a retry 65,536 (256 KiB). Masks add one
byte per sample. A band has whole pixel rows and whole blocks of the
coarsest layer, so a single row of blocks can exceed that target.

The edge walk writes both ends of each span without first clearing
the band's scratch rows. A row in the polygon's range has vertices
on both sides when vertices on the row count with those above it.
A closed polygon crosses between those sets in both directions, even
after clipping. Each crossing writes the left or right end according
to its direction. The Zig tests mark both ends before each walk and
check that every row in range got both writes.

Each edge gives the first sample at or past its crossing on a row.
Let `f` be the number of subpixel units per sample, `p` the endpoint
with the lower y coordinate, `(dx, dy)` the step to the other endpoint
and `y` the first row in the band that the edge crosses. Write

```
num = floor((p.x * dy + dx * (y * f - p.y) + dy * f - 1) / f)
column(i) = floor((num + i * dx) / dy)
```

Adding `dy * f - 1` turns the original ceiling into a floor. A signed
shift removes the factor `f` from both the numerator and denominator
because each subsequent row adds a multiple of `f`. This still gives
the same floor when the crossing is negative.

For up to 2,048 rows with both endpoint x magnitudes below 2²³
and `dy` below 2²⁴, the kernel walks in fixed point with 38 fractional
bits. It starts at `(num + 0.5) / dy` and advances by `dx / dy`.
The half unit puts every row at least half a numerator unit from
either rounding boundary. The following errors fit inside that margin.

- The first crossing lies between the endpoints and `f` is at least 16.
  Both `|num + 0.5|` and `i * |dx|` are below 2⁴⁴, the latter because
  `i * f < dy`. The inputs are exact in f64. Rounding the reciprocal
  and each product costs less than `3 × 2⁻⁵³ × 2⁴⁵ < 1/64` numerator
  units in total.
- Truncating both fixed-point values costs less than
  `(1 + i) * dy / 2³⁸ ≤ 1/8` numerator units. The integer additions are
  exact. Positions before a step have magnitude below 2⁵⁸, the step
  below 2⁶², so even the unused last addition fits in i64.

Each shift therefore gives the exact column. Outside these bounds
the walker carries the quotient and remainder of the step instead.

After `rasterDraw` sets up a snapshot, `rasterBand` draws a band
without allocating. The caller copies out the resolved pixels before
drawing the next band. This leaves room for a 4096 × 4096 texture
even when drawing it at full size in a 128 MiB instance. A direct
`drawInto` can hold up to 4 MiB of destination as well (section 2).
A draw's textures must fit together with its geometry and bands.
One texture past some 30 million texels, such as 8192 × 4096, can
exceed that limit. A texture of one colour takes only one texel.

**Shading.** A triangle with three equal colours and no texture
can often use a single transformed and premultiplied value for a span.
Near rounding ties the kernel evaluates the colour plane per sample.
When interpolation cannot change any rounded channel, an opaque
unmasked fill writes the spans directly. Each row still uses its
clipped ends and the layer's horizontal offset. Masked fills check
the stencil before writing each stretch.

Opaque spans of at least four samples end with one four-sample store.
It can overlap the previous store because both write the same colour.
For a translucent triangle the renderer remembers the last destination
and blend that were clear of a rounding tie. The error bound applies
to the whole triangle, so the pair is still valid on the next row.
Long spans check groups of 16 matching destinations before resuming
one sample at a time at the first differing group. Samples near a tie
still use their own coordinates and never supply a saved blend.

For varying colours and textures the kernel interpolates along the span.
With a texture the straight colour is `t.rgb / t.a * vColor.rgb` and
`t.a * vColor.a`, a clear texel staying clear; then
`clamp(straight * mul + add, 0, 1)`, premultiplied, written as
`round(c · 255)`, all in f32 as the shader works. Textures read nearest
or bilinear under clamp, repeat or mirror, as SwiftShader's sampler reads
an RGBA8 texture through `textureLod` (slice 2a measured; `Sampler` in
`raster-sampler.zig` is translated from its `SamplerCore.cpp`):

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
  refused. At the smaller band size each depth takes up to 256 KiB
  of samples and 64 KiB of mask counts in the usual case, so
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
  GL backend blends (normal, layer, add, screen and some multiplies),
  the kernel takes the byte below as `byte * 257 / 65535` and uses
  `s * d + d * (1 - sa)` for multiply's colour. An alpha mask reads
  the layer below. As in `maskedCompositeFragment`, at mask alpha 255
  it keeps the byte below, and otherwise it takes `(d * m) >> 8`.
  A composite is kept to the masks below it.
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
kernels. These include `blur.zig` for blur, glow, drop
shadow, bevel and the gradient filters (`BitmapKernel.blur` and `layer`),
`convolve.zig` for the convolution, `pixels.zig`'s matrix copy for the
colour matrix, and `displace.zig` for the displacement map
(`BitmapKernel.displace`), which slice 4b moved there from the player's
JS, which `render` cannot import, to the bit. The output is then sampled a
texel a pixel by the band pass (`HELD` or `LAYER_POP`), so its
resolve gives it back exactly.

A held texture starts at its layer's corner. At one sample per pixel,
`fillLayer` swaps red and blue in groups of four texels to form ARGB
words. At two or four samples per side, it expands each texel once
across a row and copies that row within the block. The first row in a
band always reads the texture, even when it begins partway through a
block. A clipped first or last column can cover only part of a block.

During a single `compositeLayer` call the blend mode and colour
transform are fixed. When both input pixels repeat, the previous
rounded result is exact for the pair. Both words are compared in
full, including alpha. Mask tests still decide which samples to write.
The pair and its result live only for that call.

Flash filters a draw's layers at whole pixels. Before D1 the GPU
ran `FilterPlan` at n units a pixel and averaged the results.
`filters-draw-quality` measured differences from adl up to 128 a
channel at MEDIUM and HIGH. Since #1318 both paths filter the
resolved layer at the bitmap's pixel size. That also saves filtering
n² samples per pixel on the CPU. The stage captures in `filters`,
`bevel-draw` and `gradient-draw` exercise a different path.

The CPU backend translates the frame's filter records (`render/src/filters.ts`:
colours in 255ths, values with the target's units) into the kernels'
parameters (`LayerFilter`, `ConvolutionFilter`, a matrix), taking the
player's clamps on the blur, strength and number of passes. Display layers
alternate horizontal and vertical passes. They keep floating-point matrix
coefficients and interpolate the offset samples before truncation.
`BitmapData.applyFilter` groups its passes by axis, usually uses fixed-point
matrices and quantizes the interpolation weights. The translation test
checks both sets of pixels on the same random inputs. It uses JS references
for those differences and compares the shared convolution and displacement
paths directly inside the object's box.

In `render/src/cpu/`, `backend.ts` walks the commands, `filters.ts`
runs the chain and `layer-outputs.ts` owns the buffers. The kernel
can drop its texture copies after each pass. The draw keeps the
intermediate pixels until it ends, even if a later pass fails. A
chain that returns its input gives that buffer to the output unless
a smaller copy lets the backend reuse the scratch buffer.

`LayerOutputs` retains filtered pixels and projected bitmaps across
frames by `Keeps` id, removing expired ids before reusing any.
A `COMPOSITE` can place those pixels beside new filter outputs. Each
output has its own texture id, separate from the registry's ids. The
backend forgets them on failure or release, invalidating the handles
so the view redraws them. The GPU's companion owns none of these
handles. A `SHADER` filter sends a bitmap draw to the GPU and is
unsupported in node.

Reuse can affect visible pixels. In AIR and Flash Player 32, moving
the external mask of a child inside a filtered sprite left its clip
where it was on screen. Changing the sprite's contents made the clip
move. A fresh draw can already show the new clip. Check such changes
on the running stage as well as against individual captures.

The CPU stage runs filters at the image's output pixels. Blur axes
of one stage pixel or less stay disabled at any scale. The gradient
region scales with the stage, and the convolution and colour matrix
boxes include the texels whose centres lie inside them. A blur wider
than the kernel accepts after scaling refuses the frame.

As built in 4c (`render/src/cpu/filters.ts`, `runChain`): the backend
draws the layer, halves it to the bitmap's pixels and reads it back, runs
each record on it in turn, each output's rectangle
the layer's grown by the record's padding as `planFilters` grew it, and
hands the result back to the kernel as a texture its layer push holds
(`layer(rect, view, stage, held, block)`: a texel a block of `coarse`
samples, under the layer's own fills, composited by the pop as any
layer). The chain runs only where the target's scale, pixel and filter
pixel are equal and its resolution 1, which every BitmapData draw is;
elsewhere the draw is refused. A record's offset is the f32 the planner
stored. The CPU takes a value very close to a whole pixel as whole.
At a 256th's boundary (for example 4.5 at -120°), the record's f32
can fall one 256th away from the original f64 value. Both drawers
take the record. The unit test uses angles where its reference, working
from the original values, samples the same 256ths. The
colour matrix maps the box its record gives (below), clear pixels too, to
the offsets' colour, and leaves the rest clear; the convolution reads a
sub-bitmap of the box and its reach; the displacement's colour mode fills
the ring outside the map.

The box a filter reads is the object's bitmap grown by preceding
filters. A Shape can add a pixel to the right or bottom in a draw
as well as on stage. This applies to a container too where the Shape
reaches that edge. `planFilters` starts with these edges and records
the four insets from the padded layer to the box before each filter.
A colour matrix maps the clear pixels inside this box as well as the
ink. Outside it the output stays clear. Applying an alpha offset to
the entire layer used to give a following blur, shadow or glow a
solid slab outside the object, up to 255 levels from Flash.

`growthOf` uses each side's growth for a blur, glow, bevel or
gradient, capped by its padding. Inner filters and a colour matrix
add nothing. A convolution grows the box by the taps' reach on each
axis, a displacement by its padding on all four sides. The planner
records the corresponding boxes for the CPU and GPU.
`filter-chain-edges` checks, among others, a convolution after a
shadow and a colour matrix after a convolution.

**Text.** The CPU reads the same advanced glyphs, grid fit, thickness,
sharpness and cutoff tables as `glyphsVertex`. It copies each outline
used in a draw once, with its quads' segment starts adjusted in the copy,
so worker bands need no other input. At a sample it interpolates the
position and finds the signed distance to the outline at the centre of
that Flash pixel, as `glyphsFragment` does. Multiplying the inverse matrix
by a single reciprocal matters. Dividing each of its entries separately
can pick the other edge at a corner and change the stretch there. Device
text uses the browser's canvas by default. In node a host can pass
`deviceFonts` to `playInNode` or to the VM at startup. The provider
supplies the same metrics to fields and TextLines and the same ink
to bitmap and stage draws. Its glyphs and runs use the existing
texture path, including when threads draw the bands. Without the
provider the drawer reports missing ink and draws the rest.

Sharing a drawer between 768 consecutive movies with fresh canvas
providers held the glyph page at 1 MiB, down from 16 MiB. All 768
captures matched a fresh drawer. Two had differed when old cells
forced a field to fall back to a whole run. In a separate test of
3,600 standalone snapshots with distinct labels, the run cache
peaked at 513 entries with either one provider or a new one per
snapshot, for both glyphs and shaped runs. Before the sweep counted
these draws the registry retained 3,600 geometries or textures.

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
- In `packages/native/src/render/`, `texture-copies.ts` tracks texture
  versions and packs the surviving copies before a draw. A dropped
  texture or a failed load can leave a gap even if the next draw names
  no textures. `RasterKernel` reserves the space in wasm and resets
  `GeometryCopies` when the end of the texture region moves.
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

  On a retry without the cache, repeated immutable blocks can still
  share one copy in the input. This keeps the worker's input
  self-contained. In the two-fill test in `native-raster-threads.test.ts`
  the input fell from 49,548 bytes to 24,948 on retry, preserving both
  transforms. The next draw supplies its own geometry again.

  `raster-bench.ts --before DIR geometry` moves 16,384 quads
  (1,152 KiB) over a 32 × 32 bitmap. Alternating builds gave
  458.5 → 428.5 µs a draw in seven runs, 465 → 451.5 over nine.
  At 4,096, 1,024 and 256 quads (288, 72 and 18 KiB) the gains
  were 0.1 to 2.4 µs. At 18 KiB the saving was already only 0.1 to
  0.2 µs. Draws with no textures also skip preparing and clearing
  their lists. The 16 × 16 controls stayed within 0.1 µs. The same
  pixels in every run. The render binary grew 125 bytes, 118
  gzipped and 136 with Brotli.
- **Repeated large draws.** A character can move by whole pixels while
  its drawing stays the same. The caller can keep one resolved source
  before composition, then copy it out or composite it over the current
  destination. A hit skips band setup, rasterization and worker posts.
  The source and a copy of the input together take at most 4 MiB of
  JS storage per kernel, released with the instance.

  Look for repeats at 64 KiB of input and 1,048,576 samples or more.
  Count geometry even when it stays in the instance. Sample a few
  words to decide whether to save a result, waiting longer when a
  previous save went unused. Reuse requires an exact match of the
  commands, target, geometry and textures after the caller has fetched
  and packed them. This includes the instance's retained copies, even
  idle ones. Ignore only the allocator's gap between them and the
  input. A failed draw never supplies pixels to another.

  `bench.ts --avatar 24 --filtered 4 --node --digest` moves the drawing
  by whole pixels. Add `--pose-frames 8` for a quarter-pixel change
  every eight frames, `--pose-frames 1` for one on each frame, or
  `--changing` to change the pixels of a texture each frame. In six
  alternating pairs on a Ryzen 9 9950X3D, Node 24, 42 measured frames,
  whole-pixel moves took 30.23 → 4.05 ms a draw on the caller alone
  and 12.24 → 3.68 ms with three workers. With a pose change every
  eight frames, CPU time across the four threads fell from 49.29 to
  20.39 ms a frame. Changing the texture every frame took 16.80 →
  16.97 ms a draw with three workers. Every digest matched.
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
- **Filter scratch space.** A filtered output already owns its ARGB
  buffer. The conversion to RGBA for a texture or a snapshot uses that
  buffer in place. A displacement map can be a single colour spanning
  millions of pixels. Only the intersection of the map with the output
  is converted to ARGB. A 6 × 5 layer reading a solid 1,024 × 1,024 map
  converts at most 120 bytes, down from 4 MiB.

  The input to a filter chain is scratch space once the last filter
  returns a different buffer. Keep at most one input per backend,
  up to 1 MiB, and use a shorter view for a smaller layer. A missing
  displacement map can leave the input as the output. In that case
  transfer the whole input to the texture or copy a shorter view
  so a kept texture owns only the bytes counted against its limit.
  The backend drops this scratch buffer on idle release.

  Multiple filtered layers can cover the same pixel. To count it once,
  visit rectangles by left edge and keep the furthest right edge seen
  on each row. This takes 2 KiB of row storage at 512 × 512 plus the
  rectangle indices, replacing a 256 KiB mask on every draw. Both
  scratch arrays are reused until idle release.

  Medians in ms for `raster-bench.ts` in the same Chrome. Each pair
  compares the change alone, with the same pixel digest before and
  after. The last row measures the whole draw of six overlapping
  256 × 256 blurred squares in a 512 × 512 bitmap.

  | Case | Change | 7 alternating pairs | 9 alternating pairs |
  | --- | --- | ---: | ---: |
  | `filtered` | 512 × 512 blur, in-place conversion | 5.070 → 4.649 | 4.861 → 4.558 |
  | `filtered4` | Same at four samples a side | 24.738 → 24.388 | 24.679 → 24.340 |
  | `map` | 32 × 32 square shifted one pixel by the large map | 0.607 → 0.054 | 0.616 → 0.054 |
  | `overlap` | Count the union by row | 7.363 → 7.153 | 7.330 → 7.169 |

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
- **Nearest bitmap fills.** With white vertices, no colour transform
  and independent texture axes, a triangle can look up each source
  column once per band. Both cross terms and both slopes of w must
  be exactly zero. Even a small drift could select another texel.
  The usual 16-bit texture coordinates still wrap, mirror and clamp.
  Strips of 1,024 samples keep the column table to 2 KiB on each
  drawing thread's stack, whatever the target width. A thin diagonal
  can touch just four samples thousands of columns apart. If the table
  would have more entries than covered samples, look up only the
  columns in each span (`nearestSliver` in the benchmark).

  When consecutive spans read the same source row and the first span
  was opaque, copy their overlap. Draw any new edges from the texture.
  Translucent samples need their own background. In bytes each channel
  is `min(c, a) + round(d * (255 - a) / 255)`, where `c` and `a` come
  from the texture and `d` from the destination. The closest product
  to a rounding tie is 1/510 away, beyond the shader's float error.

  In Chrome 159 on a Ryzen 9 9950X3D, a moving 1,280 × 64 window at
  four samples a side took 9.81 → 0.75 ms opaque and 9.80 → 3.51 ms
  at half alpha. A smoothed control took 2.50 → 2.51 ms and 128 sparse
  triangles took 23.32 → 16.23 µs. These are medians of six alternating
  pairs from `node tests/player/raster-bench.ts --before DIR --runs 6
  nearest nearestAlpha nearestSliver varied`. Each pair checks the output
  digests.
- **Taller bands for draws on the caller alone.** With 256K samples
  per band, a triangle's edges and planes are set up in fewer bands.
  This saved 6% on the avatar (92 ms) and 10% on the readback scene.
  Shared draws use 64K bands to divide the work more evenly.

  Short bands need less space for the samples of nested layers. Tall
  bands need fewer references to triangles that span many rows. For
  8,000 full-height triangles on a 4,096 × 64 bitmap at four samples
  a side, the references take 2,048,000 bytes across 64 short bands
  or 512,000 bytes across 16 tall ones. Only the tall layout fits the
  3,000,000-byte limit in the regression test. On memory pressure
  the caller can try both layouts without idle copies, even if the
  first attempt was shared. With a Node worker and the normal 128 MiB
  ceiling, a 4,096 × 1,024 draw of 32,768 full-height triangles was
  refused with short bands alone. The retry produced the single-thread
  pixels and the worker took bands of the next draw.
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
3 at most. An explicit count is rounded down. A negative count or
one outside the safe integer range starts no threads.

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
  keeps a band 5 s, or half a second where the caller is a page and cannot
  sleep meanwhile, ends the sharing: the caller draws that band and every
  later draw alone. A band the caller fails ends the draw at once, refused
  as a draw alone is; a thread missing a texture the draw names claims no
  band; a host that cannot start a thread (no `Worker` in that scope, a
  policy that refuses one) leaves the kernel drawing alone.
- **Late replies and failures.** The claim word has 15 bits for the
  sequence number. At wrap, after 32,768 shared draws, the caller
  replaces the control block. An old worker still waiting to claim its
  first band can no longer claim one using a stale texture table.
  A failed post retires that worker. The caller still waits for the
  other workers' claims and draws any missing bands. A stalled pool
  stays out of retries as well. Node keeps a worker alive until it
  replies to the startup ping, then calls `unref()`. Destroying the
  drawer settles a pending `startThreads()` even if a worker never
  answers.
- **Textures shared once.** A texture a draw names is copied into shared
  memory when it is first named or changes (keyed by id, generation and
  version, as the GPU's uploads), and each thread keeps its own instance
  copy as the caller's kernel does; a texture dropped is dropped on the
  threads with the next shared draw. This includes copies evicted to
  meet the shared memory limit. Otherwise a private copy can outlive
  the entry that would tell the worker when to drop it. Alternating
  two 2,048 × 2,049 bitmaps in a worker now leaves 16,785,408 bytes of
  texture data after each draw, down from 33,570,816.
- **Changing pixels.** A 128 × 128 bitmap that changes every frame
  still copies 64 KiB into shared memory on each upload. As long as
  the id stays cached and the byte count is unchanged, it uses the
  same shared buffer. A worker can still be copying it when the
  caller closes the claims and starts the next draw. The caller
  changes the sequence number before overwriting any bytes. A worker
  checks it after copying the textures, before reserving the input.
  If the draw has changed, it discards those new copies so a later
  draw cannot find the wrong pixels under an old version. Previously
  cached textures keep their place.
- **Short-lived textures.** A filtered layer can get a new id on every
  draw. The pool saves up to four buffers from dropped or resized
  textures, at most 256 KiB altogether within the 32 MiB shared texture
  budget. Live copies have priority. A new upload can take a buffer of
  exactly its byte count after the caller advances the sequence number.
  It overwrites every byte. The worker's check above also covers reuse
  across ids. Releasing the pool drops the spare buffers too.
- **What textures cost.** A texture a shared draw names is held up to
  3 + N times with N threads: the registry's pixels, the caller's
  instance's copy, the shared copy, and one in each thread's instance; and
  a wasm memory never shrinks, so a thread's instance holds its peak till
  it is let go (`KEEP_BYTES`, as the caller's: grown past 16 MiB, an
  instance goes once draws need far less). Two limits bound it. The shared
  copies are kept to 32 MiB (`SHARED_TEXTURE_BYTES`), those the draw does
  not name let go of first, and a draw naming more than that is drawn
  alone. The upload cost counts one shared copy and one for each
  participating worker. A worker that skips a draw still gets the
  discarded texture ids so it cannot reuse stale pixels later.
  A thread's instance holds at most 32 MiB of textures more than the
  scene's, besides the draw's own memory.
- **When to upload.** A BitmapData draw or filter input allows one copied
  byte per sample. A 512 × 512 draw at one sample shares a changing 64 KiB
  bitmap and draws a changing 2 MiB one alone. At two or four samples a
  side, allow sixteen bytes per sample once the caller has used each
  pixel texture twice at its current generation, version and dimensions.
  A stage frame allows four bytes per sample, or sixteen after one use.
  The higher allowance requires room alongside textures used within
  the last four requests for a larger upload. Other shared draws
  refresh the textures they use without aging out others. The pool
  evicts idle textures first. This lets a new scene take the room.
  With five or more competing requests between uses a texture can
  still be evicted each time.
  A lazy texture, whose bytes only its owner can make again, is copied
  from the caller's instance, which has them once the draw is set up.
- **How many workers.** If the higher allowance covers the shared copy
  and only some of the workers, post the draw to that many in readiness
  order. Allow for workers still starting. Each shared texture records
  how many workers its upload covered. Other draws can use all workers.
  For a draw using several such textures, take the workers they have
  in common. A larger draw can expand this set if the allowance covers
  all copies of the new and partially shared textures. Counting just
  the missing copies would let identical small draws exceed their
  limit in steps. Fully shared textures cost nothing to use again.
- **Replacing large uploads.** Copying pixels for only a few uses can
  slow a narrow fill. Each upload to part of the pool adds three to a
  counter on that texture, up to eight. Each reuse subtracts one, down
  to zero. Before another partial upload, the caller must have used
  the new pixels at least that many times. Dropping an id or changing
  the byte size can reset this history. Repeated resizing can therefore
  still pay for short-lived copies.
- **Thresholds.** A draw under 256K samples (`SHARED_SAMPLES`; 512 by 512 at
  one sample, 128 by 128 at four a side) is drawn alone: on 3 threads one of
  64K took 5% longer shared, one of 256K half the time. The threads start
  with the first draw that large, or ahead by `startThreads()`, and draw from
  the first draw after they have answered; they live as long as the drawer,
  and end on `destroy()`. Once ready, they let node exit.
- **No shared memory, one thread.** BitmapData's draws are synchronous, so
  the caller must block for the threads' bands, which needs SharedArrayBuffer:
  a browser gives it only to a cross-origin-isolated page. Elsewhere no
  thread starts and the draw is drawn alone, the same pixels. Posting bands
  back as transferables would need the caller to yield. Both
  `BitmapData.draw` and `CpuDrawer.render` return synchronously.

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

**The automatic drawer.** A WebGL view's automatic drawer takes threads
from `RenderView.rasterThreads`, which the desktop app sets to
`webRasterThreads()`'s before its first movie where it was started with
`--raster-threads=N`. Without that switch, and in web pages, there are
none and the drawer is as described in section 2. The member is internal,
left out of the published types. The threads start with a view's first
draw large enough to share, and end as the view is destroyed.

With threads loaded the ceiling is 6 Mi samples times √(1 + N), so 12 Mi
with 3 and 17 Mi with 7. They share the bands, not the planning, which
is why it is not 1 + N. A draw past 6 Mi has to earn it
(`scene/large-draws.ts`). WebGL has them all until the fastest of its last
six, pixels read back, was slower than 192 Ki samples a millisecond, 32 ms
at 6 Mi. The threads start then, if they have not, and WebGL draws until
they have loaded. The CPU keeps the draws while the middle one of its own
last six is faster than that WebGL time. So three slow ones send them
back, whether their content is heavy or their bitmaps change too much to
share. Both are kept for the view, as an object may be new each draw.

Until a draw had to earn it, a script that drew a new object each time
went straight to the CPU past 6 Mi, where nothing had timed WebGL. An
800 × 880 snapshot of 40 gradient ellipses then took 167 ms a frame
with 3 threads against 22 with none on an RTX 4060. Chrome, script and
stage ms a frame, medians of 3 runs in turn on a quiet machine (the
slowest frame's median in brackets):

| an 800 × 880 snapshot each frame, of | RTX 4060, none | 3 threads | SwiftShader, none | 3 threads |
|---|---|---|---|---|
| 40 gradient ellipses, a new object each time | 25.2 (50) | 23.9 (51) | 258.7 (347) | 166.0 (348) |
| the same, the object kept | 24.5 (53) | 25.0 (50) | 263.0 (364) | 165.7 (350) |
| some filled with a changing 1200 × 1200 bitmap | 27.4 (63) | 26.3 (57) | 263.8 (371) | 267.2 (644) |
| some glowing | 25.9 (65) | 25.5 (61) | | |
| 8 ellipses | 21.8 (42) | 21.2 (41) | | |

The GPU kept every draw and no thread started. The changing bitmap is too
large to share, so the CPU drew three alone under SwiftShader, at 640 ms,
and WebGL had the rest.

Smaller draws start on the CPU, and a new object's go by what others of
its kind took ([above](#new-objects)).

What the higher ceiling is worth, measured before a draw had to earn it,
which now leaves the first two scenes' first draws to WebGL. Medians of
runs' median frames in ms, in turn, in Chrome on the i9-13900H,
`bench.ts --drawer auto --threads 3`:

| scene | samples | one thread | 3 more, 6 Mi | 3 more, 12 Mi |
|---|---|---|---|---|
| SwiftShader, `--avatar 40` | 8.5 M | 81.7 | 81.9 | 27.7 |
| SwiftShader, `--readback 500 --readback-width 800` | 11.4 M | 92.6 | 99.3 | 10.3 |
| RTX 4060, `--avatar 40` | 8.5 M | 4.7 | 4.3 | 4.5 |
| RTX 4060, the readback with `--readback-add` | 11.4 M | 21.2 | 21.0 | 20.3 |

The first two went to WebGL under the lower ceiling. What a read earns per
millisecond is as it was, for want of a scene that a steeper slope helped.

In the desktop app with `--software-gl`, where the switch helps most,
playing the first scene at 24 fps (medians of 5 runs in turn on a quiet
machine, 4 s each from the third second on, the draws earned as above):

| `--raster-threads` | script ms a frame | fps | CPU ms a frame, all processes | page's process, MB |
|---|---|---|---|---|
| 0 | 73.4 | 13.3 | 927 | 218 |
| 1 | 44.3 | 22.0 | 106 | 199 |
| 3 | 27.0 | 23.9 | 122 | 217 |
| 7 | 32.8 | 23.9 | 241 | 274 |

Most of the CPU time saved is SwiftShader's, which draws on every core. On
the RTX 4060 the app left every draw of both scenes to WebGL, whose reads
are fast enough, started no thread and gained nothing. No integrated GPU
has been measured, which with that gap is why the switch is off by default.

**Large bitmap fills in node.** On a Ryzen 9 9950X3D with Node 24 and
three workers, repeatedly drawing a 2048 × 2048 bitmap into 512 × 512
at four samples a side took 8.4 ms against 31.2 ms with the one-byte
limit. With only eight columns visible it took 0.44 against 1.22 ms.
These are medians of 21 draws after six warmups. Waiting for two uses
avoids paying for a new upload every other draw when the pixels change
that often. A narrow strip that changes just after the upload can still
cost more to share than it saves.

Two 2160 × 2160 textures alternating on a 640 × 480 target cannot both
stay shared. With ten columns visible they averaged 1.23 ms over 24
draws after warmup, against 1.57 ms alone. Evicting one on each draw
took 3.16 ms and copied 448 MB into shared memory. Protecting the last
four competing requests also stopped repeat uploads in cycles of three,
four and five textures. When a new full-screen fill replaced the old
one, it took a median 9.8 ms over the next 24 draws. Protecting every
resident texture indefinitely left it at 36.2 ms.

In a 40 fps movie a 600 × 408 BitmapData draw read an unchanged
1568 × 1568 bitmap. Sharing the bitmap once let workers take that draw
as well as the stage. Across six alternating pairs of 128 gameplay
frames, the median tick plus stage render went from 41.6 to 19.2 ms
and p95 from 43.3 to 21.0 ms. Every image matched. The extra copies
cost 9.4 MiB shared and up to 9.4 MiB per worker. Median peak process
RSS rose from 454 to 484 MiB.

With seven workers those pixels would cost just over twenty copied
bytes per sample. The 16-byte allowance covers the shared copy and
five workers. Sending this draw to five and the stage to seven lowered
the median frame from 38.3 to 13.5 ms, and p95 from 40.0 to 15.2 ms.
Over six more alternating pairs, frames over 25 ms went from 768 of
768 to none. All images matched the serial run. Median peak RSS
rose from 550 to 609 MiB. CPU time across threads, including hashing
outside the frame timer, rose from 76.1 to 77.3 ms per frame.

The stage of the same movie read a different 600 × 408 image each
frame. Allocating a shared buffer per upload left the old ones
waiting for garbage collection in the workers. In a longer run on
Node 24.22.3, from the menu through 1,280 measured gameplay frames,
reusing the buffer reduced shared texture allocations from 1,318
to 11 (1,232 to 11 MiB). Peak process RSS went from 1,651 to 439 MiB
with three workers and from 1,748 to 545 MiB with seven. Median frame
times with three were 18.2 ms both ways. All four runs gave the same
pixels and still copied 979,200 bytes per frame for that image.

On a 512 × 512 stage at four samples a side, drawing ten columns of a
2560 × 2560 bitmap that changed every other frame averaged 3.27 ms over
18 draws with a new upload to one worker each time it changed.
Waiting for reuse brought it to 2.41 ms, close to 2.45 ms alone.
The unchanged bitmap filling the stage took 16.3 ms against 31.5 ms
alone. The latter comparisons average 24 draws. Each run had six
warmups and three workers available.

**Stage frames in node.** After one solo frame an unchanged scene can
pay for a larger upload once. The 32 MiB cap and minimum draw size
still apply.

On a Ryzen 9 9950X3D with Node 24, a 640 × 480 stage at four samples a
side, drawing a changing 1280 × 960 bitmap, took 37.7 ms alone and
11.6 ms with three workers. With only ten columns visible it took 2.6 ms
either way. At eight copied bytes per sample those ten columns took 3.6 ms
alone and 4.3 ms shared. At sixteen, an unchanged bitmap covering the
stage took 36.4 ms alone and 9.8 ms shared after the first frame.
These are medians of 17 renders after three warmups, alternating paths
with the workers ready and checking each image against the serial draw.

For a movie of your own, run
`node tests/player/bench.ts --node --stage --swf movie.swf --threads 0,3 --frames 60 --digest`.
The thread counts on the command line are extra workers. The table
includes the caller. Stage time covers only `render`, frame time also
includes stepping the movie. The digest covers raw pixels including
the warmup, so use a deterministic movie for that check. Omit
`--digest` when measuring process CPU time. Use `--resolution 0.5`
for a half-size capture or a synthetic scene such as `--shapes 100`
in place of `--swf`.

PNG encoding is separate. Like Flash's `PNGEncoderOptions`,
`frame.png({ fastCompression: true })` skips the row filters and uses
deflate level 1. In 24 alternating pairs on the same opaque 800 × 600
frame, encoding took a median 3.5 ms against 15.7 ms at the default,
and wrote 158 KiB against 117 KiB. On a synthetic gradient of that
size, skipping the filters took 4.0 ms against 3.5 ms and wrote
315 KiB against 5 KiB. Keep the usual filtered encoding by default.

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

The table records the bounds set from measurements in the named slices.
Subsequent slices keep those bounds or tighten them.

**Filtered draws.** Since D1 both drawers filter at whole pixels.
The CPU uses the native kernels in their display layer modes. The GPU's passes
round differently. Two comparisons keep these differences visible.

- Under `?drawer=cpu` the Flash references keep their own bounds.
  In 4c both drawers came within 3 levels per channel on
  `filters-draw-quality`. The CPU had 42 channels past 2 against
  the GPU's 648. Neither supported a tighter bound with zero
  outliers. The current `filter-chain-edges` case allows 36 channels
  past 14 where straight colour magnifies low-alpha differences.
- Against SwiftShader the original target of one level did not hold.
  The 86 filtered draws in 4c differed by at most 3 levels. The
  expanded suite now compares 112 filtered draws (121,389 filtered
  pixels), still with no channel past 3. Section 5's table gives the
  checked limits. Outside filtered rectangles the comparison is exact.

`tests/player/raster-filters.ts` separately exercises random chains of
one to three filters, including nested filtered layers. These are the
600 draws on SwiftShader with the current filter boxes. None was
refused. The rate is the highest number of channels past 3 per 1,000
filtered **pixels** in a single draw. The maximum difference can
come from a different draw.

| Chain | Draws | Filtered pixels | Channels past 3 | Highest rate | Maximum difference |
| --- | ---: | ---: | ---: | ---: | ---: |
| No straight colour, ordinary blend | 217 | 297,629 | 188 | 31.703 | 35 |
| Straight colour read by the first filter alone | 122 | 100,410 | 85 | 33.462 | 254 |
| Straight colour read after a filter | 198 | 240,673 | 223 | 46.951 | 65 |
| No straight colour, `ALPHA` or `ERASE` blend | 63 | 73,815 | 28 | 7.168 | 254 |

In the first group a strong shadow can amplify a one-level difference
between a floating-point blur and integer steps. A gradient filter
uses the blurred alpha to look up a colour. Moving one entry along
the table can give a difference of 35 near closely spaced stops.
The test asserts `PLAIN_OUTLIERS` and `PLAIN_FURTHEST` for this group.

The other groups are reported. A colour matrix, a convolution or a
displacement can divide by a very small alpha at an antialiased edge
or a blur's fringe. For a non-solid layer `ALPHA` keeps the colour
below at zero alpha and drops nearly all of it at one. `ERASE` scales
the colour below by one minus the source alpha. Both blend modes are
separate from an `ALPHA_MASK` composite.

The checking drawer compares the pixels of a draw's filtered layers (the
backend's `filteredRects`, a nested layer's pixels counted once) at 3 a
channel, with outliers up to 1 in 1,000 of them and none past 8
(`FILTERED_TOLERANCE`, `FILTERED_OUTLIERS`, `FILTERED_FURTHEST`), and the
rest of the draw at 0, which the cases hold with none past 3. The budget
counts channels against pixels, as the share in `raster-filters.ts` does:
1 outlying channel for each 1,000 pixels, so 1 in 4,000 of the channels.
`raster-filters.ts` asserts its random chains' bounds itself.

**Filter borders.** A shape's convolution or displacement can address
one more column and row than fits in a layer at the texture limit.
Keep that extra pixel in the logical box for sampling, wrapping and
clamping. WebGL rounds each texture side up to a multiple of 16 through
128, then 128. The extra pixel reads clear in the unused margin or
repeats the last texel where the layer fills the texture. Only the
part inside the layer is written. The original 105 unpadded probes in
`raster-filters.ts` matched both SwiftShader and a Radeon RX 7900 XTX
at one, two and four samples a side.

For displacement in wrap mode, a tap exactly one period away must read
the first texel. On integrated Radeon graphics, `mod` could return the
period itself, reading a clear texel outside the box. Mapping that
endpoint to zero made all 144 expanded probes match on SwiftShader
and the integrated Radeon, including 12- and 13-texel periods.

When the object itself misses the destination, the layer's padding
can still reach it. The two insets can then leave a box of zero or
negative width or height. Keep the colour around a displacement and
the convolution taps within reach. In two local comparisons against
SwiftShader, all 3,024 placements of a square and 3,600 further
placements including filter chains matched exactly. The player test
in `tests/unit/player/cpu/drawer.test.ts` keeps the edge colour and
clamped bias cases on both sides of the target.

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
  kernels, which the CPU follows, even with both at whole pixels.
- The planner's filter offsets are f32s. The translation test
  (`sameIn256ths`) chooses distances and angles whose offsets keep the same
  256ths as the original f64. The checking drawer compares both paths on
  the stored values.
- A padding cut by `paddingCap` (`filter-layers.ts`) leaves the layer's
  edge not clear, where the GPU's passes read the edge texel again past
  it and the kernels read clear: a blur of 9 at quality 3 and a shadow
  at a cap of 3 are 72 apart, and a blur of 9 alone is lopsided on the
  GPU. Flash caps nothing, so neither drawer is Flash's there.

**Test coverage**

1. **Kernel tests:** Zig tests in `raster.zig` and its modules (run by
   `pnpm --filter @swf2es/native build:wasm`) and
   `tests/unit/render/cpu-*.test.ts`: the top-left rule, sample positions,
   quarter-pixel snapping, the halving's rounding, the colour transform's
   clamp, source-over, each blend formula, ramps against `rampOf`, the
   radial place against `display/gradients.ts`'s, and the filter
   translation against JS and the shared `applyFilter` paths.
2. **Both drawers on the same cases:** a test-page flag `?drawer=cpu`
   plays the `tests/player` cases with the CPU drawer in Chrome: the stage
   is drawn by WebGL as ever, so the PNG references compare the CPU's
   draws. `?drawer=check` runs both on every draw and compares the pixels
   by `tests/player/image.ts`'s rule (`compareImages`) at the table's
   tolerances. `tests/bench/bitmap-draws.ts` is the pattern for random
   draws, every pixel compared.
3. **Flash's traces and frames in node.** `tests/player/node.ts` plays
   cases with `cpuDrawer()` and checks their traces and PNGs against
   `references/<case>/`. The browser and node share `frameMismatch`
   and the same tolerances. An unsupported frame must report the
   missing command, and other captures of the same case still run.
   With `--canvas MODULE` the runner takes `createCanvas` from that
   module and also checks the four traces that read device ink.
   With an external installation of `@napi-rs/canvas` 1.2.1, all
   four matched with and without three raster threads.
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
  one bitmap read as they were. Before asking for a map's pixels,
  `applyFilter` checks whether it overlaps the part of the source rect
  that reaches the destination. This leaves an unused map on the GPU
  or in the library. It borrows shared source and map pixels for
  reading, so the first write still pays for making a private copy.
  The kernel sums the place as ints where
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
  D1 landed first. Section 5's measured bounds are 3 per channel,
  with at most one outlying channel per 1,000 filtered pixels and
  none past 8.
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

**Phase 6, optional.** Node stage frames (`execute` and `takeFrame`)
make thumbnails and check the PNG references. The initial comparison
matched 433 of 473 captures. 31 needed planes, four needed meshes and
three needed shaders. Two were `blend-fills-antialias`, a WebGL
multisampling variant of `blend-fills`. The CPU grid matched the plain
case and had 280 channels past 32, up to 76, on each of the variant's
two frames. The runner checks those counts.

**Perspective meshes.** The CPU reads `drawTriangles` UVT data through
the existing geometry blocks. A vertex's depth takes the colour word as
it does on the GPU. The kernel interpolates (u·t, v·t, t), moves to the
Flash pixel's top left and divides there. The Flash pixel size travels
with the draw because a layer or a snapshot of the unresolved samples
can have a different sample count. SwiftShader takes both derivatives
from the top left of each 2 × 2 group of fragments. Taking the nearest
neighbour of each fragment instead changed which texel some draws read.
Sharing the slopes across two columns cut a 128 × 128 quad at four
samples a side from 6.5 to 4.7 ms nearest and 8.0 to 6.2 ms smoothed
in node, with the same pixels in two runs.

`tests/player/raster-mesh.ts` checks the samples and the resolved
pixels against SwiftShader. All 10,304,000 channels of 600 scenes
matched, including masks, colour transforms, signed depths and
non-finite coordinates. On the integrated Radeon, 298,115 channels
differed, 168,997 by more than one, up to 255. In the same scenes
without the non-finite and extreme UV inputs, 5,132 differed by
more than one. Hardware comparisons are diagnostic. Both triangle
fixtures pass in Chrome with the CPU drawer, four bitmap draws
checked at zero tolerance. Node matches 435 of 473 captures.
`draw-triangles-culling` also turns a shape in 3D, so both of its
stage captures need the projected bitmaps below.

**Projected objects.** A standalone CPU drawer renders an object's
contents first, deepest object first for nested projections. Its
filters run on the sample grid, at `samples × texels` units per local
pixel. Filtering precedes the successive halvings that produce its
bitmap. These local rectangles do not grant any additional filter
tolerance in the outer draw. Stage frames can reuse the bitmap while
the object turns. A snapshot releases all its planes when it ends,
even if there is no intervening stage frame. A shared WebGL view
keeps its planes on the GPU.

The mesh kernel reads this bitmap at the Flash pixel's centre. The
WebGL shader and the CPU both clamp the four bilinear taps in texel
space. Normalizing by the size of a pooled texture allowed its old
pixels to bleed into the edges and could change a channel by one
even after clearing them. On the one-sample grid at an integer
origin the fragment is already centred. The shader can skip the
derivatives for the entire draw.

All 1,717,318,400 channels matched SwiftShader in 50,000 meshes and
50,000 projected bitmaps, before and after the resolve. For 600
projected bitmaps alone on the integrated Radeon, 1,251 of 10,304,000
channels differed by more than one, up to 250. As for meshes, these
hardware results are diagnostic. Node now matches 468 of 473 captures,
including the 33 that still needed projections, on the caller's thread
and with three workers. Three shader captures and the two multisampling
differences above remain.

On the Ryzen 9 9950X3D a 128 × 128 mesh at four samples a side
took 4.74 → 3.16 ms nearest and 6.22 → 4.82 ms smoothed with an
opaque texture, 4.68 → 4.56 and 6.18 → 6.12 ms with varying alpha
(Node 24, interleaved with the mesh-only build). Specializing the two
sampling rules once per polygon keeps the choice out of the texture
lookup. With identity colour, an opaque sample can overwrite the
destination directly. The WebGL fix costs some time. A 1280 × 720
projected quad on the one-sample grid took 0.395 → 0.404 ms on the
integrated Radeon and 2.82 → 3.19 ms in SwiftShader, medians of 12
alternating pairs in Chrome 159.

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
   `FilterPlan`'s passes (`blurShrink` included). Section 5 gives the
   player cases' limits and separate random-chain results.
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
6. **Device text in node.** An optional host supplies both measurements
   and pixels. Applications choose their font library. The player adds
   no dependency and reports missing text when no provider is available.
7. **Memory.** The CPU backend runs in a wasm instance of its own,
   with its own 128 MiB ceiling apart from the tessellators'.
   `drawAlone` halves n only to fit the texture limit. At memory
   pressure the kernel can give up idle texture and geometry
   copies and try both band heights (section 4). It keeps n
   throughout. A draw that still cannot fit is refused. An
   automatic view can run the plan on WebGL.
8. **Tolerances are set on SwiftShader,** as CI has only SwiftShader;
   other GPUs are reported, not failed (section 5).
9. **The main-thread budget and the heuristic's thresholds** come from
   the readback measurements on SwiftShader and a hardware GPU in slice
   5c (section 2).

10. **The GPU's filtered draws filter at whole pixels too** (decided
    2026-12-05), as adl does: slice D1, a pull request to `dev` outside the
    integration branch, checked against adl's references, merged before
    slice 4c. Both paths now filter the same resolved layer. The
    initial target of one level between them became the measured
    bounds in section 5. The Flash cases kept their own references.
11. **The browser's CPU/GPU choice is off by default when the branch is
    done** (decided 2026-12-05). A host opts in with a `RenderViewOptions`
    flag, and the test page with `?drawer=auto`. It becomes the default
    only in a later release, once the bench and real SWFs show it helps.
    On 2026-12-15 the default changed to `"auto"` after testing recurring
    draws and startup stalls on hardware GPUs. On Intel Iris Xe at 4× CPU
    throttling, the startup frame took 887–928 ms across four runs and
    all 24 captures matched WebGL.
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
    Perspective meshes grew `render.wasm` from 318,522 to 321,895
    bytes (+3,373 raw, +1,200 gzip, +951 Brotli). First decode and
    compile in Chrome 159 took 2.4 ms before and after (31 alternating
    fresh pages each, interquartile ranges 2.3–2.5 ms for both).
    Projected bitmaps grew `render.wasm` from 321,895 to 323,924 bytes
    (+2,029 raw, +480 gzip, +210 Brotli). First decode and compile
    by the same method took 2.3 ms before and after, interquartile
    ranges 2.2–2.4 ms for both.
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

    A filtered layer can exceed the target by its padding. A 20 × 20
    draw with a distant shadow once asked for 1,073,479,696 words of
    scratch. Before reading back a source, refuse any filtered output
    past 32,768 samples or 32,767 pixels on either axis and any set
    of outputs reaching 128 MiB together. The draw needs room for
    these textures in the raster instance. Drop JS references to
    borrowed pixels and temporary outputs when the draw ends, including
    on a refusal or exception. A stage image and the set of outputs kept
    by the view each have a 128 MiB limit. Projected objects share
    the latter budget with filters. Idle release also covers filter memory
    and shared buffers left after a lost raster instance.

    A texture id, generation and version identify the pixels only
    within one registry. The backend drops its copies and gradient
    ramps when the registry changes. A single-entry `WeakSet` checks
    the registry's identity. A `WeakRef` kept each discarded registry
    alive for the rest of the JS job. In a synchronous loop creating
    and destroying 4, 8 and 16 views with a 1 MiB upload each, the
    extra array buffer bytes after collection went from 4, 8 and
    16 MiB to zero in each case. `CpuDrawer.destroy()` also releases
    the view itself. A subsequent draw creates a fresh view.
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
