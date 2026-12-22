# Colour, blends, filters and masks

## Colour transforms

A colour transform acts on what each shape, bitmap and text field draws
under it, not on a sprite's children composited first, as adl draws it:
each fill's colour, straight rather than premultiplied, is multiplied and
offset channel by channel, alpha too, and clamped to 0–255. An alpha
offset so shows a fill of alpha 0, while a bitmap's fully transparent
pixels stay transparent. A gradient's stops are transformed and its ramp
made from them. Nested transforms apply the child's first, then the
parent's: (c · m₁ + a₁) · m₂ + a₂. The renderer puts each draw's whole
transform, concatenated from the stage down, in its row, and its
programs apply it to the straight colour of each vertex or texel, so the
geometries a character's instances, a font's text and instances in step
share draw under any transform unchanged (`shared-colors`). A glyph's
colour goes into its row too. A gradient's row would transform it pixel
by pixel, clamping after the ramp where Flash clamps its stops: the two
agree but where a transformed stop is clamped, where a fade by an alpha
offset of -128 would flatten the fainter half of a gradient to nothing,
and a brightness offset its brighter half to white; and spanned in linear
light, where the colour changes at all, by up to 18 a channel. There the
part is so drawn from a ramp of its stops transformed, kept by the
transform as by the region, in a row of its own with no colour
(`gradient-color-transforms`: linear and radial fills, a gradient line,
cached, an ancestor's transform, and an alpha mask's own alpha offset,
which drew nothing before). A fill shared by many instances, as a
character's or `Graphics.copyFrom`'s is, may so keep a ramp for each
transform: past eight a fill, the least lately drawn are let go of, but
never one a draw not yet executed names (`Registry.usedSinceDrawn`, which
frames and BitmapData.draw's passes end), whose id a texture added after
would take, nor one the last frame drew, whose draws its spans copy
(`gradient-color-transform-copies`). BitmapData.draw run on a hidden page,
drawing no frames, so keeps eight. Linear light is
`gradient-linear-color-transforms`. Where instances' transforms change
every frame, each frame makes as many ramps, so they are made cheaply and
kept where they cost the least: every gradient's ramp, linear or radial,
is a line texture (`Textures.addLine`), which the backend keeps as a
line of one texture of lines, 256 wide as a ramp is, and which is read
on its line through its row (`Rows.line`) as a texture of its own would
be read, a radial one's at the place the fill program finds for each
fragment. It is held, drawn and let go of by its id as any texture, so
the rule above holds for it unchanged; but the lines a frame set are
uploaded together, and all of them share one of the fill program's
slots, where a texture each ended a run as they ran out. One let go of
is filled again rather than deleted for one made anew. A ramp on a line
is not spanned by the player: its line is given a record of its stops
(`Textures.addRamp`), 128 bytes, and the backend spans it from that. A
frame that sets 16 or more (any, on a big-endian machine) has the lines it set built from their records
in one instanced draw into the lines' texture (`webgl/ramps.ts`), a quad
for each run of lines one after another, not for each line, which
SwiftShader is slow at drawing a quad each; each fragment is an entry
worked out in the integers the CPU's `rampOf` uses, so that a line built
is the bytes a ramp spanned on the CPU would be. A frame that sets fewer,
as most do, has them spanned by `rampOf` into the lines' bytes instead,
uploaded with the other lines, so that it draws nothing more for them;
lines built before that the upload spans are built again. A ramp of a
texture of its own, where the lines are all taken, the player spans
itself.

A filtered object is the exception: adl colours the bitmap its filters
make, the glow and the shadow too, not what they are run on. Its
colour transform from the stage down, or from the filtered object it is
in, is applied by its chain's last pass to the straight colour of each
pixel the filters made, a clear one staying clear, and what is in it is
drawn as though nothing above it, itself included, were coloured. A glowing object faded to an alpha of
0.6 had its glow drawn from its faded shape, 65 off, and offsets left the
glow as it was, 139 off (`blend-filtered-alpha`). A filtered 3D object
is coloured so in its bitmap: one at an alpha of 0.6 drew its glow from
its faded shape, 77 off. Children's own colours, masks, text, bitmaps,
filtered objects in filtered objects,
filters taken off and put on, and the colours that leave one clear, are
the `filtered-colors` case. A colour that changes
draws the output it kept again in the new colour, with no filter run.

Stencil masks ignore their own and their ancestors' visibility and colour,
while retaining ancestor transforms (`scene/masks.ts`, `walkMask`).
`mask-ancestors` checks hidden, transparent and
tinted ancestors, moving them, and removing and restoring the masks against
Flash.

A display object keeps a colour transform a script sets, and `alpha`, in 16
bits a value: the multipliers cut toward zero to 256ths, the offsets to
whole numbers, both wrapped, and 0 for NaN and what an int does not hold.
An `alpha` of 0.4 so reads back as 0.3984375, and a fade by steps cuts at
each. A `ColorTransform` of its own keeps its values as given.
`concatenatedColorTransform` multiplies in the same fixed point from the
stage down, rounding each product down; off the stage it is the object's
own (`color-transform-values`).

## Blend modes

adl composites an object with a blend mode as a layer, its children
together in the normal way, and blends that with what is below, the
stage's colour included, rather than blending each child on its own.
An explicit `layer` with children also applies its colour transform to
their combined pixels, including any graphics on the clip itself. Without
children, it colours its fills individually. A clip cached as a bitmap
(`cacheAsBitmap`) blends a child of a mode other than normal and layer,
however deep, with its bitmap, not with what is below the clip: an
inverted child over a part of the clip nothing drew leaves white, an
erased one clears the clip alone. The view draws such a clip as a layer
of its own where it holds one (`DisplayObject.blendsWithin`, kept as
modes change and children come and go), blended by the formulas, its
clear pixels not taken as a fresh layer's, and coloured still fill by
fill, as adl applies a cached clip's alpha to each child
(`blend-cached-children`). The count also takes in blends that blend in
a layer of their own already, inside a nested cached clip or a blended
container, and invisible ones and masks, so a clip that holds only those
is drawn as a layer that changes no pixel: a target switch and a
composite a frame for each such clip, which a finer count could spare.
`blend-layer-fade` checks an AVM1 timeline's fading layer, and
`blend-layer-colors` checks colour and alpha offsets, adding and removing
children, mode changes and ancestor colours against AIR.

The view writes such an object as a layer of the scene list, which the
planner sizes by what is drawn in it (`@swf2es/render`'s `measure.ts`),
so a layer, a blend's or a filter's, holds what its filtered children
draw past their shapes, as adl's holds a child's glow whole
(`blend-nested`). The backend composites a layer over its rectangle
alone (`compositeLayer`, `webgl/composite.ts`): through the GPU's
blending where it computes Flash's blend (`normal`, `layer`, `add`,
`screen`, and `multiply` onto the stage while it stays opaque), else with
the composite program reading a copy of what is below that rectangle, its
result replacing it; out of a multisampled target, the rectangle is
resolved before it is copied. Over an opaque target multiply's term for
the object where nothing is below is none, and premultiplied it is the
object times what is below plus what is below times what the object
leaves, which GL's blending computes from the target itself, sample by
sample: the stage cleared to an opaque colour stays opaque unless an
erase, alpha or blend shader composites onto it (`Commands.opaqueStage`).
On a busy recorded scene that took 15 of the 34 copies a frame. The formulas are
the composite program's (`packages/render/src/webgl/programs.ts`).
Multiply, screen, lighten, darken, difference, overlay and hardlight are
the separable blends of the straight colours, composited source over;
`add` adds and `subtract` takes the object from what is below, each
clamped, subtract's alpha the sum of the two (over a filtered layer's
clear ground adl leaves the object's alpha in black); `invert` inverts
what is below as far as the object covers it, ignoring the object's
colour, the clear part of what is below to white; `alpha` and `erase`
scale the layer below by the object's alpha, or by what it leaves, only
where the object has any. In a layer drawn for its blend mode alone, of
no filters, alpha mask or cached bitmap (`SceneList.fresh`), adl draws an
object as it is, in any mode, over a pixel nothing in the layer has
drawn, so an inverted shape in an inverted clip shows; over one drawn
and then erased it blends by the formula. Erase and alpha mark such a
pixel clear but for a red no premultiplied colour has, which the
composite drops (`blend-nested-invert`). adl shows a pixel one object
alone drew as that object is, but what is drawn over it later reads it as
the object's mode would have left it over nothing: an invert's as white,
a subtract's as black, an erase's or alpha's as clear, at its alpha, and
a multiply's, a difference's or any separable mode's as it is, which is
what those leave over nothing. An opaque invert over an opaque inverted
square so leaves black, over one of half alpha mid grey, and a
difference over it the inverse of its own colour (`blend-fresh-stack`,
in layer, inverted and other clips). A pixel holds four bytes, the colour
shown, with no room for how it reads where it is opaque, so the planner
tells a blend instead (`measureLayers`, `SceneList.below`): where all that
lies under it in the layer are blends of one of those modes, none meeting
another there, every pixel under it that was drawn was drawn by one of
them alone, and the program reads it so (`BELOW_STEP` in uMode; normal,
add and screen then read it too, through a copy). Under anything else,
a plain draw or objects that meet, it reads the pixel as it is stored, as
does a normal shape drawn over it, which GL's blending draws: those adl
draws otherwise are the known gap `blend-fresh-stack-gap`. A filtered
child's output, drawn anew, held or kept and composited again on later
frames, carries the hint in its composite's mode (`modeWithBelow`), and a
cached child of fills blended as a group takes it as a layer does
(`blend-fresh-kept`, its filtered children redrawn each frame to be held).
Where its front is clear a layer keeps what is under it, as adl does
under a shape's, but adl reads the pixels under all of a bitmap so. The
bitmap of a filtered object's filters is one: a filtered layer whose
padding is that bitmap's on every side (`SceneList.solids`: a blur of a
pass or more, or an outer glow, shadow, bevel or gradient one cast nowhere,
reaching alike each way, or a colour matrix) composites its clear pixels as it does the rest
(`SOLID_FRONT` in uMode), so a blend over an inverted shape reads it as
white under a glow's clear edge, and a child in alpha mode clears what is
under all of its bitmap (`filter-bitmap-clear`). The gap between a cached
clip's fills, which adl reads so too, is the gap `blend-fresh-kept-gap`,
beside edges placed between pixels or turned that adl draws otherwise in
any clip. An `erase`
or `alpha` blend outside any layer clears what it covers of the stage, as
adl does, which the blends after it read: an opaque canvas keeps no alpha,
so without multisampling such a frame is drawn into a layer the canvas's
size and copied onto it (`stage-erase`, `blend-direct-clear`). The `blend-modes`
case draws each over two grounds against adl, and `blend-formulas` puts
each mode's formula against adl, at five alphas over five grounds,
unfiltered and through a filter. `blend-drift` moves a blend a quarter
pixel a frame at a zoom that gives no whole resolution, which must not
shake what shows through it; `blend-edges` draws blended objects past
the edge of what they are drawn over; `blend-antialias` draws nested
blends, a blurred child of a blend and blends past the stage's edges
multisampled. `blend-kept` keeps blends still, moved, recoloured, with a
child moving, over a ground changing under them, inside a filtered
sprite and with a filter of their own, and `blend-kept-antialias` the
same multisampled; `blend-outside-mask` masks a blend from outside it,
and `blend-subpixel` moves one by part of a pixel. A Pixel Bender blend
shader composites by its kernel ([bitmaps](bitmaps.md#pixel-bender)).

## Filters

A filter object keeps its values as adl converts them, in a record of its
kind's (`display/filters.ts`): blurs clamped to 0–255, NaN kept; quality and a
convolution's size whole and clamped, to 15; alphas in 255ths; colours 24
bits; strength in 256ths, to 255; an angle within a turn either way,
through radians and back; a convolution's divisor, bias and matrix, a
colour matrix and a displacement's scale as floats, the colour matrix 20
values and a hole in it 0; a gradient's stops at most 16, its colours
setting their count, its alphas filling to it with 1, its ratios making it
fewer; a number past an int's range, as x87 converts it, 0. A display
object holds records too, from its `filters` or a PlaceObject3's list (a
bevel's highlight before its shadow, as adl reads it), and gives copies
back, so `filters === filters` is false and a filter changed after it was
set changes nothing. BitmapFilter is abstract, and restricted: a script's
class extending it is refused, while one extending a filter of
playerglobal's is made.

`BitmapData.applyFilter` runs on the CPU. The player
(`bitmap/filters.ts`) clips the output and passes bounded regions to
`@swf2es/native/render`. A filter can read beyond the source rectangle
up to the bitmap edge. An opaque destination refuses glows, shadows,
bevels and gradient filters with IllegalOperationError 2077.

`generateFilterRect` scales each blur width by half of the spread for
its quality, using Ruffle's single-precision factors (1.0, 2.1, 2.7,
3.1 … 7.0). Values below one count as one. A blur rounds up from a
quarter and the other filters round to the nearest with ties to even
(the `rect` lines of `apply-filter`). A shadow, including an inner one,
extends the rectangle by its whole-pixel offset, rounded down after
conversion to 256ths. The opposite edge moves by at most the added
spread. A bevel adds the magnitude of the offset on both sides.
At high qualities the rect is less than the
passes' reach, and cuts what they spread.

`BitmapData.applyFilter` with a `BlurFilter` uses a box with fractional
weights at the ends. It does all horizontal runs before any vertical run,
truncating to bytes after each one. The outer tap is truncated to 64ths
for widths below 2. Doubling the width halves the precision until only
whole taps remain at 64. A width of 64 therefore averages 63 pixels.
The filter rectangle still uses the requested width. The input depends
on the destination.

- If the expanded rectangle covers the destination and each box fits at
  least twice in its expanded dimension, AIR first positions the source
  on the destination. A transparent source composites onto an opaque
  destination in this copy. The uncovered margins clear before it copies
  rows from top to bottom, observable on a shifted in-place blur. Each
  run repeats the destination's edge and caps its box width at half the
  dimension it crosses.
- Otherwise the blur reads beyond the output by the reach of all its
  runs, with clear pixels beyond the source bitmap. A gap between the
  expanded rectangle and the destination causes IllegalOperationError
  2077 in AS3 or a return of −6 in AVM1. Touching an edge succeeds.

Either way, the blurred words keep their alpha on an opaque bitmap.
The stage's own blur still alternates its axes. The native bitmap
kernel (`blur.zig`) keeps two lines of scratch and sums the four
channels in parallel. For small integer divisors, multiplying by a
rounded-up reciprocal gives exactly the truncated quotient. Other
weights use double precision. Internal tile edges have the full
neighbourhood of samples so they cannot affect an output pixel.

A glow blurs the source's alpha, or 255 minus that alpha for an inner
glow. A drop shadow samples the result at an offset. AIR rounds each
coordinate to the nearest 256th of a pixel, with halfway values going
to the even integer. Of the four bilinear weights it truncates three
to 256ths, leaving the rest for the upper left sample. For example, a
white pixel casting an unblurred black shadow four pixels away at 45°
leaves alphas 6, 35, 35 and 176 across four pixels.

For `generateFilterRect`, the offset behaves as a signed 32-bit number
of 256ths with a bias of 256 pixels. Truncate the biased value to whole
pixels and remove the bias. For example, −255.5 and −256.5 both place
the shadow at −256. A rounded offset below −8,388,864 or at least
8,388,352 lands at −8,388,864.

The blurred value times strength, truncated and capped at 255, masks
the already premultiplied filter colour. Each byte, including alpha,
is rounded after masking. An outer glow lies behind the source.
An inner glow lies over the source's straight colour, retaining the
source's alpha when premultiplied again (`inner-glow-transparent`).
Both blend as `copyPixels` does. Knockout masks the glow again with
the source alpha for inner, its complement for outer. A shadow with
`hideObject` leaves the masked shadow alone for inner, the entire
shadow for outer.

A colour matrix maps straight channels. Within AIR's fixed-point range,
its coefficients are in 2048ths and offsets in quarters, rounded to
even at ties. Each row starts with groups of four. In each pair, a
partially covered pixel keeps seven fractional bits in its straight
channels, and two clear pixels use the constant fill. The tail uses
whole bytes. Outside the fixed range the mapping and premultiplication
round separately. The identity matrix copies the stored words.

A bevel takes two samples of blurred alpha at opposite offsets. The
forward sample uses the same four weights reflected about the centre,
so its lower right receives the remainder. The sign of the difference
selects the highlight or the shadow. Its magnitude times strength
masks that colour as for a glow. An inner bevel lies atop the source's
straight colour, an outer one behind the source and a full one over it.
Knockout leaves the layer alone, masked to the source for inner or to
its complement for outer.

A gradient glow uses the shifted blur times strength, capped at 255,
to select a colour from a 256-entry gradient ramp. A gradient bevel
uses the signed difference times strength, clamped to ±255. It selects
entry `floor((d + 256) / 2)`, so two equal samples select the middle
even beyond the source. Both filters place their layer as a bevel
does. The ramp can contain colour at zero, so the filter can fill
its entire output rectangle.

A displacement map moves each pixel of the source rect by the
map's channels there, read unmultiplied, the map placed at the rect's
corner and its point, the one named channel less 128 times scale, in
256ths toward 0 (none named, or several, moves nothing); it reads the
source between pixels, the four corners' weights in 256ths each
truncated; past the rect as the mode says: wrapped, clamped, its own
place where the whole pixel it lands on is past it (ignore), or the
filter's colour; where the map is not, or there is none, it keeps its
own. Its rect grows by a quarter of each scale, whole, and none with no
map; `generateFilterRect` takes any filter's rect within the bitmap first,
and a displacement's result, and an inner glow's, shadow's, bevel's or
gradient filter's, within it too. adl keeps each part of a shadow's or a
bevel's offset in 256ths in an int: 2^23 − 1 or more wraps round to
−2^23 − 256 and less stops there (`shadowOffset`), so the rect reaches
−8388866, as Infinity's does; and its angle is 6.79e-9 radians off, so the
offset grows across the axes as the distance does, 4e9 at 0° reaching 30
up (fitted from 5e5 to 1e11, taken from where it comes to a 512th). An
outer shadow or gradient glow cast past the wrap writes its rect empty,
the source too; a filter rect past the buffers adl makes is refused, 2015
for an outer shadow or gradient glow (1e5 at 45°, or 8e9 at 0° as the
part across grows), 2077 for an inner bevel and 2015 for an outer or
full one, which is refused with 2077 from 2^31 / 10 pixels already; and a
distance or angle of NaN
refuses an outer shadow and is none for the rest (`filterRefusal`). Cast some 2^15 pixels left or up, adl draws
an outer shadow in pieces as its 16-bit sums wrap, which swf2es leaves.
However far the offset, the work is what the destination shows: the
alpha read from the offset is blurred where it is read, not over all the
offset spans (the `filter-distances` case). An inner filter writes its
rect as generateFilterRect gives it, the rect within the bitmap grown
and kept within it, and adl moves it by that rect's corner from the
source rect's twice: the source rect (8, 8) at (10, 10) of an inner glow
reaching 2, whose rect is (6, 6), writes at (6, 6), not (8, 8)
(`apply-filter-inner`, every inner filter from a rect inside the
source's content, past its edge and past the bitmap's, to the bit; it
wrote the grown rect where an outer filter's goes). A displacement map
writes the rect alone: adl, displacing a rect moved elsewhere, fills its grown rect from
the rect's corner, shifted, and into an opaque destination leaves alpha,
quirks swf2es does not take on. The map is read as it is when applied.
The `apply-filter` case matches adl's numbers to the bit.

A convolution grows the rect by half its matrix, rounded down, each way.
Its taps read the source's straight colour, unmultiplied as getPixel32
does, past the source rect too: only past the bitmap's edge does a tap
take the nearest edge pixel, or with `clamp` false the filter's colour.
The kernel is not flipped: tap (i, j) of a matrix x by y reads the pixel
(i − ⌊x/2⌋, j − ⌊y/2⌋) from the one it makes. The sum is divided (a
divisor of 0 counts as 1), the bias added, each channel clamped and
truncated; `preserveAlpha` keeps the source pixel's alpha, else alpha is
summed as the colours are; the colour is then premultiplied by that
alpha as setPixel32 does, or kept straight in an opaque destination.
adl takes another way for a 3 × 3 kernel of whole weights whose positive
and negative sums each stay within 127, with a divisor from 1.1 (all
weights positive) or past 2.0001 (any negative), at pixels whose taps
all lie in the bitmap: in fixed point, the integer sum times 65536 ÷
divisor, truncated, plus one, wrapped to a short, shifted down 16 bits,
the colour premultiplied truncating. The wrap makes a divisor of 1.1 to
2 turn and shrink the weights (by 2 they negate), and that way's last
tap reads the centre pixel, not the one right and down of it. Both ways
are in `bitmap/filters.ts`, and the `convolution` case matches adl's
numbers for each, to the bit. A matrix with no taps (0 by anything, the
default filter's) copies instead: as much of the source as the grown rect
is big, from the source rect's corner, to the grown rect's corner, over
an opaque destination's pixels; what lies past the source stays as it
was.

The renderer draws a display object's blur, glow, drop shadow, colour
matrix, bevel and convolution as adl does, before its blend mode: the
view works out each filter's values, padding and insets
(`scene/filters.ts`, with the rules `display/filters.ts` and
`bitmap/filters.ts` share with applyFilter), and `@swf2es/render` runs
them as passes (`filters.ts`, its shaders in `filter-shaders.ts`, run by
`webgl/filters.ts`). A blur is
a box blurX by blurY pixels wide, the pixels at its ends weighted by how
much of them it covers, run `quality` times each way and truncated to 8
bits each time, so that blur 2.5 weighs 0.3, 0.4 and 0.3, and the filter
reaches quality × blur / 2 pixels out. A glow is the object's alpha so
blurred, times strength (clamped to 1) and alpha, in its colour, drawn
behind the object, or, inner, one less that inside it over the object,
times its alpha, and the object's colour under it times one less the
glow's own alpha, not that times the object's; knocked out, the object
is left out. A drop shadow is a glow from
distance × (cos, sin) of its angle back, and with `hideObject` drawn
alone. A bevel is the object's alpha so blurred, read at its offset on
and back, as applyFilter has it, each pixel evaluated once at its centre;
a gradient glow and a gradient bevel pick from their table, a texture
256 wide, and draw only within the filter's rect of adl's bitmap of the
object, its pixels and one more right and down. A displacement map
reads the object's pixels as applyFilter reads the source, with the map
as it was when the object's filters were set, as Flash copies it then
(reading them back gives the live map, and setting them again takes it
anew); one with no map makes no pass. In colour mode it fills half the
scale round the object with the colour, as adl draws it.
A colour matrix maps each pixel's straight colour, offsets in
255ths, transparent pixels within the object's bounds too. A convolution
filters, as applyFilter does, a bitmap of the object's pixels and one
more right and down, its edge pixels clamped or coloured past that, and
draws the rect so grown; each pixel's texels read its centre alike. One
with no taps moves the object up and left by half the other size, a
single tap there. (adl's copy then reads a row past its bitmap and draws
what memory lies there; swf2es leaves that row transparent.) Blurs and
distances are in pixels of the stage: a glow on an object scaled twice
reaches no further than on one at its size, as adl draws it, but on a
stage a host shows at three times its size it reaches three times as
many screen pixels, as Flash Player draws a stage zoomed in its window,
measured for a blur, a glow and a drop shadow at zooms of 2, 2.8 and 3
(under exactFit each axis by its own zoom, where swf2es takes the
stage's x scale). adl cannot show a stage zoomed, so the
`zoomed-filters` case is drawn at the zoom and compared with adl's frame
of the SWF built that many times larger, filters and all, which matched
Flash Player's zoomed frame. Each chain keeps the units to a stage pixel
it was made for and is scaled again when they change, though its object
was off the list then; its padding is the reach in those units. A blur
drawn outside the object reaches as far as the bitmap adl draws it into
on the stage, which a child in alpha mode shows by clearing it: a blur
filter's as far as its rect, which its passes' spread keeps short of
their number from quality 3 (8 at quality 3 reaches 11, not 12), and a
glow's, shadow's, bevel's or gradient one's that spread rounded half up
where generateFilterRect rounds it half to even, a pixel past what a glow
draws at quality 1 (4 reaches 3 there and 2 in the rect). One cast
reaches further between pixels than its whole pixels say, as a gradient
glow cast 4 at 45° does (`gradient-draw`), so a shadow, bevel or gradient
one cast pads its passes and its distance as an inner one does, and one of
no passes, which leaves its object as it is, pads nothing. That bitmap
starts on the stage pixel the object's left edge lies on and is as many
pixels wide as the object, rounded up (`filteredRect`): a square of 10 at
x + 0.3 covers x to x + 10, one of 10.9 at x, or one turned or scaled,
a pixel past the one its right edge lies on. adl leaves out what of the
object falls past that before it filters it, which swf2es does not yet
(the gap `filter-bitmap-clear-fractional`). A stroked shape's bitmap
reaches a pixel further right and down in adl: a gap from before. A
script's mask clips what the filters run on, so their bitmap is the
masked object, padded (see [Masks](#masks-and-scroll-rectangles)). A blur's
box steps a texel of its input, blur × texels to a stage pixel wide:
stepping a stage pixel's texels instead, on a stage shown at three times
its size, it strode over texels past its padding and cut a soft shadow
off square (the `blurred-shadow` case). A
BitmapData's pixel is a screen pixel to a draw into it, rendered at its
samples a side. So is the stage's where the host draws each pixel as
samples a side that it averages, as the test page draws Flash's grid at
zoom 1 (`screenScale`): each filtered layer is halved to the pixels,
filtered there and drawn back, as in a draw ([bitmaps.md](bitmaps.md)),
since Flash filters a half-covered pixel once, covered in part. Filtered
at the samples and averaged, an alpha offset after a thin glow filled a
corner pixel's clear samples black where Flash's took the glow's colour,
23 a channel off (`filter-chain-edges`). A host that draws a pixel as
one, multisampled, filters at it as it is. The object goes into its filter layer multisampled as
the target is, as a filtered caption's edges would otherwise be stepped
beside its unfiltered neighbours' smooth ones; the passes themselves
draw single-sampled ([renderer.md](../renderer.md#the-backend)).

As Flash caches a filtered object as a bitmap, an object's filters run
as one chain whose output is kept (`scene/filter-layers.ts`, `keptOutput`, `@swf2es/render`'s
`Keeps`) and drawn again until what it was run on changes: the object or anything below it, its
transform other than a move, or how much of it the screen shows (its
colour colours the output as it is drawn). Filters set again with the values they had,
as a tween writes them on each frame or a script sets them from their
own, keep the chain and its output; a displacement's map is the same only
as the same object, which setting it again takes anew (`filterPlans`). A wide blur's
passes read blur × texels to a screen pixel a pixel, over an area grown
by its reach, so their cost rises with the cube of the texels to a stage
pixel; kept, a still object costs one copy a frame. Where there are more
texels than one to a stage pixel, a blur's and a glow's or shadow's runs
go coarser (`blurShrink`), each way on its own, so that a streak 68
across and 5 down goes coarser across alone: whole times, to a texel a
stage pixel at most, the input averaged down first and the result drawn
back between texels. What bends sharply is then off by a part of a coarse texel, which a
glow's strength multiplies: a single box bends at its ends, so it
shrinks only when wide for its strength, while two boxes or more bend
smoothly, so a glow 27 wide at quality 2 runs at a texel a stage pixel
on a screen of three. Against the full runs, on a stage shown 1.5 to 3
times its size, no channel moved more than 5, and the `wide-filters`
case holds it to adl at three times; at a texel a stage pixel nothing
changes. Bevels and the gradient filters, whose difference of two reads
strength multiplies, keep every texel. A blur of none, which an
animation's placements carry by the hundred, takes no pass in its chain,
though it pads as before. A kept output moved is drawn at the new place to the
whole texel, its content where it fell within a texel when it was
filtered. adl moves its bitmap by whole pixels where swf2es moves by
whole texels, which differ only where a pixel is drawn as several samples,
as the test page draws Flash's grid: the `filter-retween` case moves by
whole pixels. One that changes frame after frame is filtered straight to
the target, with no copy kept, and a view drawn once keeps none. adl leaves
some changes undrawn: a child moved within its parent's bounds shows in
its capture where it was as well as where it is, and a mask from outside
the object that moves leaves it clipped as it was. swf2es draws the
child once, where it is now, and also keeps the output for such a mask,
unless the object's bounds change with it. A filtered layer is measured
by what is drawn in it, cut to the target, out to whole pixels, then
padded (`@swf2es/render`'s `measure.ts`), the rules the filters'
exactness was found with; where nothing is drawn in it, it draws
nothing. Filtered layers that hold only draws, masks and other such
layers, not kept, are drawn ahead of the stage, a level at a time, and
their passes in waves ([renderer.md](../renderer.md#the-backend), held
layers).

### Native CPU filters

BitmapData's convolution, blur, glow, drop shadow, bevel and gradient glow
and bevel are computed on the CPU by `@swf2es/native/render` alone: AS3's
and AVM1's `applyFilter` call the one `BitmapKernel` of their realm
(`bitmap/kernel.ts`), made at the first filter that needs it, a worker's
in its own. A trap is tried again in a new instance, and where that fails
too, nothing is written. The player works out what a destination shows
and a shadow's or a bevel's offset; the kernel's wrapper, the blocks each
reads, in tiles over a large rect, so that its scratch stays small for any
bitmap Flash allows. It takes values only within the ranges the player's
filter objects keep, and refuses others; the player brings a filter from
a SWF's tags (filterOfSwf), whose passes, blurs and strength may lie past
them, within them first: passes to 15, blurs to 0 through 255, a negative
strength none. The colour matrix also runs in the module (`pixels.zig`).
Displacement maps gather the source pixels each tile needs, including
distant samples, for the kernel in `displace.zig`. The JS the player had is kept as the kernels'
reference in the unit tests (`tests/unit/player/bitmap/convolution-reference.ts`,
`blur-reference.ts`, `pixels-reference.ts`), which hold the kernels to it
bit for bit (`native-bitmap.test.ts`, `native-blur.test.ts`,
`native-pixels.test.ts`).

The native package depends on no other package and loads no DOM or node
types. The kernel receives numeric records and premultiplied ARGB pixels.
Only the required rectangle and convolution halo cross into Wasm; the
result is copied into an owned Uint32Array before existing clipping and
destination writing. This preserves self-filtering and notifications, and
allows later calls, memory growth or disposal without invalidating results.
Strict double arithmetic preserves coefficient order and Flash's fixed-point
3×3 convolution quirks. The module, `render`, which it shares with the
renderer's tessellator and line builder, uses wasm SIMD and has no
scalar build: every current browser ships SIMD, and an engine without it
refuses the module as one without Wasm does, where nothing plays, as
fills and lines need it. Trapped instances are dropped;
ordinary rejection can reuse scratch. Scratch has a 128 MiB absolute limit;
instances above the default 8 MiB retention threshold are dropped after a
call. Each user of `render` instantiates it apart, with its own memory and
lifetime.

## Masks and scroll rectangles

A mask clips what it masks to where its fills are, as adl draws it: the
fills alone, whole, whatever their alpha, the object's alpha and colour,
or `visible`; lines draw nothing, and a Bitmap clips to its rectangle,
transparent pixels and all. Masks nest, each clipping inside the other.
A timeline's mask is a child placed with a clip depth: it is not drawn,
and it clips the children after it in render order until one placed at a
depth beyond its clip depth. A child a script puts among them, or after
them where nothing deeper ends the range, is clipped with them. Removing
the mask ends the range. `mask` set on an object makes the
other object its mask: not drawn, wherever it is. On the display list it
clips through its own place there. Off the list it clips through its own
matrix, taken in the stage's space. One mask clips one object, so
setting it on a second takes it off the first, whose `mask` is then
null. Neither kind changes bounds or `width`, and a shape hit test
follows `mask` but not a timeline's masks; a mask, a script's or a
timeline's, is never hit by a shape test, nor is what is in it (the
`scale9-hits` case), and a Bitmap, masking or not, is hit over its whole
rectangle. The view writes each mask
into the scene list as a stencil: its drawing between a push and its
use, then what it masks, then a pop (`scene/masks.ts`, `walkMask`), a
timeline's range so clipped by its clip-depth child, and a mask's lines
left out. A text field as a mask is still to come. What would clip a
mask's own coverage (its own mask, scroll rectangle or a field's gutter)
is drawn without, and counted (`unsupported.masks`).

A filtered object's own mask, a script's, clips the object before its
filters run, as its scroll rectangle does, as adl draws it (the
`filter-masks` case): its filters' bitmap is the masked object, padded,
and a glow or a shadow follows the masked outline past the mask. The
view writes the mask inside the filters' layer, and draws it only when
they run; their kept output is made anew when the mask moves against the
object or anything in it changes (`keptOutput`), but not when the two
move together: a translation of the mask's own matrix, its a b c d
unchanged (a 9-slice and its lines follow those), leaves its
`changedInPlaceAt` be, as its place is compared apart, to within far
less than a twip. A mask on a
parent of the filtered object, and a timeline's mask, even with the
masked clip filtered, clip what the filters made (`filter-clip-depth`),
as do masks on unfiltered objects, from outside the layer a blend draws
them in.

A script's mask (`mask`, or AVM1's `setMask`) masks by its alpha
instead, where it and what it masks are both cached as bitmaps
(`cacheAsBitmap`, or filters) and the mask is on the display list, as adl
draws it (the `alpha-masks` case): a gradient mask fades what it masks,
the mask's alpha and colour transform scale it, and a container mask's
children composite as they would be drawn, two half-transparent squares
masking at three quarters where they overlap. A parent cached, or a mask
off the list, clips by the shape; so does a timeline's mask, even with
both cached by their places (`alpha-masks-avm1`). The view draws what is
masked as a layer, then the mask, as it would be drawn where it stands,
into a layer of its own inside it, which is composited onto it by its
alpha (`ALPHA_MASK`), and the masked layer
is cut to the mask's rectangle, past which nothing of it shows
(`measureLayers`). Each premultiplied byte d of what is masked keeps
(d × m) >> 8 of itself, m the mask's alpha, and all of itself where m
is 255, as adl masks (`alpha-mask-arithmetic`): a level under the
d × m / 255 that GL's blending rounds to at nearly every byte, which a
glow after the mask then magnifies (`filter-masks`). No blending
computes that, so the composite reads a copy of the masked layer below
it, as the blend modes that read what is below do, in a program of its
own (`maskedCompositeFragment`): SwiftShader runs a shader's branches not
taken too, so that a branch of the composite program would cost every
composite (and those GL's blending computes have one of their own,
`plainCompositeFragment`). A filled
shape's alpha in adl is a further level under its byte for some alphas
(a fill of alpha 11 / 255 draws 10), which swf2es does not follow: the
alphas a level down are those of 11, 13, 15, 45, 53, 59, 61 and the like
and every one doubled, a set no rounding of k / 255 found reproduces.
A filtered object is masked before its filters run,
as with a mask by shape: what it masks and the mask's layer go in a
layer of their own inside the filters', which takes its blend mode. A
mask met while an alpha mask is drawn clips by its shape, so that no two
masks draw each other without end. The mask is drawn in its own colour
but not its ancestors', as adl draws it, a mask in a half transparent
parent masking as one in an opaque parent, and its filters run each
frame, keeping no output: its own place on the list may clear its
objects' flags before the mask is drawn, which would leave a changed
output unnoticed. adl rounds the mask's alpha on whole bytes, a level or
two from the GPU's.

`scrollRect` is kept as set, its edges rounded to whole pixels half to
even, so its width and height are the rounded right and bottom less the
rounded left and top. It takes effect at the next render, as Flash's
does. From then on the object is drawn shifted by the rectangle's left
and top and clipped to it, and its bounds in its own space are the
rectangle's size at (0, 0). Its points go through the shift, in its own
`localToGlobal` and below, but its `concatenatedMatrix` leaves its own
shift out, as Flash's does, while its children's take it in. A hit
test misses outside it.
