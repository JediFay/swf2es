# The renderer

The player draws with a renderer of swf2es's own, which only draws what
Flash draws: TypeScript for the GPU calls, data-oriented, in typed
arrays, with WebAssembly for the kernels that pay for it. Crossing from
wasm to WebGL costs a call per command, so the commands stay in
JavaScript. It is `@swf2es/render` (`packages/render`) and the view
that drives it, `RenderView` (`packages/player/src/scene/view.ts` and
the modules beside it).

## Layers

```
display list (player)        display objects, timeline, AS3
   │  walk (RenderView)
   ▼
scene list                   the frame's drawing, in order, in typed arrays
   │  plan
   ▼
command buffer   ◄──────     resources: geometry atlas, textures, render
   │  execute                targets, kept outputs, glyphs, context loss
   ▼
backend                      WebGL 2 on context3d's device layer
```

Each layer can be tested alone. Only the backend calls the GPU.

### The view

`RenderView` walks the display list each frame and writes the scene
list. The walk is in `walk.ts`, the per-object hot path; what it asks
of each kind of object is in modules of its own under
`packages/player/src/scene/`:

- `parts.ts`: a shape layer's fills and lines as the renderer's
  geometries, shared by every instance that draws the layer, and let go
  of once undrawn (`partsOf`, `dropUndrawn`). A drawing's identity and
  version track replacements. The renderer remembers up to nine
  variants, enough for a mirrored list and four recent nine-slice
  sizes per facing. Older sizes can go while their geometry still
  serves the current frame.
- `fills.ts` and `strokes.ts`: fills tessellated, and lines built, by
  `@swf2es/native/render`, a layer in one call; `lines.ts` keeps a
  layer's lines by the stretch they were built for;
- `shapes.ts`: a shape layer's fills and meshes as geometries, its
  bitmap fills merged where they sample alike;
- `stale-shapes.ts`: a Shape's stale bitmap cache, which Flash shows for
  a Shape given another of the same bounds while cached;
- `paints.ts`: bitmap and gradient textures (`storeTexture`,
  `gradientTexture`);
- `text.ts`, `text-items.ts`, `advanced.ts`: device text's textures,
  and advanced text's glyph quads. Device text is placed at the scale
  it is shown, a texel a canvas pixel from a whole canvas pixel, below 1
  too, and its glyphs rasterized at that size to half a pixel, so that a
  window dragged or a tween finds most rasterized already; scaled after
  rasterizing at a whole resolution, it blurred at 0.9 or 1.95;
- `masks.ts`: masks and scroll rectangles;
- `filters.ts`, `filter-layers.ts`: each filter's values, padding and
  insets, and kept outputs;
- `planes.ts`: 3D objects' passes and quads;
- `pointer.ts`, `context-menu.ts`: the canvas's input.

What the view works out from Flash's shapes, lines, bitmaps and text is
in [architecture/rendering.md](architecture/rendering.md#rendering); this document is about
what happens after.

A drawing redrawn every frame, as a software 3D engine draws its
triangles, is the view's hardest case, and three things keep it cheap.
A drawing's new version releases the parts of the layers its last
version drew and this one no longer does, rather than waiting out their
idle frames: in one such SWF, live geometries went from about 413,000 to
1,430, and its heap after a full collection from 315 MB to 61 MB (#656).
`beginFill` after a layer of fills alone carries on in that layer, up to
256 fills (`display/drawing.ts`, `SHARED_FILLS`), so 1,400 triangles a
frame make one layer, not 1,400, and adjacent fills of the same bitmap,
smoothing and repeat make one geometry. And the native module fills a
single convex contour as a fan, without libtess2's sweep. Together they
took that SWF's frame from 4.9 to about 2.5 ms (#658), and cutting the
garbage its calls make to 1.8 ms (#659).

What is left of such a frame is mostly buffers. A typed array of more
than 64 bytes has its storage outside the JS heap, and making one costs
about a microsecond, more than filling it does for a small shape: 800
shapes of a fill and a line each, drawn anew, made 4,800 a frame, and the
atlas two uploads a geometry beside. So a layer's fills are read from the
native module's memory where they lie (`layer`'s `borrowed`), a part's
arrays share one buffer, as a layer's lines do, and the atlas stages the
geometries a frame adds and uploads them together. Half of those fills
are crescents, which the native module cuts into a strip in two passes
along an axis rather than by ear clipping (`monotone.zig`).

### The scene list

The scene list (`scene.ts`) is a structure of typed arrays in drawing
order, an entry a drawable or a boundary:

- **Draw:** what is drawn (a geometry, a texture, a glyph run, a 3D
  object's plane), its row, its blend mode, and flags (smoothing, pixel
  snapping, hairline strokes). Textured fills are geometries too, their
  texels in the vertices.
- **Rows:** a row is an object's concatenated transform and colour
  transform (`rows.ts`: the linear part, the translation, the line a
  ramp kept as a line texture is read on and, for a radial gradient, its
  focal point and least entry (float 7, `Rows.radial`), the colour
  transform's multipliers and offsets), four texels of a float texture
  uploaded once a frame.
- **Boundaries:** push and pop of a filter layer, a blend layer, a mask
  (its drawing between push and use), a scroll rectangle's clip, and a
  kept layer (`cacheAsBitmap`, or a filter's output kept while its object
  stands still). Each push names its filter records and its bounds. An
  alpha mask is a layer of its own at the end of the layer it masks,
  ended in `ALPHA_MASK`, which composites it onto that layer by its alpha
  ([architecture/compositing.md](architecture/compositing.md#masks-and-scroll-rectangles)).

The view writes the list and its rows anew each frame.

### Spans

An object's **span** is the stretch of the scene list and of the rows
its subtree wrote in a frame (`scene/spans.ts`). On a busy real-content
recording the walk visits about 5,000 objects a frame, of which about
57 (1%) changed, and a walk of only what changed would visit about 300
(6%); no frame changes transforms and colours alone. So the walk takes
an unchanged subtree's span from the frame before, its rows moved to
where they land now (`SceneList.appendDraws`, `Rows.append`), rather than
walk it again, and walks only what changed.

A span stands for its object only where nothing it was drawn from can
have changed:

- the object and everything in it unchanged (`clean`: its flags, and
  `descendantsDirty`, which `invalidate` sets up to the root);
- the same parent's transform on the stage and colour from its ancestors,
  compared as numbers, which line stretch, hairlines' width, drawTriangles'
  facing and bitmaps' whole pixels follow;
- the same kept outputs' generation: the view's scale, quality and screen
  scale;
- every geometry and texture it names still kept, of the generation it
  had (`Registry.generation`), not let go of and handed out again;
- nothing in it that draws by more than that (`plain` in `span-walk.ts`): it is
  all containers, shapes and bitmaps, with no filter, blend, mask, scroll
  rectangle, 9-slice grid, 3D transform, bitmap cache, stale shape, clip
  layer or mask's part, and no paint still to come, shader fill or line
  that stroked to nothing; and it is walked on the stage, not inside an
  alpha mask, a sliced owner or a blend's only child. The object must be
  plain now as well as then: the mask walker clears a mask's flags where
  the mask is used, which may come before its own place on the list, so
  an object made a mask there is unflagged at its place (the checked
  mode's first find, on `mask-ancestors` and `avm1-script-masks`).

A context lost and given back drops every span. A 3D object's pass and
`BitmapData.draw`'s walk from roots of their own into lists of their own
(`Planes.enter`, the view's `drawScene`), and neither read nor write the
stage's spans nor the frame before's list they name. Spans follow the
objects' flags, which a stage's walk clears: a view's spans are read only
where it walked its display list last (`Spans.begin`, by the list's
topmost object), so several views of one list, as tests make, walk it
whole each frame.

Each frame keeps the list and rows the frame before wrote beside its own,
and the walk writes each object's span as it goes, on the object
(`DisplayObject.span`, which names its view by a number). An object
whose span stands for it is not walked: its span is copied, its rows
moved, every geometry and texture it names used this frame as a walk
would use them, so that what is drawn keeps its idle frames
(`IDLE_FRAMES`), and its span noted where it now lies.

What a span stands under is noted once for a parent's children rather
than for each (`Spans.under`): the transform on the stage and the colour
they are drawn under at the parent's walk, which their spans written then
stand under alike while the parent is the one they had. Where it is not
what they stood under the frame before, as under a parent that moved,
none of its children's spans is read, nor written. A subtree taken whole
carries its descendants' spans with it: a parent's walk finds its
children's spans where they were written, moved as far as its own span
and those holding it were moved since (`Context`), so that a part
changed in a character that stood still, taken whole for frames, walks
the character and that part, and copies the character's other parts.
A container's span is found inside its parent's that way only where that
parent is the one it had when its span was written: one moved to another
parent standing alike, after a frame that carried one parent down the
list and not the other, would find its children's spans where the new
parent's copy moved them, not where they lie. Only containers carry what
their children stand under (`Children`); a leaf's span is its place in the
lists and its parent.
Lines are let go of by their geometries' last use rather than the line
cache's own (`LineCache`'s trim), as a span drawing them never asks the
cache.

On `bench.ts --still-crowd 400`, where 31 of 5,210 objects change a
frame, the walk visits 47 objects, what a walk of only what changed
would visit, against 5,210 before; `--town 100` 4,942 against 6,442 (a
walk of what changed, 4,922); `--branches 64` 117 against 8,258.

The walk is what clears flags and takes morphs' ratios, which bounds and
hit tests follow; an object not walked has nothing of either pending, as
its flags say, which is what `descendantsDirty` promises, as for a hidden
subtree.

The view's `checked` option (`RenderView.checkSpans`, which `pnpm
test:checked`'s pages set) walks each object whose span was copied as
well, where no span is copied nor written, compares the walk with the
copy entry for entry and row for row (`spanDifference`), takes the walk
off and throws where they differ, naming the object copied, the object in
it whose draws or rows differ first, and the first entry and row that
differ. An object found changed under one whose flags said nothing in it
had throws too, unless it is hidden and draws nothing (a video's new
picture flags its ancestors only up to the first hidden one, so that a
hidden video playing does not wake the stage), and a copy whose draws'
geometries and textures it did not itself use this frame, before the walk
uses them and would hide it. `tests/player/spans.ts` breaks a span on
purpose, a drawing changed with no flag set, and sees it caught;
`tests/player/spans-fuzz.ts` makes seeded random changes and compares
each frame with a view that takes no span.

Video is not plain, and stays so: a video's new picture flags its object
(`VideoObject`) without telling its ancestors, which a span would miss.

### The planner

The planner (`plan.ts`) turns the scene list into a command buffer. It
is pure: no GPU, no DOM, no clock. Given a scene list, it always plans
the same commands, which makes it unit tested as data: this list, these
commands (`tests/unit/render`). It decides:

- **Runs.** Consecutive draws under one blend mode are one run, which the
  backend draws as one multi-draw where it can.
- **Layers.** Which filter and blend layers to draw, at what size,
  resolution and padding (`filters.ts`' `blurShrink`, kept outputs), and
  where a blend needs a copy of the backdrop or the GPU's blending
  matches Flash. A layer's size is what its draws cover, their
  geometries' boxes placed by their rows and cut by the masks among them
  (`measure.ts`), not the bounds Flash reports: those differ wherever
  drawing does (scroll offsets, non-scaling strokes, 3D), and a layer
  cut to them clips.
- **Held layers.** A filtered layer of draws, masks and held layers
  alone, not kept, is held (`findHolds`): drawn before the stage with
  every other such of its level (`HOLD_PUSH`), after the levels it holds,
  and composited where it stood (`HELD`). Its filters' passes are
  planned ahead as data (`filter-plan.ts`): each pass's program, the
  slots it reads and draws into, their frames and its uniforms.
- **Masks and clips.** Stencil push, mask drawing and pop. An alpha
  mask's layer is planned as any other; measuring cuts the layer it masks
  to its rectangle rather than growing it.

The command buffer (`commands.ts`) is an `Int32Array` of operations
(clear, run, stencil push and pop, layer push and pop, filter, composite,
hold push and pop, held) with a `Float32Array` of their parameters.
Because passes are explicit, a WebGPU backend could map the buffer onto
render passes, rather than translating GL calls. Planning a frame
allocates nothing.

### Resources

Everything a frame names is held by id in a registry (`registry.ts`),
whose reused ids are new generations an old handle does not name, and
whose entries go once unused for their idle frames:

- **Geometries** (`geometry.ts`): fills and lines as the native module
  writes them, copied once into the atlas's vertex and index buffers
  (`webgl/atlas.ts`, one page of them for now), those a frame adds staged
  and uploaded together. Once a copied geometry too large to merge (more
  than 256 vertices or 1,024 indices, or a mesh) has stood three of the registry's
  frames (`RELEASE_FRAMES`), the registry lets go of its arrays
  (`Geometries.release`; only after a copy into a context not known to be
  lost, so frames drawn while it is flagged lost keep theirs, and a view
  with no GPU backend keeps them all; arrays let go of after copies in
  Chrome's window before it flags a loss are rebuilt by the restore), and
  the atlas keeps only its indices, counted from its first vertex, in a
  copy of their own, 16 bits where they fit (`Place.local`): what moving
  it or merging it needs, as WebGL copies index buffers only as they are
  and cannot add to them. A
  geometry drawn anew each frame, as a script's drawing redrawn every
  frame is, goes whole before then: copying the indices of 1,600 such
  geometries a frame (`bench.ts --redraw 800`) took a millisecond.

  One small enough to merge (below) keeps its arrays: a moving scene makes
  its runs anew every frame or few, and staging them needs them. Copying
  each such geometry's vertices from the atlas on the GPU instead, a copy
  for each, made a frame of `--timelines 400` some 6,400 copies and the GL
  wait nearly twice as long (0.1.35); and letting a still scene's go and
  tessellating them again when its runs change, or when the stream is
  made anew, stalled a frame for each such change.

  Only a short-lived one, whose owner lets it go within fewer idle frames
  than `IDLE_FRAMES` (text's glyph quads, after 8), goes when it has been
  drawn once (`Place.batch.draws`, counted as the runs gather it, an entry
  once a frame), and no longer merges. A text changed every frame makes
  new quads each frame, and keeping their arrays till they went idle
  (0.1.36) let them outlive two of V8's young collections, so that the old
  generation's sweeps of their many buffers stalled frames by up to
  100 ms (`players.ts drawing`, text-800). A still label is drawn again
  and keeps them. The batch a geometry merged by (`Place.batch`) lets go
  of the arrays as it is let go of: one let go of in the old generation,
  where V8 can come to allocate batches once a still scene's have lived
  long (it pretenures what mostly survives), held its arrays through
  every young collection till the next full one, which alone kept
  text-800's frames stalling after its still scenes.

  Letting go of every geometry drawn once, whatever its owner, would have
  freed a large application's art shown for a frame (`--drawn-once 27000
  --per-frame 45`, 68.6 MB of arrays to 3.0), but nothing in a geometry's
  first frames tells that from a stroke a timeline played by a few
  instances makes at a scale, drawn for a frame and again a loop later:
  once let go of, it never merged again, and with it its whole run
  (`--timelines 20 --apart`: GL wait 0.9 to 4.0 ms on SwiftShader). So a
  shape's geometry drawn once keeps its arrays till it goes idle, and that
  memory stays; keeping the CPU copy in a mirror of the atlas's pages
  instead of in each geometry's arrays would free it without the cliff.

  A geometry whose owner changes its arrays in place, a 3D object's quad, is added to be kept
  (`add`'s `keep`). A geometry let go of leaves holes, kept sorted
  and merged with their neighbours (`webgl/free-ranges.ts`); what is added
  goes at the top while it fits, so that a frame's additions lie in a row
  and go up in one upload, then in the first hole that holds it. Only what
  finds no room packs the atlas again, into buffers twice what is live,
  its geometries' vertices moved on the GPU (`copyBufferSubData`, through
  a copy of the old store, which a new one replaces) and their indices
  written again from their copies: packing it again for its holes
  alone copied and uploaded every geometry, tens of megabytes, every few
  seconds of a busy SWF. An atlas left empty is filled again from its
  start, in the buffers it has. Advanced text's glyph quads are kept and
  moved alike in an atlas of their own. On a busy real-content recording
  the arrays let go of, of geometries too large to merge, were about 12
  to 15 MB, and the page's array buffers after a full collection went
  from 88 to 92 MiB to 79 to 81; on `bench.ts --still-shapes 2000`, 2,000
  distinct shapes standing still, from 41.7 to 33.8 MB, two thirds of
  its geometries' bytes being in ones small enough to merge; `--town 200`, all of whose
  geometries merge, holds what it did.
- **Textures** (`textures.ts`): bitmaps, device text, gradients, their
  pixels uploaded and then let go of on the CPU
  (`webgl/gpu-textures.ts`).
- **Kept outputs** (`keeps.ts`): the layers kept from one frame to the
  next, as Flash keeps a filtered object's bitmap while nothing in it
  changed.
- **Render targets:** pooled by size and samples within a budget, the
  least lately freed let go of first past it (`webgl/pool.ts`,
  `webgl/targets.ts`), for layers, held layers' pages (`shelves.ts`) and
  `BitmapData.draw`. MSAA buffers may serve smaller layers at the same
  sample count, up to twice the requested area: only the layer's rectangle
  is resolved. This avoids allocating and synchronously validating a new
  framebuffer for each small size change, without keeping larger pools.
  They are never larger than the texture they resolve into, nor is the
  copy a blend reads what is behind it from: ANGLE resolves a blit that
  covers what its open render pass drew in that pass, and SwiftShader
  (Chrome 159) then resolves the buffers' whole extent, past the end of a
  smaller texture.
  A filter's layer and its passes' targets are used as just their rounded
  size, which filters read them as, but may take a texture up to four
  times that area: a filtered object whose size changes as it animates
  finds one free. Layers and multisampled buffers share one budget, the
  least lately freed of either going first, and of one frame the largest;
  what the last frame drew with is kept on top of it, to 512 MiB in all.
  On a busy recorded scene trimming each pool against the other's bytes
  let go of a frame's small layers while full-screen multisampled buffers
  stayed, making 7.3 layers a frame again; now 1.6.
- **Glyphs:** advanced text's glyph quads, in an atlas of their own,
  Saffron's outlines in a texture, and each text's mode and CSM cutoff
  tables in a slot of a float texture (`glyph-tables.ts`), texts alike
  sharing one, uploaded as a text is placed; a draw names its slot by one
  int. No shader of the renderer indexes a uniform array by anything but a
  constant: a table indexed by `gl_DrawID` hung Intel's GPUs (i915
  engine resets) where NVIDIA's ran it, and the glyph program's, indexed
  by each glyph's table start, was the likely cause of like hangs with
  much advanced text shown. Stage3D's AGAL is the exception, its relative
  addressing reading `vc[]` by a vertex's value as its programs ask.

After a lost context everything is made again from what the player
keeps, as it is for Stage3D. The geometries whose arrays were let go of
are lost with it: the registry rebuilds them (`Geometries.lost`, through
`Geometries.rebuild`, the entry point any reader of arrays let go of
calls), removing them for their owners to add again as they draw them,
as they do an expired one, so a scene is tessellated and stroked again once, a slow layer's
kept triangles (`scene/kept-parts.ts`) added again as they are; those
added to be kept are copied in again. While it is lost a frame costs nothing:
the view neither walks nor plans. A program whose link fails because
the context was lost (`ShaderError.lost`) is no error. When a GPU
process dies, every status reads false and every log reads empty, and
Chrome flags the context as lost only a task later, so a failure with no
log counts as a loss too, for 500 ms (`webgl/losses.ts`). The backend
drops the frame or restore it was in, and frames wait. A BitmapData's
texture is still read, filled and drawn into while they wait. The next restore
makes everything again, however many losses come and whenever they come,
during a restore included. If the context is still not flagged lost after
500 ms, the failure was the shaders' after all, and it is handled as one:
a kernel is drawn without, any other program throws. Frames then go on
with the objects the context still holds; nothing is made again on a live
context, where a BitmapData's newest pixels may live only on the GPU.

### The backend

The backend (`@swf2es/render/webgl`) executes a command buffer, and is
the only code that calls WebGL. The view holds it as a `Backend`, the
core's interface of what a view asks of a backend (`backend.ts`):
drawing a frame, a BitmapData's draw and a 3D object's bitmap; reading,
filling and copying textures; restoring and resuming after a loss; and
the largest texture side, whether the context is lost and the drawing
buffer's size, so that the view reads nothing of the context itself.
By default the view makes a `WebGLBackend` on a canvas
(`WebGLBackend.onCanvas`, its own or the host's), which then owns the
canvas's size, its context's lost and restored events, and losing a
context of its own canvas as it is destroyed; `RenderViewOptions`'
`backend` gives another instead, and such a view has no canvas, so that
`canvas`, `gl` and `bindPointer` throw (a node unit test,
`tests/unit/player/scene/view.test.ts`, draws through one that records
what it is given). `webgl/backend.ts` runs a frame's commands through
parts of a file each, which it owns and makes again with the context:

- **Programs** (`programs.ts`): the fill program (fills, bitmaps and
  colour transforms, by row) and its variant for the rare fill that
  samples the stage's pixel (`stageFillFragment`, each such fill drawn
  alone, linked as one is first drawn: in the fill program that path,
  never taken, made a frame of plain fills take Intel's GPUs over half
  as long again), and its variant for radial gradients
  (`radialFillFragment`, which finds each fragment's place on the ramp:
  begun with the rest as the context comes and linked as the first radial
  fill is drawn, begun again if that link fails; each run of fills takes
  the plain or the radial program by its kind, as the view marks it
  `RADIAL_FILL`, and in the fill program that path cost Intel's 2,000
  plain shapes 9 %). The blend program, which draws a single fill straight
  onto what is below in a blend mode, has a radial variant of its own
  (`radialBlendFillFragment`), linked the same way and chosen per draw by
  the same mark: the radial path in it made SwiftShader's frames of 500
  plain shapes in blend modes 3 % longer. The stage fill program finds the
  radial place too. Then drawTriangles' meshes (textured in
  perspective, their bitmap read as adl reads it), the glyph program, the
  filter passes, the blend formulas, the 3D plane. A closed set, compiled
  once a context. The programs every frame draws with are linked as the
  context comes, begun together so that a driver that compiles in
  parallel compiles them at once; the filter passes and `compositeOver`'s
  two after the first frame (`precompile.ts`): with
  `KHR_parallel_shader_compile` all begun at once and asked after only
  once complete, without it one a frame, then each drawn with once into a
  target of a texel, one a frame, so that what a driver builds at a
  program's first draw (a Vulkan pipeline, a Direct3D variant) is built
  then. Linked as a filter first ran, each stalled that frame: on ANGLE's
  Direct3D 11 back end, which compiles HLSL, for tens or hundreds of
  milliseconds. A frame that needs one before it is ready finishes its
  link at once. Pixel Bender kernels' programs are the SWF's, linked as
  first used.
- **Runs** (`draws.ts`): consecutive fills are one multi-draw of the
  atlas's index ranges (`WEBGL_multi_draw`, up to 256 draws a call) for
  as long as their textures fit the fill program's eight units (line
  textures, `Textures.addLine`, all one texture there, share one), each draw
  reading its row, its texture's unit and whether it snaps by
  `gl_DrawID` from an integer texture. The table is prepared and uploaded
  before drawing the frame, so that later runs do not overwrite data earlier
  draws are still reading. Preparation also saves the index ranges and each
  run's texture bindings and sampling modes in reusable arrays; drawing uses
  those ranges directly, including when held layers reorder commands.
  Without the extension, as in Firefox, a run is merged instead (below)
  or, where it cannot be, a call a fill, its row told by a uniform.
- **Merged fills** (`batches.ts`): runs of at least 32 small geometries
  unchanged since the previous frame use one indexed draw. Each run's
  geometries are copied into a segment of a stream, from their arrays,
  their vertices carrying as an integer attribute the slot of the draw's
  packed row in an integer texture the stream keeps for its segments,
  written as the rows change, so transforms, colour and quarter-pixel
  snapping use the same shader math. A segment is found again by its geometries, in their
  order, wherever its run comes in a later frame: moving, recolouring or
  reordering objects only updates the row texture and the segments' rows.
  The segments a frame adds are staged on the CPU after the stream's top
  and uploaded there before any draw; what is below stays on the GPU
  alone, kept by a copy there when a buffer grows, so the CPU holds no
  copy of the stream between frames. A segment no run used in a frame is
  let go of, and once the stream is twice what the last frame used it is
  made anew. After 240 frames that used a quarter of the room or less, the
  GPU buffers and the staging shrink to twice what they used. A geometry
  has at most 256 vertices and 1,024 indices; the stream has room for at
  most 2,097,152 vertices and 6,291,456 indices (72 MiB). Fresh geometry,
  masks, short or oversized runs, and frames whose run table does not fit
  keep the atlas path.
  Without `WEBGL_multi_draw` each fill of the atlas path is a call of its
  own. Firefox has none (153, on Intel and NVIDIA alike); Chrome has it
  on a GPU and on SwiftShader, and Safari from 15 by MDN's data, which was
  not measured here. So there a run of two fills or more is merged, masks'
  fills too, once it is drawn a second frame alike: a run that changes
  every frame, as an animation's characters swapping their parts do,
  would be copied again every frame, which in Firefox took longer than
  the calls it saves (the site's crowd, 576 calls a frame: 4.5 ms a frame
  copied on first sight against 2.3 ms drawn a call a fill, where it
  stays). A run is gathered of stable geometries, of fresh ones, or of
  ones too large to merge alone, so that a part drawn anew each frame
  leaves the rest of its run merged. Its shader is the single-draw fill
  program with the slot attribute and the segments' rows. In Firefox on
  an Intel Iris Xe, a frame of `bench.ts`'s 2,000 shapes went from 3,000
  calls to 12, from 7.3 to 5.1 ms of the main thread and from 48% to 36%
  of a core over all its processes; `--town 100` from 5,260 calls to
  3,622 and 16.6 to 15.4 ms. `tests/player/multi-draw.ts` compares its
  pixels with a call a fill, and `draw-counts.ts` counts every case with
  the extension hidden too, as `bench.ts --no-multi-draw` plays.
  Context restoration rebuilds the buffers and forgets the segments.
- **Held layers** (`holds.ts`): each level's held layers drawn side by
  side on pages, then their filters' passes in waves, the k-th of every
  chain at once, each wave's targets on pages of their own (`filters.ts`
  runs a pass). A pass reads a target within its rectangle as a texture
  of its own size.
- **Composites** of layers in their blend modes (`composite.ts`), and
  the stage's way onto the canvas (`stage.ts`). A blend layer of one
  flat fill alone (a bitmap's quad or one fill of a shape, no part of it
  over another: `GeometryData.flat`) has no layer: the fill is drawn
  straight onto what is below in its mode (`WebGLBackend.blendDirect`),
  as its layer composited would be, the modes that read what is below
  from the same copy of it, and multiply onto the opaque stage by GL's
  blending, as its composite. Blends drawn straight one after another
  share one copy while each one's rectangle meets none drawn since it
  was made (`webgl/backdrops.ts`), as a blend drawn straight draws
  inside its rectangle alone: rectangles near each other are copied as
  one box, at most twice their area. Out of a multisampled stage or
  layer the copy is made where the rectangles lie, so those far apart
  are copied as boxes of their own in the same pass; out of a
  single-sampled one it is made from its corner, so one far from the
  others takes a copy of its own. What looking ahead for a copy finds of
  each blend (that it is drawn straight, and where it lies) is kept for
  it, so the blend is not looked at again as it is drawn. In a layer drawn for its blend mode alone the copy
  holds which pixels nothing drew and which were erased as they are, as
  no blend sharing it has drawn where another reads
  (`blend-shared-fresh`). So has a shape's part of several fills
  that meet without overlapping, as a SWF's shape writes them: where two
  meet inside a pixel, adl blends each by what it covers, not the pixel
  they make together, which only drawing them straight onto what is
  below does: drawn as a host draws, at 4 samples, an edge between two
  fills in hard light was up to 126 off adl's through a layer, 38 drawn
  straight. adl does the same where the blend is a clip's that holds the
  shape alone, as a SWF usually blends its art, a chain of clips deep,
  the shape moved, turned or coloured in it, or the clip coloured: such
  a shape is drawn as if the blend were its own (`RenderView`'s
  `soleBlended`), as close to adl as the layer or closer in all but a
  few edge pixels. Not where Flash keeps a bitmap of the clip, of one
  between or of the shape (cacheAsBitmap): it blends that bitmap as one
  picture, its fills' seam showing, so the view begins such a layer
  grouped (`SceneList.groups`), which the backend never draws straight.
  Whether they overlap is looked into only for a part drawn alone in
  such a mode, once it has stood a frame (`Parts.markFlat`): triangles
  that cover more than their box overlap, and otherwise their contours
  tessellated together by parity cover less than their triangles do
  where two overlap. A drawing made again on every frame, as a burst of
  particles in add is, is never looked into: tessellating its discs
  together took 4 to 12 times what tessellating them apart did, 5.8 ms a
  frame for 200 of them. Each look at an object's part doubles how long
  its next parts must stand, to 64 frames, so one drawn again every
  second or third frame is looked into once or twice. Fills over each
  other, as a drawing's may be, keep the layer, which blends them as one
  picture, as adl does.
- **One state cache.** The backend sets GL state through context3d's
  device layer (`@swf2es/context3d/device`'s `GlState`), so no bind,
  blend or stencil state is set twice.

**Anti-aliasing** is the GPU's multisampling
([architecture/web.md](architecture/web.md#showing-a-player)): the host sets the
samples by the stage's quality, and the stage is drawn into multisampled
buffers the canvas's size, resolved into a texture and then onto the
canvas, as a resolve must keep its format, which the canvas's need not
be: an opaque canvas has no alpha, and SwiftShader refuses a resolve
onto one with it. Without multisampling, a frame in which an erase or
alpha blend clears the stage itself, as adl clears it, is drawn into a
layer the canvas's size and copied onto the canvas, so that the blends
after it read that alpha. A blend or filter layer draws into
multisampled buffers of its own, resolved into its texture before a
filter or its composite reads it, its rectangle alone or, filtered, all
of it. A blend's backdrop is copied to where it lies, as a blit out of a
multisampled target must keep its rectangle. Filter passes draw
single-sampled, and BitmapData's draws supersample, as Flash's do.

**One context, one owner of its state.** The device layer is shared with
Context3D, whose own draw path stays Stage3D's: it validates and rebinds
as Stage3D requires, which a 2D draw must not pay for. Stage3D's
surfaces draw on canvases of their own below the stage's for now; once
they share the stage's context, the single state cache is what lets them
compose with the display list without copies.

### The CPU backend

`CpuBackend` (`@swf2es/render/cpu`) executes the
same commands on the CPU for stage frames in node and for BitmapData's
draws where there is no GPU or the script reads the result back. The [rasterizer design](cpu-raster.md)
gives the arithmetic, memory limits and measurements.
Each draw is set up once in native's raster kernel (`RasterKernel`,
`@swf2es/native/render`) and drawn a band of the target at a time, which
works SwiftShader's arithmetic: the view
and unit the WebGL backend's `drawInto` sets for a draw's layer, each
fill's geometry under its row, snapped where `SNAP` says, and the target
halved from its samples as `drawSampled` halves it. It draws CLEAR
and RUN of fills of one colour, of textures of their own, bitmaps and
bitmap fills, and of gradients, under their rows' transforms and colour
transforms: a texture read as SwiftShader's sampler reads it, nearest or
smoothed, clamped, repeated or mirrored, and at the stage's pixel where a
collapsed repeating fill's vertices say so (`TARGET_TEXEL`), by the
`uStage` `drawInto` sets. A gradient's ramp, a line of the lines' texture
on the GPU, is a texture of its own to the kernel, 256 texels by 1: built
from its record by `rampOf` where it is one (`Textures.addRamp`), once for
each time the record is set, the entries the GPU builds byte for byte. A
linear gradient's fill reads it at its texels, a radial one's
(`RADIAL_FILL`, the kernel's `RASTER_RADIAL`) at each sample's place out
from the row's focal point, as the radial fill program finds it, in the
same single floats.

Advanced text uses the same quads, outlines and cutoff tables as WebGL.
`GlyphInput` copies just the outlines the draw uses, once per outline.
The kernel (`glyph.zig`) fits each pen to its grid, chooses the cutoffs by
size and transformed colour and finds the signed distance to the outline
at the centre of each Flash pixel. A stencil counts only covered samples,
even when the ink is transparent. Masks, blend layers, held layers and
filters use the same commands as WebGL.

For `drawTriangles` meshes the CPU interpolates u·t, v·t and t, then
divides at the Flash pixel's top left. The vertex's depth takes the
place of its colour in the geometry buffer. As in WebGL a mesh in a
stencil contributes only the area its triangles cover.

For a projected object (`PLANE`), the same interpolation reads a
bitmap at the Flash pixel's centre. The CPU first draws its contents
in their own space, including masks, blends and filters. The bitmap
is a kept output. A WebGL view owns its planes on the GPU, so the
companion CPU backend declines that draw without reading back a texture.

`supports` checks the frame's commands and sources. It excludes
depths on ordinary fills, shader fills, shader
filters and blends, a host's image, a kernel's floats and geometry
whose arrays the GPU let go of after upload. A draw
that asks more is drawn as nothing and counted (`unsupported`; one the
kernel refuses, `refused`), for the caller to draw elsewhere or count. It
refuses too what no view draws and the lines' texture would answer
otherwise on the GPU: a line read on no line of its row's or on another's,
smoothed, at the stage's pixel, or set to another size; a ramp's record of
no stops or more than 16; and a textured entry whose row holds a focal
point without `RADIAL_FILL`, which its run's other entries would decide
the program of. An entry whose texture is gone draws nothing, as on the
GPU.

The CPU checks the size of every filtered layer before reading back any
pixels. A distant shadow can make a layer much larger than the bitmap.
The drawer refuses the draw if a layer exceeds 32,768 samples on a
side, an output exceeds 32,767 pixels on a side, or the outputs held
together reach 128 MiB, the size of the render arena. The drawer
converts each output to RGBA in its own buffer and drops it at the end
of the draw, even if a later layer fails.

In a CPU-only view, the registry keeps a texture's pixels after use.
Where the CPU shares a view with WebGL, only WebGL takes the registry
lists. The CPU gets texture removals through `Textures.share` and checks
the texture's generation and version on each draw. Changes include GPU
draws, fills and copies. After upload, `Textures.read` borrows the
texture's pixels from its owner for one CPU draw. `Paints` uses a weak
reference to a bitmap's store and takes its texels as for an upload,
including a readback for a newer GPU copy. It can rebuild a ramp from
its stops and current colour transform. Device text supplies the current
glyph page or the run's image. Host video frames have no pixel source.

In the single-threaded kernel a matching texture in the wasm instance
saves making the upload bytes again. The owner supplies them only on
a cache miss. The instance can also keep up to 4 MiB of immutable
geometry, keyed by handles that change even when a geometry id is
reused. The per-draw transform and colour rows always travel with the
draw. Both caches can give up space when a draw needs it. Texture
copies and gradient ramps belong to one registry. Changing registries
invalidates both, even if the ids and version numbers match.

A snapshot that needs geometry released after upload removes all those
ids, drops stage spans and walks and plans once more. A successful CPU
draw holds the arrays for `RELEASE_FRAMES` after their last CPU use.
The atlas retries release once the hold expires. If the CPU cannot take
a planned draw, `trySnapshotArgb` returns null so the GPU can draw it.
`tests/player/shared-draws.ts` exercises both directions in the same view.

`snapshot` gives RGBA bytes as the interface says; `snapshotArgb`, which
`Backend` has as optional and `RenderView.snapshot` takes where a backend
has it, gives the kernel's premultiplied ARGB words, as BitmapData holds
its pixels, with no swap there and back. The backend is never lost or
stale. Its texture limit
is the kernel's 32768 samples a side unless its `textureLimit` option names
a GPU's, as a view that draws on both passes, so that `drawAlone` takes the
same samples whichever draws. It takes what the registries list as added
and removed (unless `drainsRegistries` is false, for a view whose GPU
backend takes them), reading each geometry's arrays from its registry as
it draws. The kernel's instance is made by a draw and kept till `release`
(or a draw far smaller than a large one before). `tests/unit/render/cpu-backend.test.ts` draws
scene lists built by hand through it.

### Drawing a stage frame in node

The same `cpuDrawer()` can [capture the stage](guide.md#save-a-stage-frame-in-node)
with `drawer.render(player)`. This walks the stage at the SWF's origin,
with its background, quality and focus highlight. The view renders at a
grid of 1, 2 or 4 samples a side. For the final stage image the kernel
averages all the samples with one rounding, as the test page does. A
BitmapData draw or the input to a filter still rounds at each halving.
The CPU stage keeps a multi-fill blend layer on repeated captures.
Drawing it directly after the first frame would skip the layer's
rounding and could change an unchanged image by a byte.

`CpuBackend.execute` resolves that grid in bands. `takeFrame()` transfers
the resulting ARGB array to the caller once. A failed frame, resize or
release leaves no image to take. On an opaque stage the drawer sets the
final alpha to 255 after any erase or alpha blends. The host can keep
the frame or encode it as a PNG. A frame missing device text reports it.
An unsupported command or a refusal gives the host `null`.

A CPU stage keeps filtered pixels by the view's `Keeps` handles for
`COMPOSITE`. A view that walks the same stage clears its dirty flags,
so the previous view checks the last walker before reusing a frame,
its spans or its filters. A failed draw discards the kept outputs.
The WebGL view's companion still leaves that view's handles to WebGL.

### Drawing into a bitmap on the CPU

A host without a canvas can use `cpuDrawer()` from
`@swf2es/player/cpu`. It owns a `RenderView` over a `CpuBackend` and
plans each draw as a WebGL view does. A draw using an unsupported
command produces clear pixels. Device text needs a canvas, so in
node the drawer omits it and draws the rest. Both count towards
`unsupported`. A draw past the texture limit even at one sample a
pixel, or one the kernel cannot take, counts towards `refused`.

For plain source over, `drawInto` can composite directly in the raster
instance. The kernel copies the destination rectangle into scratch
space after setup, resolves each band and composites it with the same
integer arithmetic as `drawBitmap`. It requests writable pixels only
after finishing a draw with ink, so an empty draw leaves shared pixels
shared. A draw of a bitmap into itself sees the store as it was before
the draw. At most 4 MiB of destination pixels go into the instance.
When there is no room, or a draw needs clipping at composition time,
the player composites a snapshot. A colour transform or an outer blend
mode other than normal also uses the snapshot in this drawer; a WebGL view
composites both in the store's texture.

A host can pass `threads` from `nodeRasterThreads` or
`webRasterThreads` to spread large draws across workers. They share
the input and take independent bands, returning a snapshot. The
default runs on the caller's thread. The desktop app gives its automatic
drawer some with `--raster-threads`. See [the thread measurements](cpu-raster.md#threads)
for the cost of the extra instances and where the work pays off.

With no stage frames, the player's frames reach it through `Drawer.frame`,
once each frame played (`Player.tick`): each ends the view's registries'
frame (`RenderView.endFrame`), so that what no draw used lately is let go
of, and after 120 frames with no draw (its own `IDLE_FRAMES`, about 5
seconds at 24 frames a second) its kernel's instance goes. The draw
kernel's idle count (`bitmap/kernel.ts`) is the same number, but counts a
host's `advance` calls, which may play several frames each. Calling
`destroy()` on the CPU drawer stops the workers and releases the view,
including its registries. A later draw starts a fresh view.

### Automatic choice in WebGL views

The default, `drawer: "auto"`, loads a second backend for bitmap draws.
Set `drawer: "gpu"` to skip loading it and use WebGL for every draw. The `drawerReady` promise
reports whether it loaded. WebGL draws until then and handles any
draw the CPU declines. It always draws the stage, including display-resolution
copies of bitmaps.

A snapshot already needs the pixels on the CPU. A plain source-over
draw may keep them on the GPU until a script reads them. For the latter
the view learns from readbacks and uploads, limiting CPU work by the
cost of the fastest recent readback and counting the parts drawn. The [choice and budget](cpu-raster.md#2-where-it-plugs-in)
and [benchmark results](benchmarks.md#bitmap-draws-followed-by-a-read)
describe when switching helps. Hardware GPUs vary in both speed and rounding. A checked view compares each CPU
source to WebGL before composition. Use SwiftShader for this check.

## Alongside

- **Filters and blend modes** are the passes the planner emits: blur,
  glow, shadow, bevel, gradient glow and bevel, colour matrix,
  convolution, displacement map and a Pixel Bender kernel's, drawn to
  match adl. Their shaders and rules are `filter-shaders.ts`,
  `kernel-shaders.ts` and `filters.ts`. A filtered layer is
  measured as PixiJS's filter system measured it (`measure.ts`), since
  the filters' exactness rules were found against that.
- **Text** stays laid out by the player. The renderer sees glyph runs:
  Saffron's quads, or a device text texture.
- **`BitmapData.draw`** plans a scene list into a render target with the
  same planner as the stage. A WebGL or CPU backend draws the plan.
- **Hit testing and bounds** are the player's own maths, never the
  renderer's.
- **WebAssembly** (`@swf2es/native/render`, [its
  README](../packages/native/README.md)): one module, in Zig, which each
  user instantiates apart. Its `Tessellator` fills with libtess2 in
  double precision, a layer in one call, contours whose boxes do not
  touch apart (`apart.zig`), a single convex contour as a
  fan, a thin one that goes once along an axis and back as a strip
  (`monotone.zig`), and any other simple concave contour of at most 64
  vertices by ear clipping after checking for crossings and touches
  (`earclip.zig`). A fill of many contours that cross each other densely
  goes to lyon instead of libtess2 (`crossings.zig`, `lyon.zig`), its triangles checked
  along scanlines before they are drawn (`validate.zig`), libtess2 filling what fails.
  Whatever libtess2 or lyon refuses or fails at goes to bands (`bands.zig`):
  each horizontal band between vertices and crossings filled as disjoint
  trapezoids under its winding rule. Its `LineBuilder` builds a layer's
  lines in one call (`strokes.zig`): triangles along the path for a line
  at whole alpha, an outline filled non-zero for any other. Its
  `BitmapKernel` is BitmapData's convolution, blur family and pixel
  operations on the CPU. The module is required, built with SIMD
  throughout and with no scalar build: there is no JavaScript path for
  fills, lines or those kernels, so an engine without Wasm or SIMD, or a
  page whose policy lacks `'wasm-unsafe-eval'`, plays nothing, and the
  element says why. The GPU calls stay in JavaScript.

## Package

`@swf2es/render` depends on `context3d`, and on `native` for its CPU
backend alone, and knows nothing about AS3, timelines or display objects,
as codegen knows nothing about the runtime. The player depends on it and
feeds it scene lists. Like context3d, its core (scene list, registries,
planner, command buffer) loads no DOM types, and its WebGL backend is a
sub-path (`@swf2es/render/webgl`); so is its CPU backend
(`@swf2es/render/cpu`), the only part that imports `native`, which loads
no DOM or node types either; `tests/unit/boundaries.test.ts` and
[architecture/overview.md](architecture/overview.md#packages) hold it to that.

## Measuring

Use `node tests/player/bench.ts --readback 500 --drawer auto` to time
repeated draws followed by reads. Compare with `--drawer gpu` and
`--drawer cpu` on the same renderer. `--gpu` selects the machine's
GPU. Run `node tests/player/bench.ts --readback 500 --node --threads 0,1,3,7 --digest`
to compare the CPU drawer alone with the same draws on worker threads.
For individual operations,
`node tests/player/raster-bench.ts --before DIR --runs 7` alternates
this checkout with a built checkout in `DIR` and compares pixel hashes.
Use `filtered filtered4` to time a 512 × 512 square with a blur at one
and four samples a side.

Each change is judged by frame time, not by counts:

- median and p95 frame time;
- the walk, planning and submission time on the page;
- the GPU process's time and the GPU's own time;
- upload bytes and memory.

GPU time is measured with the GPU saturated, frames drawn as fast as it
goes, in clock cycles a render: an integrated GPU lowers its clock when
it has less to do, so at a scene's own frame rate its timer hides most
changes. Fewer commands save the GPU process's time, not the GPU's; both
are reported.

The acceptance test is a replay of a busy room, a mostly static scene
recorded from real content: it takes minutes and a private recording,
so it is run by hand. Its measured mix is about 4,650 Graphics a frame,
most of them still; bitmap and gradient fills; some 240 filters, most
with kept outputs; 100 blend layers; and a few masks.

`node tests/player/render-bench.ts <checkout A> <checkout B> --gpu --runs 3`
compares two built checkouts with the same fixtures, alternating A/B then B/A.
Its visible, moving, tenth (a tenth of the branches moving each frame, the
rest still), hidden and cached-filter scenes share geometry across 64
branches of 64 shapes. Thirty frames warm each scene; the measured frames report
render submission time and the display-list walk separately. It checks pixel
hashes at two fixed frames across builds and runs. `--branches`, `--frames` and
`--samples` adjust the workload; without checkout paths it runs this checkout.
Build both trees first, and keep the GPU idle during measurements. JSON on stdout
contains every frame's timing, the GPU name, commits and tracked-dirty status;
the per-run medians go to stderr. These timings are diagnostics, not CI thresholds.

Add `--targets` to isolate MSAA pool churn: 18 varying layer rectangles a frame,
cleared and resolved under the ordinary pool budget. It reports allocations and
framebuffer checks, including startup, and checks resolved pixels. The first and
last frames contain readbacks and are excluded from timing. Scene sample counts
are requested counts; the target fixture reports the supported count it chose.
Both fixtures also report a separate time including `gl.finish()`, so driver waits
are visible rather than attributed to the display-list walk. These deliberately
small workloads measure particular paths, not whole-game FPS.

Add `--rebuild --branches 2048` to invalidate filtered content every frame rather
than reuse cached outputs. This exercises packed content pages and their MSAA
targets; compare at the same sample count on each GPU. Content pages aim for
64 MiB of multisampled storage, while the combined free-target cache keeps
128 MiB past what the last frame drew with. Active targets are outside that
cache budget, and larger individual layers retain their separate-target path.
Ordinary textures may reuse at most twice the requested rounded area, avoiding
oversized clears and MSAA allocations; a filter's, four times.

For each pull request, `tests/player/bench.ts` builds a synthetic scene
and times it. `--vectors N` builds N outlined rounded rectangles with a
translucent circle once, then moves and turns them each frame: it measures
draw submission without rebuilding geometry. `--town N` draws N hairline-outlined characters and
scenery instead, some of them glowing, which is nearer a room's lines and
filters but has none of its bitmap or gradient fills, blend layers or
masks. `--still-crowd N` is a large scene that mostly stands still: N clips of
12 outlined shapes in 8 groups, one in 32 playing, moving a part and
swapping another's shape each frame, about 1% of its objects changing, as
on a busy real-content recording: what the walk costs with spans.
`--still-shapes N` is N distinct shapes standing still, an outline of
curves filled with a gradient and a disc inside it, both lined: what their
geometries hold once drawn, which every run prints (`geometry`: the
registry's CPU copies and the atlas's indices).
`--redraw N` has a script clear and draw N shapes again each
frame, a fill of two curves under a line: what tessellating, stroking and
uploading shapes anew costs. `--checkout DIR` plays another built
checkout's packages on the same scene, for runs of two builds in turn. A
synthetic scene built to the replay's whole mix is still to come. `--gpu` draws on the GPU rather than software GL. A change is measured
on a GPU and on SwiftShader, which CI draws with and a player without a
usable GPU falls back to. `tests/player/draw-counts.ts` keeps GL calls,
sub-draws, binds and uniform calls a frame from creeping up unnoticed
(`draw-counts.json` may only go down); a change that raises them and is
measurably faster updates it on purpose.

`node tests/player/morph-bench.ts --morphs 32 --edges 64 --loop 96 --phases --gpu`
animates curved gradient morphs with outlines. `--unique` gives every instance
its own character; otherwise they share a ratio cache. `--loop 0` visits fresh
ratios, and `--solid --no-lines` isolates fill work. The report excludes three
loops from frame timings, counts cache requests and misses, and measures heap
and backing storage after full collection with the renderer alive. Run
`--allocs` separately for sampled allocation across all frames, including
warm-up; `--counts` also counts fill and line calls into wasm. Compare built
checkouts with `--checkout DIR` using the same harness. Longer loops should
reuse their geometry without increasing retained shapes on fresh ratios.

### The census

`bench.ts --census`, on a synthetic scene or with `--swf`, counts what
each frame asks of the renderer, to say which change has something to
take before it is made (`tests/player/census.ts`):

- **sub-draws by path:** merged into one draw, a multi-draw's, a call a
  fill, the blend program's, meshes, glyphs, stage-sampling fills, and
  everything else (composites, filter passes, shader fills, the stage);
- **fill runs** as `Draws.prepare` gathers them: their lengths, how many
  were merged, and what ended each: a kept or held output's composite, a
  layer begun or ended, a mask, a blend mode, a glyph run or mesh, the
  texture slots, a run's 256 draws. Masks' runs are counted apart;
- **a projection of item 2** of the renderer plan: the runs that only a
  normal-mode kept or held composite came between, joined with it as a
  quad, and how many runs, merged draws and sub-draws there would be,
  against the fills' sub-draws now, masks' left out. It is an upper
  bound: it assumes the merged stream has room (`FillBatches.add` gives
  up when it is full) and leaves out the texture slots, of which each
  kept output would take one of a run's eight, so a scene of many kept
  outputs falls short of it;
- **repeats** among the fills not merged, which instanced drawing would
  draw as one: a fill of the geometry, texture and sampling of the one
  just before it, or of one within 64 before it with no draw between
  overlapping it, and, as a bound, of any fill earlier in the frame;
- **blend layers** drawn direct or as layers, by the draws inside and
  their area, and how many hold what a layer held the frame before,
  still, moved by whole pixels, or by fractions; a kept output inside
  counts by where it is and how it is coloured, and a layer holding a
  filter's output made that frame is not compared. A filtered object in
  a blend mode is one layer, counted with the filter layers. And
  backdrop copies: those made, and of the blends that read what is
  below, how many could share the copy an earlier one made, between
  blends drawn direct alone, as the backend shares it, and past draws,
  masks and composites that do not meet them;
- **the walk:** the objects `RenderView.walk` visited, once each however
  often (an alpha mask, a 3D object's content), and of those how many
  changed (transform or colour, content, children, pixels), how many a
  walk of what changed would visit, and the frames in which only
  transforms and colours did; apart, the objects in the tree it did not
  visit (hidden, masks, which the mask walker walks, a kept output's
  content) and how many of those changed.

What it does not see: 3D objects' planes and `BitmapData.draw` are
drawn through the backend's `run` (`drawPlane`, `snapshot`), not
`execute`, and their passes are not counted; nor is a frame whose run
table did not fit, whose runs `Draws.prepare` did not gather. Each
census is tagged with the bench's frame it was taken in, so one left
out shifts no other, and a run with none counted fails.

It costs nothing outside its runs, as `--counts` costs nothing: the
renderer has no census code. The bench page wraps the view's `render`
and `walk`, the mask walker's `walkMask`, the backend's `execute`,
`blendDirect` and `copyBoxes`, `Draws.prepare` and `gatherRun`, the
merged stream's `add` and GL's binds and draws, on that view's objects
alone and only when `--census` is given, and counts from the scene list,
rows and commands the frame made. It reaches the renderer's private
methods and fields by name, through `censusMethod` and `censusField` in
`tests/player/page.ts`, which throw where a name is gone rather than
count wrong, so a renaming in the renderer is one there too;
`tests/player/census-check.ts` (part of `pnpm test`) runs it on masked
lists, with and without `WEBGL_multi_draw`, and on blends, and holds
the runs it counted to the sub-draws GL was asked for. Its frames'
times include its own work and are not compared with others'.

## Why not Pixi

Until #650 and #651 the player drew with PixiJS, through a fork. Pixi is
a general engine: a scene graph of its own, render groups, instruction
sets rebuilt as the graph changes, pipes and systems behind an extension
registry. swf2es used a small part of it, mirrored Flash's display list
into Pixi's graph to use even that, and spent much of its view steering
Pixi through hooks in the fork.

A crowded room cost in two places under Pixi. Its commands, about 12,700
GL calls a frame, were executed on the main thread of Chrome's GPU
process, which spent some 17 ms a frame on them. Its fill, some 20 ms of
GPU time on an Intel Iris Xe, was mostly multisampling and blend layers
drawn again every frame. Sending fewer commands needs the whole frame
known in one place; drawing fewer pixels needs the layers planned from
it. Pixi spread that knowledge over its systems, pipes and render
groups.

A throwaway prototype (#616) drew Pixi's Graphics and sprites in runs of
its own between Pixi's other instructions. On the busy room it took
Chrome's GPU process from 4.8 to 4.0 ms a render on a discrete GPU, the
GPU's cycles down 8.5%, draws from 1,414 to 1,020 and buffer uploads
from 784 to 51 KB; on a mostly still scene with small edits, frames from
4.1 to 1.0 ms. Most of its work and all of its bugs were in interleaving
with Pixi, so the renderer was built beside Pixi instead, behind a
switch, and grown to completeness in small pull requests (#618 to #649),
with the player's Flash references, the corpus and the draw counts run
with the switch on as well as off. It became the default once every
check passed with it (#650), and Pixi was then removed with its fork
(#651).

Measured on the way, against Pixi:

| | Pixi | swf2es's renderer |
|---|---|---|
| 32 animated characters, GPU: draw calls, frame time | 2,839, 34.7 ms | 2,121, 18.4 ms (#643) |
| the same, JavaScript a frame | 14.3 ms | 3.3 ms |
| busy town (`bench.ts --town 200`), SwiftShader | 141 ms | 110 ms (#646) |

Then, the renderer alone, holding filtered layers on the busy town on a
GPU took its framebuffer binds a frame from 1,300 to 255 (#646) and then
9 (#649), and its GL wait from about 13 ms to 5.9 and then 3.9.

## Next

- **WebGPU,** behind the same command buffer: a span that stands still
  onto a render bundle.
- **Spans across layers, masks and text** ([Spans](#spans)), one kind at
  a time; plans reused only where profiles show the planner hot.
- **Geometry buffers owned by wasm,** so that the module writes the
  atlas's vertices where the backend reads them, only if profiles ask.
- **Known differences from adl,** parked: a filtered object with a mask
  is filtered and then clipped, where adl masks its content before the
  filter; and a filtered layer's edge samples differ from the stage's at
  4 or 8 samples, which `tests/player/filter-coverage.ts` allows a
  quarter of a pixel's coverage for.
