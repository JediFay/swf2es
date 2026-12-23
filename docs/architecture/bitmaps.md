# Bitmaps

`BitmapData` keeps ARGB words in a JS-owned `Uint32Array`. A uniform
bitmap can keep just one word. A single-pixel read can use it directly,
and a clipped fill covering every pixel can replace it. A full overwrite
can even drop shared library pixels without decoding them. Once a caller
has seen the store's own array, a fill updates it in place so retained
views, including subarrays, still see the changes. A shared array stays
with its original owner on the first write. The GPU path tracks its own
newer contents and the fill needed to recover them on context loss.

A clone shares private JS pixels until a write or the first public
array view. A read of one pixel or a vector of values can use the
shared array directly. Exposing `pixels`, `texels` or `readable` makes a
private copy first so a later write still reaches that view. An array
already given out or being written by a bulk input needs an immediate
snapshot. Large clones retain the constructor's allocation check.

Disposal can keep one unshared, unpublished buffer of at most 1 MiB
per module instance. A store of the same size can take it for a fill
or a copy. Both operations overwrite every word before the next read.
A store with an active writer cannot contribute a buffer.

`setPixel32` premultiplies RGB by alpha and `getPixel32` divides back,
with Flash's rounding (Ruffle's `bitmapdata_accuracy` tabulates every
alpha and value). `getPixel` drops the alpha. On an opaque bitmap
ordinary writes set alpha to 255. Some operations, including `threshold`,
`colorTransform` and `applyFilter`, can leave alpha values below 255 there.
Pixel reads, histogram, clone and a plain copy between opaque bitmaps
preserve those words. The screen, comparison, encoding and direct draws
see the colour at alpha 255 (`BitmapStore.drawable`). The store keeps a
versioned copy for that view only when the two can differ.

The constructor accepts a side from 1 through 107,374,182 and at most
536,625,144 pixels. AIR accepts 32,752 × 16,384 and 65,513 × 8,191, but
rejects a bitmap one pixel wider in either case. An invalid size or an
allocation failure during construction raises ArgumentError 2015. A
uniform store can defer allocating up to 64 MiB. A failed allocation
on first use then raises the engine's RangeError.

`dispose` empties the store.
Subsequent reads, including its dimensions, throw 2015. A second
`dispose` does nothing. A `Bitmap` that already held the data keeps its
reported bounds until reassignment and draws nothing. Both operands of
`compare` must be live. A disposed BitmapData passed as a source to
`draw` or `drawWithQuality`, or as the target of `hitTest`, raises
ArgumentError 2005.

## Rectangles and copies

`pixelEdge` rounds each edge independently to the nearest pixel, breaking
ties toward even (`bitmapdata_rectangle_rounding`). It clamps each edge
to ±(2^30 − 1) and maps NaN to the least signed integer. An x of NaN or
infinity covers nothing. An infinite width reaches the bitmap's edge.
`colorTransform` treats a NaN height from a positive top as reaching the
bottom because the height wraps in integer arithmetic. `merge`,
`copyChannel`, `paletteMap`, `threshold` and `pixelDissolve` take a
negative size as the interval it spans backwards (`spanRect`). The
other operations treat it as empty.

Destination, mask and hit-test points truncate toward zero. A NaN or
a value outside the signed integer range lands off the bitmap.
Clipping a source rectangle moves the destination point with it. An
in-place `copyPixels` that moves right and down by at most the size of
its rectangle can also write gaps to the left of or above the source
(`copyGaps`, `bitmap-rects`). The store fills those gaps with opaque
black for opaque bitmaps and clear black for transparent ones.

`copyPixels` composites transparent pixels onto an opaque destination
even with `mergeAlpha` off. In-place copies read rows bottom-up only
when moving down without moving left, and columns right to left when
moving right (`bitmapdata_copypixels_self`). A transparent mask scales
each premultiplied channel by its alpha (256 for 255), shifted down 8.
A gap in the mask leaves the destination alone. An opaque mask has no
effect, including outside its bounds. When the destination also supplies
the mask, some movements require different traversal orders for the two
inputs. The store saves only the rows still needed. Compositing uses
`s + ((d * (256 - sa)) >> 8)` per channel (`bitmapdata_copypixels_alpha_*`).

`merge`, `paletteMap`, `threshold` and `copyChannel` in place visit pixels
left to right, top to bottom. Each reads what earlier writes left behind.
The first two and `copyChannel` divide out alpha only on transparent
stores. They take all four bytes of an opaque store as written and
restore alpha to 255 on the destination. They process four pixels at a
time unless a move right by one to three pixels would change what the
next pixel reads.
A colour matrix processes groups of four from the start of each row.
`pixelDissolve` in place operates on the source rect whatever the point.

A `Bitmap` watches its store through a weak reference held by the store.
A changed version tells the renderer to update its texture. A write
only has to notify a watcher again after the last change has been seen.
`lock` and `unlock` validate the store. Rendering already batches the
writes between frames.

`bitmap/bitmap.ts` holds the store and premultiplied arithmetic,
`bitmap/ops.ts` the pixel operations and `bitmap/pixel-rect.ts` the
clipping and rounding rules. In `@swf2es/native`,
the render module (`packages/native/src/render/pixels.zig`) runs the
loops of `noise`, `perlinNoise`, `copyChannel`, `colorTransform`, `merge`,
`paletteMap`, colour matrices, and eligible copies and thresholds.
It stages bounded bands of rows. `transferRows` moves a contiguous band in
one transfer and copies a strided region row by row. Overlapping inputs
that need Flash's read order stay together or use the store's JS loops.

For repeated tile copies, each aligned row can reuse a typed view of its
source. A table starts only after two passes' worth of rows with the same
layout. It holds views into the live buffer, so changes to the pixels
need no invalidation. The buffer is the weak key. A replacement after
Wasm growth starts a new table. The budget of 8,448 views per realm
covers two sheets of 4,096 rows each and 256 rows of scratch. Reaching
the limit drops the tables, never any pixels.

A trapped band gets one retry in a fresh instance. For `copyPixels` and
`threshold`, JS can then resume at the first uncommitted row. The count
of threshold matches includes only committed bands. Other operations
leave the unprocessed bands as they were if the retry fails.

`setPixels`, `setVector`, `getPixels`, `copyPixelsToByteArray` and
`getVector` process a full-width rectangle as one run and a narrower
rectangle as a run per row. The ByteArray path works on its buffer
directly. The native `words` kernel takes runs of at least 1,024 pixels
four at a time. It sets alpha to 255 on writes to opaque stores,
premultiplies or divides back for transparent ones, and reverses the
bytes of big-endian words. Long runs between Vectors and transparent
bitmaps pass through a reusable 256 KiB scratch buffer. Opaque Vector
writes, short runs and refused work use JS loops. `getVector` allocates
its packed array of doubles at the final length.

If a ByteArray ends partway through a row, `setPixels` consumes the
complete words and throws EOFError 2030. Only complete rows have been
converted. The partial row retains the original ARGB words, even on an
opaque bitmap. When a transparent bitmap holds a channel above its
alpha, AIR divides the channels and combines them with bitwise OR. Any
overflow can set bits in the next channel. The single-pixel and bulk
getters, histogram, comparison and channel operations all see that
colour. Composition can still need saturated channels.

## Pixel operations

The `bitmap-ops` player case and the corpus check these rules against
Flash. `noise` uses Park-Miller's minimal standard generator
(`x · 16807 mod (2^31 − 1)`, a seed of 0 taken as 1 and a negative
seed as `1 − seed`). It draws one value `low + r % (high − low + 1)` per channel
in RGB order, then alpha for a transparent bitmap.

`colorTransform` has width-dependent rounding in 64-bit AIR. From 16
pixels across, complete groups of four use single-precision reciprocals
of alpha. The native module stores the reference CPU's approximations
for all 256 byte values to reproduce them on other CPUs. The tail and
shorter rows use integer division with the reciprocal truncated before
multiplication. Scaling alpha alone scales the stored bytes directly.
An opaque bitmap's RGB is already straight when the alpha multiplier
is at least 1 and its offset is non-negative. `merge` computes
`((s · m + d · (256 − m)) >> 8) & 0xFF` with an unsigned multiplier.
`copyChannel` from more than one channel copies 0.

`threshold` masks both the stored pixel and the comparison value, then
compares unsigned words. A copied miss retains its stored bits. The fill
is premultiplied from SWF 9 on. SWF 8 writes it directly. For an in-place
`pixelDissolve`, AVM1 writes the supplied fill directly at every version
and AS3 premultiplies it. `getColorBoundsRect` masks the stored word and
compares it with the entire premultiplied search colour. An opaque
bitmap includes alpha on both sides. A sole hit at the origin gives
an empty rectangle.

A point `hitTest` on a transparent store compares the entire unsigned
word with `threshold × 2^24` using strict greater-than. At exactly
the threshold, black misses and a nonzero colour hits. Rectangles and
bitmaps compare alpha inclusively. A point on an opaque store can hit
its far edge, and two opaque bitmaps can hit where their edges touch.
A first point, or a second bitmap's point, that would place its bitmap
beyond int's range raises ArgumentError 1508.

`histogram` reuses four sets of counters. A uniform bitmap needs just
four bin updates. The render module counts a large rectangle in bands of
up to 1 MiB. It converts four pixels at once and publishes counts only
when every band succeeds. Small or narrow rectangles, and a scan the
module refuses, take the JS loop. `floodFill` extends horizontal spans, checking
the previous row again only where a span extends beyond its parent.

`draw` moves its matrix in twips in an int, so a pure translation of
NaN, Infinity or past the int's range draws at 0. With scaling it draws
nowhere. A move within 2^30 twips of the ends wraps round to near 0.

`pixelDissolve` visits the rect, clipped to both bitmaps, in Flash's own order, a Galois
LFSR over ⌈log2 w⌉ + ⌈log2 h⌉ bits whose taps for every width from 2 to
26 bits were read off adl, a state standing for (s & (2^bw − 1), s >> bw)
and skipped outside the rect; each call writes numPixels and returns the
next state; every call writes the origin too, 0 starts at the tap, a
seed past the states steps down to them as any state does, its bits
shifted out, or to 0, which writes the origin from then on, a count of 0
or a rect a pixel wide or high gives the seed back, and a count past the
w · h − 1 states a round visits is one round and the remainder, which
gives Flash's seed without its loop (Flash itself takes seconds over
2^31 − 1). `paletteMap` makes each copied pixel the sum, wrapping at 32
bits, of its straight channels' entries in the four tables, a
missing table its channel itself; `compare` is 0 for the same pixels,
-3 and -4 for another width and height, or a new transparent BitmapData
of each differing pixel's colour difference, opaque, or where only alpha
differs of the alpha difference in every premultiplied channel (the
`palette-compare` case).

`perlinNoise` follows SVG's feTurbulence (`bitmap/turbulence.ts`, after
Ruffle's port). Park-Miller seeds four channels of gradients and each
octave takes its own offset. Only the requested channels advance through
the four sets of gradients. TypeScript sets up the tables and `pixels.zig`
computes each sample in double precision. The generated alpha caps each
RGB byte (`perlin-noise`).

A double outside the signed integer range converts to −2^31, as on x86.
Large octaves can take the lattice past this limit. The sum settles well
before 1,024 octaves, so the kernel caps the unsigned count there. A
negative base is taken as its magnitude. For stitching, AIR fits each
frequency to its own side, using the y frequency for both y candidates.

## Drawing into a bitmap

After checking the source, `drawWithQuality` checks the quality name
before the blend mode. Both names are case-sensitive, even for an
empty source. An invalid quality raises ArgumentError 2004 and an
invalid blend mode raises 2008. A BitmapData draw has no blend shader,
so `shader` draws like `normal`.

A `BitmapData` or `Bitmap` source goes straight to `drawBitmap` in
`bitmap/composite.ts`. It uses the CPU and clips the projected outline
to the destination and `clipRect`. Other display objects use the
host's `drawer` to render the subtree through the matrix. WebGL can
composite onto the store's texture or return a snapshot for the player
to composite. A CPU drawer (`@swf2es/player/cpu`) can supply the same
premultiplied ARGB layout, including in node.

### Bitmap sampling

The outline and the image use different grids. `bitmap/draw-grid.ts`
projects the corners through twips and rounds them to subpixels.
The number of samples per side is 1 at low quality, 2 at medium,
4 at high and best, and 8 or 16 for the corresponding explicit grids.
Each subpixel scanline intersects the outline at its upper edge.
Intersections round to the nearest subpixel with ties going to even.
A row has a span of covered pixels and, within it, a span where every
sample lies inside and every tap is available. The interior needs no
per-pixel coverage or clamp checks.

The inverse uses 16.16 steps. For each axis, offset the first sample by
half the length of its step vector and account for a reversed direction.
An unturned draw with an integral inverse origin and a horizontal step
of one texel in either direction uses nearest samples even if the image
stretches or shrinks vertically.
A `Bitmap` brings its own `pixelSnapping` and `smoothing`. With automatic
snapping a near-unit translation can land on whole pixels. With
`never` the outline can retain a partial edge even when the image
itself samples whole pixels. A `Bitmap` of up to 262,144 pixels can
cache a clear-border test on its data. A plain move skips the test.
A blend or tint can trigger it. A later write preserves the decision
and a clone gets a fresh test. Without outline antialiasing a straight
draw rounds its first corner down and its last one up. Under reflection
this can shrink the rectangle to nothing.

When an opaque source holds reduced alpha, a blend or translucent tint
uses the stored value. A blend treats an opaque destination as having
alpha 255 even after an earlier mask lowered it. A normal draw of a
`Bitmap` moved by whole pixels between opaque stores copies all four
bytes. For its `BitmapData` drawn directly, this holds when the two
whole images coincide. With only some scanlines covered, an erase
that clears a pixel restores opaque alpha when each covered scanline
spans the pixel. A horizontal cut instead leaves the previous alpha.

From SWF 15 on, and for a `Bitmap` even earlier, a reduction can use
halved images while both dimensions divide evenly and both rows and
columns of the inverse span at least two source pixels. A small clip
can build only the window it needs. Smoothing uses fixed-point weights.
Complete groups can interpolate in two passes, with a different
rounding order for the tail. At best quality a reduction can average
more than four taps. Edge samples discard missing taps. Interior samples
can repeat the final row or column, so the sampler counts repeated
texels together even for a very large footprint.

For normal blending between separate stores the native `DrawKernel`
stages only the source rows it needs and the destination area.
`draw.zig` interpolates pairs of pixels together. The JS path handles
overlap, other blends, linear-light edges and cases the kernel declines.
Both paths use the same subpixel outline, inverse and colour arithmetic.
The player retains up to 8,192 columns of numeric scratch between draws
and clears references to both stores on return. A nested draw during a
texture read gets its own scratch.

### Display object snapshots

The snapshot renders only the object's bounds through
the matrix, a pixel wider and as far as its filters and those of what it
holds pad them, within the clip and the bitmap, so its cost is
the object's size, not the bitmap's; at 4 × 4 samples a pixel averaged
down, as Flash covers edges at its high quality (`drawWithQuality` takes
1, 2 or 4 for low, medium and high), in a pass of the stage's view of
its own (`RenderView.snapshot`), which leaves the objects' dirty flags
and kept outputs to the stage's. Fills and a Bitmap's texture are the
stage's while current, so a draw of the stage builds no fill geometry;
lines are built at the draw's own scale, and the whole is rendered n
times larger, so curves are no finer than on the stage. The samples are
halved on the GPU till a sample a pixel, and only the final pixels are
read back; a snapshot is composited unscaled at a whole pixel, which
copies each pixel straight. Each halving is exact: a pixel's four
premultiplied bytes fetched, summed and a half rounded up, floor((sum +
2) / 4), so 4 × 4 samples are two such halvings, not one division by 16,
and a draw's bytes follow neither the driver nor which pooled texture it
lands in (`tests/player/halved-draws.ts`). One linear read at the corner
the four share weighs them by a float the texture's size and the driver
decide, and a sum that is a half then rounds either way.

Filters in a draw run at the bitmap's pixels, not at its samples, as adl
filters what it draws into a bitmap at every quality
(`filters-draw-quality`): a filtered object's layer covers whole pixels,
is drawn at the samples, halved to the pixels as the draw's output is,
filtered there at a unit a pixel, and drawn back a texel a pixel, which
the draw's own halving gives back as it is (`planChain`'s `pixel`, the
target's `filterPixel`). Filtered at the samples and averaged, a blur
came out a pixel's box wider than adl's, a gradient bevel up to 19 a
channel off; a colour matrix taking alpha away took less of an edge
pixel covered in part, 24 off; and a convolution, whose taps are texels,
read samples for pixels, 120 off. A draw followed at the display's
resolution (below) filters as the stage shown that much larger does.

### Compositing and overlap

A bitmap draw applies the colour transform to the sampled row,
including the distinction between complete groups and scalar tails in
`colorTransform`. A snapshot of a display object takes a layer tint
instead. At a partial edge `normal` scales the source by coverage and
composites it over the destination. Other modes blend at full coverage
first, then composite the covered part of that result. The linear
quality modes of a `Bitmap` resolve partial coverage in linear light.
`alpha` and `erase` use the source layer as a mask. With bare
`BitmapData` there is no such layer. A fully covered pixel stays as it
was, while the partially covered edge still resolves over the destination.

When a bitmap draws into its own data, a later read can see an earlier
write. Rows advance from top to bottom. Within a row the amount read in
advance depends on the source, blend, smoothing and alignment. For
example, a small opaque `BitmapData` shifted right one pixel can repeat
its leftmost pixel across the row. On a longer row an aligned block of
sixteen source pixels can move together. For an opaque source, AIR can
sample the clamped ends from the outside in before it reads the middle.
On a rotated or sheared blend, it can hold a pixel cut partway across a
scanline until it samples the next such pixel. The runs in between can
already be visible. The player keeps the pending sample in the same row
scratch. `bitmap/draw-row.ts` tracks how far each run reads. Some
transformed self-draws still differ from AIR.

`invert` ignores the source's colour. The other blend modes combine
their products in 255ths and floor once per channel. When overlay or
hardlight chooses its high branch, an exact multiple of 255 gives the
preceding integer. For instance overlay of white on white gives 254
in every colour channel. A draw of a layer on the stage has its own
compositing path.

## Bitmaps on the GPU

The renderer uploads a store's premultiplied ARGB, as it is, into a
texture of its own when a Bitmap or a bitmap fill first shows it, and
again when the store's version has moved since (`scene/paints.ts`,
`storeTexture`). Every Bitmap showing a store samples that one texture,
smoothed or not as each asks.

By default a `draw` of a display object in the normal blend mode goes on
the GPU instead of through a snapshot read back (`RenderView.drawInto`):
the object is drawn as the snapshot draws it, into a layer of its own, as
it may show the store itself, and that layer over the store's texture,
source over, texel for texel. A draw with a colour transform goes the same
way (`RenderView.drawTinted`): the over pass tints each texel first, in
the whole-number arithmetic of the CPU's tint of a drawn layer
(`draw.zig`'s `tint`), so that the bytes are those the snapshot tinted on
the CPU would give. A synchronous readback waits for all the GPU's queued
work, which on some systems takes tens of milliseconds however small the
draw: an icon drawn tinted into a bitmap and only shown is then never
read back. A tint whose multipliers or offsets pass 2²² draws through the
snapshot (`tintFits`), as does a drawer without `drawTinted`.

A draw in any other blend mode goes that way too (`RenderView.drawBlended`):
the over pass reads what is below from its copy, and blends by the formulas
of `bitmap/composite.ts`, products in 255ths floored once, so that its bytes
are the CPU's (`tests/player/blended-draws.ts` compares them in every mode).
It is still a snapshot, read back at once and composited on the CPU, where

- erase or alpha goes into an opaque store, which it leaves holding alpha;
- the tint passes 2²², the store holds alpha or is larger than a texture;
- the automatic drawer has seen a script read what it draws, but for large
  draws WebGL is faster at, or knows nothing yet of so small a draw, or WebGL
  itself runs on the CPU ([below](#choosing-where-to-draw)).

However it was drawn, the texture is
then the store's newest pixels, its GPU copy (`GpuCopy`): shown as it
is, with nothing read back nor uploaded, and kept however long it goes
undrawn. The CPU's pixels are behind it till an operation reads them,
which brings the texture back once (`BitmapStore.readable`).

A read waits for all the GPU has queued, a busy frame's drawing often, and
as long for a bitmap of 20 by 20 as for a large one. A game that draws its
icons into some hundred small bitmaps and copies from each as it is first
needed would wait once for each. So the first read of a bitmap of up to
128 by 128 brings along the others whose newest pixels are on the GPU alone
(`ReadsAhead` in `scene/reads-ahead.ts`): all go into one pixel buffer,
4 MiB at most, and from there with one wait. Their bytes are kept beside the
textures, which stay the newest pixels, and a later read takes them unless
the bitmap was changed since. A script that reads few of what it draws loses
little: 2,048 may be fetched for nothing, then at most one batch in nine reads,
until reads find their bitmaps fetched again. Every drawer reads so, and each
bitmap's share of a batch's wait is what the automatic one takes its read for.

A scroll, a
fill and a copy that only moves whole pixels or replaces them with a
colour run on the texture too (`onGpu`), as copies and clears the GPU
does exactly, so that a SWF that draws and then scrolls on every frame,
or stamps clips into a backdrop, never waits for the GPU. After a fill of the
whole texture, a CPU read can reconstruct its pixels from the remembered
premultiplied colour, even if the context was lost in between. An opaque
store holding alpha, whose pixels read two ways, and a store larger than
a texture draw through the snapshot. A texture not drawn for a while is
let go of, and made again from the store when shown again, but not one
that alone holds what was drawn; after a lost context, every texture is
added again as it is drawn, and what only a lost texture held is lost
with it. Without WebGL, a store is the CPU's alone.

## Choosing where to draw

A CPU drawer can composite plain source over directly in its wasm
instance. It reads the clipped destination and finishes sampling all
sources before writing back to the store. A clear draw leaves the
store's version and any shared pixels alone. A draw with ink takes
writable pixels and calls `changed()` once. The [renderer](../renderer.md#drawing-into-a-bitmap-on-the-cpu)
describes the 4 MiB limit and the snapshot fallback.

With `drawer: "auto"` a view tracks two costs. A script reading
the GPU's newest pixels waits for a readback. Showing the CPU's newest
pixels without reading them costs an upload. After three consecutive
readbacks for the same display object, the fastest sets how many
samples the CPU may draw. Four successive uploads without a read send the work back to
WebGL. A history across draws lets the choice work even for a script
that creates a fresh display object every time. A draw in a blend mode other
than normal is left on WebGL while its pixels are not read, else goes by what
is faster ([Draws in a blend mode](../cpu-raster.md#draws-in-a-blend-mode)). The
[budget](../cpu-raster.md#2-where-it-plugs-in) caps the work at
6 Mi samples per draw, or more where the host gives the view threads, as
the desktop app's `--raster-threads` does, and WebGL is slow.

A new texture version invalidates the rasterizer's copy. For a texture
WebGL has already uploaded, the CPU can borrow the bytes from its owner.
If the owner is gone or the draw uses a feature the CPU cannot reproduce,
the view can still run the plan on WebGL. The choice leaves the stage
and the script's bitmap coordinates unchanged.

## Bitmaps at the display's resolution

Content often flattens vector art: it draws still layers into a BitmapData
the stage's size and shows that through a Bitmap, often unsmoothed, in the
layers' place. Flash stretches those pixels when the stage is shown larger,
and so does the renderer by default, so on a large or dense screen the art
turns blocky beside vectors drawn directly. With `bitmapResolution:
"display"` (RenderViewOptions, the element's `configure`, the desktop app's
View › Sharp Bitmaps), off by default, the renderer shows such a bitmap at
the screen's resolution instead (`scene/display-bitmaps.ts`).

The store itself goes on exactly as with the option off: every draw, fill,
read, copy and filter takes its own way, so what scripts read is the pixels
Flash's would be, whatever the option. Beside it the renderer keeps a record
of a store that was all of one colour (as made, or filled whole) and since
was only drawn into with display objects in the normal blend mode, with no
colour transform or one that changes nothing, and filled: `drawObject` tells
the renderer of each draw once done (`Drawer.drawn`), with the store's
version before it, and fillRect tells it of each fill (`BitmapStore.fillWatch`).
A record stands for the store while the store's version is the one it last
saw: anything else that changes the store (a pixel set, a copy into it, a
scroll, a draw of a bitmap or with a colour transform) leaves it behind,
and the record ends there till a whole fill or a draw into a store of one
colour starts it again. So does a draw whose subtree shows the store itself,
or one that would not draw the same again from the record (below). Reads
change no version and leave the record as it is.

Each frame a Bitmap on the stage shows a store with a record, the walk notes
the screen pixels one of the store's pixels takes there (`DisplayBitmaps.shown`),
the largest where several show it, the others then smoothed down. At the end of that
frame, where the scale is at least 1.1, the record is drawn
into a texture of the renderer's own, made at that scale exactly (2.7 stays
2.7), at most 4, within a texture and 16M texels: each draw as the stage would
draw the art at that scale, lines, filters and text at that many units a
pixel, hairlines a texel wide, at the draw's own sampling rate. Each tile's
sampled layer must fit the device's texture limit and a 16M-texel budget.
Strips spanning the shorter axis replace square tiles when they save passes
and draw at most as many padded pixels. The strip calculation includes the
texture pool's size rounding. Filters read past what they draw. A draw of
objects with filters draws each tile wider by their reach (half a blur's width
a pass, a shadow's distance, those within others added) and composites only
the tile's own texels (`drawIntoTexture`'s margin); where the reach leaves a
tile narrower than 128 texels, the draw goes whole, at fewer samples where it
is large.
Fills fill the texels under them, their edges rounded. From then on each
draw and fill the record follows goes into the texture too, and the Bitmap
shows the texture through a quad of its texels, each 1/zoom of a pixel:
where that lands them one for one on the screen's pixels, on whole pixels
and read unsmoothed, which gives what the stage drawing the same art gives;
elsewhere smoothed. While the record no longer stands for the store, the
Bitmap shows the store as with the option off, its texture let go of. So it
does where the store is shown at about a pixel a stage pixel, and once no
Bitmap showing it is on the stage, whether the walk reached it or, standing
unchanged, took its span as it was. Past the budget, a texture is asked for
again only every 60 frames.

The record is drawn only once a Bitmap shows the store, so what a draw drew
must still draw the same then: content that draws one scratch Shape, changed
between draws, several times before the bitmap is first shown gets no texture,
and its bitmap shows as with the option off. A record that no Bitmap on the
stage shows within 300 rendered frames of its last draw lets go of what it
drew, so a bitmap never shown (a thumbnail of loaded content) does not keep
that content alive; one shown before waits 1,800 rendered frames after it
left the stage. A bitmap whose record let go so, such as a screen cached in
a bitmap, taken off and brought back later, is shown at a texel a pixel, as
with the option off, until a fill of the whole of it starts its record again.

A record can be drawn again only while what it drew would draw the same:
`DisplayObject.invalidate` stamps each object with `pickWork.changes`
(`changedAt`), and a draw's object qualifies while nothing in its subtree is
stamped later than the draw (a visibility change on the source itself is ignored,
as in the original draw), none of the stores its fills sample changed
version, and nothing in it hangs on what lies outside the subtree or changes
unseen: a mask, 3D, a shader, a displacement map or a video. Where it no
longer does, the record ends and the Bitmap shows the store. When the scale
the store is shown at strays from the texture's by more than 0.2 % and holds
for eight rendered frames (a window resized or maximised, moved to a screen
of another density, a Bitmap scaled), the record is drawn again into a new
texture, which takes the old one's place once all of it drew. A record keeps
at most 256 draws and fills; a fill of the whole store starts it again, so a
store cleared and drawn into on every frame keeps one frame's.

A lost context ends every record begun before it, with a texture or not
(DisplayBitmaps' `generation`): what the store's own texture held of the
draws may have gone with it, which no version of the store tells, and the
Bitmap shows the store, as with the option off, till its record starts again.

What it costs: a store's texture takes zoom² times the store's memory, at
most 64 MB, and the textures together 256 MB by default
(`bitmapResolutionBudget`; less where `navigator.deviceMemory` says 4 GB or
less, 32 MB a GB, and 128 MB on a touch-only device), past which more stores
are shown as they are. Each draw the record follows into a texture renders
zoom² times the pixels again, in more tiles for a large store, beside the
store's own draw; each draw into a store with a record walks the drawn
subtree once more to note what it samples. The record is the store's alone
(a WeakMap keyed by it) and holds the objects drawn while its bitmap is shown
or waits to be, so art drawn and dropped lives as long as that; nothing
outside the store reaches the record, so a store let go of goes with its
record and its texture.

## A SWF's bitmaps

A SWF's bitmap characters are `DefineBits` with
`JPEGTables`, `DefineBitsJPEG2`, 3 and 4, and `DefineBitsLossless` and 2.
`format` reads a tag into either compressed pixels or an image to
decode. The lossless formats are pixels, inflated with the zlib `format`
already has, not as the SWF is read but when something first wants them
(a texture, a `BitmapData` of the symbol, a read): most of the bitmaps a
large application's SWFs define are never shown. They are held only
while a store holds them: a store of a lossless bitmap, which nothing
has written, lets go of them once a renderer has made its texture of
them, and inflates them again from the tag, the same pixels, when
something reads them (`getPixel`, a draw, a texture made again after it
went idle or with a lost context, Stage3D's upload). A bitmap a script
or a new store wants again after a collection took its pixels is kept
from then on, being wanted again and again; a texture made again does not
keep it, as one lost context would keep every bitmap shown. A store a
script wrote is its own and never let go of. An image is decoded once, as
the SWF is linked (below), and kept: the browser decodes only
asynchronously, and a script may read a bitmap's pixels at any time.
Format 3 holds a
palette of RGB, or RGBA with the 2 tag, and rows of indices padded to 4
bytes; format 4 15-bit RGB, each 5-bit channel v widened
to v · 8 + 7 and 0 kept at 0; format 5 xRGB, or with the 2 tag ARGB
already premultiplied, which the store takes as it is. The JPEG tags are
an image: the JPEG, PNG or GIF bytes, with a JPEG's stray `FF D9 FF D8`
before its start dropped and a `DefineBits` tag's tables spliced in from
`JPEGTables`. `DefineBitsJPEG3` adds zlib'd alpha, one byte a pixel,
which goes beside the JPEG's colours as though they were premultiplied
already, so a colour above its alpha reads back as 255 (swf2es clamps it
to the alpha, which reads the same and keeps the store valid); a PNG or
GIF in it keeps its own alpha and the tag's is ignored, as Flash ignores
`DefineBitsJPEG4`'s and shows it opaque, though reported transparent. A
PNG's or GIF's alpha is premultiplied with the product floored, and the
bitmap is transparent. The player decodes the images when the SWF is
linked, beside its code, before its scripts run, through a decoder its
host may give and otherwise the browser's: WebCodecs' `ImageDecoder` for
a PNG or GIF, whose frame is copied as it is, straight alpha (its RGBA
conversion goes through premultiplied values and loses low alphas'
colours), and `createImageBitmap` through a canvas for a JPEG, which is
opaque; no JPEG library comes along. Where there is no canvas (node, Deno,
Bun), the decoder is Wuffs' in `@swf2es/native/image`, loaded only there,
whose pixels are Chrome's byte for byte on every PNG, GIF and JPEG tried
(PNG's colour types and depths, palettes and tRNS, Adam7; JPEG baseline
and progressive, 4:4:4 to 4:1:1, greyscale and CMYK), as Wuffs' JPEG
decoder upsamples and transforms as libjpeg-turbo does, but where the
player's premultiplied pixels cannot tell (a tRNS-keyed pixel's colour),
and within 1 a channel for YCCK. It checks a PNG as far as Flash does,
each chunk's CRC through the IDATs and zlib's Adler-32, nothing after the
last IDAT but that a byte follows it, where Chrome passes an ancillary
chunk's wrong CRC and a wrong Adler-32; and it refuses a JPEG without a
scan, as Flash does (the package's README has the rest).
Flash ignores a JPEG's EXIF orientation, as Wuffs does, while the browser
path turns such a JPEG, as `createImageBitmap` does whatever its
`imageOrientation`. Flash is laxer with what is cut short: it decodes a
JPEG without its EOI, one whose baseline scan stops early and a GIF whose
LZW data stops early at their full size, where both paths refuse them,
and refuses only a progressive JPEG cut short; it decodes in part a PNG
whose IDATs stop halfway before IEND or whose last IDAT's CRC is wrong,
the rest transparent, and shows one with a second IHDR or an unknown
critical chunk, all of which Wuffs refuses. Flash's JPEG decoding matches
Chrome's to within 2 a channel at 4:4:4, but at 4:2:0 Flash's chroma is
neither repeated nor interpolated as libjpeg-turbo's is: it is smoother
than both, as IJG libjpeg 7's scaled inverse DCT upsamples it, which a
decoder that gives only pixels or planes cannot reproduce; such a JPEG
differs by some 6 a channel on average and up to 40 at sharp colour
edges, and `DefineBitsJPEG4`'s deblocking is not applied. A decoder of
swf2es's own would close both.
What Flash cannot decode is a bitmap of
0 × 0, not transparent, whose size and `rect` read and which `dispose`
takes, while every other method throws ArgumentError 2015: a corrupt
image, a `DefineBits` without `JPEGTables`, and a lossless tag written
with the short tag header, which Flash refuses whatever its data (the
long header, as Flash Pro writes, takes the same bytes). A class
SymbolClass binds to a bitmap and that extends `BitmapData` is
constructed with a copy of the pixels, the size its constructor passes
ignored (0 by 0 and −5 by 100000 alike); one that extends `Bitmap` gets
a new plain `BitmapData` of them each time. Placed on a timeline with
PlaceObject3's `HasImage`, as Flash Pro places one, a bitmap is a
`Bitmap` of its own copy, smoothing off and pixel snapping `auto`, its
data an instance of the bound class constructed with (1, 1), else a plain
`BitmapData`; without `HasImage` Flash takes the bound class for a
display object's and throws TypeError 2022, which swf2es does too.
A class SymbolClass binds to a `DefineBinaryData` and that extends
`ByteArray` starts with its bytes, at position 0; its instances share
them, each seeing what another writes until one is resized, as under adl
(the `crossbridge-runtime` case). Crossbridge keeps a C program's data
so. That case also has what Crossbridge's start asks of the player: the
domain memory on `ApplicationDomain`, the runtime's one, as avmshell's
`Domain` has it; `Worker.current`, the primordial (`isSupported` is
false, where AIR's is true, as no other worker can start); `Telemetry`,
never connected; and `System.disposeXML`, left to the collector.

## Bitmap and gradient fills

A bitmap fill is a shape's fill of type 0x40 to 0x43 or
`Graphics.beginBitmapFill`'s. Each maps the bitmap's pixels into the shape
by its matrix (a SWF's in twips, so divided by 20; `beginBitmapFill`'s in
pixels, the identity by default, repeating and not smoothed), and
`bitmap-fills` shows what Flash draws: a repeating fill tiles the bitmap,
a clipped one carries its edge pixels on beyond it, smoothed is bilinear
and not smoothed nearest, and a fill whose bitmap the SWF does not
define is solid red. A SWF's bitmap fill is resolved to its bitmap
character as the shape is read, the bitmaps being defined first, and is
drawn from one store made of the character's pixels; `beginBitmapFill`
keeps the BitmapData's store itself, so the fill shows its later changes,
the shape a view of the store as a Bitmap is. The renderer draws a fill
as geometry whose vertices carry where they sample the store's texture,
through the inverse of its matrix (`scene/shapes.ts`), each draw saying
whether it repeats or clamps and whether it is smoothed, so one texture
serves every fill of a store. Without scripts, a SWF's
images are decoded at `start` too, for its bitmap fills. A bitmap line
(`lineBitmapStyle`, a LINESTYLE2 bitmap fill) is filled with its bitmap
as a fill is (`line-bitmaps`, `line-fills`); `lineBitmapStyle` fills the
open line only while it has drawn nothing, as adl does, and takes a
disposed BitmapData without an error.

Gradient fills, a shape's linear, radial and focal ones and
`beginGradientFill`'s, are drawn from Flash's own ramp, which adl gives
pixel for pixel (the `gradients` and `gradient-ramps` cases and
`display/gradients.ts`'s tests): 256 colours, each channel spanned
between two stops in integers, c₀ + ⌊(c₁ − c₀) · j / w⌋ for the entry j
past the stop of a span w wide, alpha too, then premultiplied as
c · (a + 1) >> 8; in linear RGB, spanned in 8-bit linear light, each
byte taken there and back by floored tables, the ends too, which takes
255 to 254. The stops fill the ramp in order, each span one entry at
least, as Flash's loop writes one before it tests: one of no width or
going back takes its first stop's colour, and one ending behind where
the ramp has got to is carried on past its end, each channel wrapped
into its byte; the last colour goes on to the end, and no stops are
black. `@swf2es/render`'s `ramps.ts` builds a ramp so from a record of
its stops, on the GPU (`webgl/ramps.ts`) or the CPU (`rampOf`), to the
same bytes. A
pixel takes entry floor(256 · t), t read at its top left corner, not its
centre; pad clamps, repeat wraps and reflect mirrors t, as a texture's
clamp, repeat and mirrored repeat do with a ramp of 256 texels. So a
linear gradient is its ramp as a texture of 256 by 1, sampled nearest,
through the gradient's matrix (a SWF's square is in twips as its shape
is, so only the translation goes to pixels) moved half a pixel for the
corner. A radial one is not affine: its vertices carry the gradient
square's place, half a pixel back as well, and the fill program finds
each fragment's t from it (`radialPlace`, as `display/gradients.ts`'s
`radialPixels` finds it on the CPU) and reads the same ramp there, so
any spread reaches past the gradient's circle. That path is a program of
its own (`radialFillFragment`), which draws only the runs that hold a
radial gradient's fill (`RADIAL_FILL`): in the fill program, untaken, it
made plain fills slower on Intel's GPUs. The blend program, which draws
a lone fill straight in a blend mode, has a radial variant of its own
that has it (`radialBlendFillFragment`), and the stage fill program has
it too. The half pixel is taken
in the shape's space, so each pixel reads at its corner only where the
shape is drawn at its own size: scaled by s, it reads (s − 1) / 2 stage
pixels up and left of it, where adl reads at the corner still. A radial
one's t is rounded to the nearest entry, round(256 · t), where a linear
one's is floored, and a padded one centred on its circle reads entry 8
at least: adl draws a disc of 8 at its centre, out to where t reaches
it, the same in entries however large the gradient (`radialIndex`; the
row carries that least entry, `Rows.radial`). At a focal point off the
centre Flash draws the last stop, and reads down to 0 beside it. It
keeps `focalPointRatio` in 255ths, a half to even, NaN and what is past
an int as -1, takes them for the 256ths a SWF's are in, and draws none
farther out than 250 of them (`focal-point-ratios`).
Repeating and reflecting radials are not followed so closely: adl's
samples lie some 0.2 pixels left and 0.4 up of the fill program's, and
at the centre of one 8 pixels in radius adl reads entry 14 where the
fill program reads 0. `beginGradientFill` refuses a type but `linear` and
`radial` (ArgumentError 2008) and null colours (TypeError 2007), takes
null alphas as opaque and null ratios as even, floor(255 · k / (n − 1));
arrays of different lengths or a ratio outside 0 to 255 draw nothing,
and stops past 16 are left out. The stage's supersampling softens a hard jump
inside a fill, such as a repeating gradient's seam, which Flash leaves
hard. A gradient line (`lineGradientStyle`, a LINESTYLE2 gradient) is
filled with its gradient as a fill is, its own colour and alpha unused
(`line-gradients`, `line-fills`); `lineGradientStyle` strokes on from
the pen as a new line style does, checks null colours before the type,
and leaves the line as it was for arrays that would draw nothing.

## PNG

`encode` writes a PNG as Flash does: IHDR, one IDAT and IEND, RGBA for a
transparent bitmap and RGB for an opaque one, each colour divided out of
alpha as floor(c · 256 / a) up to 255, Flash's encoder's own rule, which
adl showed for every alpha and value and which is not `getPixel32`'s.
Only what the file decodes to is Flash's: `fastCompression` filters no
row and deflates at level 1, as Flash does; otherwise each row takes the
filter whose output sums smallest, libpng's heuristic, deflated at level
6 where Flash uses 9. A 1080p frame encodes in about 135 ms fast (Flash
about 120) and 520 ms otherwise (Flash 2.7 s), at 1% more bytes than
level 9. The rect is rounded and clipped as other methods' are, and an
empty one is ArgumentError 2006; a null rect or compressor is TypeError
2007, a compressor not an encoder's options ArgumentError 2004; the file
goes into the ByteArray given, from its position, or a new one. The
`bitmap-encode` case traces the file and each refusal under adl; fast
compression's file is Flash's byte for byte, as it is deflated
by zlib itself. `getPixels` and
`copyPixelsToByteArray` write their bytes in one pass. `setPixels` and
`copyPixelsToByteArray` honor the supplied ByteArray's `endian`;
`getPixels` creates a big-endian one with its position after the pixels.
Reads use the ByteArray's DataView without allocating per pixel, keeping
complete pixels and the read position when a later word fails with
EOFError 2030 (`bitmap-pixel-endian`).

## JPEG

`encode` with `JPEGEncoderOptions` writes a JPEG as Flash does, which is
as libjpeg does by default; every choice below was read from the files
adl writes. SOI, a JFIF 1.01 APP0 (density 1:1, no unit), two DQT
segments, the frame, four DHT segments, one interleaved scan, EOI: no
restart intervals and nothing else. Three components at 4:2:0 whatever
the quality. The quantization tables are Annex K's scaled as the IJG
scales them, by 5000 / quality percent under 50 and 200 − 2 · quality
from there, from 1 up and not held to a byte: the luma table under
quality 24 and the chroma table under 20 are written in 16 bits, and the
frame is then SOF1, extended sequential, not baseline's SOF0. Quality 0
is quality 1; one past 100 is RangeError 2006, once the rect has passed,
and the other refusals are PNG's. The Huffman tables are Annex K's,
never made for the image. Alpha is left out: the premultiplied colours a
transparent bitmap keeps are encoded as they are, so what is clear comes
out black. Colours are JFIF's YCbCr in 16-bit fixed point. Chroma is not
averaged down: a chroma block is the 8 by 8 lowest frequencies of the 16
by 16 DCT of its MCU's full chroma, halved, as libjpeg has scaled since
its version 7; averaging in fours instead puts coefficients tens of units
from Flash's where chroma changes from pixel to pixel. The last column
and row are repeated to fill an MCU, and a luma block wholly past them is
the DC of the one before it and nothing else.

The encoder is `jpeg.zig` in `@swf2es/native`, written for this and not
libjpeg's code: the colours are converted eight pixels at a time, and the
DCTs are in floats, eight or sixteen columns at a time, where libjpeg's
are in integers. Both are within a fraction of a unit of the true
transform, so a quantized coefficient differs from Flash's, by one, only
where the true one lies next to a rounding boundary: a flat picture's
file and a picture's at low quality are Flash's byte for byte; of a
picture of gradients and edges, 1 coefficient in 1000 differs at quality
80 and 4 in 100 at 100. A 4800 by 2475 picture encodes in about 80 ms at
quality 80, a tenth of its PNG's time. The `bitmap-encode-jpeg` case
traces each quality's segments and tables, the whole of the files that
are Flash's, and each refusal under adl, and draws the files loaded
back. There the browser's decoder comes between: Flash makes a block's
chroma by a 16 by 16 inverse DCT, the browser by interpolating, which
part by up to 56 on a hard edge between colours; decoded Flash's way in
the unit tests, the files are within 10 of what Flash drew of its own.

## JPEG XR

`encode` with `JPEGXREncoderOptions` writes the file Flash writes, byte
for byte; every choice below was read from the files adl writes. The
codestream is jxrlib's encoder's (`jxr.c` in `@swf2es/native`), set as
Flash sets it: spatial order, one tile, hard tile boundaries, no overlap
filter, every band present, and one quantizer for every band and
channel. An opaque bitmap is 24bppBGR; a transparent one 32bppPBGRA, the
premultiplied colours the store keeps, with alpha interleaved as a plane
of its own in the one codestream. `colorSpace` "auto" is 4:4:4 at every
quantization; "4:2:2" and "4:2:0" subsample chroma as jxrlib does. The
quantization maps to the quantizer index as 2 · q up to 15, q + 18 from
16 to 48 and q + 20 from 49, so 0 is lossless. `trimFlexBits` trims an
opaque bitmap's flexbits, and a transparent one's never: Flash leaves
them whole whatever is asked.

What Flash writes beside jxrlib's codestream is written after it: the
headers' quantizers are one index for all channels (jxrlib writes three
alike), or, lossless, one for luma and one for chroma, both 0; the size is
always 16 bits a side, where jxrlib writes 32 past 255 macroblocks; the
codestream is padded to an even length and the file has one byte past it;
and the container is Flash's own, five tags (the pixel format, width,
height, the codestream's offset and length) and the GUID, no resolution
or metadata. Flash Player loads no JPEG XR, so nothing is drawn. A 4800 by 2475
picture encodes in about 150 ms at the default quantization, twice
JPEG's time, and 235 ms lossless.

The refusals come in Flash's order: a null rect TypeError 2007, an empty
one ArgumentError 2006; then a quantization past 100 RangeError 2006; a
null `colorSpace` TypeError 2007 ("colorspace"), one not of the four
ArgumentError 2004; a `trimFlexBits` past 255 RangeError 2006; and an
opaque bitmap's past 15 Error 3699 with the ByteArray untouched, as
Flash's encoder fails there. 64-bit adl crashes encoding a transparent
bitmap, at least under Wine; the 32-bit adl.exe does not. The
`bitmap-encode-jpegxr` case traces the files and the refusals under adl,
and `tests/unit/player/bitmap/jpegxr.test.ts` holds the files to Flash's
and decodes them through jxrlib's decoder.

## Pixel Bender

A `Shader` holds a `ShaderData`, which reads a Pixel Bender kernel from
its bytecode (`readPbj`, `packages/format/src/pbj.ts`) and gives a
script what adl gives it: the kernel's metadata of the first metadata
opcode (an int or a string, wherever it stands) and its name as dynamic
properties, a `ShaderParameter` for each parameter but the outputs and
`_OutCoord`, numbered in order, with its type's name, its value a copy of
its `defaultValue` (or null) and the second opcode's metadata as Arrays,
and a `ShaderInput` for each image input with its channels and texture
number. Bytes that end inside an opcode are EOFError 2030; adl refuses
much else with ArgumentError 2004, more than Ruffle's parser does: a
version other than 1, a parameter named `name`, float metadata from the
first opcode, a nop with bytes in it, an unbalanced if, and each
operation's register kinds and sizes against a table measured
opcode by opcode (`PBJ_RULES`); it takes high registers, an int sampling
coordinate and a texture never declared, which is error 2167 when the
job starts.

`ShaderJob` runs the kernel on the CPU (`bitmap/pixel-bender.ts`), as
Flash ran Pixel Bender for a job: float registers in float32, ints in
int32, every register zero at each pixel's start but the parameters and
`_OutCoord`, the pixel's centre. Each operation does what adl does,
measured on every opcode in a Vector.<Number> target and matched
exactly: ftoi rounds to the nearest even and gives int's least past its
range, a loaded int keeps 16 bits, comparisons write `i0` whatever their
destination, `equal` and `notEqual` compare scalars alone (of vectors they
are false and true), the logical operations are bitwise, `boolToFloat`
gives the bits of the int 1, `select` takes its first source on exactly
1 where `if` takes any int but 0, dot, distance and length write their
destination's first lane, and min and max return the source for NaN, as
SSE does. A BitmapData samples as its premultiplied bytes times the float
nearest 1/255, its edges clamped; linearly, each axis' weight is rounded
to 256ths, a row and then a column cut to a byte each step; floats
sample with the same weights. Into a BitmapData, which is written whole
whatever the job's size, each float is clamped, times 255 and rounded to
the nearest even, the colours kept to at most the alpha and taken as
premultiplied; three channels are opaque. A ByteArray is rewritten from
0 in its endian, and a Vector.<Number> replaced, to the job's width and
height. A parameter is the `ShaderParameter` of its name where one of its
type is there, else its default; each of its numbers must be a number
(ArgumentError 2004), and an int converts as SSE truncates. A job runs
once (2172 after); asynchronously, it computes at `start` and its
target and `ShaderEvent.COMPLETE` wait for the frame's EXIT_FRAME, as in
adl. adl runs those jobs on one thread and drops a job started beside
another, or the result of one a synchronous job follows; each job here
completes. The `shader-jobs` case draws kernels of each kind against
Flash, and Ruffle's corpus's Pixel Bender tests check the rest.

Where Flash draws with a kernel, the renderer runs it on the GPU: the
player writes it as GLSL ES 3.00 (`scene/pixel-bender-glsl.ts`), a
function `pbKernel(outCoord)` of the interpreter's operations a lane at a
time and in its order, so that a destination its source overlaps reads
the lanes written before, with its quirks (comparisons into `i0`, equal
of scalars alone, ftoi half to even, written out as not every driver
rounds so, select on exactly 1, bitwise logic, JavaScript's pow, atan2 of
-0), its parameters' registers as uniforms. `@swf2es/render`'s
`kernel-shaders.ts` puts it in a program for its use and samples its
images as the interpreter does: bytes times the float nearest 1/255,
linearly in 256ths each step cut to a byte. The pixel's coordinate is
taken from the fragment's centre, as an interpolated one lands a hair off
the half that ftoi rounds. `tests/player/pixel-bender.ts` runs families
of operations and random programs both ways on a random image, the
interpreter the reference: bytes within 2 but where a value lands across
a floor or a comparison, at most one pixel in 200 (none of 48 kernels
passes 5 pixels in 1920, in software GL or on an AMD GPU).

A `ShaderFilter` takes its Shader, which must hold a kernel (2171 as it
is set, TypeError 2007 for null), and four extensions, ints, a negative
one RangeError 2006; Flash Player's playerglobal reaches them through a
private rectangle, `_extendBy`, which the natives give too. A display
object's `filters` refuse a kernel of no inputs (2167), of an output not
four channels (2162), and of an input past the first unset (2164) or a
disposed BitmapData (2015), and take its parameters and images as they
are then, which it draws with until they are set again, as adl does. The
kernel runs over Flash's bitmap of the object, of whole stage pixels
whatever the stage's scale: those its edges touch, and one more right and
down where an edge lies on one, antialiased; those whose centres it
covers at low quality; the bounds out to twips first (`SceneList.wholes`,
`wholeBitmap`). The bitmap's corner is kept uncut (`SceneList.objects`),
so that an object hanging off the stage keeps its coordinates. Its
coordinate is the pixel's centre from the bitmap's corner in stage
pixels, whatever the object's scale or turn; its first input is the
bitmap, transparent past it and past the layer's frame, and the others
clamp to their edges, floats (a Vector or a ByteArray) as float textures,
sampled as the interpreter samples them; it writes the bitmap grown by
the extensions, transparent outside, clamped and each colour at most its
alpha. A filter before it grows what it reads, one after runs on what it
made. Where a whole number of the layer's texels make a stage pixel and
the bitmap's corner is on a texel, the layer is shrunk to one a pixel on
the bitmap's grid, the mean of the texels within the frame, the kernel
run once a pixel and drawn back, as Flash runs it over its bitmap; else
it runs at each texel. A kernel the GPU will not compile, of more than 8
images, or with an image gone, leaves its input as it was, decided as the
chain is planned. Its parameters' ints stay ints all the way, and the
programs of the backend's kernels share one cache (`webgl/kernels.ts`),
their images on units of their own. A shader's BitmapData, Vector and
ByteArray inputs are copied once for each version (a store's version, or
a hash of the numbers) and shared by the uses that take them, kept while
one holds them.

`BitmapData.applyFilter` runs the interpreter (`shaderFilter`), as adl
does, oddly: the first input is the whole source, transparent past its
edges, the coordinate is the destination's pixel's less the left and top
extensions, whatever the rect and point, and what it writes is the
source's size grown by the extensions, from the point less twice the
rect's corner (rounded) and the left and top extensions, clipped.
`generateFilterRect` gives the bitmap's own rect grown by the
extensions, whatever the rect. An opaque destination stays opaque, where
adl keeps the kernel's alpha in its store. The `shader-filters` case
draws each of these against adl.

A `blendShader` set takes the kernel, its parameters and images as they
are then, and sets `blendMode` to "shader", which keeps it through other
modes and back; null is TypeError 2007, a Shader of no kernel TypeError
2007 for its data, fewer than two inputs 2167 and a third unset 2164.
adl blends a pixel at a time: where the object covers anything, its
first input is that pixel of what is below and its second the object's,
coloured, whatever coordinate the kernel samples, which is (0.5, 0.5)
throughout; the result takes the place of what was below, clamped, though
less than opaque, and where the object covers nothing what is below
stays. A filtered object blends as the bitmap Flash keeps of it, over its
whole rectangle, even where that is transparent. The renderer composites
such a layer with a program of the kernel's (`blendKernel`, in
`webgl/composite.ts`), its mode `KERNEL` plus the chain of the frame's
filters that holds the kernel (`BLEND`); a filtered one is drawn anew each
frame rather than kept, as a kept layer's mode is a byte. It blends a
texel at a time, so edges the page draws finer blend there rather than
by Flash's pixel, and adl's bitmap of a blurred object reaches a little
further than the renderer's layer (the `shader-blends` case).

`beginShaderFill` takes the kernel, its parameters and images as they are
then (TypeError 2007 for null, 2171 for no kernel, 2164 for an input
unset); the fill's coordinate is the pixel's centre in the shape's own
space through the matrix's inverse, whatever the object's or its
parents' scale and turn, as a bitmap fill's texels are; a bitmap input
clamps to its edges; colours past the alpha composite as they are, and a
colour transform colours the fill on its straight colour. Each shader
fill is a part of its own (`scene/shapes.ts`), its texels the kernel's
coordinates with a depth of 1, drawn by a program of the kernel's after
the mesh's vertex shader (`fillKernel`, `SHADED` draws naming a
`FILL_SHADER` chain of the frame's filters), the kernel run once a pixel
of Flash's at its centre, as adl draws one. Turned by its matrix, adl's
coordinates lie a fifth of a pixel off that centre, which the renderer
does not copy; at low quality adl also places the shape on whole pixels.
`lineShaderStyle` is checked as adl checks it and the line keeps its
colour, as a gradient or bitmap line does; `readGraphicsData` of a shader
fill, which crashes adl, gives an empty bitmap fill (the `shader-fills`
case).
